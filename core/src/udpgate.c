/*
 * udpgate.c — Advanced mode carries other programs' datagrams through the
 * user's own server. See udpgate.h.
 */
#include "udpgate.h"
#include "platform.h"

#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static uint16_t rd16(const uint8_t *p) { return (uint16_t)((p[0] << 8) | p[1]); }
static void wr16(uint8_t *p, uint16_t v) { p[0] = (uint8_t)(v >> 8); p[1] = (uint8_t)v; }

/* ── the pure parts ─────────────────────────────────────────────────────── */

int udpgate_parse(const uint8_t *pkt, int len, udpgate_pkt *p) {
  if (!pkt || !p || len < 28) return -1;
  memset(p, 0, sizeof(*p));
  int hl;
  if ((pkt[0] >> 4) == 4) {
    hl = (pkt[0] & 0x0f) * 4;
    if (hl < 20 || len < hl + 8 || pkt[9] != 17) return -1;
    if ((rd16(pkt + 6) & 0x3fff) != 0) return -1;     /* a fragment: not whole */
    if (rd16(pkt + 2) > len) return -1;
    memcpy(p->src, pkt + 12, 4);
    memcpy(p->dst, pkt + 16, 4);
  } else if ((pkt[0] >> 4) == 6) {
    hl = 40;
    if (len < 48 || pkt[6] != 17) return -1;
    p->v6 = 1;
    memcpy(p->src, pkt + 8, 16);
    memcpy(p->dst, pkt + 24, 16);
  } else {
    return -1;
  }
  const uint8_t *u = pkt + hl;
  int ul = rd16(u + 4);
  if (ul < 8 || hl + ul > len) return -1;
  p->sport = rd16(u);
  p->dport = rd16(u + 2);
  p->off = hl + 8;
  p->plen = ul - 8;
  return 0;
}

static struct { int v6; uint8_t a[16]; } g_excl[UDPGATE_EXCLUDE_MAX];
static int g_nexcl = 0;
static mutex_t g_mx;
static _Atomic int g_mx_ready = 0;

static void mx_ready(void) { if (!atomic_exchange(&g_mx_ready, 1)) mutex_init(&g_mx); }

static int local4(const uint8_t *a) {
  return a[0] == 0 || a[0] == 10 || a[0] == 127 || a[0] >= 224 ||
         (a[0] == 100 && (a[1] & 0xc0) == 64) ||           /* 100.64/10, carrier NAT and Tailscale */
         (a[0] == 169 && a[1] == 254) ||
         (a[0] == 172 && (a[1] & 0xf0) == 16) ||
         (a[0] == 192 && a[1] == 168);
}

static int local6(const uint8_t *a) {
  static const uint8_t zero[16] = { 0 };
  static const uint8_t one[16] = { 0,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0,1 };
  static const uint8_t mapped[12] = { 0,0,0,0, 0,0,0,0, 0,0,0xff,0xff };
  if (memcmp(a, zero, 16) == 0 || memcmp(a, one, 16) == 0) return 1;
  if (a[0] == 0xff) return 1;                              /* multicast */
  if (a[0] == 0xfe && (a[1] & 0xc0) == 0x80) return 1;     /* link-local */
  if ((a[0] & 0xfe) == 0xfc) return 1;                     /* unique local */
  if (memcmp(a, mapped, 12) == 0) return local4(a + 12);
  return 0;
}

int udpgate_wanted(const udpgate_pkt *p) {
  if (!p) return 0;
  switch (p->dport) {
    case 0: case 53: case 67: case 68: case 137: case 138: case 1900: case 5353: case 5355: return 0;
    default: break;
  }
  if (p->sport == 68 || p->sport == 0) return 0;
  if (p->v6 ? (local6(p->dst) || local6(p->src)) : (local4(p->dst) || p->src[0] == 127)) return 0;
  int out = 1;
  if (atomic_load(&g_mx_ready)) {
    mutex_lock(&g_mx);
    for (int i = 0; i < g_nexcl && out; i++)
      if (g_excl[i].v6 == p->v6 && memcmp(g_excl[i].a, p->dst, p->v6 ? 16 : 4) == 0) out = 0;
    mutex_unlock(&g_mx);
  }
  return out;
}

