/*
 * tcpdpi.c — see tcpdpi.h. Pure, platform-independent packet-layer helpers for
 * the Advanced-mode raw backends. Byte-offset based so the same code compiles
 * and is tested on Windows, Linux and macOS without any OS packet headers.
 */
#include "tcpdpi.h"
#include <string.h>

/* ── byte helpers (explicit big-endian, so the result is host-independent) ── */
static uint16_t rd16(const uint8_t *p) { return (uint16_t)((p[0] << 8) | p[1]); }
static void     wr16(uint8_t *p, uint16_t v) { p[0] = (uint8_t)(v >> 8); p[1] = (uint8_t)v; }
static uint32_t rd32(const uint8_t *p) { return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | p[3]; }
static void     wr32(uint8_t *p, uint32_t v) { p[0]=(uint8_t)(v>>24); p[1]=(uint8_t)(v>>16); p[2]=(uint8_t)(v>>8); p[3]=(uint8_t)v; }

/* TCP flag bits. */
#define TCPF_FIN 0x01
#define TCPF_SYN 0x02
#define TCPF_RST 0x04
#define TCPF_ACK 0x10

/* IPv4 flags byte (offset 6) — DF = "don't fragment". */
#define TCPDPI_IP_DF 0x40

/* ── Internet checksum, computed over explicit big-endian 16-bit words so the
 * 16-bit result is the same on any host and is stored big-endian on the wire. */
static uint32_t csum_add(const uint8_t *p, int len, uint32_t sum) {
  int i = 0;
  for (; i + 1 < len; i += 2) sum += (uint32_t)((p[i] << 8) | p[i + 1]);
  if (i < len) sum += (uint32_t)(p[i] << 8); /* final odd byte is the high half */
  return sum;
}
static uint16_t csum_fold(uint32_t sum) {
  while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16);
  return (uint16_t)(~sum & 0xffff);
}

/* Write IPv4 header checksum and TCP checksum into a complete IPv4+TCP segment
 * buffer `pkt` of length `len`. ihl = IPv4 header length in bytes. If bad != 0
 * the TCP checksum is inverted so the destination drops the segment. */
static void fill_checksums4(uint8_t *pkt, int len, int ihl, int bad) {
  /* IPv4 header checksum. */
  pkt[10] = 0; pkt[11] = 0;
  wr16(pkt + 10, csum_fold(csum_add(pkt, ihl, 0)));

  /* TCP checksum over the pseudo-header + TCP header + payload. */
  int tcp_off = ihl;
  int tcp_len = len - ihl;
  uint32_t sum = 0;
  sum = csum_add(pkt + 12, 4, sum);         /* src addr */
  sum = csum_add(pkt + 16, 4, sum);         /* dst addr */
  sum += 6;                                 /* zero byte + protocol (TCP=6) */
  sum += (uint32_t)tcp_len;                 /* TCP length */
  pkt[tcp_off + 16] = 0; pkt[tcp_off + 17] = 0;
  uint16_t c = csum_fold(csum_add(pkt + tcp_off, tcp_len, sum));
  if (bad) c = (uint16_t)(c ^ 0xffff);      /* deliberately wrong: server drops it */
  wr16(pkt + tcp_off + 16, c);
}

/* ───────────────────────── injected-RST classifier ───────────────────────── */
int tcpdpi_is_injected_rst4(const uint8_t *pkt, int len) {
  if (!pkt || len < 20) return 0;
  if ((pkt[0] >> 4) != 4) return 0;               /* IPv4 */
  int ihl = (pkt[0] & 0x0f) * 4;
  if (ihl < 20 || len < ihl + 20) return 0;
  if (pkt[9] != 6) return 0;                       /* TCP */
  const uint8_t *tcp = pkt + ihl;
  int tcphl = ((tcp[12] >> 4) & 0x0f) * 4;
  if (tcphl < 20 || ihl + tcphl > len) return 0;
  if (!(tcp[13] & TCPF_RST)) return 0;             /* RST (or RST+ACK) */
  if (len - ihl - tcphl > 0) return 0;             /* no payload */
  int sport = rd16(tcp);
  if (sport != 80 && sport != 443) return 0;       /* monitored flow only */
  uint16_t ipid = rd16(pkt + 4);
  if (ipid > TCPDPI_INJ_RST_IPID_MAX) return 0;    /* real: per-socket ID above the window */
  /* One genuine reset also lands in the small-ID window and must be kept: Linux
   * emits its socket-less resets — connection-refused to a closed port
   * (tcp_v4_send_reset) and resets of a flow whose socket is already gone — with
   * DF set, and ip_select_ident_segs() then writes IP ID 0. That exact
   * fingerprint, DF set with IP ID 0, is a real server reset, so it is kept and
   * a connect() to a closed port still fails fast instead of hanging. (The cost
   * is one false negative: a forged RST that also sets DF with IP ID 0 is let
   * through — failing safe, a connection that drops rather than one swallowed.) */
  if (ipid == 0 && (pkt[6] & TCPDPI_IP_DF)) return 0;
  return 1;                                        /* forged: tiny IP ID */
}

int tcpdpi_is_injected_rst6(const uint8_t *pkt, int len) {
  if (!pkt || len < 40) return 0;
  if ((pkt[0] >> 4) != 6) return 0;                /* IPv6 */
  if (pkt[6] != 6) return 0;                        /* next header == TCP, no ext hdrs */
  const uint8_t *tcp = pkt + 40;
  if (len < 40 + 20) return 0;
  int tcphl = ((tcp[12] >> 4) & 0x0f) * 4;
  if (tcphl < 20 || 40 + tcphl > len) return 0;
  if (!(tcp[13] & TCPF_RST)) return 0;
  if (len - 40 - tcphl > 0) return 0;              /* no payload */
  int sport = rd16(tcp);
  if (sport != 80 && sport != 443) return 0;
  uint32_t flow = ((uint32_t)(pkt[1] & 0x0f) << 16) | ((uint32_t)pkt[2] << 8) | pkt[3];
  return flow == 0;                                 /* forged: zero flow label */
}

