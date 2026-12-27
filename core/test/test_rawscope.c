/*
 * test_rawscope — what the Advanced-mode engine may touch (core/src/rawscope.c).
 * Pure, no sockets: runs everywhere and under ASan.
 *
 * Covers: every edge of the local / private / special IPv4 ranges and the
 * public addresses right beside them (the documentation ranges included, which
 * are not local), the IPv6 ranges and IPv4-mapped addresses, the
 * recently-desynced table (a reset from a server never desynced passes, expiry,
 * refresh, a full table reusing its oldest entry, IPv4 and IPv6 kept apart),
 * "desynced within", the no-decoy table and its expiry, the TLS record
 * classifier, the signs that a decoy hurt a handshake (and the ones that must
 * not count: a close_notify late in a healthy flow, another flow, too late),
 * the escalate table (only a resent first segment puts a server in; new
 * connections, other servers and no-decoy servers keep the usual way; each
 * further resend goes the other way; expiry, renewal, a full flow table),
 * and the raw_stats line.
 */
#include "../src/rawscope.h"
#include <stdio.h>
#include <string.h>
#include <stdint.h>

static int fails = 0, checks = 0;
#define CHECK(c) do{ checks++; if(!(c)){printf("FAIL %s:%d %s\n",__FILE__,__LINE__,#c);fails++;} }while(0)

static int l4(int a, int b, int c, int d) {
  uint8_t x[4] = { (uint8_t)a, (uint8_t)b, (uint8_t)c, (uint8_t)d };
  return rawscope_local4(x);
}

/* Parse a small IPv6 text form ("fe80::1", "::ffff:10.0.0.1") into 16 bytes. */
static void p6(const char *s, uint8_t out[16]) {
  uint16_t head[8], tail[8]; int nh = 0, nt = 0, gap = 0;
  uint8_t v4[4]; int has4 = 0;
  memset(out, 0, 16);
  const char *p = s;
  if (p[0] == ':' && p[1] == ':') { gap = 1; p += 2; }
  while (*p) {
    const char *q = p; int dots = 0;
    while (*q && *q != ':') { if (*q == '.') dots++; q++; }
    if (dots == 3) {
      unsigned a, b, c, d; sscanf(p, "%u.%u.%u.%u", &a, &b, &c, &d);
      v4[0]=(uint8_t)a; v4[1]=(uint8_t)b; v4[2]=(uint8_t)c; v4[3]=(uint8_t)d; has4 = 1;
      break;
    }
    unsigned v = 0; sscanf(p, "%x", &v);
    if (gap) tail[nt++] = (uint16_t)v; else head[nh++] = (uint16_t)v;
    p = q;
    if (*p == ':') { p++; if (*p == ':') { gap = 1; p++; } }
  }
  int words = 8 - (has4 ? 2 : 0);
  for (int i = 0; i < nh; i++) { out[2*i] = (uint8_t)(head[i] >> 8); out[2*i+1] = (uint8_t)head[i]; }
  for (int i = 0; i < nt; i++) {
    int w = words - nt + i;
    out[2*w] = (uint8_t)(tail[i] >> 8); out[2*w+1] = (uint8_t)tail[i];
  }
  if (has4) memcpy(out + 12, v4, 4);
}
static int l6(const char *s) { uint8_t a[16]; p6(s, a); return rawscope_local6(a); }

static void test_scope4(void) {
  /* 0/8 */
  CHECK(l4(0,0,0,0) == 1);       CHECK(l4(0,255,255,255) == 1);  CHECK(l4(1,0,0,0) == 0);
  /* 10/8 */
  CHECK(l4(9,255,255,255) == 0); CHECK(l4(10,0,0,0) == 1);
  CHECK(l4(10,255,255,255) == 1); CHECK(l4(11,0,0,0) == 0);
  /* 100.64/10 */
  CHECK(l4(100,63,255,255) == 0); CHECK(l4(100,64,0,0) == 1);
  CHECK(l4(100,127,255,255) == 1); CHECK(l4(100,128,0,0) == 0);
  /* 127/8 */
  CHECK(l4(126,255,255,255) == 0); CHECK(l4(127,0,0,1) == 1);
  CHECK(l4(127,255,255,255) == 1); CHECK(l4(128,0,0,0) == 0);
  /* 169.254/16 */
  CHECK(l4(169,253,255,255) == 0); CHECK(l4(169,254,0,0) == 1);
  CHECK(l4(169,254,169,254) == 1); CHECK(l4(169,254,255,255) == 1); CHECK(l4(169,255,0,0) == 0);
  /* 172.16/12 */
  CHECK(l4(172,15,255,255) == 0); CHECK(l4(172,16,0,0) == 1);
  CHECK(l4(172,31,255,255) == 1); CHECK(l4(172,32,0,0) == 0);
  /* 192.168/16 */
  CHECK(l4(192,167,255,255) == 0); CHECK(l4(192,168,0,0) == 1);
  CHECK(l4(192,168,1,1) == 1);     CHECK(l4(192,168,255,255) == 1); CHECK(l4(192,169,0,0) == 0);
  /* 224/4 multicast and 240/4 reserved, up to the broadcast address */
  CHECK(l4(223,255,255,255) == 0); CHECK(l4(224,0,0,0) == 1); CHECK(l4(224,0,0,251) == 1);
  CHECK(l4(239,255,255,255) == 1); CHECK(l4(240,0,0,0) == 1); CHECK(l4(255,255,255,255) == 1);
  /* The documentation (TEST-NET) ranges are not local. */
  CHECK(l4(192,0,2,1) == 0); CHECK(l4(198,51,100,2) == 0); CHECK(l4(203,0,113,9) == 0);
  /* Ordinary public addresses. */
  CHECK(l4(1,1,1,1) == 0); CHECK(l4(8,8,8,8) == 0); CHECK(l4(162,159,128,233) == 0);
  CHECK(l4(192,0,0,1) == 0); CHECK(l4(198,18,0,1) == 0); CHECK(l4(172,217,0,1) == 0);
  CHECK(rawscope_local4(NULL) == 1);   /* no address: leave it alone */
}

static void test_scope6(void) {
  CHECK(l6("::") == 1);  CHECK(l6("::1") == 1);  CHECK(l6("::2") == 0);
  /* fc00::/7 */
  CHECK(l6("fbff:ffff:ffff:ffff:ffff:ffff:ffff:ffff") == 0);
  CHECK(l6("fc00::") == 1); CHECK(l6("fd12:3456::1") == 1);
  CHECK(l6("fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff") == 1); CHECK(l6("fe00::") == 0);
  /* fe80::/10 */
  CHECK(l6("fe7f:ffff:ffff:ffff:ffff:ffff:ffff:ffff") == 0);
  CHECK(l6("fe80::") == 1); CHECK(l6("fe80::1") == 1);
  CHECK(l6("febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff") == 1); CHECK(l6("fec0::") == 0);
  /* ff00::/8 */
  CHECK(l6("feff:ffff:ffff:ffff:ffff:ffff:ffff:ffff") == 0);
  CHECK(l6("ff00::") == 1); CHECK(l6("ff02::1") == 1);
  CHECK(l6("ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff") == 1);
  /* IPv4-mapped: by the IPv4 rule. */
  CHECK(l6("::ffff:10.0.0.1") == 1);   CHECK(l6("::ffff:192.168.1.1") == 1);
  CHECK(l6("::ffff:127.0.0.1") == 1);  CHECK(l6("::ffff:1.1.1.1") == 0);
  CHECK(l6("::ffff:198.51.100.2") == 0);
  /* Public and documentation addresses are not local. */
  CHECK(l6("2001:db8::1") == 0); CHECK(l6("2606:4700:4700::1111") == 0);
  CHECK(l6("2a00:1450:4001::1") == 0);
  CHECK(rawscope_local6(NULL) == 1);
}