static uint32_t sum16(uint32_t s, const uint8_t *p, int n) {
  for (int i = 0; i + 1 < n; i += 2) s += (uint32_t)((p[i] << 8) | p[i + 1]);
  if (n & 1) s += (uint32_t)(p[n - 1] << 8);
  return s;
}
static uint16_t fold(uint32_t s) {
  while (s >> 16) s = (s & 0xffff) + (s >> 16);
  return (uint16_t)~s;
}

static _Atomic unsigned g_ipid = 0x2000;

int udpgate_build(int v6, const uint8_t *src, uint16_t sport, const uint8_t *dst, uint16_t dport,
                  const uint8_t *pay, int plen, uint8_t *out, int cap) {
  int hl = v6 ? 40 : 20;
  int n = hl + 8 + plen;
  if (plen < 0 || n > cap || 8 + plen > 0xffff || (!v6 && n > 0xffff)) return -1;
  memset(out, 0, (size_t)(hl + 8));
  uint8_t *u = out + hl;
  uint32_t s;
  if (v6) {
    out[0] = 0x60;
    wr16(out + 4, (uint16_t)(8 + plen));
    out[6] = 17;
    out[7] = 64;
    memcpy(out + 8, src, 16);
    memcpy(out + 24, dst, 16);
    s = sum16(0, out + 8, 32);
  } else {
    out[0] = 0x45;
    wr16(out + 2, (uint16_t)n);
    wr16(out + 4, (uint16_t)atomic_fetch_add(&g_ipid, 1));
    out[8] = 64;
    out[9] = 17;
    memcpy(out + 12, src, 4);
    memcpy(out + 16, dst, 4);
    wr16(out + 10, fold(sum16(0, out, 20)));
    s = sum16(0, out + 12, 8);
  }
  wr16(u, sport);
  wr16(u + 2, dport);
  wr16(u + 4, (uint16_t)(8 + plen));
  if (plen) memcpy(u + 8, pay, (size_t)plen);
  s += 17 + (uint32_t)(8 + plen);
  uint16_t c = fold(sum16(s, u, 8 + plen));
  wr16(u + 6, c ? c : 0xffff);
  return n;
}

void udpgate_checksum(uint8_t *pkt, int len) {
  udpgate_pkt p;
  if (udpgate_parse(pkt, len, &p) != 0) return;
  uint8_t *u = pkt + p.off - 8;
  uint32_t s;
  if (p.v6) {
    s = sum16(0, pkt + 8, 32);
  } else {
    int ihl = (pkt[0] & 0x0f) * 4;
    wr16(pkt + 10, 0);
    wr16(pkt + 10, fold(sum16(0, pkt, ihl)));
    s = sum16(0, pkt + 12, 8);
  }
  wr16(u + 6, 0);
  s += 17 + (uint32_t)(8 + p.plen);
  uint16_t c = fold(sum16(s, u, 8 + p.plen));
  wr16(u + 6, c ? c : 0xffff);
}

/* One value: printable, no spaces, not empty (exclude may be). */
static int conf_value(const char *v, size_t l, char *out, size_t cap, int empty_ok) {
  if (l >= cap || (!l && !empty_ok)) return -1;
  for (size_t i = 0; i < l; i++) if (v[i] <= ' ' || v[i] > '~') return -1;
  memcpy(out, v, l);
  out[l] = 0;
  return 0;
}