/* ───────────────────────── measured decoy TTL ───────────────────────── */
int tcpdpi_hops_from_ttl(int ttl) {
  if (ttl >= 35  && ttl <= 63)  return 64  - ttl;   /* initial 64  (Linux, macOS) */
  if (ttl >= 99  && ttl <= 127) return 128 - ttl;   /* initial 128 (Windows) */
  if (ttl >= 230 && ttl <= 255) return 255 - ttl;   /* initial 255 (some routers) */
  return 0;                                          /* not in any band */
}

int tcpdpi_decoy_ttl(int nhops, int margin, int min_ttl) {
  int t = nhops - margin;
  if (min_ttl < 1) min_ttl = 1;
  if (t < min_ttl) t = min_ttl;
  if (t < 1) t = 1;
  return t;
}

/* ───────────────────────── hop-count table ───────────────────────── */
typedef struct { uint32_t ip; int hops; uint64_t t; int used; } hop_ent;
static hop_ent g_hops[TCPDPI_HOPS_CAP];

void tcpdpi_hops_reset(void) { memset(g_hops, 0, sizeof(g_hops)); }

void tcpdpi_hops_put(uint32_t ip_be, int hops, uint64_t now_ms) {
  if (hops <= 0) return;
  int free_slot = -1, oldest = 0;
  for (int i = 0; i < TCPDPI_HOPS_CAP; i++) {
    if (g_hops[i].used && g_hops[i].ip == ip_be) {       /* refresh existing */
      g_hops[i].hops = hops; g_hops[i].t = now_ms; return;
    }
    if (!g_hops[i].used && free_slot < 0) free_slot = i;
    if (g_hops[i].t < g_hops[oldest].t) oldest = i;
  }
  int slot = (free_slot >= 0) ? free_slot : oldest;      /* evict oldest if full */
  g_hops[slot].ip = ip_be; g_hops[slot].hops = hops; g_hops[slot].t = now_ms; g_hops[slot].used = 1;
}

int tcpdpi_hops_get(uint32_t ip_be, uint64_t now_ms) {
  for (int i = 0; i < TCPDPI_HOPS_CAP; i++) {
    if (g_hops[i].used && g_hops[i].ip == ip_be) {
      if (now_ms - g_hops[i].t > TCPDPI_HOPS_TTL_MS) { g_hops[i].used = 0; return 0; }
      return g_hops[i].hops;
    }
  }
  return 0;
}

/* ───────────────────────── segment builders ───────────────────────── */
#define TCPDPI_SEG_MAX 1600  /* keep crafted segments within a normal MTU */

int tcpdpi_build_segment4(uint8_t *dst, size_t dstcap,
                          const uint8_t *ip_tmpl, int ihl,
                          const uint8_t *tcp_tmpl, int tcphl,
                          uint16_t ip_id, uint32_t seq, int ttl,
                          const uint8_t *payload, int seg_len,
                          int bad_tcp_csum) {
  if (ihl < 20 || tcphl < 20 || seg_len < 0) return 0;
  int total = ihl + tcphl + seg_len;
  if (total > TCPDPI_SEG_MAX || (size_t)total > dstcap) return 0;
  if ((ip_tmpl[0] >> 4) != 4) return 0;

  memcpy(dst, ip_tmpl, (size_t)ihl);
  memcpy(dst + ihl, tcp_tmpl, (size_t)tcphl);
  if (seg_len > 0) {
    if (!payload) return 0;
    memcpy(dst + ihl + tcphl, payload, (size_t)seg_len);
  }
  wr16(dst + 2, (uint16_t)total);          /* IPv4 total length */
  wr16(dst + 4, ip_id);                     /* IPv4 identification */
  dst[8] = (uint8_t)(ttl < 1 ? 1 : (ttl > 255 ? 255 : ttl)); /* TTL */
  wr32(dst + ihl + 4, seq);                 /* TCP sequence number */
  if (bad_tcp_csum) dst[ihl + 13] &= (uint8_t)~TCPF_FIN;   /* a decoy never ends the stream */
  fill_checksums4(dst, total, ihl, bad_tcp_csum);
  return total;
}

/* One part of a first segment that goes out in several, good checksum. A
 * program that sends its request and closes at once has the FIN on that very
 * segment: only the part with its last bytes (`last`) keeps it. On an earlier
 * one the server would take the stream as over in the middle of the name. */
static int build_part4(uint8_t *dst, size_t dstcap, const uint8_t *ip_tmpl, int ihl,
                       const uint8_t *tcp_tmpl, int tcphl, uint16_t ip_id, uint32_t seq, int ttl,
                       const uint8_t *payload, int seg_len, int last) {
  int n = tcpdpi_build_segment4(dst, dstcap, ip_tmpl, ihl, tcp_tmpl, tcphl, ip_id, seq, ttl, payload, seg_len, 0);
  if (n > 0 && !last && (dst[ihl + 13] & TCPF_FIN)) {
    dst[ihl + 13] &= (uint8_t)~TCPF_FIN;
    fill_checksums4(dst, n, ihl, 0);
  }
  return n;
}

int tcpdpi_build_seqovl4(uint8_t *dst, size_t dstcap,
                         const uint8_t *ip_tmpl, int ihl,
                         const uint8_t *tcp_tmpl, int tcphl,
                         uint16_t ip_id, uint32_t seq, int ttl,
                         const uint8_t *real, int real_len,
                         int overlap, uint8_t pattern) {
  if (overlap < 1 || real_len < 1 || !real) return 0;
  if (ihl < 20 || tcphl < 20 || ihl > 60 || tcphl > 60) return 0;
  int room = TCPDPI_SEG_MAX - ihl - tcphl;
  if (overlap > room || real_len > room - overlap) return 0;   /* (their sum could overflow) */
  int paylen = overlap + real_len;
  uint8_t pay[TCPDPI_SEG_MAX];
  memset(pay, pattern, (size_t)overlap);
  memcpy(pay + overlap, real, (size_t)real_len);
  /* Sequence moved back by `overlap`: the first `overlap` bytes fall before the
   * receiver's window and are discarded; real[0,real_len) lands in-window. */
  return tcpdpi_build_segment4(dst, dstcap, ip_tmpl, ihl, tcp_tmpl, tcphl,
                               ip_id, seq - (uint32_t)overlap, ttl,
                               pay, paylen, 0 /* good: the server keeps it */);
}