static void test_touched(void) {
  uint8_t a[4] = { 198, 51, 100, 2 }, b[4] = { 203, 0, 113, 7 };
  uint8_t m6[16]; p6("::ffff:198.51.100.2", m6);
  uint8_t v6[16]; p6("2001:db8::7", v6);

  rawscope_touch_reset();
  /* Never desynced: a reset from it passes. */
  CHECK(rawscope_touched(a, 4, 1000) == 0);
  rawscope_touch(a, 4, 1000);
  CHECK(rawscope_touched(a, 4, 1000) == 1);
  CHECK(rawscope_touched(b, 4, 1000) == 0);
  /* Still there just before it expires, gone right after. */
  CHECK(rawscope_touched(a, 4, 1000 + RAWSCOPE_TOUCH_TTL_MS) == 1);
  CHECK(rawscope_touched(a, 4, 1000 + RAWSCOPE_TOUCH_TTL_MS + 1) == 0);
  CHECK(rawscope_touched(a, 4, 1000) == 0);          /* expired entries are removed */

  /* Touching again refreshes the time. */
  rawscope_touch(a, 4, 5000);
  rawscope_touch(a, 4, 5000 + 100000);
  CHECK(rawscope_touched(a, 4, 5000 + RAWSCOPE_TOUCH_TTL_MS + 50000) == 1);

  /* An IPv4 address and its IPv4-mapped IPv6 form are the same server; a
   * different IPv6 address is not. Bad lengths never match. */
  CHECK(rawscope_touched(m6, 16, 5000 + 100000) == 1);
  CHECK(rawscope_touched(v6, 16, 5000 + 100000) == 0);
  rawscope_touch(v6, 16, 6000);
  CHECK(rawscope_touched(v6, 16, 6000) == 1);
  CHECK(rawscope_touched(a, 5, 6000) == 0);
  CHECK(rawscope_touched(NULL, 4, 6000) == 0);
  rawscope_touch(NULL, 4, 6000);                     /* ignored, no crash */

  /* Capacity: fill the table, then one more reuses the oldest entry only. */
  rawscope_touch_reset();
  for (int i = 0; i < RAWSCOPE_TOUCH_CAP; i++) {
    uint8_t x[4] = { 198, 51, (uint8_t)(i >> 8), (uint8_t)i };
    rawscope_touch(x, 4, 10000 + (uint64_t)i);
  }
  int all = 1;
  for (int i = 0; i < RAWSCOPE_TOUCH_CAP; i++) {
    uint8_t x[4] = { 198, 51, (uint8_t)(i >> 8), (uint8_t)i };
    if (!rawscope_touched(x, 4, 20000)) all = 0;
  }
  CHECK(all == 1);
  rawscope_touch(b, 4, 30000);
  uint8_t first[4] = { 198, 51, 0, 0 }, second[4] = { 198, 51, 0, 1 };
  uint8_t last[4] = { 198, 51, (uint8_t)((RAWSCOPE_TOUCH_CAP - 1) >> 8), (uint8_t)(RAWSCOPE_TOUCH_CAP - 1) };
  CHECK(rawscope_touched(b, 4, 30000) == 1);
  CHECK(rawscope_touched(first, 4, 30000) == 0);     /* the oldest went */
  CHECK(rawscope_touched(second, 4, 30000) == 1);
  CHECK(rawscope_touched(last, 4, 30000) == 1);

  /* Reset forgets everything. */
  rawscope_touch_reset();
  CHECK(rawscope_touched(b, 4, 30000) == 0);
}

static void test_touched_within(void) {
  uint8_t a[4] = { 198, 51, 100, 2 }, b[4] = { 203, 0, 113, 7 };
  uint8_t v6[16]; p6("2001:db8::7", v6);
  rawscope_touch_reset();
  CHECK(rawscope_touched_within(a, 4, 1000, 5000) == 0);       /* never desynced */
  rawscope_touch(a, 4, 1000);
  CHECK(rawscope_touched_within(a, 4, 1000, 5000) == 1);
  CHECK(rawscope_touched_within(a, 4, 6000, 5000) == 1);       /* the edge counts */
  CHECK(rawscope_touched_within(a, 4, 6001, 5000) == 0);
  CHECK(rawscope_touched(a, 4, 6001) == 1);                    /* still in the table */
  CHECK(rawscope_touched_within(a, 4, 6001, 0) == 0);
  CHECK(rawscope_touched_within(a, 4, 1000, 0) == 1);
  CHECK(rawscope_touched_within(b, 4, 1000, 5000) == 0);
  rawscope_touch(a, 4, 9000);                                  /* refreshed */
  CHECK(rawscope_touched_within(a, 4, 9500, 5000) == 1);
  /* Past the table's own lifetime it is gone, whatever window is asked. */
  CHECK(rawscope_touched_within(a, 4, 9000 + RAWSCOPE_TOUCH_TTL_MS + 1, (uint64_t)-1) == 0);
  rawscope_touch(v6, 16, 100);
  CHECK(rawscope_touched_within(v6, 16, 200, 5000) == 1);
  CHECK(rawscope_touched_within(v6, 4, 200, 5000) == 0);
  CHECK(rawscope_touched_within(NULL, 4, 200, 5000) == 0);
  CHECK(rawscope_touched_within(v6, 7, 200, 5000) == 0);
  rawscope_touch_reset();
}

static void test_nodecoy_table(void) {
  uint8_t a[4] = { 198, 51, 100, 2 }, b[4] = { 203, 0, 113, 7 };
  uint8_t m6[16]; p6("::ffff:198.51.100.2", m6);
  uint8_t v6[16]; p6("2001:db8::7", v6);
  rawscope_nodecoy_reset();
  CHECK(rawscope_nodecoy(a, 4, 1000) == 0);
  rawscope_nodecoy_add(a, 4, 1000);
  CHECK(rawscope_nodecoy(a, 4, 1000) == 1);
  CHECK(rawscope_nodecoy(m6, 16, 1000) == 1);                 /* same server */
  CHECK(rawscope_nodecoy(b, 4, 1000) == 0);
  CHECK(rawscope_nodecoy(v6, 16, 1000) == 0);
  /* Ten minutes, then the decoy is tried again. */
  CHECK(RAWSCOPE_NODECOY_TTL_MS == 600000);
  CHECK(rawscope_nodecoy(a, 4, 1000 + RAWSCOPE_NODECOY_TTL_MS) == 1);
  CHECK(rawscope_nodecoy(a, 4, 1000 + RAWSCOPE_NODECOY_TTL_MS + 1) == 0);
  CHECK(rawscope_nodecoy(a, 4, 1000) == 0);                   /* expired entries are removed */
  rawscope_nodecoy_add(v6, 16, 50);
  CHECK(rawscope_nodecoy(v6, 16, 60) == 1);
  rawscope_nodecoy_add(NULL, 4, 60);                           /* ignored */
  rawscope_nodecoy_add(a, 3, 60);                              /* ignored */
  CHECK(rawscope_nodecoy(a, 4, 60) == 0);
  CHECK(rawscope_nodecoy(a, 3, 60) == 0);

  /* A full table reuses its oldest entry only. */
  rawscope_nodecoy_reset();
  CHECK(RAWSCOPE_NODECOY_CAP == 256);
  for (int i = 0; i < RAWSCOPE_NODECOY_CAP; i++) {
    uint8_t x[4] = { 198, 18, (uint8_t)(i >> 8), (uint8_t)i };
    rawscope_nodecoy_add(x, 4, 10000 + (uint64_t)i);
  }
  int all = 1;
  for (int i = 0; i < RAWSCOPE_NODECOY_CAP; i++) {
    uint8_t x[4] = { 198, 18, (uint8_t)(i >> 8), (uint8_t)i };
    if (!rawscope_nodecoy(x, 4, 20000)) all = 0;
  }
  CHECK(all == 1);
  rawscope_nodecoy_add(b, 4, 30000);
  uint8_t first[4] = { 198, 18, 0, 0 }, second[4] = { 198, 18, 0, 1 };
  CHECK(rawscope_nodecoy(b, 4, 30000) == 1);
  CHECK(rawscope_nodecoy(first, 4, 30000) == 0);
  CHECK(rawscope_nodecoy(second, 4, 30000) == 1);
  rawscope_nodecoy_reset();
  CHECK(rawscope_nodecoy(b, 4, 30000) == 0);
}