int udpgate_conf_parse(const char *text, int len, udpgate_conf *c) {
  if (!text || !c || len <= 0 || len > UDPGATE_CONF_MAX) return -1;
  memset(c, 0, sizeof(*c));
  int seen = 0;   /* bits: port, user, pass, exclude */
  const char *s = text, *end = text + len;
  while (s < end) {
    const char *e = memchr(s, '\n', (size_t)(end - s));
    const char *le = e ? e : end;
    if (le > s && le[-1] == '\r') le--;
    if (le > s) {
      const char *eq = memchr(s, '=', (size_t)(le - s));
      if (!eq) return -1;
      size_t kl = (size_t)(eq - s), vl = (size_t)(le - eq - 1);
      const char *v = eq + 1;
      int bit;
      if (kl == 4 && !memcmp(s, "port", 4)) {
        char n[8];
        if (conf_value(v, vl, n, sizeof n, 0) != 0) return -1;
        long port = 0;
        for (const char *d = n; *d; d++) { if (*d < '0' || *d > '9') return -1; port = port * 10 + (*d - '0'); }
        if (port < 1 || port > 65535) return -1;
        c->port = (int)port;
        bit = 1;
      } else if (kl == 4 && !memcmp(s, "user", 4)) {
        if (conf_value(v, vl, c->user, sizeof c->user, 0) != 0) return -1;
        bit = 2;
      } else if (kl == 4 && !memcmp(s, "pass", 4)) {
        if (conf_value(v, vl, c->pass, sizeof c->pass, 0) != 0) return -1;
        bit = 4;
      } else if (kl == 7 && !memcmp(s, "exclude", 7)) {
        if (conf_value(v, vl, c->exclude, sizeof c->exclude, 1) != 0) return -1;
        bit = 8;
      } else {
        return -1;
      }
      if (seen & bit) return -1;
      seen |= bit;
    }
    if (!e) break;
    s = e + 1;
  }
  return (seen & 7) == 7 ? 0 : -1;
}

int udpgate_exclude(const char *list) {
  mx_ready();
  int n = 0, bad = 0;
  struct { int v6; uint8_t a[16]; } tmp[UDPGATE_EXCLUDE_MAX];
  const char *s = list ? list : "";
  while (*s) {
    const char *e = strchr(s, ',');
    size_t l = e ? (size_t)(e - s) : strlen(s);
    char one[64];
    if (l > 0 && l < sizeof one) {
      memcpy(one, s, l); one[l] = 0;
      if (n < UDPGATE_EXCLUDE_MAX) {
        memset(tmp[n].a, 0, 16);
        if (inet_pton(AF_INET, one, tmp[n].a) == 1) { tmp[n].v6 = 0; n++; }
        else if (inet_pton(AF_INET6, one, tmp[n].a) == 1) { tmp[n].v6 = 1; n++; }
        else bad = 1;
      }
    } else if (l > 0) bad = 1;
    if (!e) break;
    s = e + 1;
  }
  mutex_lock(&g_mx);
  memcpy(g_excl, tmp, sizeof(tmp[0]) * (size_t)n);
  g_nexcl = n;
  mutex_unlock(&g_mx);
  return bad ? -1 : n;
}

/* ── the gate ───────────────────────────────────────────────────────────── */

typedef struct { int len; uint8_t *pkt; } held;

typedef struct {
  int      used;
  uint32_t gen;
  int      v6;
  uint8_t  app[16];
  uint16_t aport;
  int      state;                 /* 0 asking, 1 ready, 2 could not be had */
  sock_t   udp;                   /* connected to the engine's relay, once ready */
  uint64_t last;                  /* last datagram either way */
  uint64_t failed;                /* when it could not be had */
  uint8_t  meta[UDPGATE_META_MAX];
  int      npend;
  held     pend[UDPGATE_PEND];
} flow;

static flow g_flows[UDPGATE_FLOWS];
static uint32_t g_gen = 0;
static int g_port = 0;
static char g_user[256], g_pass[256];
static int g_meta_len = 0;
static udpgate_send_fn g_send = NULL;
static _Atomic int g_running = 0;
static _Atomic int g_ever = 0;          /* started at least once in this process */
static _Atomic unsigned long g_carried = 0, g_replies = 0, g_passed = 0;