int tcpdpi_build_fakedsplit4(tcpdpi_seg segs[3], int *nsegs,
                             const uint8_t *ip_tmpl, int ihl,
                             const uint8_t *tcp_tmpl, int tcphl,
                             uint16_t ip_id, uint32_t seq, int ttl,
                             const uint8_t *real, int real_len,
                             int split_pos, int fake_ttl, uint8_t pattern,
                             int disorder) {
  if (!segs || !nsegs || !real) return 0;
  if (real_len < 2 || real_len > TCPDPI_SEG_MAX) return 0;
  if (split_pos < 1 || split_pos >= real_len) return 0;
  int lenA = split_pos;                 /* real[0,split) at seq            */
  int lenB = real_len - split_pos;      /* real[split,n) at seq+split      */
  uint32_t seqB = seq + (uint32_t)split_pos;
  uint8_t junk[TCPDPI_SEG_MAX];

  /* The three segments in the order they are sent. The fake shadows the real
   * part that follows it, carrying junk so the DPI mis-reads that region; its
   * low TTL and bad checksum keep it from ever being accepted by the server. */
  int a, f, b;
  if (!disorder) {            /* fakedsplit: A, fake@split, B */
    memset(junk, pattern, (size_t)lenB);
    a = build_part4(segs[0].data, sizeof segs[0].data, ip_tmpl, ihl, tcp_tmpl, tcphl,
                    ip_id, seq, ttl, real, lenA, 0);
    f = tcpdpi_build_segment4(segs[1].data, sizeof segs[1].data, ip_tmpl, ihl, tcp_tmpl, tcphl,
                              (uint16_t)(ip_id + 1), seqB, fake_ttl, junk, lenB, 1);
    b = tcpdpi_build_segment4(segs[2].data, sizeof segs[2].data, ip_tmpl, ihl, tcp_tmpl, tcphl,
                              (uint16_t)(ip_id + 2), seqB, ttl, real + split_pos, lenB, 0);
    segs[0].is_fake = 0; segs[1].is_fake = 1; segs[2].is_fake = 0;
  } else {                    /* fakeddisorder: B, fake@0, A */
    memset(junk, pattern, (size_t)lenA);
    b = tcpdpi_build_segment4(segs[0].data, sizeof segs[0].data, ip_tmpl, ihl, tcp_tmpl, tcphl,
                              ip_id, seqB, ttl, real + split_pos, lenB, 0);
    f = tcpdpi_build_segment4(segs[1].data, sizeof segs[1].data, ip_tmpl, ihl, tcp_tmpl, tcphl,
                              (uint16_t)(ip_id + 1), seq, fake_ttl, junk, lenA, 1);
    a = build_part4(segs[2].data, sizeof segs[2].data, ip_tmpl, ihl, tcp_tmpl, tcphl,
                    (uint16_t)(ip_id + 2), seq, ttl, real, lenA, 0);
    segs[0].is_fake = 0; segs[1].is_fake = 1; segs[2].is_fake = 0;
  }
  if (a <= 0 || f <= 0 || b <= 0) return 0;
  segs[0].len = disorder ? b : a;
  segs[1].len = f;
  segs[2].len = disorder ? a : b;
  *nsegs = 3;
  return 1;
}

int tcpdpi_split_points(const uint8_t *payload, int plen, int host_off, int host_len, int cuts[2]) {
  if (!payload || !cuts || host_off < 1 || host_len < 2 || host_off + host_len > plen) return 0;
  const uint8_t *h = payload + host_off;
  int end = host_len;
  if (h[end - 1] == '.') end--;              /* a fully qualified "name." */
  if (end < 2) return 0;
  int last = -1, prev = -1;
  for (int i = 0; i < end; i++) if (h[i] == '.') { prev = last; last = i; }
  int s = 0, e = end;                        /* the second-level label ... */
  if (last > 0) { s = prev + 1; e = last; }
  if (e - s < 2) { s = 0; e = end; }         /* ... or the whole name */
  int a = host_off + 1, b = host_off + s + (e - s) / 2;
  int n = 0;
  if (a > 0 && a < plen) cuts[n++] = a;
  if (b > 0 && b < plen && (n == 0 || b > cuts[0])) cuts[n++] = b;
  return n;
}

int tcpdpi_build_multisplit4(tcpdpi_seg segs[3], int *nsegs,
                             const uint8_t *ip_tmpl, int ihl,
                             const uint8_t *tcp_tmpl, int tcphl,
                             uint16_t ip_id, uint32_t seq, int ttl,
                             const uint8_t *real, int real_len,
                             const int *cuts, int ncuts, int reverse) {
  if (!segs || !nsegs || !real || !cuts || ncuts < 1 || ncuts > 2 || real_len < 2) return 0;
  int at[4], k = 0;
  at[k++] = 0;
  for (int i = 0; i < ncuts; i++) {
    if (cuts[i] <= at[k - 1] || cuts[i] >= real_len) return 0;   /* ascending, inside */
    at[k++] = cuts[i];
  }
  at[k] = real_len;
  for (int i = 0; i < k; i++) {
    int slot = reverse ? k - 1 - i : i;
    int len = build_part4(segs[slot].data, sizeof segs[slot].data, ip_tmpl, ihl,
                          tcp_tmpl, tcphl, (uint16_t)(ip_id + i), seq + (uint32_t)at[i],
                          ttl, real + at[i], at[i + 1] - at[i], i == k - 1);
    if (len <= 0) return 0;
    segs[slot].len = len;
    segs[slot].is_fake = 0;
  }
  *nsegs = k;
  return 1;
}