static void test_tls_kind(void) {
  /* Plaintext alerts: 15 03 0X 00 02 <level> <desc>. */
  const uint8_t al12[] = { 0x15, 0x03, 0x03, 0x00, 0x02, 0x02, 0x28 };   /* handshake_failure */
  const uint8_t al10[] = { 0x15, 0x03, 0x01, 0x00, 0x02, 0x02, 0x46 };
  const uint8_t al13v[] = { 0x15, 0x03, 0x04, 0x00, 0x02, 0x02, 0x28 };
  const uint8_t al30[] = { 0x15, 0x03, 0x00, 0x00, 0x02, 0x02, 0x28 };
  const uint8_t alv5[] = { 0x15, 0x03, 0x05, 0x00, 0x02, 0x02, 0x28 };   /* no such version */
  const uint8_t alv2[] = { 0x15, 0x02, 0x03, 0x00, 0x02, 0x02, 0x28 };
  const uint8_t al_l3[] = { 0x15, 0x03, 0x03, 0x00, 0x03, 0x02, 0x28, 0x00 };
  const uint8_t al_l26[31] = { 0x15, 0x03, 0x03, 0x00, 26 };            /* a TLS 1.2 encrypted alert */
  CHECK(rawscope_tls_kind(al12, sizeof al12) == RAWSCOPE_TLS_ALERT);
  CHECK(rawscope_tls_kind(al10, sizeof al10) == RAWSCOPE_TLS_ALERT);
  CHECK(rawscope_tls_kind(al13v, sizeof al13v) == RAWSCOPE_TLS_ALERT);
  CHECK(rawscope_tls_kind(al30, sizeof al30) == RAWSCOPE_TLS_ALERT);
  CHECK(rawscope_tls_kind(alv5, sizeof alv5) == RAWSCOPE_TLS_OTHER);
  CHECK(rawscope_tls_kind(alv2, sizeof alv2) == RAWSCOPE_TLS_OTHER);
  CHECK(rawscope_tls_kind(al_l3, sizeof al_l3) == RAWSCOPE_TLS_OTHER);
  CHECK(rawscope_tls_kind(al_l26, sizeof al_l26) == RAWSCOPE_TLS_OTHER);
  /* Short buffers: the record must be whole. */
  for (int n = 0; n < 7; n++) CHECK(rawscope_tls_kind(al12, n) == RAWSCOPE_TLS_OTHER);
  CHECK(rawscope_tls_kind(NULL, 7) == RAWSCOPE_TLS_OTHER);
  CHECK(rawscope_tls_kind(al12, -1) == RAWSCOPE_TLS_OTHER);

  /* Application data: 19 bytes is an encrypted TLS 1.3 alert, a Finished is
   * 53 (SHA-256) or 69 (SHA-384), and 2 is nothing of the sort. */
  uint8_t ad[5 + 69] = { 0x17, 0x03, 0x03, 0x00, 19 };
  CHECK(rawscope_tls_kind(ad, 5 + 19) == RAWSCOPE_TLS_ENC_ALERT);
  CHECK(rawscope_tls_kind(ad, sizeof ad) == RAWSCOPE_TLS_ENC_ALERT);      /* more after it */
  CHECK(rawscope_tls_kind(ad, 5 + 18) == RAWSCOPE_TLS_OTHER);            /* cut short */
  ad[4] = 53; CHECK(rawscope_tls_kind(ad, sizeof ad) == RAWSCOPE_TLS_OTHER);
  ad[4] = 69; CHECK(rawscope_tls_kind(ad, sizeof ad) == RAWSCOPE_TLS_OTHER);
  ad[4] = 2;  CHECK(rawscope_tls_kind(ad, sizeof ad) == RAWSCOPE_TLS_OTHER);
  ad[4] = 18; CHECK(rawscope_tls_kind(ad, sizeof ad) == RAWSCOPE_TLS_OTHER);
  ad[4] = 20; CHECK(rawscope_tls_kind(ad, sizeof ad) == RAWSCOPE_TLS_OTHER);
  ad[3] = 0x01; ad[4] = 19; CHECK(rawscope_tls_kind(ad, sizeof ad) == RAWSCOPE_TLS_OTHER); /* 275 */
  ad[3] = 0x00; ad[2] = 0x01; CHECK(rawscope_tls_kind(ad, sizeof ad) == RAWSCOPE_TLS_OTHER); /* not 1.3's 03 03 */
  ad[2] = 0x03;

  /* A ChangeCipherSpec in front is skipped; alone it is nothing. */
  uint8_t ccs_ad[6 + 24] = { 0x14, 0x03, 0x03, 0x00, 0x01, 0x01, 0x17, 0x03, 0x03, 0x00, 19 };
  CHECK(rawscope_tls_kind(ccs_ad, sizeof ccs_ad) == RAWSCOPE_TLS_ENC_ALERT);
  CHECK(rawscope_tls_skip(ccs_ad, sizeof ccs_ad) == 6);
  CHECK(rawscope_tls_skip(ad, sizeof ad) == 0);
  CHECK(rawscope_tls_kind(ccs_ad, 6) == RAWSCOPE_TLS_OTHER);
  CHECK(rawscope_tls_skip(ccs_ad, 6) == 0);
  uint8_t ccs_al[13] = { 0x14, 0x03, 0x03, 0x00, 0x01, 0x01, 0x15, 0x03, 0x03, 0x00, 0x02, 0x02, 0x14 };
  CHECK(rawscope_tls_kind(ccs_al, sizeof ccs_al) == RAWSCOPE_TLS_ALERT);
  CHECK(rawscope_tls_kind(ccs_al, 12) == RAWSCOPE_TLS_OTHER);
  /* Two CCS records are not skipped twice. */
  uint8_t ccs2[12 + 7] = { 0x14,3,3,0,1,1, 0x14,3,3,0,1,1, 0x15,3,3,0,2,2,0x28 };
  CHECK(rawscope_tls_kind(ccs2, sizeof ccs2) == RAWSCOPE_TLS_OTHER);

  /* Not TLS at all. */
  const char *get = "GET / HTTP/1.1\r\nHost: x\r\n\r\n";
  CHECK(rawscope_tls_kind((const uint8_t *)get, (int)strlen(get)) == RAWSCOPE_TLS_OTHER);
  const uint8_t hello[] = { 0x16, 0x03, 0x01, 0x00, 0x02, 0x01, 0x00 };
  CHECK(rawscope_tls_kind(hello, sizeof hello) == RAWSCOPE_TLS_OTHER);
  uint8_t zeros[64] = { 0 };
  CHECK(rawscope_tls_kind(zeros, sizeof zeros) == RAWSCOPE_TLS_OTHER);

  /* Where the client's next record starts after a first segment. */
  const uint8_t ch[] = { 0x16, 0x03, 0x01, 0x06, 0x00, 0x01 };   /* a 1536-byte record */
  CHECK(rawscope_tls_next_seq(1000, ch, sizeof ch) == 1000u + 5u + 1536u);
  CHECK(rawscope_tls_next_seq(0xfffffff0u, ch, sizeof ch) == (uint32_t)(0xfffffff0u + 5u + 1536u));
  CHECK(rawscope_tls_next_seq(1000, ch, 4) == 1004);             /* no whole header */
  CHECK(rawscope_tls_next_seq(1000, (const uint8_t *)get, (int)strlen(get)) == 1000u + (uint32_t)strlen(get));
  CHECK(rawscope_tls_next_seq(1000, ch, 0) == 1000);
  CHECK(rawscope_tls_next_seq(1000, NULL, 10) == 1000);
}

