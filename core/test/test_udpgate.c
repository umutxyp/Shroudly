/*
 * test_udpgate — Advanced mode's UDP gate (core/src/udpgate.c): other
 * programs' datagrams carried through an association with the engine,
 * against an engine standing in on 127.0.0.1 (its relay answers "echo:" and
 * what came, headed as it came), the packets the gate delivers caught by the
 * send callback.
 */
#include "../src/platform.h"
#include "../src/udpgate.h"

#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int fails = 0;
#define CHECK(c) do { if (!(c)) { printf("FAIL %s:%d %s\n", __FILE__, __LINE__, #c); fails++; } } while (0)

static uint16_t rd16(const uint8_t *p) { return (uint16_t)((p[0] << 8) | p[1]); }

/* The UDP checksum over the pseudo-header, as a receiver checks it: 0 when right. */
static uint16_t verify_udp(const uint8_t *pkt, int len) {
  int v6 = (pkt[0] >> 4) == 6, hl = v6 ? 40 : (pkt[0] & 0x0f) * 4;
  const uint8_t *u = pkt + hl;
  int ul = rd16(u + 4);
  uint32_t s = 0;
  const uint8_t *a = v6 ? pkt + 8 : pkt + 12;
  int al = v6 ? 32 : 8;
  for (int i = 0; i < al; i += 2) s += (uint32_t)((a[i] << 8) | a[i + 1]);
  s += 17 + (uint32_t)ul;
  for (int i = 0; i + 1 < ul; i += 2) s += (uint32_t)((u[i] << 8) | u[i + 1]);
  if (ul & 1) s += (uint32_t)(u[ul - 1] << 8);
  while (s >> 16) s = (s & 0xffff) + (s >> 16);
  (void)len;
  return (uint16_t)~s;
}

static uint16_t verify_ip4(const uint8_t *pkt) {
  uint32_t s = 0;
  for (int i = 0; i < 20; i += 2) s += (uint32_t)((pkt[i] << 8) | pkt[i + 1]);
  while (s >> 16) s = (s & 0xffff) + (s >> 16);
  return (uint16_t)~s;
}

static const uint8_t APP4[4] = { 192, 0, 2, 10 };
static const uint8_t FAR4[4] = { 198, 51, 100, 7 };

static int mk4(uint8_t *out, const uint8_t *src, uint16_t sp, const uint8_t *dst, uint16_t dp, const char *text) {
  return udpgate_build(0, src, sp, dst, dp, (const uint8_t *)text, (int)strlen(text), out, 2048);
}

/* ── the stand-in engine ── */

static sock_t g_listen = SOCK_INVALID;
static int g_eport = 0;
static _Atomic int g_assocs = 0, g_refuse = 0, g_badauth = 0;
static _Atomic int g_stop = 0;

static int rn(sock_t s, uint8_t *b, int n) {
  int g = 0;
  while (g < n) { if (sock_wait_readable(s, 3000) != 1) return -1; int r = (int)recv(s, (char *)b + g, n - g, 0); if (r <= 0) return -1; g += r; }
  return 0;
}