void tcpdpi_refresh_csum4(uint8_t *pkt, int len, int ihl) {
  if (!pkt || ihl < 20 || len < ihl + 20) return;
  fill_checksums4(pkt, len, ihl, 0);
}

/* ───────────────────────── TLS record split (tlsrec) ───────────────────────── */
/* Form the two-record payload from a ClientHello segment. `pay` (capacity
 * TCPDPI_SEG_MAX) gets record 1 (header + k body bytes), record 2 (its header
 * declaring the whole remainder, then whatever of its body is present here), and
 * any bytes that followed the record in the segment. Returns the total length,
 * and *rec1_len the length of record 1 (5 + k) where record 2 begins; 0 on any
 * error. A ClientHello that spans several TCP segments is handled: record 2's
 * body simply continues in the later segments (shifted by the translation
 * table); the split only needs the name to straddle it, and the name's SNI sits
 * early, in this first segment. `cap` is the room in pay. */
static int tlsrec_form(uint8_t *pay, int cap, const uint8_t *real, int real_len, int cut, int *rec1_len) {
  if (!pay || !real || real_len < 6) return 0;
  if (real[0] != 0x16 || real[1] != 0x03) return 0;        /* a TLS record */
  int rl = rd16(real + 3);                                  /* this record's body */
  if (rl < 2) return 0;
  int present = real_len - 5;                               /* body bytes in this segment */
  if (present < 2) return 0;
  int k = cut - 5;                                          /* split offset into the body */
  if (k < 1 || k >= rl || k > present) return 0;            /* strictly inside, and present here */
  int this_rec = rl < present ? rl : present;               /* body of THIS record present here */
  int rec2_here = this_rec - k;                             /* record 2 body bytes in this segment */
  int tail = present - this_rec;                            /* bytes after this record (another record) */
  int total = real_len + TCPDPI_TLSREC_GROWTH;
  if (total > cap) return 0;

  int o = 0;
  pay[o++] = 0x16; pay[o++] = real[1]; pay[o++] = real[2];   /* record 1 header, length k */
  wr16(pay + o, (uint16_t)k); o += 2;
  memcpy(pay + o, real + 5, (size_t)k); o += k;
  if (rec1_len) *rec1_len = o;                               /* record 2 begins here */
  pay[o++] = 0x16; pay[o++] = real[1]; pay[o++] = real[2];   /* record 2 header, length rl-k */
  wr16(pay + o, (uint16_t)(rl - k)); o += 2;
  memcpy(pay + o, real + 5 + k, (size_t)rec2_here); o += rec2_here;
  if (tail > 0) { memcpy(pay + o, real + 5 + this_rec, (size_t)tail); o += tail; }
  return o;
}

int tcpdpi_hello_one_record(const uint8_t *p, int len) {
  if (!p || len < 9) return 0;
  if (p[0] != 0x16 || p[1] != 0x03 || p[5] != 0x01) return 0;   /* a handshake record, a ClientHello */
  uint32_t rl = (uint32_t)rd16(p + 3);
  uint32_t hl = ((uint32_t)p[6] << 16) | ((uint32_t)p[7] << 8) | p[8];
  return rl >= hl + 4;
}

int tcpdpi_build_tlsrec4(uint8_t *dst, size_t dstcap,
                         const uint8_t *ip_tmpl, int ihl,
                         const uint8_t *tcp_tmpl, int tcphl,
                         uint16_t ip_id, uint32_t seq, int ttl,
                         const uint8_t *real, int real_len, int cut) {
  if (ihl < 20 || tcphl < 20) return 0;
  uint8_t pay[TCPDPI_SEG_MAX];
  int o = tlsrec_form(pay, TCPDPI_SEG_MAX, real, real_len, cut, NULL);
  if (o <= 0) return 0;
  return tcpdpi_build_segment4(dst, dstcap, ip_tmpl, ihl, tcp_tmpl, tcphl,
                               ip_id, seq, ttl, pay, o, 0 /* good: the server keeps it */);
}

int tcpdpi_build_tlsrec_pair(tcpdpi_seg segs[2], int *nsegs,
                             const uint8_t *ip_tmpl, int ihl,
                             const uint8_t *tcp_tmpl, int tcphl,
                             uint16_t ip_id, uint32_t seq, int ttl,
                             const uint8_t *real, int real_len, int cut) {
  if (!segs || !nsegs || ihl < 20 || tcphl < 20) return 0;
  uint8_t pay[TCPDPI_SEG_MAX];
  int rec1 = 0;
  int total = tlsrec_form(pay, TCPDPI_SEG_MAX, real, real_len, cut, &rec1);
  if (total <= 0 || rec1 <= 0 || rec1 >= total) return 0;
  /* Two TCP segments, split at the record boundary: record 1, then record 2 and
   * any tail. Each is no larger than the original segment, so neither can exceed
   * the path MTU the way one five-bytes-bigger segment might; and the two
   * records land in separate segments, which a filter must also reassemble. */
  int a = build_part4(segs[0].data, sizeof segs[0].data, ip_tmpl, ihl, tcp_tmpl, tcphl,
                      ip_id, seq, ttl, pay, rec1, 0);
  int b = tcpdpi_build_segment4(segs[1].data, sizeof segs[1].data, ip_tmpl, ihl, tcp_tmpl, tcphl,
                                (uint16_t)(ip_id + 1), seq + (uint32_t)rec1, ttl, pay + rec1, total - rec1, 0);
  if (a <= 0 || b <= 0) return 0;
  segs[0].len = a; segs[0].is_fake = 0;
  segs[1].len = b; segs[1].is_fake = 0;
  *nsegs = 2;
  return 1;
}