static void test_decoy_hurt(void) {
  uint8_t srv[4] = { 198, 51, 100, 2 }, other[4] = { 203, 0, 113, 7 };
  const uint8_t al[] = { 0x15, 0x03, 0x03, 0x00, 0x02, 0x02, 0x28 };
  uint8_t enc[24] = { 0x17, 0x03, 0x03, 0x00, 19 };
  uint8_t ccs_enc[30] = { 0x14, 0x03, 0x03, 0x00, 0x01, 0x01, 0x17, 0x03, 0x03, 0x00, 19 };
  const uint32_t next = 5000 + 5 + 600;   /* after a 600-byte ClientHello record at seq 5000 */

  rawscope_touch_reset(); rawscope_nodecoy_reset(); rawscope_counters_reset();

  /* A server alert on a flow that never carried a decoy: nothing. */
  rawscope_touch(srv, 4, 1000);
  CHECK(rawscope_decoy_hurt_in(srv, 4, 443, 50000, al, sizeof al, 1100) == 0);
  CHECK(rawscope_nodecoy(srv, 4, 1100) == 0);

  /* The server answers a decoyed ClientHello with an alert: no decoy next time. */
  rawscope_decoy_sent(srv, 4, 443, 50000, next, 1000);
  CHECK(rawscope_decoy_hurt_in(srv, 4, 443, 50001, al, sizeof al, 1100) == 0);   /* another flow */
  CHECK(rawscope_decoy_hurt_in(other, 4, 443, 50000, al, sizeof al, 1100) == 0);
  CHECK(rawscope_decoy_hurt_in(srv, 4, 443, 50000, enc, sizeof enc, 1100) == 0); /* not a plaintext alert */
  CHECK(rawscope_decoy_hurt_in(srv, 4, 443, 50000, al, 6, 1100) == 0);           /* cut short */
  CHECK(rawscope_decoy_hurt_in(srv, 4, 443, 50000, al, sizeof al, 1100) == 1);
  CHECK(rawscope_nodecoy(srv, 4, 1100) == 1);
  CHECK(rawscope_nodecoy(other, 4, 1100) == 0);
  CHECK(rawscope_counter(RAWSCOPE_DECOY_HURT) == 1);
  CHECK(rawscope_decoy_hurt_in(srv, 4, 443, 50000, al, sizeof al, 1200) == 0);   /* once per flow */
  CHECK(rawscope_counter(RAWSCOPE_DECOY_HURT) == 1);

  /* Too late: more than five seconds after the decoy. */
  rawscope_nodecoy_reset();
  rawscope_touch(srv, 4, 10000);
  rawscope_decoy_sent(srv, 4, 443, 50002, next, 10000);
  CHECK(rawscope_decoy_hurt_in(srv, 4, 443, 50002, al, sizeof al, 10000 + RAWSCOPE_HURT_WINDOW_MS + 1) == 0);
  CHECK(rawscope_nodecoy(srv, 4, 15002) == 0);
  /* The flow is still young, but the server was last desynced too long ago
   * (a flow table entry alone is not enough). */
  rawscope_touch_reset();
  rawscope_decoy_sent(srv, 4, 443, 50003, next, 20000);
  CHECK(rawscope_decoy_hurt_in(srv, 4, 443, 50003, al, sizeof al, 20100) == 0);
  rawscope_touch(srv, 4, 20000);
  CHECK(rawscope_decoy_hurt_in(srv, 4, 443, 50003, al, sizeof al, 20100) == 1);

  /* The client's plaintext alert, anywhere in the young flow. */
  rawscope_nodecoy_reset(); rawscope_counters_reset();
  rawscope_touch(srv, 4, 30000);
  rawscope_decoy_sent(srv, 4, 443, 50010, next, 30000);
  CHECK(rawscope_decoy_hurt_out(srv, 4, 443, 50010, next + 400, al, sizeof al, 30050) == 1);
  CHECK(rawscope_nodecoy(srv, 4, 30050) == 1);

  /* The client's encrypted alert straight after the ClientHello: it counts;
   * at next_seq + 6 (a ChangeCipherSpec sent on its own before it) too; the
   * ChangeCipherSpec and the alert in one segment too. */
  rawscope_nodecoy_reset();
  rawscope_decoy_sent(srv, 4, 443, 50011, next, 30000);
  CHECK(rawscope_decoy_hurt_out(srv, 4, 443, 50011, next, enc, sizeof enc, 30100) == 1);
  rawscope_nodecoy_reset();
  rawscope_decoy_sent(srv, 4, 443, 50012, next, 30000);
  CHECK(rawscope_decoy_hurt_out(srv, 4, 443, 50012, next + 6, enc, sizeof enc, 30100) == 1);
  rawscope_nodecoy_reset();
  rawscope_decoy_sent(srv, 4, 443, 50013, next, 30000);
  CHECK(rawscope_decoy_hurt_out(srv, 4, 443, 50013, next, ccs_enc, sizeof ccs_enc, 30100) == 1);

  /* A close_notify at the end of a short, healthy connection is the same 19
   * bytes, but after the Finished and the request: it does not count. */
  rawscope_nodecoy_reset(); rawscope_counters_reset();
  rawscope_decoy_sent(srv, 4, 443, 50014, next, 30000);
  CHECK(rawscope_decoy_hurt_out(srv, 4, 443, 50014, next + 6 + 58 + 120, enc, sizeof enc, 30200) == 0);
  CHECK(rawscope_decoy_hurt_out(srv, 4, 443, 50014, next + 3, enc, sizeof enc, 30200) == 0);
  CHECK(rawscope_decoy_hurt_out(srv, 4, 443, 50014, next - 1, enc, sizeof enc, 30200) == 0);
  CHECK(rawscope_decoy_hurt_out(srv, 4, 443, 50014, next + 6, ccs_enc, sizeof ccs_enc, 30200) == 0);
  CHECK(rawscope_nodecoy(srv, 4, 30200) == 0);
  CHECK(rawscope_counter(RAWSCOPE_DECOY_HURT) == 0);
  /* Ordinary data and a Finished on the flow: nothing. */
  uint8_t fin[58] = { 0x17, 0x03, 0x03, 0x00, 53 };
  CHECK(rawscope_decoy_hurt_out(srv, 4, 443, 50014, next, fin, sizeof fin, 30200) == 0);
  CHECK(rawscope_decoy_hurt_out(srv, 4, 443, 50014, next, NULL, 0, 30200) == 0);
  /* Sequence numbers that wrap around 2^32. */
  rawscope_decoy_sent(srv, 4, 443, 50015, 0xfffffffeu, 30000);
  CHECK(rawscope_decoy_hurt_out(srv, 4, 443, 50015, 0xfffffff0u, enc, sizeof enc, 30300) == 0);
  CHECK(rawscope_decoy_hurt_out(srv, 4, 443, 50015, 0xfffffffeu + 6u + 6u, enc, sizeof enc, 30300) == 0);
  CHECK(rawscope_decoy_hurt_out(srv, 4, 443, 50015, 0xfffffffeu + 6u, enc, sizeof enc, 30300) == 1); /* seq 4 */

  /* IPv6 flows are kept apart from IPv4 ones. */
  uint8_t v6[16]; p6("2001:db8::7", v6);
  rawscope_nodecoy_reset();
  rawscope_touch(v6, 16, 40000);
  rawscope_decoy_sent(v6, 16, 443, 50020, next, 40000);
  CHECK(rawscope_decoy_hurt_in(srv, 4, 443, 50020, al, sizeof al, 40010) == 0);
  CHECK(rawscope_decoy_hurt_in(v6, 16, 443, 50020, al, sizeof al, 40010) == 1);
  CHECK(rawscope_nodecoy(v6, 16, 40010) == 1);
  CHECK(rawscope_nodecoy(srv, 4, 40010) == 0);
  rawscope_decoy_sent(NULL, 4, 443, 1, next, 40000);              /* ignored, no crash */
  rawscope_decoy_sent(srv, 2, 443, 1, next, 40000);

  /* The flow table is bounded: more flows than it holds push out the oldest,
   * and a newer one still counts. */
  rawscope_nodecoy_reset();
  rawscope_touch(srv, 4, 50000);
  for (int i = 0; i < RAWSCOPE_FLOW_CAP + 10; i++)
    rawscope_decoy_sent(srv, 4, 443, (uint16_t)(1000 + i), next, 50000 + (uint64_t)i / 100);
  CHECK(rawscope_decoy_hurt_in(srv, 4, 443, 1000, al, sizeof al, 50010) == 0);   /* pushed out */
  CHECK(rawscope_decoy_hurt_in(srv, 4, 443, (uint16_t)(1000 + RAWSCOPE_FLOW_CAP + 9), al, sizeof al, 50010) == 1);
  /* The same flow sent again replaces its entry instead of taking another. */
  rawscope_nodecoy_reset();
  rawscope_decoy_sent(srv, 4, 443, 60000, 100, 50000);
  rawscope_decoy_sent(srv, 4, 443, 60000, 900, 50001);
  CHECK(rawscope_decoy_hurt_out(srv, 4, 443, 60000, 100, enc, sizeof enc, 50002) == 0);
  CHECK(rawscope_decoy_hurt_out(srv, 4, 443, 60000, 900, enc, sizeof enc, 50002) == 1);

  rawscope_touch_reset(); rawscope_nodecoy_reset(); rawscope_counters_reset();
}

/* The escalate table: a server the usual way did not open (its decoyed first
 * segment went out again, the same flow and sequence number) gets the
 * stronger way; nothing else does, and the no-decoy table wins. */