int udpgate_start(int socks_port, const char *user, const char *pass, udpgate_send_fn send_fn, int meta_len) {
  if (socks_port <= 0 || socks_port > 65535 || !send_fn || meta_len < 0 || meta_len > UDPGATE_META_MAX) return -1;
  if (!user || !pass || !user[0] || !pass[0] || strlen(user) > 255 || strlen(pass) > 255) return -1;
  mx_ready();
  mutex_lock(&g_mx);
  g_port = socks_port;
  snprintf(g_user, sizeof g_user, "%s", user);
  snprintf(g_pass, sizeof g_pass, "%s", pass);
  g_send = send_fn;
  g_meta_len = meta_len;
  /* A gate started again (another port, another password) asks again for
   * every program: the flows of before are no longer their threads' own. */
  for (int i = 0; i < UDPGATE_FLOWS; i++) {
    flow *f = &g_flows[i];
    for (int k = 0; k < f->npend; k++) free(f->pend[k].pkt);
    f->npend = 0;
    f->used = 0;
  }
  mutex_unlock(&g_mx);
  /* The counts go on over a stop and start (standby): the engine's own. */
  atomic_store(&g_ever, 1);
  atomic_store(&g_running, 1);
  return 0;
}

/* The flows' threads see it within a second and end (their sockets closed). */
void udpgate_stop(void) { atomic_store(&g_running, 0); }
int udpgate_on(void) { return atomic_load(&g_running); }
unsigned long udpgate_carried(void) { return atomic_load(&g_carried); }
unsigned long udpgate_replies(void) { return atomic_load(&g_replies); }
unsigned long udpgate_passed(void) { return atomic_load(&g_passed); }

void udpgate_stats_print(void) {
  if (!atomic_load(&g_ever)) return;
  printf("{\"type\":\"udpgate_stats\",\"carried\":%lu,\"replies\":%lu,\"passed\":%lu,\"flows\":%d}\n",
         udpgate_carried(), udpgate_replies(), udpgate_passed(), udpgate_flows());
  fflush(stdout);
}

int udpgate_flows(void) {
  if (!atomic_load(&g_mx_ready)) return 0;
  int n = 0;
  mutex_lock(&g_mx);
  for (int i = 0; i < UDPGATE_FLOWS; i++) n += g_flows[i].used && g_flows[i].state == 1;
  mutex_unlock(&g_mx);
  return n;
}

static int recv_n(sock_t s, uint8_t *b, int n, int ms) {
  int got = 0;
  while (got < n) {
    if (sock_wait_readable(s, ms) != 1) return -1;
    int r = (int)recv(s, (char *)b + got, n - got, 0);
    if (r <= 0) return -1;
    got += r;
  }
  return 0;
}

/* An association with the engine as the gate: the control connection, the
 * relay in *relay. SOCK_INVALID when it cannot be had. */