/* ───────────────────────── a first segment larger than a packet ───────────────────────── */
/* data[0,n) as segments of at most `chunk` payload bytes, cut at cuts[] too. */
static int build_chunks4(tcpdpi_seg *segs, int cap, const uint8_t *ip_tmpl, int ihl,
                         const uint8_t *tcp_tmpl, int tcphl, uint16_t ip_id, uint32_t seq, int ttl,
                         const uint8_t *data, int n, const int *cuts, int ncuts, int chunk,
                         int reverse, int decoy) {
  int at[TCPDPI_BIG_SEGS + 1], k = 0, c = 0, pos = 0;
  while (pos < n) {
    if (k >= TCPDPI_BIG_SEGS || k >= cap) return 0;
    at[k++] = pos;
    while (c < ncuts && cuts[c] <= pos) c++;
    int next = pos + chunk;
    if (c < ncuts && cuts[c] < next) next = cuts[c];
    pos = next < n ? next : n;
  }
  at[k] = n;
  for (int i = 0; i < k; i++) {
    int slot = reverse ? k - 1 - i : i;
    int len = decoy
      ? tcpdpi_build_segment4(segs[slot].data, sizeof segs[slot].data, ip_tmpl, ihl, tcp_tmpl, tcphl,
                              (uint16_t)(ip_id + i), seq + (uint32_t)at[i], ttl, data + at[i], at[i + 1] - at[i], 1)
      : build_part4(segs[slot].data, sizeof segs[slot].data, ip_tmpl, ihl, tcp_tmpl, tcphl,
                    (uint16_t)(ip_id + i), seq + (uint32_t)at[i], ttl, data + at[i], at[i + 1] - at[i], i == k - 1);
    if (len <= 0) return 0;
    segs[slot].len = len;
    segs[slot].is_fake = decoy ? 1 : 0;
  }
  return k;
}

int tcpdpi_build_big4(tcpdpi_seg *segs, int cap, int *nsegs,
                      const uint8_t *ip_tmpl, int ihl, const uint8_t *tcp_tmpl, int tcphl,
                      uint16_t ip_id, uint32_t seq, int ttl, const uint8_t *real, int real_len,
                      const int *cuts, int ncuts, int rec_cut, int reverse) {
  if (!segs || !nsegs || !real || ihl < 20 || tcphl < 20 || ncuts < 0 || (ncuts && !cuts)) return 0;
  if (real_len < 2 || real_len > TCPDPI_BIG_MAX) return 0;
  for (int i = 0; i < ncuts; i++)
    if (cuts[i] < 1 || cuts[i] >= real_len || (i && cuts[i] <= cuts[i - 1])) return 0;
  int k;
  if (rec_cut > 0) {
    uint8_t pay[TCPDPI_BIG_MAX + TCPDPI_TLSREC_GROWTH];
    int rec1 = 0, total = tlsrec_form(pay, (int)sizeof pay, real, real_len, rec_cut, &rec1);
    if (total <= 0 || rec1 <= 0 || rec1 >= total) return 0;
    k = build_chunks4(segs, cap, ip_tmpl, ihl, tcp_tmpl, tcphl, ip_id, seq, ttl, pay, total, &rec1, 1,
                      TCPDPI_BIG_CHUNK, 0, 0);
  } else {
    k = build_chunks4(segs, cap, ip_tmpl, ihl, tcp_tmpl, tcphl, ip_id, seq, ttl, real, real_len, cuts, ncuts,
                      TCPDPI_BIG_CHUNK, reverse, 0);
  }
  if (k <= 0) return 0;
  *nsegs = k;
  return 1;
}

int tcpdpi_build_big_decoy4(tcpdpi_seg *segs, int cap, int *nsegs,
                            const uint8_t *ip_tmpl, int ihl, const uint8_t *tcp_tmpl, int tcphl,
                            uint16_t ip_id, uint32_t seq, int ttl, const uint8_t *decoy, int decoy_len) {
  if (!segs || !nsegs || !decoy || ihl < 20 || tcphl < 20 || decoy_len < 1) return 0;
  int k = build_chunks4(segs, cap, ip_tmpl, ihl, tcp_tmpl, tcphl, ip_id, seq, ttl, decoy, decoy_len, NULL, 0,
                        TCPDPI_BIG_CHUNK, 0, 1);
  if (k <= 0) return 0;
  *nsegs = k;
  return 1;
}

/* ───────────────────────── sequence-number translation ───────────────────────── */
typedef struct {
  uint32_t sa, da; uint16_t sp, dp;   /* the outbound four-tuple (network order) */
  uint32_t from;                      /* outbound sequence where the growth began */
  int      growth;                    /* bytes added at/after `from` */
  uint64_t t;                         /* last touched */
  uint32_t last;                      /* the latest outbound sequence seen, as the client counts */
  int      fins;                      /* FINs seen: 1 the client's, 2 the server's */
  int      split;                     /* 1: first, k and hdr below are known */
  uint32_t first;                     /* the ClientHello's first sequence number */
  uint16_t k;                         /* the first record's body length */
  uint8_t  hdr[TCPDPI_TLSREC_GROWTH]; /* the second record's header */
  int      used;
} xl_ent;
static xl_ent g_xl[TCPDPI_XLATE_CAP];
/* Found by hash: with Advanced mode's record split on, every 443 segment both
 * ways is looked up here (a download's too), so a walk over all the slots per
 * packet would cost the packet thread real time. Chains of slot numbers + 1
 * (0 ends a chain). */
#define XL_BUCKETS 1024
static int g_xl_head[XL_BUCKETS];
static int g_xl_next[TCPDPI_XLATE_CAP];
static int g_xl_n;                    /* slots in use */

/* Serial-number comparison (RFC 1982): a is at or after b. */
static int seq_ge(uint32_t a, uint32_t b) { return (int32_t)(a - b) >= 0; }

static unsigned xl_hash(uint32_t sa, uint32_t da, uint16_t sp, uint16_t dp) {
  uint32_t h = sa * 2654435761u;
  h ^= da + 0x9e3779b9u + (h << 6) + (h >> 2);
  h ^= (((uint32_t)sp << 16) | dp) + 0x9e3779b9u + (h << 6) + (h >> 2);
  return (h ^ (h >> 16)) & (XL_BUCKETS - 1);
}