static void test_escalate(void) {
  uint8_t srv[4] = { 198, 51, 100, 20 }, other[4] = { 198, 51, 100, 21 };
  uint8_t srv6[16]; p6("2001:db8::20", srv6);
  rawscope_escalate_reset(); rawscope_counters_reset();
  const uint64_t T = 1000000;

  /* The usual path is untouched: first segments of new connections, and a
   * later segment of the same connection, are never sent the stronger way,
   * however many go out, and nothing is counted. */
  for (int i = 0; i < 300; i++)
    CHECK(rawscope_escalate_first(srv, 4, 443, (uint16_t)(40000 + i), 1000u + (uint32_t)i, 1, T + (uint64_t)i) == 0);
  CHECK(rawscope_escalate_first(srv, 4, 443, 40299, 5000, 1, T + 400) == 0);   /* another sequence: not a resend */
  CHECK(rawscope_escalated(srv, 4, T + 400) == 0);
  CHECK(rawscope_counter(RAWSCOPE_ESCALATED) == 0);

  /* The same first segment again: the stronger way, and the server is in. */
  CHECK(rawscope_escalate_first(other, 4, 443, 51000, 7777, 1, T + 1000) == 0);
  CHECK(rawscope_escalate_first(other, 4, 443, 51000, 7777, 1, T + 2000) == 1);
  CHECK(rawscope_escalated(other, 4, T + 2000) == 1 && rawscope_counter(RAWSCOPE_ESCALATED) == 1);
  /* Its next connections go the stronger way from the first segment on ... */
  CHECK(rawscope_escalate_first(other, 4, 443, 51001, 9000, 1, T + 3000) == 1);
  /* ... another server's do not ... */
  CHECK(rawscope_escalate_first(srv, 4, 443, 51002, 9100, 1, T + 3000) == 0);
  /* ... nor does a server the decoy upsets (no decoy): nothing is noted. */
  CHECK(rawscope_escalate_first(other, 4, 443, 51003, 9200, 0, T + 3000) == 0);
  CHECK(rawscope_escalate_first(other, 4, 443, 51003, 9200, 0, T + 3500) == 0);
  CHECK(rawscope_counter(RAWSCOPE_ESCALATED) == 1);

  /* Each further resend goes the other way from the last: usual, stronger,
   * usual... A resend after the stronger way takes the server out; one
   * after the usual way puts it back (counted once per flow). */
  CHECK(rawscope_escalate_first(other, 4, 443, 51000, 7777, 1, T + 4000) == 0);
  CHECK(rawscope_escalated(other, 4, T + 4000) == 0);
  CHECK(rawscope_escalate_first(other, 4, 443, 51004, 9300, 1, T + 4100) == 0);   /* a new one: usual */
  CHECK(rawscope_escalate_first(other, 4, 443, 51000, 7777, 1, T + 5000) == 1);
  CHECK(rawscope_escalated(other, 4, T + 5000) == 1 && rawscope_counter(RAWSCOPE_ESCALATED) == 1);
  /* A connection that started the stronger way and is resent goes the usual
   * way, and the server is out until the usual way fails again. */
  CHECK(rawscope_escalate_first(other, 4, 443, 51005, 9400, 1, T + 6000) == 1);
  CHECK(rawscope_escalate_first(other, 4, 443, 51005, 9400, 1, T + 6500) == 0);
  CHECK(rawscope_escalated(other, 4, T + 6500) == 0);
  CHECK(rawscope_escalate_first(other, 4, 443, 51005, 9400, 1, T + 7500) == 1);
  CHECK(rawscope_escalated(other, 4, T + 7500) == 1 && rawscope_counter(RAWSCOPE_ESCALATED) == 2);

  /* Whether a flow's first segment ever went the stronger way: yes for the
   * ones above that did (even when the last resend went the usual way), no
   * for one that only ever went the usual way, for another sequence number,
   * or once the resend window is over. */
  CHECK(rawscope_escalate_first(other, 4, 443, 51005, 9400, 1, T + 7600) == 0);
  CHECK(rawscope_first_went_strong(other, 4, 443, 51005, 9400, T + 7600) == 1);
  CHECK(rawscope_first_went_strong(other, 4, 443, 51001, 9000, T + 7600) == 1);
  CHECK(rawscope_first_went_strong(other, 4, 443, 51004, 9300, T + 7600) == 0);
  CHECK(rawscope_first_went_strong(other, 4, 443, 51005, 9401, T + 7600) == 0);
  CHECK(rawscope_first_went_strong(srv, 4, 443, 51005, 9400, T + 7600) == 0);
  CHECK(rawscope_first_went_strong(other, 4, 443, 51005, 9400, T + 7600 + RAWSCOPE_RETX_WINDOW_MS + 1) == 0);
  CHECK(rawscope_first_went_strong(NULL, 4, 443, 51005, 9400, T + 7600) == 0);

  /* The same numbers after the resend window: another connection, not a resend. */
  CHECK(rawscope_escalate_first(srv, 4, 443, 52000, 100, 1, T) == 0);
  CHECK(rawscope_escalate_first(srv, 4, 443, 52000, 100, 1, T + RAWSCOPE_RETX_WINDOW_MS + 1) == 0);
  CHECK(rawscope_escalated(srv, 4, T + RAWSCOPE_RETX_WINDOW_MS + 1) == 0);
  /* A different port to the same server is another flow. */
  CHECK(rawscope_escalate_first(srv, 4, 443, 52001, 100, 1, T + 100) == 0);
  CHECK(rawscope_escalate_first(srv, 4, 80, 52001, 100, 1, T + 200) == 0);

  /* The table forgets after its time, unless renewed by use. */
  rawscope_escalate_reset();
  rawscope_escalate_add(srv, 4, T);
  CHECK(rawscope_escalated(srv, 4, T + RAWSCOPE_ESCALATE_TTL_MS) == 1);
  CHECK(rawscope_escalated(srv, 4, T + RAWSCOPE_ESCALATE_TTL_MS + 1) == 0);
  rawscope_escalate_add(srv, 4, T);
  CHECK(rawscope_escalate_first(srv, 4, 443, 53000, 1, 1, T + RAWSCOPE_ESCALATE_TTL_MS - 5) == 1);  /* renews */
  CHECK(rawscope_escalated(srv, 4, T + 2 * RAWSCOPE_ESCALATE_TTL_MS - 10) == 1);
  rawscope_escalate_drop(srv, 4);
  CHECK(rawscope_escalated(srv, 4, T + 2 * RAWSCOPE_ESCALATE_TTL_MS - 10) == 0);

  /* IPv6 and IPv4 kept apart; bad lengths never noted. */
  rawscope_escalate_add(srv6, 16, T);
  CHECK(rawscope_escalated(srv6, 16, T) == 1 && rawscope_escalated(srv, 4, T) == 0);
  CHECK(rawscope_escalate_first(srv, 5, 443, 1, 1, 1, T) == 0 && rawscope_escalate_first(srv, 5, 443, 1, 1, 1, T + 1) == 0);
  CHECK(rawscope_escalate_first(NULL, 4, 443, 1, 1, 1, T) == 0);

  /* A full flow table reuses its oldest entry: the newest flows still count. */
  rawscope_escalate_reset(); rawscope_counters_reset();
  for (int i = 0; i < RAWSCOPE_FIRST_CAP + 10; i++)
    rawscope_escalate_first(srv, 4, 443, (uint16_t)(10000 + i), 1, 1, T + (uint64_t)i);
  CHECK(rawscope_escalate_first(srv, 4, 443, (uint16_t)(10000 + RAWSCOPE_FIRST_CAP + 9), 1, 1, T + 1000) == 1);
  rawscope_escalate_reset(); rawscope_counters_reset();
}

static void test_stats(void) {
  char line[1024];
  rawscope_counters_reset();
  CHECK(rawscope_stats_json(line, sizeof line) > 0);
  CHECK(strcmp(line, "{\"type\":\"raw_stats\",\"desynced\":0,\"skipped\":0,\"rst_dropped\":0,\"rst_passed\":0,\"nodecoy\":0,\"decoy_hurt\":0,"
                     "\"udp_seen\":0,\"udp_decoys\":0,\"quic_dropped\":0,\"dns_answered\":0,\"dns_passed\":0,\"grown\":0,\"decoy_named\":0,"
                     "\"escalated\":0,\"strong\":0,\"strong_ts\":0,\"cut_asked\":0,\"grow_split\":0,\"grow_own\":0,\"tcp_seen\":0,\"grow_seen\":0,\"http_milder\":0,\"grow_again\":0,\"big\":0,\"rec_needed\":0,\"rec_refused\":0}") == 0);
  rawscope_count(RAWSCOPE_DESYNCED); rawscope_count(RAWSCOPE_DESYNCED);
  rawscope_count(RAWSCOPE_SKIPPED);
  for (int i = 0; i < 3; i++) rawscope_count(RAWSCOPE_RST_DROPPED);
  for (int i = 0; i < 4; i++) rawscope_count(RAWSCOPE_RST_PASSED);
  for (int i = 0; i < 5; i++) rawscope_count(RAWSCOPE_NODECOY);
  for (int i = 0; i < 6; i++) rawscope_count(RAWSCOPE_DECOY_HURT);
  for (int i = 0; i < 7; i++) rawscope_count(RAWSCOPE_UDP_SEEN);
  for (int i = 0; i < 8; i++) rawscope_count(RAWSCOPE_UDP_DECOYS);
  for (int i = 0; i < 9; i++) rawscope_count(RAWSCOPE_QUIC_DROPPED);
  for (int i = 0; i < 10; i++) rawscope_count(RAWSCOPE_DNS_ANSWERED);
  for (int i = 0; i < 11; i++) rawscope_count(RAWSCOPE_DNS_PASSED);
  for (int i = 0; i < 12; i++) rawscope_count(RAWSCOPE_GROWN);
  for (int i = 0; i < 13; i++) rawscope_count(RAWSCOPE_DECOY_NAMED);
  for (int i = 0; i < 14; i++) rawscope_count(RAWSCOPE_ESCALATED);
  for (int i = 0; i < 15; i++) rawscope_count(RAWSCOPE_STRONG);
  for (int i = 0; i < 16; i++) rawscope_count(RAWSCOPE_STRONG_TS);
  for (int i = 0; i < 17; i++) rawscope_count(RAWSCOPE_CUT_ASKED);
  for (int i = 0; i < 18; i++) rawscope_count(RAWSCOPE_GROW_SPLIT);
  for (int i = 0; i < 19; i++) rawscope_count(RAWSCOPE_GROW_OWN);
  for (int i = 0; i < 20; i++) rawscope_count(RAWSCOPE_TCP_SEEN);
  for (int i = 0; i < 21; i++) rawscope_count(RAWSCOPE_GROW_SEEN);
  for (int i = 0; i < 22; i++) rawscope_count(RAWSCOPE_HTTP_MILDER);
  for (int i = 0; i < 23; i++) rawscope_count(RAWSCOPE_GROW_AGAIN);
  for (int i = 0; i < 24; i++) rawscope_count(RAWSCOPE_BIG);
  for (int i = 0; i < 25; i++) rawscope_count(RAWSCOPE_REC_NEEDED);
  for (int i = 0; i < 26; i++) rawscope_count(RAWSCOPE_REC_REFUSED);
  rawscope_count(-1); rawscope_count(RAWSCOPE_NCOUNTERS);   /* ignored */
  CHECK(rawscope_counter(RAWSCOPE_DESYNCED) == 2);
  CHECK(rawscope_counter(RAWSCOPE_NCOUNTERS) == 0);
  CHECK(rawscope_stats_json(line, sizeof line) > 0);
  CHECK(strcmp(line, "{\"type\":\"raw_stats\",\"desynced\":2,\"skipped\":1,\"rst_dropped\":3,\"rst_passed\":4,\"nodecoy\":5,\"decoy_hurt\":6,"
                     "\"udp_seen\":7,\"udp_decoys\":8,\"quic_dropped\":9,\"dns_answered\":10,\"dns_passed\":11,\"grown\":12,\"decoy_named\":13,"
                     "\"escalated\":14,\"strong\":15,\"strong_ts\":16,\"cut_asked\":17,\"grow_split\":18,\"grow_own\":19,\"tcp_seen\":20,\"grow_seen\":21,\"http_milder\":22,\"grow_again\":23,\"big\":24,\"rec_needed\":25,\"rec_refused\":26}") == 0);
  /* The largest counters still fit the line rawscope_stats_print writes. */
  char big[1024];
  for (int c = 0; c < RAWSCOPE_NCOUNTERS; c++) for (int i = 0; i < 3; i++) rawscope_count(c);
  CHECK(rawscope_stats_json(big, sizeof big) > 0 && strlen(big) + RAWSCOPE_NCOUNTERS * 19 < sizeof big);
  CHECK(rawscope_stats_json(line, 10) == 0 && line[0] == 0);  /* too small: nothing */
  rawscope_counters_reset();
  CHECK(rawscope_counter(RAWSCOPE_SKIPPED) == 0);
}