static sock_t associate(struct sockaddr_in *relay) {
  /* The gate may be started again (another port, another password) while this
   * asks: one of the two whole, never half of each. */
  char user[256], pass[256];
  mutex_lock(&g_mx);
  int port = g_port;
  memcpy(user, g_user, sizeof user);
  memcpy(pass, g_pass, sizeof pass);
  mutex_unlock(&g_mx);
  sock_t c = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (c == SOCK_INVALID) return SOCK_INVALID;
  struct sockaddr_in to;
  memset(&to, 0, sizeof(to));
  to.sin_family = AF_INET;
  to.sin_port = htons((uint16_t)port);
  to.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  uint8_t b[600];
  if (connect(c, (struct sockaddr *)&to, sizeof(to)) != 0) goto bad;
  uint8_t hello[3] = { 5, 1, 2 };
  if (send(c, (const char *)hello, 3, 0) != 3 || recv_n(c, b, 2, 3000) != 0 || b[0] != 5 || b[1] != 2) goto bad;
  size_t ul = strlen(user), pl = strlen(pass);
  int k = 0;
  b[k++] = 1; b[k++] = (uint8_t)ul; memcpy(b + k, user, ul); k += (int)ul;
  b[k++] = (uint8_t)pl; memcpy(b + k, pass, pl); k += (int)pl;
  if (send(c, (const char *)b, k, 0) != k || recv_n(c, b, 2, 3000) != 0 || b[1] != 0) goto bad;
  uint8_t req[10] = { 5, 3, 0, 1, 0, 0, 0, 0, 0, 0 };
  if (send(c, (const char *)req, 10, 0) != 10 || recv_n(c, b, 4, 5000) != 0 || b[1] != 0) goto bad;
  memset(relay, 0, sizeof(*relay));
  relay->sin_family = AF_INET;
  if (b[3] == 1) {
    if (recv_n(c, b + 4, 6, 3000) != 0) goto bad;
    memcpy(&relay->sin_addr, b + 4, 4);
    relay->sin_port = htons(rd16(b + 8));
  } else if (b[3] == 4) {
    if (recv_n(c, b + 4, 18, 3000) != 0) goto bad;
    relay->sin_port = htons(rd16(b + 20));
    relay->sin_addr.s_addr = 0;
  } else goto bad;
  if (relay->sin_addr.s_addr == 0) relay->sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  if (relay->sin_port == 0) goto bad;
  return c;
bad:
  sock_close(c);
  return SOCK_INVALID;
}

/* A program's datagram to the engine: the SOCKS5 header (where it went),
 * then its payload; b is the caller's, UDPGATE_PKT_MAX bytes. Called with
 * g_mx held, so the flow's socket stays open meanwhile. */
static void to_engine(sock_t s, const uint8_t *pkt, int len, uint8_t *b) {
  udpgate_pkt p;
  if (udpgate_parse(pkt, len, &p) != 0) return;
  int k = 0;
  b[k++] = 0; b[k++] = 0; b[k++] = 0;
  if (p.v6) { b[k++] = 4; memcpy(b + k, p.dst, 16); k += 16; }
  else { b[k++] = 1; memcpy(b + k, p.dst, 4); k += 4; }
  wr16(b + k, p.dport); k += 2;
  if (k + p.plen > UDPGATE_PKT_MAX) return;
  memcpy(b + k, pkt + p.off, (size_t)p.plen);
  if (send(s, (const char *)b, k + p.plen, 0) >= 0) atomic_fetch_add(&g_carried, 1);
}

static void end_flow(int idx, uint32_t gen, sock_t ctl) {
  held pend[UDPGATE_PEND];
  int np = 0;
  uint8_t meta[UDPGATE_META_MAX];
  mutex_lock(&g_mx);
  flow *f = &g_flows[idx];
  if (f->used && f->gen == gen) {
    np = f->npend;
    memcpy(pend, f->pend, sizeof(pend[0]) * (size_t)np);
    memcpy(meta, f->meta, sizeof meta);
    f->npend = 0;
    f->udp = SOCK_INVALID;
    if (f->state == 2) {
      /* Kept, unused, as the reminder not to ask again for a while. */
    } else {
      f->used = 0;
    }
  }
  mutex_unlock(&g_mx);
  /* Held while asking, and it could not be had: on as they came. */
  for (int i = 0; i < np; i++) {
    if (atomic_load(&g_running)) { g_send(pend[i].pkt, pend[i].len, meta, 0); atomic_fetch_add(&g_passed, 1); }
    free(pend[i].pkt);
  }
  sock_close(ctl);
}

typedef struct { int idx; uint32_t gen; } flow_ref;

/* The flow's own socket, closed with g_mx held: take() sends on it only
 * with g_mx held, after finding it still the flow's. */