static void *engine_conn(void *arg) {
  sock_t c = (sock_t)(intptr_t)arg;
  uint8_t b[600];
  sock_t relay = SOCK_INVALID;
  if (rn(c, b, 2) || b[0] != 5 || rn(c, b + 2, b[1])) goto out;
  if (b[1] != 1 || b[2] != 2) { uint8_t r[2] = { 5, 0xff }; send(c, (const char *)r, 2, 0); goto out; }
  { uint8_t r[2] = { 5, 2 }; send(c, (const char *)r, 2, 0); }
  if (rn(c, b, 2)) goto out;
  int ul = b[1];
  if (rn(c, b + 2, ul + 1)) goto out;
  int pl = b[2 + ul];
  if (rn(c, b + 3 + ul, pl)) goto out;
  int ok = ul == 4 && memcmp(b + 2, "gate", 4) == 0 && pl == 6 && memcmp(b + 3 + ul, "s3cret", 6) == 0;
  { uint8_t r[2] = { 1, ok ? 0 : 1 }; send(c, (const char *)r, 2, 0); }
  if (!ok) { atomic_fetch_add(&g_badauth, 1); goto out; }
  if (rn(c, b, 10) || b[1] != 3) goto out;
  if (atomic_load(&g_refuse)) { uint8_t r[10] = { 5, 7, 0, 1, 0, 0, 0, 0, 0, 0 }; send(c, (const char *)r, 10, 0); goto out; }
  atomic_fetch_add(&g_assocs, 1);
  relay = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
  struct sockaddr_in a; memset(&a, 0, sizeof a);
  a.sin_family = AF_INET; a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  socklen_t al = sizeof a;
  if (bind(relay, (struct sockaddr *)&a, sizeof a) != 0 || getsockname(relay, (struct sockaddr *)&a, &al) != 0) goto out;
  uint16_t port = ntohs(a.sin_port);
  /* 0.0.0.0, as most servers say: "my own address". */
  { uint8_t r[10] = { 5, 0, 0, 1, 0, 0, 0, 0, (uint8_t)(port >> 8), (uint8_t)port }; send(c, (const char *)r, 10, 0); }
  uint8_t d[2048], o[2100];
  while (!atomic_load(&g_stop)) {
    if (sock_wait_readable(relay, 200) == 1) {
      struct sockaddr_in from; socklen_t fl = sizeof from;
      int n = (int)recvfrom(relay, (char *)d, sizeof d, 0, (struct sockaddr *)&from, &fl);
      if (n < 10) continue;
      int hl = d[3] == 1 ? 10 : (d[3] == 4 ? 22 : 0);
      if (!hl || n < hl) continue;
      memcpy(o, d, (size_t)hl);
      memcpy(o + hl, "echo:", 5);
      memcpy(o + hl + 5, d + hl, (size_t)(n - hl));
      sendto(relay, (const char *)o, hl + 5 + n - hl, 0, (struct sockaddr *)&from, fl);
    }
    if (sock_wait_readable(c, 0) == 1) { uint8_t x; if (recv(c, (char *)&x, 1, 0) <= 0) break; }
  }
out:
  sock_close(relay);
  sock_close(c);
  return NULL;
}

static void *engine_accept(void *arg) {
  (void)arg;
  while (!atomic_load(&g_stop)) {
    if (sock_wait_readable(g_listen, 200) != 1) continue;
    sock_t c = accept(g_listen, NULL, NULL);
    if (c == SOCK_INVALID) continue;
    thread_spawn(engine_conn, (void *)(intptr_t)c, 256 * 1024);
  }
  return NULL;
}

/* ── what the gate delivers ── */

#define GOT_MAX 32
static mutex_t g_gm;
static struct { int len, inbound; uint8_t pkt[2048]; char meta[8]; } g_got[GOT_MAX];
static _Atomic int g_ngot = 0;

static void on_send(const uint8_t *pkt, int len, const void *meta, int inbound) {
  mutex_lock(&g_gm);
  int i = atomic_load(&g_ngot);
  if (i < GOT_MAX && len <= 2048) {
    memcpy(g_got[i].pkt, pkt, (size_t)len);
    g_got[i].len = len;
    g_got[i].inbound = inbound;
    memcpy(g_got[i].meta, meta, 8);
    atomic_store(&g_ngot, i + 1);
  }
  mutex_unlock(&g_gm);
}

static int wait_got(int n, int ms) {
  for (int w = 0; w < ms && atomic_load(&g_ngot) < n; w += 10) sleep_ms(10);
  return atomic_load(&g_ngot) >= n;
}