/* A warning alert is not harm; a ClientHello in two records moves the spot
 * where the client's encrypted alert is looked for. */
static void test_decoy_hurt_more(void) {
  uint8_t srv[4] = { 198, 51, 100, 9 };
  const uint8_t warn[] = { 0x15, 0x03, 0x03, 0x00, 0x02, 0x01, 0x70 };   /* warning unrecognized_name */
  uint8_t rec2[5 + 100] = { 0x16, 0x03, 0x01, 0x00, 100 };              /* the rest of the ClientHello */
  uint8_t enc[24] = { 0x17, 0x03, 0x03, 0x00, 19 };
  const uint32_t next = 7000 + 5 + 400;
  rawscope_touch_reset(); rawscope_nodecoy_reset(); rawscope_counters_reset();
  rawscope_touch(srv, 4, 1000);
  CHECK(rawscope_tls_kind(warn, sizeof warn) == RAWSCOPE_TLS_OTHER);
  rawscope_decoy_sent(srv, 4, 443, 51000, next, 1000);
  CHECK(rawscope_decoy_hurt_in(srv, 4, 443, 51000, warn, sizeof warn, 1100) == 0);
  CHECK(rawscope_nodecoy(srv, 4, 1100) == 0);
  rawscope_decoy_sent(srv, 4, 443, 51001, next, 1000);
  CHECK(rawscope_decoy_hurt_out(srv, 4, 443, 51001, next, rec2, sizeof rec2, 1050) == 0);  /* followed */
  CHECK(rawscope_decoy_hurt_out(srv, 4, 443, 51001, next, enc, sizeof enc, 1060) == 0);    /* old spot: no */
  CHECK(rawscope_decoy_hurt_out(srv, 4, 443, 51001, next + sizeof rec2, enc, sizeof enc, 1070) == 1);
  CHECK(rawscope_nodecoy(srv, 4, 1100) == 1);
}

/* Servers the app saw cut (rawscope.h, rawscope_escalate_request / _drain /
 * _lines): only well-formed IPv4 lines count, a request lands in the escalate
 * table when the packet thread drains, the new connections to it go the
 * stronger way, a full queue drops, and the safety of the table holds (a
 * resend after the stronger way takes the server out). */
static void test_cut_requests(void) {
  const uint64_t T = 5000000;
  rawscope_escalate_reset(); rawscope_counters_reset();
  rawscope_escalate_drain(T);   /* nothing left from before */
  const uint8_t a[4] = { 104, 244, 42, 1 }, b[4] = { 162, 159, 135, 232 }, c[4] = { 1, 2, 3, 4 };
  const char *file = "104.244.42.1\n"          /* x.com */
                     "162.159.135.232\r\n"     /* discord, CRLF */
                     " 1.2.3.4\n"               /* a space: skipped */
                     "1.2.3.4.5\n1.2.3\n256.1.1.1\n0001.2.3.4\n1.2.3.4x\n::1\n\n"
                     "1.2.3.4";                  /* no newline yet: not consumed */
  int len = (int)strlen(file);
  int used = rawscope_escalate_lines(file, len);
  CHECK(used == len - 7);
  CHECK(rawscope_escalated(a, 4, T) == 0);           /* not before the packet thread drains */
  CHECK(rawscope_escalate_drain(T) == 2);
  CHECK(rawscope_escalated(a, 4, T) == 1 && rawscope_escalated(b, 4, T) == 1);
  CHECK(rawscope_escalated(c, 4, T) == 0);
  CHECK(rawscope_counter(RAWSCOPE_CUT_ASKED) == 2);
  CHECK(rawscope_escalate_drain(T) == 0);
  /* The rest of the line arrives: taken then. */
  CHECK(rawscope_escalate_lines("1.2.3.4\n", 8) == 8 && rawscope_escalate_drain(T) == 1 && rawscope_escalated(c, 4, T) == 1);
  /* Asked again while in the table: renewed, not counted again. */
  CHECK(rawscope_escalate_lines("104.244.42.1\n", 13) == 13 && rawscope_escalate_drain(T + 1000) == 1);
  CHECK(rawscope_counter(RAWSCOPE_CUT_ASKED) == 3);
  /* A new connection to it goes the stronger way; its first segment resent
   * after the stronger way takes the server out again (the table's safety). */
  CHECK(rawscope_escalate_first(a, 4, 443, 40001, 777, 1, T + 2000) == 1);
  CHECK(rawscope_escalate_first(a, 4, 443, 40001, 777, 1, T + 3000) == 0);
  CHECK(rawscope_escalated(a, 4, T + 3000) == 0);
  /* A no-decoy server never goes the stronger way, asked or not. */
  CHECK(rawscope_escalate_first(b, 4, 443, 40002, 1, 0, T + 2000) == 0);
  /* Expiry, as for any escalated server. */
  CHECK(rawscope_escalated(c, 4, T + RAWSCOPE_ESCALATE_TTL_MS + 1) == 0);
  /* A full queue drops what does not fit; what fits is taken. */
  for (int i = 0; i < RAWSCOPE_REQ_CAP + 10; i++) { uint8_t x[4] = { 9, 9, (uint8_t)(i >> 8), (uint8_t)i }; rawscope_escalate_request(x); }
  CHECK(rawscope_escalate_drain(T) == RAWSCOPE_REQ_CAP);
  CHECK(rawscope_escalate_drain(T) == 0);
  CHECK(rawscope_escalate_lines(NULL, 5) == 0 && rawscope_escalate_lines("x", 0) == 0);
  rawscope_escalate_reset(); rawscope_counters_reset();
}