static void close_own(int idx, uint32_t gen, sock_t u) {
  mutex_lock(&g_mx);
  if (g_flows[idx].used && g_flows[idx].gen == gen && g_flows[idx].udp == u) g_flows[idx].udp = SOCK_INVALID;
  sock_close(u);
  mutex_unlock(&g_mx);
}

static void *flow_thread(void *arg) {
  flow_ref r = *(flow_ref *)arg;
  free(arg);
  uint8_t *in = (uint8_t *)malloc(65536 + 32);
  uint8_t *out = (uint8_t *)malloc(UDPGATE_PKT_MAX);
  uint8_t *up = (uint8_t *)malloc(UDPGATE_PKT_MAX);
  struct sockaddr_in relay;
  sock_t ctl = associate(&relay);
  sock_t u = SOCK_INVALID;
  if (ctl != SOCK_INVALID) {
    u = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
    if (u != SOCK_INVALID && connect(u, (struct sockaddr *)&relay, sizeof(relay)) != 0) { sock_close(u); u = SOCK_INVALID; }
  }
  if (!in || !out || !up) { sock_close(u); u = SOCK_INVALID; }
  held pend[UDPGATE_PEND];
  int np = 0;
  int v6 = 0;
  uint8_t app[16];
  uint16_t aport = 0;
  uint8_t meta[UDPGATE_META_MAX];
  mutex_lock(&g_mx);
  flow *f = &g_flows[r.idx];
  if (!f->used || f->gen != r.gen) { mutex_unlock(&g_mx); sock_close(u); sock_close(ctl); free(in); free(out); free(up); return NULL; }
  if (u == SOCK_INVALID) {
    f->state = 2;
    f->failed = now_ms();
    mutex_unlock(&g_mx);
    end_flow(r.idx, r.gen, ctl);
    free(in); free(out); free(up);
    return NULL;
  }
  f->udp = u;
  f->state = 1;
  np = f->npend;
  memcpy(pend, f->pend, sizeof(pend[0]) * (size_t)np);
  f->npend = 0;
  v6 = f->v6;
  memcpy(app, f->app, 16);
  aport = f->aport;
  sock_set_nonblock(u, 1);
  for (int i = 0; i < np; i++) { to_engine(u, pend[i].pkt, pend[i].len, up); free(pend[i].pkt); }
  mutex_unlock(&g_mx);

  while (atomic_load(&g_running)) {
    int rd = sock_wait_readable(u, 1000);
    if (rd == 1) {
      for (int k = 0; k < 64; k++) {
        int n = (int)recv(u, (char *)in, 65536 + 32, 0);
        if (n <= 0) break;
        if (n < 10 || in[2] != 0) continue;
        int hl;
        const uint8_t *from;
        if (in[3] == 1 && !v6) { hl = 10; from = in + 4; }
        else if (in[3] == 4 && v6) { hl = 22; from = in + 4; }
        else continue;                 /* a name, or the other family: not this program's */
        if (n < hl) continue;
        uint16_t fport = rd16(in + hl - 2);
        mutex_lock(&g_mx);
        int still = g_flows[r.idx].used && g_flows[r.idx].gen == r.gen;
        if (still) {
          memcpy(meta, g_flows[r.idx].meta, sizeof meta);
          g_flows[r.idx].last = now_ms();
        }
        mutex_unlock(&g_mx);
        if (!still) break;             /* the slot is another program's now */
        int m = udpgate_build(v6, from, fport, app, aport, in + hl, n - hl, out, UDPGATE_PKT_MAX);
        if (m > 0) { g_send(out, m, meta, 1); atomic_fetch_add(&g_replies, 1); }
      }
    }
    /* The engine ended the association (its control connection closed). */
    if (sock_wait_readable(ctl, 0) == 1) {
      uint8_t x;
      if (recv(ctl, (char *)&x, 1, 0) <= 0) break;
    }
    mutex_lock(&g_mx);
    uint64_t last = g_flows[r.idx].last;
    int mine = g_flows[r.idx].used && g_flows[r.idx].gen == r.gen;
    mutex_unlock(&g_mx);
    if (!mine || now_ms() - last > UDPGATE_IDLE_MS) break;
  }
  close_own(r.idx, r.gen, u);
  end_flow(r.idx, r.gen, ctl);
  free(in); free(out); free(up);
  return NULL;
}