int main(void) {
  plat_init();
  mutex_init(&g_gm);
  uint8_t p[2048], q[2048];
  udpgate_pkt k;

  /* Built and read back: IPv4, checksums a receiver accepts. */
  int n = mk4(p, APP4, 40000, FAR4, 3478, "hello");
  CHECK(n == 20 + 8 + 5);
  CHECK(verify_ip4(p) == 0 && verify_udp(p, n) == 0);
  CHECK(udpgate_parse(p, n, &k) == 0 && !k.v6 && k.sport == 40000 && k.dport == 3478 && k.plen == 5 &&
        memcmp(p + k.off, "hello", 5) == 0 && memcmp(k.src, APP4, 4) == 0 && memcmp(k.dst, FAR4, 4) == 0);
  /* Odd and even lengths, an empty payload. */
  n = mk4(p, APP4, 1, FAR4, 2, "");
  CHECK(n == 28 && verify_udp(p, n) == 0);
  n = mk4(p, APP4, 1, FAR4, 2, "abcd");
  CHECK(verify_udp(p, n) == 0);
  /* IPv6. */
  uint8_t a6[16] = { 0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x10 };
  uint8_t b6[16] = { 0x26, 0x06, 0x47, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x11, 0x11 };
  n = udpgate_build(1, a6, 5000, b6, 19302, (const uint8_t *)"x6", 2, p, sizeof p);
  CHECK(n == 40 + 8 + 2 && verify_udp(p, n) == 0);
  CHECK(udpgate_parse(p, n, &k) == 0 && k.v6 && k.dport == 19302 && k.plen == 2 && memcmp(k.dst, b6, 16) == 0);
  /* Not whole, not UDP: refused. */
  n = mk4(p, APP4, 1, FAR4, 2, "abcd");
  CHECK(udpgate_parse(p, n - 1, &k) != 0);
  memcpy(q, p, (size_t)n); q[9] = 6;
  CHECK(udpgate_parse(q, n, &k) != 0);
  memcpy(q, p, (size_t)n); q[6] = 0x20;           /* more fragments */
  CHECK(udpgate_parse(q, n, &k) != 0);
  CHECK(udpgate_build(0, APP4, 1, FAR4, 2, p, 100, q, 50) < 0);

  /* What is taken and what is not. */
  struct { const uint8_t d[4]; uint16_t port; int want; const char *why; } cases[] = {
    { { 198, 51, 100, 7 }, 3478, 1, "a call's server" },
    { { 157, 240, 1, 1 }, 443, 1, "443 that is not QUIC is the engine's to judge" },
    { { 8, 8, 8, 8 }, 53, 0, "DNS: the DNS gate's" },
    { { 192, 168, 1, 1 }, 9999, 0, "the local network" },
    { { 10, 1, 2, 3 }, 9999, 0, "10/8" },
    { { 172, 20, 0, 1 }, 9999, 0, "172.16/12" },
    { { 100, 100, 1, 1 }, 9999, 0, "100.64/10 (Tailscale, carrier NAT)" },
    { { 169, 254, 1, 1 }, 9999, 0, "link-local" },
    { { 127, 0, 0, 1 }, 9999, 0, "loopback" },
    { { 224, 0, 0, 251 }, 5353, 0, "multicast" },
    { { 239, 255, 255, 250 }, 1900, 0, "SSDP" },
    { { 255, 255, 255, 255 }, 9999, 0, "broadcast" },
    { { 203, 0, 113, 5 }, 67, 0, "DHCP" },
    { { 203, 0, 113, 5 }, 5355, 0, "LLMNR" },
  };
  for (size_t i = 0; i < sizeof cases / sizeof cases[0]; i++) {
    n = mk4(p, APP4, 40000, cases[i].d, cases[i].port, "x");
    CHECK(udpgate_parse(p, n, &k) == 0);
    if (udpgate_wanted(&k) != cases[i].want) { printf("FAIL wanted: %s\n", cases[i].why); fails++; }
  }
  uint8_t ll6[16] = { 0xfe, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1 };
  n = udpgate_build(1, a6, 5000, ll6, 9999, (const uint8_t *)"x", 1, p, sizeof p);
  CHECK(udpgate_parse(p, n, &k) == 0 && !udpgate_wanted(&k));
  uint8_t ula[16] = { 0xfd, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1 };
  n = udpgate_build(1, a6, 5000, ula, 9999, (const uint8_t *)"x", 1, p, sizeof p);
  CHECK(udpgate_parse(p, n, &k) == 0 && !udpgate_wanted(&k));
  /* The server's own addresses: never taken (the engine's datagrams to its relay). */
  CHECK(udpgate_exclude("198.51.100.7, 2606:4700::1111") == -1);   /* the space: not an address */
  CHECK(udpgate_exclude("198.51.100.7,2606:4700::1111") == 2);
  n = mk4(p, APP4, 40000, FAR4, 3478, "x");
  CHECK(udpgate_parse(p, n, &k) == 0 && !udpgate_wanted(&k));
  uint8_t cf6[16] = { 0x26, 0x06, 0x47, 0x00, 0x47, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0x11, 0x11 };
  (void)cf6;
  CHECK(udpgate_exclude("") == 0);
  n = mk4(p, APP4, 40000, FAR4, 3478, "x");
  CHECK(udpgate_parse(p, n, &k) == 0 && udpgate_wanted(&k));

  /* Off: nothing taken. */
  CHECK(udpgate_take(p, n, "meta-000") == 0);

  /* The stand-in engine. */
  g_listen = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  struct sockaddr_in la; memset(&la, 0, sizeof la);
  la.sin_family = AF_INET; la.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  socklen_t ll = sizeof la;
  CHECK(bind(g_listen, (struct sockaddr *)&la, sizeof la) == 0 && listen(g_listen, 16) == 0 &&
        getsockname(g_listen, (struct sockaddr *)&la, &ll) == 0);
  g_eport = ntohs(la.sin_port);
  thread_spawn(engine_accept, NULL, 256 * 1024);

  CHECK(udpgate_start(g_eport, "gate", "s3cret", on_send, 8) == 0);
  CHECK(udpgate_on());

  /* A program's datagram: taken, and the answer delivered to it as from
   * the address it sent to. */
  n = mk4(p, APP4, 40000, FAR4, 3478, "hi");
  CHECK(udpgate_take(p, n, "meta-001") == 1);
  CHECK(wait_got(1, 3000));
  CHECK(g_got[0].inbound == 1);
  CHECK(udpgate_parse(g_got[0].pkt, g_got[0].len, &k) == 0 && memcmp(k.src, FAR4, 4) == 0 && k.sport == 3478 &&
        memcmp(k.dst, APP4, 4) == 0 && k.dport == 40000 && k.plen == 7 && memcmp(g_got[0].pkt + k.off, "echo:hi", 7) == 0);
  CHECK(verify_ip4(g_got[0].pkt) == 0 && verify_udp(g_got[0].pkt, g_got[0].len) == 0);
  CHECK(memcmp(g_got[0].meta, "meta-001", 8) == 0);
  /* More from the same socket: the same association, the latest meta. */
  n = mk4(p, APP4, 40000, FAR4, 3478, "again");
  CHECK(udpgate_take(p, n, "meta-002") == 1);
  CHECK(wait_got(2, 3000));
  CHECK(memcmp(g_got[1].meta, "meta-002", 8) == 0);
  CHECK(udpgate_parse(g_got[1].pkt, g_got[1].len, &k) == 0 && k.plen == 10 && memcmp(g_got[1].pkt + k.off, "echo:again", 10) == 0);
  CHECK(atomic_load(&g_assocs) == 1);
  CHECK(udpgate_flows() == 1);
  /* Another of the program's sockets: an association of its own. */
  n = mk4(p, APP4, 40001, FAR4, 3478, "other");
  CHECK(udpgate_take(p, n, "meta-003") == 1);
  CHECK(wait_got(3, 3000));
  CHECK(udpgate_parse(g_got[2].pkt, g_got[2].len, &k) == 0 && k.dport == 40001);
  CHECK(atomic_load(&g_assocs) == 2);
  /* Not wanted: not taken, nothing sent. */
  n = mk4(p, APP4, 40000, (const uint8_t[]){ 192, 168, 1, 1 }, 9999, "lan");
  CHECK(udpgate_take(p, n, "meta-004") == 0);
  sleep_ms(100);
  CHECK(atomic_load(&g_ngot) == 3);
  CHECK(udpgate_carried() == 3 && udpgate_replies() == 3);

  /* An association that cannot be had: the held datagram goes on as it
   * came, and the program's next ones are not taken for a while. */
  atomic_store(&g_refuse, 1);
  n = mk4(p, APP4, 40100, FAR4, 3478, "refused");
  CHECK(udpgate_take(p, n, "meta-005") == 1);
  CHECK(wait_got(4, 3000));
  CHECK(g_got[3].inbound == 0 && g_got[3].len == n && memcmp(g_got[3].pkt, p, (size_t)n) == 0);
  CHECK(udpgate_take(p, n, "meta-006") == 0);
  atomic_store(&g_refuse, 0);

  /* A wrong password: the engine says no; the same as refused. */
  udpgate_stop();
  CHECK(!udpgate_on());
  CHECK(udpgate_take(p, n, "meta-007") == 0);
  sleep_ms(1300);   /* the flows' threads end */
  CHECK(udpgate_start(g_eport, "gate", "wrong!", on_send, 8) == 0);
  int before = atomic_load(&g_ngot);
  n = mk4(p, APP4, 40200, FAR4, 3478, "badpw");
  CHECK(udpgate_take(p, n, "meta-008") == 1);
  CHECK(wait_got(before + 1, 3000));
  CHECK(g_got[before].inbound == 0);
  CHECK(atomic_load(&g_badauth) >= 1);
  udpgate_stop();

  /* Started again (the app gave another port or password): the program's
   * next datagram asks for an association of its own again. */
  sleep_ms(1300);
  CHECK(udpgate_start(g_eport, "gate", "s3cret", on_send, 8) == 0);
  int a0 = atomic_load(&g_assocs);
  n = mk4(p, APP4, 40300, FAR4, 3478, "again");
  CHECK(udpgate_take(p, n, "meta-009") == 1);
  for (int w = 0; w < 300 && atomic_load(&g_assocs) == a0; w++) sleep_ms(10);
  CHECK(atomic_load(&g_assocs) == a0 + 1);
  sleep_ms(200);
  CHECK(udpgate_start(g_eport, "gate", "s3cret", on_send, 8) == 0);
  CHECK(udpgate_take(p, n, "meta-010") == 1);
  for (int w = 0; w < 300 && atomic_load(&g_assocs) == a0 + 1; w++) sleep_ms(10);
  CHECK(atomic_load(&g_assocs) == a0 + 2);
  udpgate_stop();

  /* The checksum filled in again: a packet whose UDP checksum the system
   * left to the network card (zero here) comes out right. */
  n = mk4(p, APP4, 40400, FAR4, 3478, "offload");
  p[20 + 6] = 0; p[20 + 7] = 0; p[10] = 0; p[11] = 0;
  udpgate_checksum(p, n);
  CHECK(verify_ip4(p) == 0 && verify_udp(p, n) == 0);
  {
    uint8_t b6[16] = { 0x26, 0x06, 0x47, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x11, 0x11 };
    uint8_t a6[16] = { 0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x0a };
    n = udpgate_build(1, a6, 5000, b6, 19302, (const uint8_t *)"v6", 2, p, 2048);
    p[40 + 6] ^= 0x55;
    udpgate_checksum(p, n);
    CHECK(verify_udp(p, n) == 0);
  }

  /* F.udpgate's text. */
  {
    udpgate_conf c;
    const char *good = "port=41234\nuser=gate\npass=s3cret\nexclude=198.51.100.7,2606:4700::1111\n";
    CHECK(udpgate_conf_parse(good, (int)strlen(good), &c) == 0);
    CHECK(c.port == 41234 && !strcmp(c.user, "gate") && !strcmp(c.pass, "s3cret") &&
          !strcmp(c.exclude, "198.51.100.7,2606:4700::1111"));
    const char *crlf = "port=1\r\nuser=u\r\npass=p\r\n";
    CHECK(udpgate_conf_parse(crlf, (int)strlen(crlf), &c) == 0 && c.port == 1 && !c.exclude[0]);
    const char *empty_ex = "exclude=\nport=65535\nuser=u\npass=p";
    CHECK(udpgate_conf_parse(empty_ex, (int)strlen(empty_ex), &c) == 0 && c.port == 65535);
    const char *bad[] = {
      "port=41234\nuser=gate\n",                         /* no password */
      "port=0\nuser=u\npass=p\n",                         /* no port */
      "port=65536\nuser=u\npass=p\n",
      "port=12a\nuser=u\npass=p\n",
      "port=1\nuser=u\npass=p\nport=2\n",                /* twice */
      "port=1\nuser=u u\npass=p\n",                       /* a space */
      "port=1\nuser=\npass=p\n",                          /* empty */
      "port=1\nuser=u\npass=p\nfile=/etc/shadow\n",      /* not one of the four */
      "port=1\nuser=u\npass=p\nnoequals\n",
      "",
    };
    for (size_t i = 0; i < sizeof bad / sizeof bad[0]; i++)
      CHECK(udpgate_conf_parse(bad[i], (int)strlen(bad[i]), &c) != 0);
    char big[UDPGATE_CONF_MAX + 8];
    memset(big, 'a', sizeof big);
    CHECK(udpgate_conf_parse(big, (int)sizeof big, &c) != 0);
  }

  atomic_store(&g_stop, 1);
  sleep_ms(300);
  sock_close(g_listen);
  if (fails) { printf("udpgate: %d FAILED\n", fails); return 1; }
  printf("udpgate: all passed\n");
  return 0;
}