static void test_http(void) {
  const uint8_t s1[4] = { 203, 0, 113, 80 }, s2[4] = { 203, 0, 113, 81 };
  const uint8_t bad[] = "HTTP/1.1 400 Bad Request\r\n", ok[] = "HTTP/1.1 200 OK\r\n", nf[] = "HTTP/1.1 404 Not Found\r\n";
  const uint64_t T = 100000;
  rawscope_nodecoy_reset(); rawscope_http_reset(); rawscope_counters_reset();
  /* A server that answers: the usual way, request after request. */
  for (uint32_t i = 0; i < 20; i++) CHECK(rawscope_http_way(s1, 4, 40000, 100 + i * 300, T + i * 50) == RAWSCOPE_HTTP_USUAL);
  CHECK(rawscope_counter(RAWSCOPE_HTTP_MILDER) == 0);
  /* The same request again and again: milder each time, never past "as is". */
  CHECK(rawscope_http_way(s1, 4, 40001, 7, T) == RAWSCOPE_HTTP_USUAL);
  CHECK(rawscope_http_way(s1, 4, 40001, 7, T + 300) == RAWSCOPE_HTTP_CUT);
  CHECK(rawscope_http_way(s1, 4, 40001, 7, T + 900) == RAWSCOPE_HTTP_ASIS);
  CHECK(rawscope_http_way(s1, 4, 40001, 7, T + 2100) == RAWSCOPE_HTTP_ASIS);
  CHECK(rawscope_counter(RAWSCOPE_HTTP_MILDER) == 2);
  /* Not yet known to have worked: another connection starts the usual way. */
  CHECK(rawscope_http_way(s1, 4, 40002, 7, T + 2200) == RAWSCOPE_HTTP_USUAL);
  /* The connection goes on: that way worked, and is used at once from now on. */
  CHECK(rawscope_http_way(s1, 4, 40001, 400, T + 2500) == RAWSCOPE_HTTP_ASIS);
  CHECK(rawscope_http_way(s1, 4, 40003, 9, T + 2600) == RAWSCOPE_HTTP_ASIS);
  CHECK(rawscope_http_way(s2, 4, 40003, 9, T + 2600) == RAWSCOPE_HTTP_USUAL);   /* that server alone */
  /* Ten minutes unused, then from the start again; use renews it. */
  CHECK(rawscope_http_way(s1, 4, 40004, 9, T + 2600 + RAWSCOPE_HTTP_TTL_MS) == RAWSCOPE_HTTP_ASIS);
  CHECK(rawscope_http_way(s1, 4, 40005, 9, T + 2601 + 2 * RAWSCOPE_HTTP_TTL_MS) == RAWSCOPE_HTTP_USUAL);
  /* A port taken again long after, with the same number by chance: new. */
  CHECK(rawscope_http_way(s2, 4, 40003, 9, T + 2600 + RAWSCOPE_RETX_WINDOW_MS + 1) == RAWSCOPE_HTTP_USUAL);
  /* A connection for each request (a download in parts): what got the last
   * one through is known from its not being sent again for a while. */
  rawscope_http_reset();
  CHECK(rawscope_http_way(s1, 4, 40010, 7, T) == RAWSCOPE_HTTP_USUAL);
  CHECK(rawscope_http_way(s1, 4, 40010, 7, T + 300) == RAWSCOPE_HTTP_CUT);
  CHECK(rawscope_http_way(s1, 4, 40011, 7, T + 299 + RAWSCOPE_HTTP_CALM_MS) == RAWSCOPE_HTTP_USUAL);
  CHECK(rawscope_http_way(s1, 4, 40012, 7, T + 300 + RAWSCOPE_HTTP_CALM_MS) == RAWSCOPE_HTTP_CUT);
  CHECK(rawscope_http_way(s1, 4, 40013, 7, T + 400 + RAWSCOPE_HTTP_CALM_MS) == RAWSCOPE_HTTP_CUT);
  CHECK(rawscope_http_way(s2, 4, 40014, 7, T + 400 + RAWSCOPE_HTTP_CALM_MS) == RAWSCOPE_HTTP_USUAL);

  /* "400" to a decoyed request: no decoy for that server, still cut. */
  rawscope_nodecoy_reset(); rawscope_http_reset(); rawscope_counters_reset();
  CHECK(rawscope_http_way(s1, 4, 41000, 1, T) == RAWSCOPE_HTTP_USUAL);
  CHECK(rawscope_http_hurt_in(s1, 4, 41000, ok, sizeof ok - 1, T + 20) == 0);
  CHECK(rawscope_http_hurt_in(s1, 4, 41000, nf, sizeof nf - 1, T + 20) == 0);
  CHECK(rawscope_http_hurt_in(s1, 4, 41000, bad, 11, T + 20) == 0);            /* cut short */
  CHECK(rawscope_http_hurt_in(s1, 4, 41001, bad, sizeof bad - 1, T + 20) == 0); /* another flow */
  CHECK(rawscope_http_hurt_in(s1, 4, 41000, bad, sizeof bad - 1, T + 20) == 1);
  CHECK(rawscope_http_hurt_in(s1, 4, 41000, bad, sizeof bad - 1, T + 21) == 0); /* once */
  CHECK(rawscope_counter(RAWSCOPE_DECOY_HURT) == 1);
  CHECK(rawscope_http_way(s1, 4, 41002, 1, T + 100) == RAWSCOPE_HTTP_CUT);
  /* A "400" with no decoy behind it, or long after it, says nothing. */
  CHECK(rawscope_http_hurt_in(s1, 4, 41002, bad, sizeof bad - 1, T + 120) == 0);
  CHECK(rawscope_http_way(s2, 4, 41003, 1, T) == RAWSCOPE_HTTP_USUAL);
  CHECK(rawscope_http_hurt_in(s2, 4, 41003, bad, sizeof bad - 1, T + RAWSCOPE_HURT_WINDOW_MS + 1) == 0);
  CHECK(rawscope_nodecoy(s2, 4, T + 6000) == 0);
  CHECK(rawscope_http_way(NULL, 4, 1, 1, T) == RAWSCOPE_HTTP_USUAL);
  CHECK(rawscope_http_hurt_in(s1, 3, 1, bad, sizeof bad - 1, T) == 0 && rawscope_http_hurt_in(s1, 4, 1, NULL, 20, T) == 0);

  /* More flows than there is room for: the oldest go, the rest stay right. */
  rawscope_nodecoy_reset(); rawscope_http_reset();
  for (int i = 0; i < RAWSCOPE_HTTP_CAP + 10; i++) CHECK(rawscope_http_way(s1, 4, (uint16_t)(1000 + i), 5, T + (uint64_t)i) == RAWSCOPE_HTTP_USUAL);
  CHECK(rawscope_http_way(s1, 4, (uint16_t)(1000 + RAWSCOPE_HTTP_CAP + 9), 5, T + 400) == RAWSCOPE_HTTP_CUT);
  CHECK(rawscope_http_way(s1, 4, 1000, 5, T + 401) == RAWSCOPE_HTTP_USUAL);     /* forgotten: as new */
  rawscope_nodecoy_reset(); rawscope_http_reset(); rawscope_counters_reset();
}