static int pass(void) { atomic_fetch_add(&g_passed, 1); return 0; }

int udpgate_take(const uint8_t *pkt, int len, const void *meta) {
  if (!atomic_load(&g_running) || len > UDPGATE_PKT_MAX) return 0;
  udpgate_pkt p;
  if (udpgate_parse(pkt, len, &p) != 0) return 0;
  if (!udpgate_wanted(&p)) return 0;
  uint64_t t = now_ms();
  int al = p.v6 ? 16 : 4;
  mutex_lock(&g_mx);
  int fresh = -1, oldest = -1;
  for (int i = 0; i < UDPGATE_FLOWS; i++) {
    flow *f = &g_flows[i];
    if (!f->used) { if (fresh < 0) fresh = i; continue; }
    if (f->state == 2 && t - f->failed > UDPGATE_REST_MS) { f->used = 0; if (fresh < 0) fresh = i; continue; }
    if (f->v6 == p.v6 && f->aport == p.sport && memcmp(f->app, p.src, (size_t)al) == 0) {
      if (f->state == 2) { mutex_unlock(&g_mx); return pass(); }
      memcpy(f->meta, meta, (size_t)g_meta_len);
      f->last = t;
      if (f->state == 1) {
        static uint8_t b[UDPGATE_PKT_MAX];   /* used with g_mx held */
        if (f->udp != SOCK_INVALID) to_engine(f->udp, pkt, len, b);
        mutex_unlock(&g_mx);
        return 1;
      }
      /* Still asking: held, as many as fit; past that dropped, as UDP would. */
      if (f->npend < UDPGATE_PEND) {
        uint8_t *c = (uint8_t *)malloc((size_t)len);
        if (c) { memcpy(c, pkt, (size_t)len); f->pend[f->npend].pkt = c; f->pend[f->npend].len = len; f->npend++; }
      }
      mutex_unlock(&g_mx);
      return 1;
    }
    if (f->state == 1 && (oldest < 0 || f->last < g_flows[oldest].last)) oldest = i;
  }
  if (fresh < 0) {
    /* Full: the one quiet longest makes room (its thread sees it is no
     * longer its own and ends). */
    if (oldest < 0) { mutex_unlock(&g_mx); return pass(); }
    g_flows[oldest].used = 0;
    fresh = oldest;
  }
  flow_ref *ref = (flow_ref *)malloc(sizeof(flow_ref));
  if (!ref) { mutex_unlock(&g_mx); return pass(); }
  flow *f = &g_flows[fresh];
  memset(f, 0, sizeof(*f));
  f->used = 1;
  f->gen = ++g_gen;
  f->v6 = p.v6;
  memcpy(f->app, p.src, (size_t)al);
  f->aport = p.sport;
  f->state = 0;
  f->udp = SOCK_INVALID;
  f->last = t;
  memcpy(f->meta, meta, (size_t)g_meta_len);
  uint8_t *c = (uint8_t *)malloc((size_t)len);
  if (c) { memcpy(c, pkt, (size_t)len); f->pend[0].pkt = c; f->pend[0].len = len; f->npend = 1; }
  ref->idx = fresh;
  ref->gen = f->gen;
  mutex_unlock(&g_mx);
  uint32_t gen = ref->gen;
  if (thread_spawn(flow_thread, ref, 128 * 1024) != 0) {
    free(ref);
    mutex_lock(&g_mx);
    if (f->used && f->gen == gen) { f->state = 2; f->failed = t; }
    mutex_unlock(&g_mx);
    end_flow(fresh, gen, SOCK_INVALID);
    return 1;   /* end_flow sent the held one on */
  }
  return 1;
}