void tcpdpi_xlate_reset(void) {
  memset(g_xl, 0, sizeof(g_xl));
  memset(g_xl_head, 0, sizeof(g_xl_head));
  memset(g_xl_next, 0, sizeof(g_xl_next));
  g_xl_n = 0;
}

/* Silent for longer than what is left of its connection allows. */
static int xl_over(const xl_ent *e, uint64_t now) {
  uint64_t ttl = e->fins == 3 ? TCPDPI_XLATE_DONE_MS : e->fins ? TCPDPI_XLATE_FIN_MS : TCPDPI_XLATE_TTL_MS;
  /* Signed: `now` may have been read a moment before another thread's. */
  return (int64_t)(now - e->t) > (int64_t)ttl;
}

/* A sequence far from where a closing connection was: a new connection on the
 * same ports, whose start was not seen. */
static int xl_other(const xl_ent *e, uint32_t seq) {
  uint32_t d = seq - e->last;
  return e->fins && d > (1u << 24) && d < 0u - (1u << 24);
}

static xl_ent *xl_find(uint32_t sa, uint32_t da, uint16_t sp, uint16_t dp) {
  if (!g_xl_n) return NULL;
  for (int i = g_xl_head[xl_hash(sa, da, sp, dp)]; i; i = g_xl_next[i - 1]) {
    xl_ent *e = &g_xl[i - 1];
    if (e->sa == sa && e->da == da && e->sp == sp && e->dp == dp) return e;
  }
  return NULL;
}

static void xl_link(int idx) {
  xl_ent *e = &g_xl[idx];
  unsigned b = xl_hash(e->sa, e->da, e->sp, e->dp);
  g_xl_next[idx] = g_xl_head[b];
  g_xl_head[b] = idx + 1;
  e->used = 1;
  g_xl_n++;
}

static void xl_unlink(int idx) {
  xl_ent *e = &g_xl[idx];
  if (!e->used) return;
  int *p = &g_xl_head[xl_hash(e->sa, e->da, e->sp, e->dp)];
  while (*p && *p != idx + 1) p = &g_xl_next[*p - 1];
  if (*p) *p = g_xl_next[idx];
  g_xl_next[idx] = 0;
  e->used = 0;
  g_xl_n--;
}

int tcpdpi_xlate_begin(uint32_t saddr, uint32_t daddr, uint16_t sport, uint16_t dport,
                       uint32_t at_seq, int growth, uint64_t now_ms) {
  if (growth <= 0) return 0;
  xl_ent *e = xl_find(saddr, daddr, sport, dport);
  if (e) { e->from = e->last = at_seq; e->growth = growth; e->t = now_ms; e->fins = e->split = 0; return 1; } /* refresh */
  int free_slot = -1, closing = -1;
  for (int i = 0; i < TCPDPI_XLATE_CAP; i++) {
    if (!g_xl[i].used) { if (free_slot < 0) free_slot = i; continue; }
    if (xl_over(&g_xl[i], now_ms)) { xl_unlink(i); if (free_slot < 0) free_slot = i; continue; }
    if (g_xl[i].fins && (closing < 0 || g_xl[i].t < g_xl[closing].t)) closing = i;
  }
  /* Full: the one that closed longest ago makes room for a new connection. */
  if (free_slot < 0 && closing >= 0) { xl_unlink(closing); free_slot = closing; }
  if (free_slot < 0) return 0;              /* full of live connections: do not grow */
  xl_ent *s = &g_xl[free_slot];
  s->sa = saddr; s->da = daddr; s->sp = sport; s->dp = dport;
  s->from = s->last = at_seq; s->growth = growth; s->t = now_ms; s->fins = s->split = 0;
  xl_link(free_slot);
  return 1;
}

void tcpdpi_xlate_record(uint32_t saddr, uint32_t daddr, uint16_t sport, uint16_t dport,
                         uint32_t first, const uint8_t *rec, int cut) {
  xl_ent *e = xl_find(saddr, daddr, sport, dport);
  if (!e || !rec || cut < 6 || e->growth != TCPDPI_TLSREC_GROWTH || e->from != first + (uint32_t)cut) return;
  int k = cut - 5, rl = rd16(rec + 3);
  if (k >= rl) return;
  e->first = first; e->k = (uint16_t)k; e->split = 1;
  e->hdr[0] = rec[0]; e->hdr[1] = rec[1]; e->hdr[2] = rec[2];
  wr16(e->hdr + 3, (uint16_t)(rl - k));
}

int tcpdpi_xlate_again(uint32_t saddr, uint32_t daddr, uint16_t sport, uint16_t dport,
                       uint32_t seq, const uint8_t *payload, int plen,
                       uint8_t *out, int cap, int *at, uint64_t now_ms) {
  if (at) *at = 0;
  if (!payload || !out || plen < 1 || cap < 16) return 0;
  xl_ent *e = xl_find(saddr, daddr, sport, dport);
  if (!e || !e->split || xl_over(e, now_ms) || xl_other(e, seq)) return 0;
  int32_t a = (int32_t)(seq - e->first), cut = 5 + (int32_t)e->k;
  if (a < 0 || a > cut) return 0;                  /* past the split: only shifted */
  int holds = cut - a < plen;                      /* the split is in it */
  if (!holds && a > 4) return 0;                   /* between the two: as it is */
  int room = cap - (holds ? TCPDPI_TLSREC_GROWTH : 0);
  if (plen > room) plen = room;
  holds = cut - a < plen;
  int o = 0, before = holds ? (int)(cut - a) : plen;
  memcpy(out, payload, (size_t)before); o = before;
  if (a <= 3 && 3 - a < before) out[3 - a] = (uint8_t)(e->k >> 8);
  if (a <= 4 && 4 - a < before) out[4 - a] = (uint8_t)e->k;
  if (holds) {
    if (at) *at = o;
    memcpy(out + o, e->hdr, TCPDPI_TLSREC_GROWTH); o += TCPDPI_TLSREC_GROWTH;
    memcpy(out + o, payload + before, (size_t)(plen - before)); o += plen - before;
  }
  e->t = now_ms;
  return o;
}