/* Which ClientHellos have their record cut in two (rawscope.h). */
#define WAY(ip, port, seq, name, t) rawscope_rec_way(ip, 4, port, seq, (seq) + 5000u, (seq) + 517u, name, t)
static void test_record(void) {
  const uint8_t a[4] = { 20, 190, 160, 1 }, b[4] = { 20, 190, 160, 2 };
  const uint8_t hello[60] = { 0x16, 3, 3, 0, 55, 2 }, alert[7] = { 0x15, 3, 1, 0, 2, 2, 70 };
  const uint64_t T = 5000000;

  /* The services networks block, and names under them; nothing that only looks like one. */
  CHECK(rawscope_rec_listed("discord.com") == 1 && rawscope_rec_listed("gateway.discord.gg") == 1);
  CHECK(rawscope_rec_listed("CLIENTCONFIG.rpg.RiotGames.com") == 1 && rawscope_rec_listed("roblox.com.") == 1);
  CHECK(rawscope_rec_listed("notdiscord.com") == 0 && rawscope_rec_listed("discord.com.evil.net") == 0);
  CHECK(rawscope_rec_listed("login.live.com") == 0 && rawscope_rec_listed("xsts.auth.xboxlive.com") == 0);
  CHECK(rawscope_rec_listed("www.garanti.com.tr") == 0 && rawscope_rec_listed("com") == 0);
  CHECK(rawscope_rec_listed("") == 0 && rawscope_rec_listed(NULL) == 0);

  /* Any other name keeps its one record, however often it is asked for. */
  rawscope_rec_reset_all(); rawscope_counters_reset();
  for (uint32_t i = 0; i < 50; i++) CHECK(WAY(a, (uint16_t)(40000 + i), 100 + i, "login.live.com", T + i) == RAWSCOPE_REC_WHOLE);
  CHECK(WAY(a, 41000, 1, "discord.com", T) == RAWSCOPE_REC_LISTED);
  CHECK(rawscope_rec_way(NULL, 4, 1, 1, 1, 1, "discord.com", T) == RAWSCOPE_REC_WHOLE);
  CHECK(rawscope_rec_way(a, 4, 1, 1, 1, 1, "", T) == RAWSCOPE_REC_WHOLE);

  /* Stopped whole: a reset before any answer. In two from the next one on,
   * at every address of the name, in any spelling, before the stronger way. */
  CHECK(WAY(a, 42000, 7000, "blocked.example", T) == RAWSCOPE_REC_WHOLE);
  rawscope_rec_reset(a, 4, 42000, 7000 + 5000, T + 20);
  CHECK(WAY(b, 42001, 8000, "Blocked.Example.", T + 30) == RAWSCOPE_REC_STOPPED);
  CHECK(rawscope_counter(RAWSCOPE_REC_NEEDED) == 1);
  /* A reset once the server had answered says nothing, nor one of another connection. */
  CHECK(WAY(a, 42002, 9000, "fine.example", T) == RAWSCOPE_REC_WHOLE);
  rawscope_rec_reset(a, 4, 42002, 9000 + 5000 + 1400, T + 20);
  rawscope_rec_reset(a, 4, 42003, 9000 + 5000, T + 20);
  rawscope_rec_reset(b, 4, 42002, 9000 + 5000, T + 20);
  CHECK(WAY(a, 42004, 9100, "fine.example", T + 30) == RAWSCOPE_REC_WHOLE);
  /* ... or dropped without a word: sent three times. Twice is a lost packet.
   * The connection itself keeps its one record. */
  CHECK(WAY(a, 42010, 50, "silent.example", T) == RAWSCOPE_REC_WHOLE);
  CHECK(WAY(a, 42010, 50, "silent.example", T + 300) == RAWSCOPE_REC_WHOLE);
  CHECK(WAY(a, 42011, 60, "silent.example", T + 400) == RAWSCOPE_REC_WHOLE);
  CHECK(WAY(a, 42010, 50, "silent.example", T + 900) == RAWSCOPE_REC_WHOLE);
  CHECK(WAY(a, 42012, 70, "silent.example", T + 1000) == RAWSCOPE_REC_STOPPED);

  /* A ClientHello of two segments, the first of which gets through (a filter
   * that puts the stream together stops the one that completes the record):
   * the second one, three times with nothing said, is the same word. */
  CHECK(WAY(a, 42020, 100, "reasm.example", T) == RAWSCOPE_REC_WHOLE);
  rawscope_rec_sent(a, 4, 42020, 100, 5100, T);            /* its first segment: not counted here */
  rawscope_rec_sent(a, 4, 42020, 100 + 1448, 5100, T);
  rawscope_rec_sent(a, 4, 42020, 100 + 1448, 5100, T + 210);
  CHECK(WAY(a, 42021, 200, "reasm.example", T + 300) == RAWSCOPE_REC_WHOLE);
  rawscope_rec_sent(b, 4, 42020, 100 + 1448, 5100, T + 400);   /* another server, another port */
  rawscope_rec_sent(a, 4, 42029, 100 + 1448, 5100, T + 400);
  CHECK(WAY(a, 42022, 300, "reasm.example", T + 500) == RAWSCOPE_REC_WHOLE);
  rawscope_rec_sent(a, 4, 42020, 100 + 1448, 5100, T + 640);
  CHECK(WAY(a, 42023, 400, "reasm.example", T + 700) == RAWSCOPE_REC_STOPPED);
  /* ... one that two records do not get past the filter either: one again,
   * and the stronger way is open to it. */
  rawscope_rec_cut(a, 4, 42023, 1, T + 700);
  for (int i = 0; i < 3; i++) rawscope_rec_sent(a, 4, 42023, 400 + 1448, 5400, T + 710 + (uint64_t)i * 300);
  CHECK(WAY(a, 42024, 500, "reasm.example", T + 1700) == RAWSCOPE_REC_WHOLE);
  /* Different segments, or the same one after the server spoke, say nothing. */
  CHECK(WAY(a, 42030, 100, "busy.example", T) == RAWSCOPE_REC_WHOLE);
  for (int i = 0; i < 9; i++) rawscope_rec_sent(a, 4, 42030, 100 + 1000 * (uint32_t)(i + 1), 5100, T + (uint64_t)i);
  CHECK(WAY(a, 42031, 100, "busy.example", T + 10) == RAWSCOPE_REC_WHOLE);
  for (int i = 0; i < 5; i++) rawscope_rec_sent(a, 4, 42031, 700, 5100 + 1400, T + 300 * (uint64_t)(i + 1));
  CHECK(WAY(a, 42032, 100, "busy.example", T + 2000) == RAWSCOPE_REC_WHOLE);

  /* Two records the server answers: kept, for 12 hours after the last time. */
  rawscope_rec_cut(a, 4, 42012, 1, T + 1000);
  rawscope_rec_back(a, 4, 42012, 70 + 517, NULL, 0, 0, T + 1040);
  rawscope_rec_back(a, 4, 42012, 70 + 517, hello, sizeof hello, 0, T + 1050);
  CHECK(WAY(a, 42013, 80, "silent.example", T + 1050 + RAWSCOPE_REC_SPLIT_MS) == RAWSCOPE_REC_STOPPED);
  CHECK(WAY(a, 42014, 80, "silent.example", T + 1051 + RAWSCOPE_REC_SPLIT_MS) == RAWSCOPE_REC_WHOLE);
  /* A silence a moment after they opened it is not held against them. */
  rawscope_rec_reset_all();
  CHECK(WAY(a, 43000, 10, "discord.com", T) == RAWSCOPE_REC_LISTED);
  rawscope_rec_cut(a, 4, 43000, 1, T);
  rawscope_rec_back(a, 4, 43000, 10 + 517, hello, sizeof hello, 0, T + 40);
  CHECK(WAY(a, 43001, 20, "discord.com", T + 100) == RAWSCOPE_REC_LISTED);   /* not "stopped": the stronger way stays open to it */
  rawscope_rec_cut(a, 4, 43001, 1, T + 100);
  rawscope_rec_back(a, 4, 43001, 20 + 517, NULL, 0, 0, T + 140);
  rawscope_rec_over(a, 4, 43001, T + 9000);
  CHECK(WAY(a, 43002, 30, "discord.com", T + 9100) == RAWSCOPE_REC_LISTED);

  /* What a server that does not take two records does with them, on a name of
   * the list that never took them: each puts the name back to one. */
  for (int how = 0; how < 7; how++) {
    rawscope_rec_reset_all(); rawscope_counters_reset();
    CHECK(WAY(a, 44000, 10, "x.com", T) == RAWSCOPE_REC_LISTED);
    rawscope_rec_cut(a, 4, 44000, how == 1 ? 1 : 0, T);
    int want = RAWSCOPE_REC_WHOLE;
    if (how == 0) rawscope_rec_back(a, 4, 44000, 0, alert, sizeof alert, 0, T + 150);              /* an alert */
    if (how == 1) { rawscope_rec_back(a, 4, 44000, 0, alert, sizeof alert, 0, T + 150); want = RAWSCOPE_REC_LISTED; }   /* it may be the decoy */
    if (how == 2) rawscope_rec_back(a, 4, 44000, 10 + 517, NULL, 0, 1, T + 150);                     /* a close */
    if (how == 3) rawscope_rec_reset(a, 4, 44000, 10 + 5000, T + 150);                               /* a reset */
    if (how == 4) {                                                                                /* never a word, and the program gives up */
      rawscope_rec_back(a, 4, 44000, 10 + 517, NULL, 0, 0, T + 150);
      rawscope_rec_over(a, 4, 44000, T + 150 + RAWSCOPE_REC_QUIET_MS);
    }
    if (how == 5) {                                                                                /* ... or tries again beside it */
      rawscope_rec_back(a, 4, 44000, 10 + 517, NULL, 0, 0, T + 150);
      CHECK(WAY(b, 44001, 20, "x.com", T + 149 + RAWSCOPE_REC_QUIET_MS) == RAWSCOPE_REC_LISTED);
      CHECK(WAY(b, 44002, 30, "x.com", T + 150 + RAWSCOPE_REC_QUIET_MS) == RAWSCOPE_REC_WHOLE);
    }
    if (how == 6) {                                                                                /* never even acknowledged */
      rawscope_rec_again(a, 4, 44000, 10, T + 300);
      CHECK(WAY(b, 44001, 20, "x.com", T + 400) == RAWSCOPE_REC_LISTED);
      rawscope_rec_again(a, 4, 44000, 10, T + 900);
    }
    CHECK(WAY(b, 44005, 90, "x.com", T + 3000) == want);
    CHECK(rawscope_counter(RAWSCOPE_REC_REFUSED) == (want == RAWSCOPE_REC_WHOLE ? 1u : 0u));
    if (want != RAWSCOPE_REC_WHOLE) continue;
    /* Stopped whole as well: two again, never stuck with one of them. */
    rawscope_rec_reset(b, 4, 44005, 90 + 5000, T + 3100);
    CHECK(WAY(b, 44006, 95, "x.com", T + 3200) == RAWSCOPE_REC_STOPPED);
    CHECK(WAY(b, 44007, 99, "x.com", T + 3200 + RAWSCOPE_REC_SPLIT_MS) == RAWSCOPE_REC_LISTED);
  }
  /* A quick close by the program, or with part of it unacknowledged, tells nothing. */
  rawscope_rec_reset_all();
  CHECK(WAY(a, 45000, 10, "x.com", T) == RAWSCOPE_REC_LISTED);
  rawscope_rec_cut(a, 4, 45000, 0, T);
  rawscope_rec_back(a, 4, 45000, 10 + 517, NULL, 0, 0, T + 100);
  rawscope_rec_over(a, 4, 45000, T + 600);
  CHECK(WAY(a, 45001, 20, "x.com", T + 700) == RAWSCOPE_REC_LISTED);
  rawscope_rec_cut(a, 4, 45001, 0, T + 700);
  rawscope_rec_back(a, 4, 45001, 20 + 100, NULL, 0, 0, T + 800);
  rawscope_rec_over(a, 4, 45001, T + 9000);
  CHECK(WAY(a, 45002, 30, "x.com", T + 9100) == RAWSCOPE_REC_LISTED);
  /* Back to one record is for half an hour, on a name of the list. */
  rawscope_rec_cut(a, 4, 45002, 0, T + 9100);
  rawscope_rec_back(a, 4, 45002, 0, NULL, 0, 1, T + 9200);
  CHECK(WAY(a, 45003, 40, "x.com", T + 9200 + RAWSCOPE_REC_WHOLE_MS) == RAWSCOPE_REC_WHOLE);
  CHECK(WAY(a, 45004, 50, "x.com", T + 9201 + RAWSCOPE_REC_WHOLE_MS) == RAWSCOPE_REC_LISTED);

  /* Full tables: the oldest make room, nothing is read outside them. */
  rawscope_rec_reset_all();
  for (int i = 0; i < 3 * RAWSCOPE_REC_CAP; i++) {
    char n[32]; snprintf(n, sizeof n, "n%d.example", i);
    CHECK(WAY(a, (uint16_t)(1024 + i), (uint32_t)i, n, T + (uint64_t)i) == RAWSCOPE_REC_WHOLE);
    rawscope_rec_reset(a, 4, (uint16_t)(1024 + i), (uint32_t)i + 5000u, T + (uint64_t)i);
  }
  CHECK(WAY(b, 9, 9, "n0.example", T + 2000) == RAWSCOPE_REC_WHOLE);
  CHECK(WAY(b, 10, 9, "n700.example", T + 2000) == RAWSCOPE_REC_STOPPED);
  rawscope_rec_reset_all(); rawscope_counters_reset();
}

int main(void) {
  test_http();
  test_record();
  test_scope4();
  test_scope6();
  test_touched();
  test_touched_within();
  test_nodecoy_table();
  test_tls_kind();
  test_decoy_hurt();
  test_decoy_hurt_more();
  test_escalate();
  test_cut_requests();
  test_stats();
  if (fails) { printf("test_rawscope: %d of %d checks FAILED\n", fails, checks); return 1; }
  printf("test_rawscope: all %d checks passed\n", checks);
  return 0;
}