int tcpdpi_xlate_has(uint32_t saddr, uint32_t daddr, uint16_t sport, uint16_t dport) {
  return xl_find(saddr, daddr, sport, dport) != NULL;
}

int tcpdpi_xlate_out(uint32_t saddr, uint32_t daddr, uint16_t sport, uint16_t dport,
                     uint32_t *seq, uint64_t now_ms) {
  xl_ent *e = xl_find(saddr, daddr, sport, dport);
  if (!e) return 0;
  if (xl_over(e, now_ms) || xl_other(e, *seq)) { xl_unlink((int)(e - g_xl)); return 0; }
  e->t = now_ms;
  if (seq_ge(*seq, e->last)) e->last = *seq;
  if (!seq_ge(*seq, e->from)) return 0;     /* before the growth: unchanged */
  *seq += (uint32_t)e->growth;
  return 1;
}

int tcpdpi_xlate_in(uint32_t saddr, uint32_t daddr, uint16_t sport, uint16_t dport,
                    uint32_t *ack, uint64_t now_ms) {
  /* inbound server->client: match the stored outbound tuple reversed */
  xl_ent *e = xl_find(daddr, saddr, dport, sport);
  if (!e) return 0;
  if (xl_over(e, now_ms) || xl_other(e, *ack)) { xl_unlink((int)(e - g_xl)); return 0; }
  e->t = now_ms;
  /* The server acknowledges grown bytes once it has taken anything past `from`. */
  if (!seq_ge(*ack, e->from + (uint32_t)e->growth)) {
    if (!seq_ge(*ack, e->from + 1u)) return 0;
    *ack = e->from;                          /* in the middle of what was put in: nothing past it yet */
    return 1;
  }
  *ack -= (uint32_t)e->growth;
  return 1;
}

int tcpdpi_xlate_sack(uint32_t saddr, uint32_t daddr, uint16_t sport, uint16_t dport,
                      uint8_t *tcp, int tcphl) {
  if (!tcp || tcphl <= 20 || tcphl > 60) return 0;
  xl_ent *e = xl_find(daddr, saddr, dport, sport);
  if (!e) return 0;
  uint32_t g = (uint32_t)e->growth;
  int changed = 0;
  for (int i = 20; i < tcphl;) {
    uint8_t kind = tcp[i];
    if (kind == 0) break;                     /* End of Options */
    if (kind == 1) { i++; continue; }         /* No-Operation */
    if (i + 1 >= tcphl) break;
    int olen = tcp[i + 1];
    if (olen < 2 || i + olen > tcphl) break;
    if (kind == 5)
      for (int b = i + 2; b + 8 <= i + olen; b += 8) {
        uint32_t l = rd32(tcp + b), r = rd32(tcp + b + 4);
        /* The end of a block past the growth comes back by it; so does its
         * start, never to before where the growth began. */
        if (!seq_ge(r, e->from + 1u)) continue;
        uint32_t nl = seq_ge(l, e->from + g) ? l - g : seq_ge(l, e->from) ? e->from : l;
        uint32_t nr = seq_ge(r, e->from + g) ? r - g : e->from;
        if (!seq_ge(nr, nl) || (nl == l && nr == r)) continue;
        wr32(tcp + b, nl); wr32(tcp + b + 4, nr);
        changed = 1;
      }
    i += olen;
  }
  return changed;
}

void tcpdpi_xlate_fin(uint32_t saddr, uint32_t daddr, uint16_t sport, uint16_t dport,
                      int outbound, uint64_t now_ms) {
  xl_ent *e = xl_find(saddr, daddr, sport, dport);
  if (!e) return;
  e->fins |= outbound ? 1 : 2;
  e->t = now_ms;
}

void tcpdpi_xlate_end(uint32_t saddr, uint32_t daddr, uint16_t sport, uint16_t dport) {
  xl_ent *e = xl_find(saddr, daddr, sport, dport);
  if (e) xl_unlink((int)(e - g_xl));
}

int tcpdpi_xlate_live(uint64_t now_ms) {
  int n = 0;
  for (int i = 0; i < TCPDPI_XLATE_CAP; i++)
    if (g_xl[i].used && !xl_over(&g_xl[i], now_ms)) n++;
  return n;
}

int tcpdpi_xlate_sports(uint16_t *out, int cap, uint64_t now_ms) {
  uint8_t seen[65536 / 8];
  memset(seen, 0, sizeof seen);
  if (g_xl_n)
    for (int i = 0; i < TCPDPI_XLATE_CAP; i++)
      if (g_xl[i].used && !xl_over(&g_xl[i], now_ms))
        seen[g_xl[i].sp >> 3] |= (uint8_t)(1u << (g_xl[i].sp & 7));
  int n = 0;
  for (int b = 0; b < (int)sizeof seen; b++) {
    if (!seen[b]) continue;
    for (int k = 0; k < 8; k++)
      if (seen[b] & (1u << k)) {
        if (out && n < cap) out[n] = (uint16_t)(b * 8 + k);
        n++;
      }
  }
  return n;
}

/* ───────────────────────── the stronger first segment ───────────────────────── */
int tcpdpi_ts_offset(const uint8_t *tcp, int tcphl) {
  if (!tcp || tcphl < 20 || tcphl > 60) return -1;
  int i = 20;
  while (i < tcphl) {
    uint8_t kind = tcp[i];
    if (kind == 0) return -1;                 /* End of Options */
    if (kind == 1) { i++; continue; }         /* No-Operation */
    if (i + 1 >= tcphl) return -1;
    int olen = tcp[i + 1];
    if (olen < 2 || i + olen > tcphl) return -1;
    if (kind == 8) return olen == 10 ? i + 2 : -1;
    i += olen;
  }
  return -1;
}

int tcpdpi_build_ts_decoy4(uint8_t *dst, size_t dstcap,
                           const uint8_t *ip_tmpl, int ihl,
                           const uint8_t *tcp_tmpl, int tcphl,
                           uint16_t ip_id, uint32_t seq, int ttl,
                           const uint8_t *payload, int seg_len, uint32_t ts_back) {
  int at = tcpdpi_ts_offset(tcp_tmpl, tcphl);
  if (at < 0) return 0;
  int n = build_part4(dst, dstcap, ip_tmpl, ihl, tcp_tmpl, tcphl,
                      ip_id, seq, ttl, payload, seg_len, 0);
  if (n <= 0) return 0;
  uint8_t *ts = dst + ihl + at;
  uint32_t v = ((uint32_t)ts[0] << 24) | ((uint32_t)ts[1] << 16) | ((uint32_t)ts[2] << 8) | ts[3];
  wr32(ts, v - ts_back);                      /* older than the server has seen: PAWS drops it */
  fill_checksums4(dst, n, ihl, 0);            /* good: the filter must not discard it */
  return n;
}

int tcpdpi_build_seqovl_prefix4(uint8_t *dst, size_t dstcap,
                                const uint8_t *ip_tmpl, int ihl,
                                const uint8_t *tcp_tmpl, int tcphl,
                                uint16_t ip_id, uint32_t seq, int ttl,
                                const uint8_t *prefix, int prefix_len,
                                const uint8_t *real, int real_len,
                                int max_total, int *overlap_out) {
  if (!prefix || !real || prefix_len < 1 || real_len < 1 || ihl < 20 || tcphl < 20) return 0;
  if (max_total > TCPDPI_SEG_MAX) max_total = TCPDPI_SEG_MAX;
  /* As much of the prefix as the path takes, the real bytes always whole. */
  int overlap = prefix_len, room = max_total - ihl - tcphl - real_len;
  if (overlap > room) overlap = room;
  if (overlap < 1) return 0;
  uint8_t pay[TCPDPI_SEG_MAX];
  memcpy(pay, prefix, (size_t)overlap);
  memcpy(pay + overlap, real, (size_t)real_len);
  /* Sequence moved back by the overlap: the prefix lands on sequence numbers
   * the server has behind it, and only real[0,real_len) is taken: the first
   * part of the segment, so never its FIN. */
  int n = build_part4(dst, dstcap, ip_tmpl, ihl, tcp_tmpl, tcphl,
                      ip_id, seq - (uint32_t)overlap, ttl,
                      pay, overlap + real_len, 0);
  if (n > 0 && overlap_out) *overlap_out = overlap;
  return n;
}

int tcpdpi_build_strong4(tcpdpi_seg *segs, int cap, int *nsegs, int *ts_used,
                         const uint8_t *ip_tmpl, int ihl,
                         const uint8_t *tcp_tmpl, int tcphl,
                         uint16_t ip_id, uint32_t seq, int ttl,
                         const uint8_t *real, int real_len,
                         const uint8_t *decoy, int decoy_len, int decoy_ttl, int repeats) {
  if (!segs || !nsegs || !real || !decoy || decoy_len < 1 || real_len < 2) return 0;
  if (repeats < 1 || repeats > TCPDPI_STRONG_REPEATS || cap < repeats + 2) return 0;
  /* A first segment larger than a packet (tcpdpi_build_big4) would leave as
   * one no network card sends. */
  if (ihl + tcphl + real_len > TCPDPI_WIRE_MAX) return 0;
  int ts = tcpdpi_ts_offset(tcp_tmpl, tcphl) >= 0;
  /* The real parts first: if they cannot be built, nothing is sent at all. */
  tcpdpi_seg *a = &segs[repeats], *b = &segs[repeats + 1];
  /* The seqovl part is never larger than the segment it stands for, which
   * this path has already carried: on a PPPoE line (MTU 1492, as on
   * Rostelecom) a 1500-byte packet with DF set would be dropped on the way,
   * and the stronger way would fail exactly where it is needed. A small
   * first segment may still grow to 576 bytes, the size every IPv4 path
   * carries. */
  int max_total = ihl + tcphl + real_len;
  if (max_total < TCPDPI_PATH_MIN) max_total = TCPDPI_PATH_MIN;
  if (max_total > TCPDPI_WIRE_MAX) max_total = TCPDPI_WIRE_MAX;
  a->len = tcpdpi_build_seqovl_prefix4(a->data, sizeof a->data, ip_tmpl, ihl, tcp_tmpl, tcphl,
                                       (uint16_t)(ip_id + repeats), seq, ttl,
                                       decoy, decoy_len, real, 1, max_total, NULL);
  b->len = tcpdpi_build_segment4(b->data, sizeof b->data, ip_tmpl, ihl, tcp_tmpl, tcphl,
                                 (uint16_t)(ip_id + repeats + 1), seq + 1u, ttl,
                                 real + 1, real_len - 1, 0);
  if (a->len <= 0 || b->len <= 0) return 0;
  a->is_fake = 0; b->is_fake = 0;
  for (int i = 0; i < repeats; i++) {
    tcpdpi_seg *d = &segs[i];
    d->len = ts
      ? tcpdpi_build_ts_decoy4(d->data, sizeof d->data, ip_tmpl, ihl, tcp_tmpl, tcphl,
                               (uint16_t)(ip_id + i), seq, ttl, decoy, decoy_len, TCPDPI_TS_BACK)
      : tcpdpi_build_segment4(d->data, sizeof d->data, ip_tmpl, ihl, tcp_tmpl, tcphl,
                              (uint16_t)(ip_id + i), seq, decoy_ttl, decoy, decoy_len, 1);
    if (d->len <= 0) return 0;
    d->is_fake = 1;
  }
  *nsegs = repeats + 2;
  if (ts_used) *ts_used = ts;
  return 1;
}
