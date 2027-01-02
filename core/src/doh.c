/*
 * Resolver with anti-poisoning.
 *
 * Primary path (when the app passes --doh-port): a local DNS-over-HTTPS
 * forwarder (electron/doh-forwarder.js) that this engine queries over UDP on
 * 127.0.0.1. The forwarder speaks real RFC 8484 DoH to Cloudflare/Google/Quad9
 * over TLS, connecting by IP with no SNI, so the resolver traffic itself cannot
 * be blocked by SNI and cannot be read or injected on the wire.
 *
 * Fallback (forwarder down, or no --doh-port): several independent public
 * resolvers over UDP/53, cross-checked. Not encrypted, but driver-free and
 * still defeats the most common layer (UDP/53 reply injection):
 *
 *   1. Query several independent public resolvers in parallel over UDP/53.
 *   2. Poisoned answers from on-path injectors arrive first and usually point to
 *      a sinkhole / bogon / a small fixed block set. We keep collecting answers
 *      past the first one, cross-check them, and discard addresses that:
 *        - are bogons / private / reserved,
 *        - appear in the known block-page set,
 *        - are contradicted by the majority of resolvers.
 *   3. If UDP answers disagree, we retry over TCP/53 (harder to inject blindly)
 *      against the resolver that the majority agreed with.
 *
 * This is not as strong as encrypted DNS, but it is driver-free, library-free,
 * cross-platform, and removes the most common censorship layer (UDP/53 reply
 * injection) without touching any system network settings.
 *
 * A forwarder that has not answered within FWD_WAIT_MS is asked once more and
 * still listened to while the fallback runs, and its answer is taken first:
 * on a network that forges plaintext answers the fallback has nothing to give
 * for a filtered name.
 *
 * A forwarder that says it has no route (DOH_NOROUTE_OPT, doh.h) is not waited
 * for: the fallback is asked at once, and for FWD_DEAD_MS after, every new
 * name waits only FWD_DEAD_WAIT_MS for it, until it answers anything again.
 * Where encrypted DNS is blocked outright, each new name used to wait the
 * whole FWD_WAIT_MS for nothing, for as long as the block lasted: every page
 * seconds slower.
 */
/* rand_s is only declared when _CRT_RAND_S is set before the C runtime header
   is pulled in — but only Windows needs that. Including <stdlib.h> here on
   glibc would fix the feature-test macros before platform.h gets to set
   _GNU_SOURCE, and struct addrinfo would then not be declared at all. */
#ifdef _WIN32
#  ifndef _CRT_RAND_S
#  define _CRT_RAND_S
#  endif
#  include <stdlib.h>
#endif
#include "doh.h"
#include "platform.h"
#include <ctype.h>
#include <string.h>
#include <stdlib.h>
#include <stdio.h>

#define MAX_RESOLVERS 5

static const char *RESOLVERS[MAX_RESOLVERS] = {
  "1.1.1.1", "8.8.8.8", "9.9.9.9", "208.67.222.222", "8.8.4.4"
};

/* One cached answer: every usable address the name has (up to DOH_MAX_ADDRS,
 * in the order DNS gave them), kept for as long as its TTL says. Addresses are
 * stored bare rather than as sockaddr_storage, which would make the table five
 * times larger for no gain; the port is filled in when an answer is handed out,
 * so one entry serves every port of the name.
 *
 * Room for 4096 answers, in sets of eight found by the name's hash. It held
 * 256, about a hundred names with both families: a phone's apps, or a few
 * pages with their ads and CDNs, ask for many more within a TTL, so names in
 * use were pushed out and every new connection waited for a lookup again (on
 * Android, whose forwarder keeps no answers of its own, a full round trip of
 * encrypted DNS).
 *
 * An answer past its TTL is still handed out for STALE_S (RFC 8767), and a
 * fresh one is fetched meanwhile in the background, one fetch per name: a
 * connection to a name in use never waits for its lookup. Should an old
 * address no longer answer, the dialler drops it (doh_forget) and the next
 * connection looks the name up afresh. */
#ifndef DOH_TTL_MIN_S
#define DOH_TTL_MIN_S 20   /* a lower TTL would mean a lookup on nearly every connection */
#endif
#define TTL_MIN_S DOH_TTL_MIN_S
#define TTL_MAX_S 300    /* a higher one would keep an address the site has moved away from */
#ifndef DOH_STALE_S
#define DOH_STALE_S 600
#endif
#define STALE_S DOH_STALE_S
#define CACHE_SETS 512
#define CACHE_WAYS 8
#define REFRESH_MAX 16          /* background fetches of stale answers at once */
#define REFRESH_RETRY_MS 30000  /* after one that failed, before the next for that name */
#define PLAIN_DEAD_MS 60000  /* public resolvers that never answered: skipped this long */
#define FWD_WAIT_MS   4000   /* the forwarder's answer, before anything else is asked */
#define FWD_LATE_MS   8000   /* still taken this long after the question, when nothing else answers */
#define FWD_DEAD_MS   30000  /* it said it has no route: not waited for this long, unless it answers */
#define FWD_DEAD_WAIT_MS 250 /* ... meanwhile, its answer before anything else is asked */
#define FWD_GONE_MS   1500   /* nothing listens at its port (it is being started again): asked again this long */

typedef struct {
  char     name[256];
  int      family;
  uint8_t  addr[DOH_MAX_ADDRS][16];
  int      naddr;
  uint64_t expires;
  int      used;
  int      refreshing;      /* a fresh answer is being fetched for it */
  uint64_t refresh_after;   /* and the last fetch failed: not again before this */
} cache_entry;

static cache_entry g_cache[CACHE_SETS][CACHE_WAYS];
static mutex_t     g_cache_mx;
/* Names encrypted DNS said do not exist: see doh_no_such_name. */
#define NX_SLOTS 64
#define NX_TTL_MS (10 * 60 * 1000)
static struct { char name[256]; uint64_t t; } g_nx[NX_SLOTS];
static int         g_init = 0;
static uint64_t    g_plain_dead_until = 0;   /* under g_cache_mx */
static uint64_t    g_fwd_dead_until = 0;     /* under g_cache_mx (fwd_heard) */
static int         g_refreshing = 0;         /* under g_cache_mx */

/* ── a network that waits for the user to sign in ─────────────────────────
 * (doh.h, doh_portal). g_portal: 0 no, 1 every name, 2 the names in
 * g_portal_names and under them (written under g_portal_mx). */
#define PORTAL_NAMES 8
static _Atomic int g_portal = 0;
static mutex_t     g_portal_mx;
static char        g_portal_names[PORTAL_NAMES][256];
static int         g_portal_n = 0;

static int portal_name(const char *h) {
  int p = atomic_load(&g_portal);
  if (p != 2) return p;
  size_t n = strlen(h);
  if (n && h[n - 1] == '.') n--;
  int yes = 0;
  mutex_lock(&g_portal_mx);
  for (int i = 0; i < g_portal_n && !yes; i++) {
    size_t m = strlen(g_portal_names[i]), k = 0;
    if (m == 0 || n < m || (n > m && h[n - m - 1] != '.')) continue;
    while (k < m && tolower((unsigned char)h[n - m + k]) == g_portal_names[i][k]) k++;
    yes = k == m;
  }
  mutex_unlock(&g_portal_mx);
  return yes;
}

void doh_portal(int on, const char *names) {
  if (!g_init) doh_init(NULL, NULL);
  int listed = 0;
  atomic_store(&g_portal, 0);
  mutex_lock(&g_portal_mx);
  g_portal_n = 0;
  for (const char *p = on && names ? names : ""; *p;) {
    while (*p == ' ') p++;
    size_t l = strcspn(p, " ");
    if (l == 0) break;
    listed = 1;
    if (l < sizeof(g_portal_names[0]) && g_portal_n < PORTAL_NAMES) {
      for (size_t i = 0; i < l; i++) g_portal_names[g_portal_n][i] = (char)tolower((unsigned char)p[i]);
      g_portal_names[g_portal_n++][l] = 0;
    }
    p += l;
  }
  mutex_unlock(&g_portal_mx);
  doh_clear_cache();   /* what the sign-in page's DNS said is no site's address, and the other way round */
  if (on) atomic_store(&g_portal, listed ? 2 : 1);
}

void doh_init(const char *doh_host, const char *doh_ip) {
  (void)doh_host; (void)doh_ip;
  if (!g_init) { mutex_init(&g_cache_mx); mutex_init(&g_portal_mx); g_init = 1; }
}

void doh_clear_cache(void) {
  if (!g_init) return;
  mutex_lock(&g_cache_mx);
  memset(g_cache, 0, sizeof(g_cache));
  g_plain_dead_until = 0;   /* a new network: its resolvers are asked again */
  g_fwd_dead_until = 0;     /* and encrypted DNS waited for again */
  memset(g_nx, 0, sizeof(g_nx));
  mutex_unlock(&g_cache_mx);
}

static uint32_t ttl_clamp(uint32_t ttl) {
  if (ttl < TTL_MIN_S) return TTL_MIN_S;
  if (ttl > TTL_MAX_S) return TTL_MAX_S;
  return ttl;
}

static int addr_len(int family) { return family == AF_INET6 ? 16 : 4; }

/* Build the sockaddr for a stored address. */
static socklen_t addr_out(int family, const uint8_t *a, uint16_t port, struct sockaddr_storage *out) {
  memset(out, 0, sizeof(*out));
  if (family == AF_INET6) {
    struct sockaddr_in6 *s = (struct sockaddr_in6 *)out;
    s->sin6_family = AF_INET6; s->sin6_port = htons(port);
    memcpy(&s->sin6_addr, a, 16);
    return (socklen_t)sizeof(*s);
  }
  struct sockaddr_in *s = (struct sockaddr_in *)out;
  s->sin_family = AF_INET; s->sin_port = htons(port);
  memcpy(&s->sin_addr, a, 4);
  return (socklen_t)sizeof(*s);
}

/* The set a name's answers of one family live in (FNV-1a). */
static cache_entry *cache_set(const char *name, int family) {
  uint32_t h = 2166136261u;
  for (const unsigned char *p = (const unsigned char *)name; *p; p++) { h ^= *p; h *= 16777619u; }
  h ^= (uint32_t)family; h *= 16777619u;
  return g_cache[h & (CACHE_SETS - 1)];
}

/* The name's answer: within its TTL, or with stale_ok up to STALE_S past
 * it; *stale (if given) says which. Caller holds g_cache_mx. */
static cache_entry *cache_find(const char *name, int family, int stale_ok, int *stale) {
  uint64_t t = now_ms();
  cache_entry *set = cache_set(name, family);
  for (int i = 0; i < CACHE_WAYS; i++) {
    cache_entry *e = &set[i];
    if (!e->used || e->naddr <= 0 || e->family != family || strcmp(e->name, name) != 0) continue;
    if (stale) *stale = e->expires <= t;
    if (e->expires > t || (stale_ok && t - e->expires <= (uint64_t)STALE_S * 1000)) return e;
    return NULL;
  }
  return NULL;
}

/* Caller holds g_cache_mx. */
static void cache_put(const char *name, int family, uint8_t (*addrs)[16], int n, uint32_t ttl) {
  if (n <= 0) return;
  if (n > DOH_MAX_ADDRS) n = DOH_MAX_ADDRS;
  uint64_t t = now_ms();
  cache_entry *set = cache_set(name, family);
  int slot = -1, victim = 0;
  uint64_t oldest = (uint64_t)-1;
  /* The name's own entry first, so a fresh answer replaces the old one
   * instead of sitting next to it; else a free slot; else the one that
   * expired longest ago or is closest to expiring. */
  for (int i = 0; i < CACHE_WAYS; i++)
    if (set[i].used && set[i].family == family && strcmp(set[i].name, name) == 0) { slot = i; break; }
  for (int i = 0; i < CACHE_WAYS && slot < 0; i++) {
    if (!set[i].used) { slot = i; break; }
    if (set[i].expires < oldest) { oldest = set[i].expires; victim = i; }
  }
  if (slot < 0) slot = victim;
  cache_entry *e = &set[slot];
  memset(e, 0, sizeof(*e));
  strncpy(e->name, name, sizeof(e->name) - 1);
  e->family = family;
  memcpy(e->addr, addrs, (size_t)n * 16);
  e->naddr = n;
  e->expires = t + (uint64_t)ttl_clamp(ttl) * 1000;
  e->used = 1;
}

/* An address of this name could not be connected to. Take it out of the
 * cached answer, so the next connection starts with one that may work instead
 * of waiting out the same timeout again; once none are left the name is looked
 * up afresh. */
void doh_forget(const char *name, const struct sockaddr_storage *sa) {
  if (!g_init || !name || !sa) return;
  int family = sa->ss_family;
  const uint8_t *a;
  if (family == AF_INET) a = (const uint8_t *)&((const struct sockaddr_in *)sa)->sin_addr;
  else if (family == AF_INET6) a = (const uint8_t *)&((const struct sockaddr_in6 *)sa)->sin6_addr;
  else return;
  mutex_lock(&g_cache_mx);
  cache_entry *e = cache_find(name, family, 1, NULL);
  if (e) {
    for (int i = 0; i < e->naddr; i++) {
      if (memcmp(e->addr[i], a, (size_t)addr_len(family)) != 0) continue;
      memmove(e->addr[i], e->addr[i + 1], (size_t)(e->naddr - i - 1) * 16);
      e->naddr--;
      break;
    }
    if (e->naddr <= 0) e->used = 0;
  }
  mutex_unlock(&g_cache_mx);
}

/* ── bogon / block-page filtering ───────────────────────────────────────── */
static int is_bogon_v4(uint32_t ip /*host order*/) {
  uint8_t a = (ip >> 24) & 0xff, b = (ip >> 16) & 0xff;
  if (a == 0 || a == 10 || a == 127) return 1;
  if (a == 169 && b == 254) return 1;
  if (a == 172 && b >= 16 && b <= 31) return 1;
  if (a == 192 && b == 168) return 1;
  if (a == 100 && b >= 64 && b <= 127) return 1;
  if (a >= 224) return 1;                 /* multicast / reserved */
  if (ip == 0xFFFFFFFFu) return 1;
  return 0;
}

/* The private and shared ranges a LAN, an intranet or a carrier hands out:
 * 10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10. Bogons too (a censor
 * answers with them), but a real answer for a name only the local network
 * knows. */
static int is_private_v4(uint32_t ip /*host order*/) {
  uint8_t a = (ip >> 24) & 0xff, b = (ip >> 16) & 0xff;
  return a == 10 || (a == 172 && b >= 16 && b <= 31) || (a == 192 && b == 168) ||
         (a == 169 && b == 254) || (a == 100 && b >= 64 && b <= 127);
}

/* Known ISP block-page / sinkhole addresses (host order). DNS-based censorship
 * answers blocked names with one of these instead of a bogon, so they must be
 * rejected like bogons. Seeded with Turk Telekom's; the app passes the full
 * list (electron/censor-fingerprints.js) with --block-ip, so it can grow
 * without touching the engine. */
#define MAX_BLOCK_IPS 512
static uint32_t g_block_ips[MAX_BLOCK_IPS] = {
  0xC3AFFE02u, /* 195.175.254.2  — TTNET block page */
};
static int g_block_n = 1;

/* The same for IPv6. Iran's answers blocked names with 2001:4188:2:600:
 * 10:10:34:34 to :36 (10.10.34.34 to .36 written in the address) as well:
 * on a network with IPv6, where encrypted DNS is blocked and plain DNS is
 * the fallback, those were taken for the site's own address, and connections
 * went to the block page instead of the techniques or Tor (MCI's mobile data,
 * "no app opens"). */
#define MAX_BLOCK_IPS6 64
static uint8_t g_block6[MAX_BLOCK_IPS6][16] = {
  { 0x20,0x01,0x41,0x88,0x00,0x02,0x06,0x00,0x00,0x10,0x00,0x10,0x00,0x34,0x00,0x34 },
  { 0x20,0x01,0x41,0x88,0x00,0x02,0x06,0x00,0x00,0x10,0x00,0x10,0x00,0x34,0x00,0x35 },
  { 0x20,0x01,0x41,0x88,0x00,0x02,0x06,0x00,0x00,0x10,0x00,0x10,0x00,0x34,0x00,0x36 },
};
static int g_block6_n = 3;

static int is_blockpage_v6(const uint8_t a[16]) {
  for (int i = 0; i < g_block6_n; i++) if (memcmp(g_block6[i], a, 16) == 0) return 1;
  /* An IPv4 block page written as IPv6 (::ffff:a.b.c.d, 64:ff9b::a.b.c.d). */
  static const uint8_t mapped[12] = { 0,0,0,0,0,0,0,0,0,0,0xff,0xff };
  static const uint8_t nat64[12] = { 0,0x64,0xff,0x9b,0,0,0,0,0,0,0,0 };
  if (memcmp(a, mapped, 12) == 0 || memcmp(a, nat64, 12) == 0) {
    uint32_t ip = ((uint32_t)a[12] << 24) | ((uint32_t)a[13] << 16) | ((uint32_t)a[14] << 8) | a[15];
    for (int i = 0; i < g_block_n; i++) if (g_block_ips[i] == ip) return 1;
  }
  return 0;
}

/* Addresses no public name has: unspecified, link-local (fe80::/10),
 * unique-local (fc00::/7, a LAN's), multicast, and an IPv4 bogon written as
 * IPv6 (::ffff:10.0.0.1). A censor answers with them, as with IPv4 bogons.
 * Loopback (::1, ::ffff:127.x) is not among them: no censor answers with it,
 * and it is where a developer's own override and the tests point a name. */
static int is_bogon_v6(const uint8_t a[16]) {
  static const uint8_t zero[16] = { 0 };
  if (memcmp(a, zero, 16) == 0) return 1;
  if (a[0] == 0xfe && (a[1] & 0xc0) == 0x80) return 1;
  if ((a[0] & 0xfe) == 0xfc) return 1;
  if (a[0] == 0xff) return 1;
  static const uint8_t mapped[12] = { 0,0,0,0,0,0,0,0,0,0,0xff,0xff };
  if (memcmp(a, mapped, 12) == 0) {
    uint32_t ip = ((uint32_t)a[12] << 24) | ((uint32_t)a[13] << 16) | ((uint32_t)a[14] << 8) | a[15];
    return (ip >> 24) != 127 && is_bogon_v4(ip);
  }
  return 0;
}

/* A LAN's own IPv6 (link-local, unique-local): bogons, but a real answer for
 * a name only the local network knows. */
static int is_private_v6(const uint8_t a[16]) {
  return (a[0] == 0xfe && (a[1] & 0xc0) == 0x80) || (a[0] & 0xfe) == 0xfc;
}

int doh_ipv6_is_blockpage(const uint8_t a[16]) {
  return is_blockpage_v6(a);
}

void doh_add_block_ip(const char *ip) {
  struct in_addr a;
  struct in6_addr a6;
  if (inet_pton(AF_INET6, ip, &a6) == 1) {
    for (int i = 0; i < g_block6_n; i++) if (memcmp(g_block6[i], &a6, 16) == 0) return;
    if (g_block6_n < MAX_BLOCK_IPS6) memcpy(g_block6[g_block6_n++], &a6, 16);
    return;
  }
  if (inet_pton(AF_INET, ip, &a) != 1) return;
  uint32_t h = ntohl(a.s_addr);
  for (int i = 0; i < g_block_n; i++) if (g_block_ips[i] == h) return;
  if (g_block_n < MAX_BLOCK_IPS) g_block_ips[g_block_n++] = h;
}

static int is_blockpage_v4(uint32_t ip /*host order*/) {
  for (int i = 0; i < g_block_n; i++) if (g_block_ips[i] == ip) return 1;
  return 0;
}

/* A known block page: the built-in one and every address the app passed with
 * --block-ip. Only these. 0.0.0.0 and 127.0.0.0/8 are left out on purpose:
 * they are what a hosts-file ad blocker, Pi-hole, AdGuard Home or NextDNS in
 * null-IP mode, a malware sinkhole or a developer's own override answer with,
 * and those are the user's decisions, not a censor's. Narrower than the bogon
 * set for the same reason — 192.168.1.1 is a real destination when a client
 * asks for it directly. */
int doh_ipv4_is_blockpage(uint32_t ip /*host order*/) {
  return is_blockpage_v4(ip);
}

/* The same for an IPv4 address (host order): a plain-HTTP reply pointing
 * there is a filter's (engine.c, http_reply_blocked). */
int doh_addr_v4_is_block(uint32_t ip /*host order*/) {
  return is_bogon_v4(ip) || is_blockpage_v4(ip);
}

/* True if a resolved address is a censorship answer (block page or bogon). */
int doh_addr_is_block(const struct sockaddr_storage *sa) {
  if (sa->ss_family == AF_INET6) {
    const uint8_t *a = (const uint8_t *)&((const struct sockaddr_in6 *)sa)->sin6_addr;
    return is_bogon_v6(a) || is_blockpage_v6(a);
  }
  if (sa->ss_family != AF_INET) return 0;
  uint32_t ip = ntohl(((const struct sockaddr_in *)sa)->sin_addr.s_addr);
  return is_bogon_v4(ip) || is_blockpage_v4(ip);
}

/* Is an address the system resolver gave refused? Every bogon and block
 * page, as doh_addr_is_block(); with trusted (a name doh_local_name() calls
 * local, and only such a name) only a block page and what no connection can
 * use: 0.0.0.0/8, loopback, multicast and reserved. A public name answered
 * only with a private address is refused: that is a censor's answer, or a
 * page pointing a public name at the LAN (DNS rebinding). */
static int sys_answer_refused(const struct sockaddr_storage *sa, int trusted) {
  if (!trusted) return doh_addr_is_block(sa);
  if (sa->ss_family == AF_INET6) {
    const uint8_t *a = (const uint8_t *)&((const struct sockaddr_in6 *)sa)->sin6_addr;
    return is_blockpage_v6(a) || (is_bogon_v6(a) && !is_private_v6(a));
  }
  if (sa->ss_family != AF_INET) return 0;
  uint32_t ip = ntohl(((const struct sockaddr_in *)sa)->sin_addr.s_addr);
  return is_blockpage_v4(ip) || (is_bogon_v4(ip) && !is_private_v4(ip));
}

/* Optional local DoH forwarder (127.0.0.1:port), tried before public UDP. */
static char     g_fwd_ip[64] = "";
static uint16_t g_fwd_port = 0;
void doh_set_local(const char *ip, int port) {
  if (!ip || port <= 0 || port > 65535) { g_fwd_ip[0] = 0; g_fwd_port = 0; return; }
  strncpy(g_fwd_ip, ip, sizeof(g_fwd_ip) - 1); g_fwd_ip[sizeof(g_fwd_ip) - 1] = 0;
  g_fwd_port = (uint16_t)port;
}

static _Atomic int g_strict = 0;
void doh_set_strict(int on) { atomic_store(&g_strict, on ? 1 : 0); }
int doh_strict(void) { return atomic_load(&g_strict) && g_fwd_port; }

/* Names encrypted DNS said do not exist (NXDOMAIN), for a while. Nobody on
 * the path can forge that answer, so the last way out has nothing to add for
 * such a name: Tor would only be started for it (a phone maker's telemetry
 * name, retired a while ago, started Tor at every Start on OPPO phones). The
 * plaintext resolvers' "no such name" is not kept: that is what an injector
 * forges to make a site vanish. */

static void nx_put(const char *name) {
  if (!name || strlen(name) >= sizeof(g_nx[0].name)) return;
  mutex_lock(&g_cache_mx);
  int slot = 0;
  for (int i = 0; i < NX_SLOTS; i++) {
    if (g_nx[i].name[0] && strcmp(g_nx[i].name, name) == 0) { slot = i; break; }
    if (g_nx[i].t < g_nx[slot].t) slot = i;
  }
  snprintf(g_nx[slot].name, sizeof(g_nx[slot].name), "%s", name);
  g_nx[slot].t = now_ms();
  mutex_unlock(&g_cache_mx);
}

int doh_no_such_name(const char *name) {
  if (!g_init || !name || !name[0]) return 0;
  int yes = 0;
  mutex_lock(&g_cache_mx);
  uint64_t now = now_ms();   /* under the lock, so no entry is newer than it */
  for (int i = 0; i < NX_SLOTS; i++)
    if (g_nx[i].name[0] && strcmp(g_nx[i].name, name) == 0) { yes = now - g_nx[i].t < NX_TTL_MS; break; }
  mutex_unlock(&g_cache_mx);
  return yes;
}

int doh_local_addr(struct sockaddr_in *out) {
  if (!g_fwd_port) return -1;
  memset(out, 0, sizeof(*out));
  out->sin_family = AF_INET;
  out->sin_port = htons(g_fwd_port);
  return inet_pton(AF_INET, g_fwd_ip, &out->sin_addr) == 1 ? 0 : -1;
}

int doh_local_name(const char *h) {
  static const char *const SUFFIX[] = {
    ".localhost", ".local", ".test", ".invalid", ".internal", ".lan", ".home.arpa", NULL
  };
  if (!h || !h[0]) return 0;
  if (portal_name(h)) return 1;
  size_t n = strlen(h);
  if (h[n - 1] == '.') n--;                /* "router.", "nas.lan.": the same names */
  if (n == 0) return 0;
  if (!memchr(h, '.', n)) return 1;        /* "localhost", "router", ... */
  for (int i = 0; SUFFIX[i]; i++) {
    size_t m = strlen(SUFFIX[i]), k = 0;
    if (n < m) continue;
    for (; k < m; k++) {
      char c = h[n - m + k];
      if (c >= 'A' && c <= 'Z') c = (char)(c + 32);
      if (c != SUFFIX[i][k]) break;
    }
    if (k == m) return 1;
  }
  return 0;
}

/* ── DNS wire format ────────────────────────────────────────────────────── */
/* A spoofed reply only has to match the query id, so that id must not be
 * guessable. Derived from the clock it would be: an attacker who knows roughly
 * when the lookup happened can enumerate a handful of candidates. */
static uint16_t dns_query_id(void) {
  uint16_t v = 0;
#ifdef _WIN32
  unsigned int r = 0;
  if (rand_s(&r) == 0) v = (uint16_t)r;
#else
  FILE *f = fopen("/dev/urandom", "rb");
  if (f) { unsigned char b[2]; if (fread(b, 1, 2, f) == 2) v = (uint16_t)((b[0] << 8) | b[1]); fclose(f); }
#endif
  if (v == 0) {
    /* Nothing better available: still mix several changing sources rather
     * than leaning on the clock alone. */
    static _Atomic unsigned counter;
    unsigned c = atomic_fetch_add(&counter, 0x9e37u) + 1u;
    uint64_t t = now_ms();
    v = (uint16_t)((t ^ (t >> 17) ^ (uintptr_t)&counter ^ (c * 2654435761u)) & 0xffff);
  }
  return v;
}

static int dns_build(uint8_t *q, const char *name, uint16_t id, int type) {
  int p = 0;
  q[p++] = id >> 8; q[p++] = id & 0xff;
  q[p++] = 0x01; q[p++] = 0x00;   /* RD */
  q[p++] = 0; q[p++] = 1;         /* qdcount */
  q[p++] = 0; q[p++] = 0;
  q[p++] = 0; q[p++] = 0;
  q[p++] = 0; q[p++] = 0;
  const char *s = name;
  while (*s) {
    const char *dot = strchr(s, '.');
    int l = dot ? (int)(dot - s) : (int)strlen(s);
    if (l <= 0 || l > 63) return -1;
    if (p - 12 + 1 + l + 1 > 255) return -1;   /* no name is longer (RFC 1035), and q is 512 bytes */
    q[p++] = (uint8_t)l;
    memcpy(q + p, s, l); p += l;
    if (!dot) break;
    s = dot + 1;
  }
  q[p++] = 0;
  q[p++] = type >> 8; q[p++] = type & 0xff;
  q[p++] = 0; q[p++] = 1;         /* IN */
  return p;
}

/* dns_parse: 0 with at least one usable address, DNS_NODATA when the answer
 * is valid but holds no usable record of that type (e.g. a name without
 * AAAA), DNS_NXDOMAIN when the name does not exist, -1 when the reply is
 * unusable. */
#define DNS_NODATA   (-2)
#define DNS_NXDOMAIN (-3)
/* As DNS_NODATA, but what was left out was a private address (is_private_v4):
 * the name is published with one. */
#define DNS_PRIVATE  (-4)
/* "Server failure" (SERVFAIL): the resolver could not get an answer it
 * trusts. A validating one says it for a name whose signatures do not check
 * out (DNSSEC), and for a name whose own servers do not answer. */
#define DNS_SERVFAIL (-5)
/* The forwarder's "no route" (DOH_NOROUTE_OPT, doh.h): it has no answer for
 * now, and the next resolver is asked at once. */
#define DNS_NOROUTE  (-6)
/* Does this reply echo the question we sent? A reply carrying someone else's
 * question is not an answer to ours, however well-formed it looks. */
static int dns_question_matches(const uint8_t *r, int len, const uint8_t *q, int qlen) {
  if (len < 12 || qlen < 12) return 0;
  if (((r[4] << 8) | r[5]) != 1) return 0;          /* exactly one question */
  int i = 12, j = 12;                                /* compare name, type, class */
  while (i < len && j < qlen) {
    uint8_t a = r[i], b = q[j];
    if ((a & 0xc0) || (b & 0xc0)) return 0;          /* no compression in a question */
    if (a != b) return 0;
    if (a == 0) { i++; j++; break; }
    if (i + 1 + a > len || j + 1 + b > qlen) return 0;
    for (int k = 1; k <= a; k++) {
      uint8_t ca = r[i + k], cb = q[j + k];
      if (ca >= 'A' && ca <= 'Z') ca = (uint8_t)(ca + 32);
      if (cb >= 'A' && cb <= 'Z') cb = (uint8_t)(cb + 32);
      if (ca != cb) return 0;
    }
    i += 1 + a; j += 1 + b;
  }
  if (i + 4 > len || j + 4 > qlen) return 0;
  return memcmp(r + i, q + j, 4) == 0;               /* qtype and qclass */
}

/* Skip a (possibly compressed) name; returns the offset after it, or -1. */
static int dns_skip_name(const uint8_t *r, int len, int p) {
  while (p < len) {
    uint8_t l = r[p];
    if (l == 0) return p + 1;
    if ((l & 0xc0) == 0xc0) return p + 2 <= len ? p + 2 : -1;   /* a pointer ends the name */
    if (l & 0xc0) return -1;                                     /* reserved label types */
    p += 1 + l;
  }
  return -1;
}

/* A refusal that carries DOH_NOROUTE_OPT in an OPT record of its additional
 * section: the forwarder's "no route" (doh.h), and nothing else's. */
static int dns_noroute(const uint8_t *r, int len) {
  if (len < 12 || !(r[2] & 0x80) || (r[3] & 0x0f) != 5) return 0;
  int qd = (r[4] << 8) | r[5];
  int rest = ((r[6] << 8) | r[7]) + ((r[8] << 8) | r[9]);   /* answer and authority records */
  int ar = (r[10] << 8) | r[11];
  int p = 12;
  for (int i = 0; i < qd; i++) {
    p = dns_skip_name(r, len, p);
    if (p < 0 || p + 4 > len) return 0;
    p += 4;
  }
  for (int i = 0; i < rest + ar; i++) {
    p = dns_skip_name(r, len, p);
    if (p < 0 || p + 10 > len) return 0;
    int type = (r[p] << 8) | r[p + 1];
    int rdlen = (r[p + 8] << 8) | r[p + 9];
    int rd = p + 10;
    if (rd + rdlen > len) return 0;
    if (i >= rest && type == 41) {
      for (int o = rd; o + 4 <= rd + rdlen; o += 4 + ((r[o + 2] << 8) | r[o + 3]))
        if (((r[o] << 8) | r[o + 1]) == DOH_NOROUTE_OPT) return 1;
    }
    p = rd + rdlen;
  }
  return 0;
}

int doh_reply_noroute(const uint8_t *r, int len) { return r && dns_noroute(r, len); }

/* Every usable A (or AAAA) record of the answer, in the order given, up to
 * `max`, and the smallest TTL among them. A name usually has several
 * addresses, and the first one being down or unreachable from here is common
 * enough (a CDN node, an IPv6 route that is not there) that dialling only the
 * first would fail sites that work. Records pointing at a bogon or a known
 * block page are left out, since that is how DNS censorship answers. */
static int dns_parse(const uint8_t *r, int len, int want6,
                     uint8_t (*addrs)[16], int max, int *naddr, uint32_t *min_ttl) {
  *naddr = 0;
  if (min_ttl) *min_ttl = 0;
  if (len < 12) return -1;
  int qd = (r[4] << 8) | r[5];
  int an = (r[6] << 8) | r[7];
  /* NXDOMAIN is an answer, not a broken reply: treated as unusable, every
   * lookup of a name that does not exist sat out each resolver's whole
   * timeout, so a mistyped or dead host took tens of seconds to fail. A
   * server failure is told apart: from a plaintext resolver it means "ask the
   * next", as any other error code does, but from the forwarder it is the
   * answer (doh_resolve_all). */
  if ((r[3] & 0x0f) == 3) return DNS_NXDOMAIN;
  if ((r[3] & 0x0f) == 2) return DNS_SERVFAIL;
  if (dns_noroute(r, len)) return DNS_NOROUTE;
  if ((r[3] & 0x0f) != 0) return -1;
  int p = 12;
  for (int i = 0; i < qd; i++) {
    p = dns_skip_name(r, len, p);
    if (p < 0 || p + 4 > len) return -1;
    p += 4;
  }
  int wtype = want6 ? 28 : 1;
  uint32_t ttl_lo = 0xffffffffu;
  int damaged = 0, private = 0;
  for (int i = 0; i < an && *naddr < max; i++) {
    p = dns_skip_name(r, len, p);
    /* A damaged record ends the walk; what was read before it stands. */
    if (p < 0 || p + 10 > len) { damaged = 1; break; }
    int type = (r[p] << 8) | r[p + 1];
    uint32_t ttl = ((uint32_t)r[p + 4] << 24) | ((uint32_t)r[p + 5] << 16) |
                   ((uint32_t)r[p + 6] << 8) | (uint32_t)r[p + 7];
    int rdlen = (r[p + 8] << 8) | r[p + 9];
    int rdata = p + 10;
    if (rdata + rdlen > len) { damaged = 1; break; }
    p = rdata + rdlen;
    if (type != wtype) continue;
    if (!want6 && rdlen == 4) {
      uint32_t ip = ((uint32_t)r[rdata] << 24) | ((uint32_t)r[rdata+1] << 16) |
                    ((uint32_t)r[rdata+2] << 8) | (uint32_t)r[rdata+3];
      if (is_bogon_v4(ip) || is_blockpage_v4(ip)) {
        if (is_private_v4(ip) && !is_blockpage_v4(ip)) private = 1;
        continue;
      }
    } else if (want6 && rdlen == 16) {
      if (is_bogon_v6(r + rdata) || is_blockpage_v6(r + rdata)) {
        if (is_private_v6(r + rdata)) private = 1;
        continue;
      }
    } else {
      continue;
    }
    int dup = 0;
    for (int k = 0; k < *naddr; k++) if (memcmp(addrs[k], r + rdata, (size_t)rdlen) == 0) dup = 1;
    if (dup) continue;
    memset(addrs[*naddr], 0, 16);
    memcpy(addrs[*naddr], r + rdata, (size_t)rdlen);
    (*naddr)++;
    if (ttl < ttl_lo) ttl_lo = ttl;
  }
  /* "Did not fit" (TC) with no address in it says nothing about the name:
   * it was read as "no such record", and nobody else was asked. */
  if (*naddr == 0 && (r[2] & 0x02)) return -1;
  if (*naddr == 0) return damaged ? -1 : private ? DNS_PRIVATE : DNS_NODATA;
  if (min_ttl) *min_ttl = ttl_lo;
  return 0;
}

/* One question to one resolver over UDP: asked once (udp_ask_open), its
 * replies read for as long as the caller chooses (udp_ask_wait, which may be
 * called again later on the same question), then let go (udp_ask_close). */
typedef struct {
  sock_t             s;
  struct sockaddr_in to;
  uint8_t            q[512];
  int                qlen;
  uint16_t           id;
  int                want6;
  uint64_t           again_at;   /* the forwarder's: asked once more then, if still unanswered (fwd_late) */
  int                is_fwd;     /* the forwarder on this machine, not a resolver out there */
  uint64_t           gone_since; /* when its port was first found shut; 0: not */
} udp_ask;

static void udp_ask_close(udp_ask *a) {
  if (a->s != SOCK_INVALID) { sock_close(a->s); a->s = SOCK_INVALID; }
}

static int udp_ask_open(udp_ask *a, const char *resolver, uint16_t rport, const char *name, int want6) {
  memset(a, 0, sizeof(*a));
  a->s = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
  if (a->s == SOCK_INVALID) return -1;
  a->want6 = want6;
  a->to.sin_family = AF_INET;
  a->to.sin_port = htons(rport);
  if (inet_pton(AF_INET, resolver, &a->to.sin_addr) != 1) { udp_ask_close(a); return -1; }

  /* Bind the socket to this one peer. The kernel then drops datagrams from
   * anywhere else before they ever reach us, which is a stronger filter than
   * checking the sender afterwards — and it means a process on this machine
   * cannot answer our lookups. */
  if (connect(a->s, (struct sockaddr *)&a->to, sizeof(a->to)) != 0) { udp_ask_close(a); return -1; }

  a->id = dns_query_id();
  a->qlen = dns_build(a->q, name, a->id, want6 ? 28 : 1);
  if (a->qlen < 0) { udp_ask_close(a); return -1; }
  if (send(a->s, (const char *)a->q, a->qlen, 0) < 0) { udp_ask_close(a); return -1; }
  /* Replies are read only once the socket says one is there, and a read
   * must never block past that (a datagram dropped for a bad checksum after
   * the socket said so). */
  sock_set_nonblock(a->s, 1);
  return 0;
}

/* The same question once more, on the same socket and with the same id: an
 * answer to either is taken. */
static void udp_ask_again(udp_ask *a) {
  if (a->s != SOCK_INVALID) send(a->s, (const char *)a->q, a->qlen, 0);
}

/* Read the replies for up to timeout_ms; the first one with a usable
 * (non-bogon) address wins. Returns as dns_parse does, and -1 when nothing
 * usable came (yet): the question stays open for another wait. */
static int udp_ask_wait(udp_ask *a, int timeout_ms, uint8_t (*addrs)[16], int *naddr, uint32_t *ttl) {
  if (a->s == SOCK_INVALID) return -1;
  uint64_t deadline = now_ms() + (uint64_t)(timeout_ms > 0 ? timeout_ms : 0);
  int rc = -1;
  for (;;) {
    /* One reading of the clock for both: read twice, the second could be past
     * the deadline the first was not, and the difference would wrap. A wait
     * of 0 still takes what has already arrived. */
    uint64_t t = now_ms();
    int left = t >= deadline ? 0 : (int)(deadline - t);
    int w = sock_wait_readable(a->s, left);
    if (w <= 0) break;
    uint8_t r[1500];
    struct sockaddr_in from; socklen_t fl = sizeof(from);
    int n = recvfrom(a->s, (char *)r, sizeof(r), 0, (struct sockaddr *)&from, &fl);
    if (n < 0 && sock_errno() == SE_UDP_REFUSED) {
      /* Nothing listens there: no answer will come. A resolver out there is
       * given up at once (its whole wait used to be sat out). Our forwarder
       * may only be starting again: it is asked anew for a moment, so that a
       * name is not shown to the plaintext resolvers for a gap that short. */
      if (!a->is_fwd || left == 0) break;
      t = now_ms();
      if (!a->gone_since) a->gone_since = t;
      if (t - a->gone_since >= FWD_GONE_MS || t >= deadline) break;
      sleep_ms(100);
      udp_ask_again(a);
      continue;
    }
    if (n < 12) { if (left == 0) break; continue; }
    if (!(r[2] & 0x80)) { if (left == 0) break; continue; }                          /* a question, not an answer */
    if (((r[0] << 8) | r[1]) != a->id) { if (left == 0) break; continue; }          /* id mismatch = spoof */
    if (from.sin_addr.s_addr != a->to.sin_addr.s_addr) { if (left == 0) break; continue; } /* wrong source */
    if (from.sin_port != a->to.sin_port) { if (left == 0) break; continue; }        /* right host, wrong port */
    if (!dns_question_matches(r, n, a->q, a->qlen)) { if (left == 0) break; continue; } /* answers something else */
    int pr = dns_parse(r, n, a->want6, addrs, DOH_MAX_ADDRS, naddr, ttl);
    if (pr == 0) { rc = 0; break; }
    /* "No route": no answer is coming soon; the caller goes on at once. */
    if (pr == DNS_NOROUTE) { if (rc == -1) rc = pr; break; }
    /* "No such record" (or name): don't sit out the whole window, but leave a
     * short grace period in case it was a forged reply racing the real one.
     * Longer for "no such name", the answer an injector would forge to make a
     * site vanish. A server failure too: waiting out the window for another
     * reply only kept the next resolver waiting for seconds. */
    if ((pr == DNS_NODATA || pr == DNS_NXDOMAIN || pr == DNS_PRIVATE || pr == DNS_SERVFAIL) && rc == -1) {
      rc = pr;
      uint64_t grace = now_ms() + (pr == DNS_NXDOMAIN ? 600 : 250);
      if (grace < deadline) deadline = grace;
    }
    if (left == 0) break;
  }
  return rc;
}

/* Query one resolver over UDP; collect replies within the window and return
 * the first one that carries a usable (non-bogon) address. */
static int query_udp_at(const char *resolver, uint16_t rport, int timeout_ms,
                        const char *name, int want6,
                        uint8_t (*addrs)[16], int *naddr, uint32_t *ttl) {
  udp_ask a;
  if (udp_ask_open(&a, resolver, rport, name, want6) != 0) return -1;
  int rc = udp_ask_wait(&a, timeout_ms, addrs, naddr, ttl);
  udp_ask_close(&a);
  return rc;
}

/* Hand out up to `max` cached addresses with the port filled in. Caller holds
 * g_cache_mx. */
static int cache_copy(const cache_entry *e, uint16_t port, struct sockaddr_storage *out,
                      socklen_t *outlen, int max) {
  int n = e->naddr < max ? e->naddr : max;
  for (int i = 0; i < n; i++) outlen[i] = addr_out(e->family, e->addr[i], port, &out[i]);
  return n;
}

static int answer(const char *name, uint16_t port, int family, uint8_t (*addrs)[16], int n,
                  uint32_t ttl, struct sockaddr_storage *out, socklen_t *outlen, int max) {
  if (!portal_name(name)) {
    mutex_lock(&g_cache_mx);
    cache_put(name, family, addrs, n, ttl);
    mutex_unlock(&g_cache_mx);
  }
  if (n > max) n = max;
  for (int i = 0; i < n; i++) outlen[i] = addr_out(family, addrs[i], port, &out[i]);
  return n;
}

/* What a reply from the forwarder says about it (r as udp_ask_wait returns):
 * its "no route", that the next names are not to wait for it (FWD_DEAD_MS);
 * any answer at all, "no such name" too, that it reaches encrypted DNS
 * again. Nothing (-1) says nothing. */
static void fwd_heard(int r) {
  if (r == -1) return;
  mutex_lock(&g_cache_mx);
  g_fwd_dead_until = r == DNS_NOROUTE ? now_ms() + FWD_DEAD_MS : 0;
  mutex_unlock(&g_cache_mx);
}

/* The forwarder's answer to a question it did not answer in time, if it has
 * come within wait_ms: 1 with addresses (the encrypted answer, taken over
 * any other), 2 when it says the name has no usable address of this family
 * or that the server failed (believed, as at first), 0 for nothing yet. The
 * question is let go once the forwarder has answered at all; its "no route"
 * is no answer (one may follow), and the question is asked once more at
 * again_at if it is still unanswered then. */
static int fwd_late(udp_ask *fwd, int wait_ms, uint8_t (*addrs)[16], int *n, uint32_t *ttl) {
  uint64_t end = now_ms() + (uint64_t)(wait_ms > 0 ? wait_ms : 0);
  while (fwd->s != SOCK_INVALID) {
    uint64_t t = now_ms();
    if (fwd->again_at && t >= fwd->again_at) { fwd->again_at = 0; udp_ask_again(fwd); }
    uint64_t until = fwd->again_at && fwd->again_at < end ? fwd->again_at : end;
    int r = udp_ask_wait(fwd, t < until ? (int)(until - t) : 0, addrs, n, ttl);
    fwd_heard(r);
    if (r == -1) { if (until >= end) return 0; continue; }
    if (r == DNS_NOROUTE) continue;
    udp_ask_close(fwd);
    if (r == 0) return 1;
    if (r == DNS_NODATA || r == DNS_PRIVATE || r == DNS_SERVFAIL) return 2;
    return 0;   /* no such name: what follows may still know it */
  }
  return 0;
}

/* Everything after the forwarder: the public resolvers over UDP/53, then the
 * system's. fwd: the forwarder's question while it is still open; its late
 * answer is looked for before each of them, and taken first. */
static int resolve_fallback(const char *name, uint16_t port, int want6, int trusted, udp_ask *fwd,
                            struct sockaddr_storage *out, socklen_t *outlen, int max) {
  int family = want6 ? AF_INET6 : AF_INET;
  uint8_t addrs[DOH_MAX_ADDRS][16];
  int n = 0;
  uint32_t ttl = 0;
  int lr;

  /* 2. Fallback: several independent public resolvers over UDP/53. An on-path
   * injector must poison all of them identically to win. Where none of them
   * answers at all (a network that only lets its own DNS through), they are
   * skipped for a minute: otherwise every new name waits for all five to
   * time out before the system's resolver is asked. Not for a trusted name:
   * they have nothing to add. */
  int nodata = 0, nxdomain = 0, silent = 0;
  mutex_lock(&g_cache_mx);
  int plain_dead = trusted || now_ms() < g_plain_dead_until;
  mutex_unlock(&g_cache_mx);
  for (int i = 0; i < MAX_RESOLVERS && !plain_dead; i++) {
    if ((lr = fwd_late(fwd, 0, addrs, &n, &ttl)) == 1) return answer(name, port, family, addrs, n, ttl, out, outlen, max);
    if (lr == 2) return -1;
    uint64_t t0 = now_ms();
    int qr = query_udp_at(RESOLVERS[i], 53, 1500, name, want6, addrs, &n, &ttl);
    if (qr == -1 && now_ms() - t0 >= 1400) silent++;
    if (qr == 0) return answer(name, port, family, addrs, n, ttl, out, outlen, max);
    /* Two independent resolvers agree the name has no record of this type:
     * believe them (the caller then tries the other address family). */
    if ((qr == DNS_NODATA || qr == DNS_PRIVATE) && ++nodata >= 2) return -1;
    /* Two agree the name does not exist at all: the other public resolvers
     * will not know better, but the system's may — a hosts-file entry, an
     * intranet name — so that one still gets asked. */
    if (qr == DNS_NXDOMAIN && ++nxdomain >= 2) break;
  }
  if (!plain_dead && silent == MAX_RESOLVERS) {
    mutex_lock(&g_cache_mx);
    g_plain_dead_until = now_ms() + PLAIN_DEAD_MS;
    mutex_unlock(&g_cache_mx);
  }
  if ((lr = fwd_late(fwd, 0, addrs, &n, &ttl)) == 1) return answer(name, port, family, addrs, n, ttl, out, outlen, max);
  if (lr == 2) return -1;

  /* Last resort: OS resolver (may be poisoned, but better than failing). It
   * gives no TTL and it is the answer we trust least, so it is kept only for
   * the shortest time (TTL_MIN_S): enough that a page's many connections do
   * not each ask again. Its bogons are refused, unless the name is a local
   * one (doh_local_name); a known block page always is. */
  struct addrinfo hints, *res = NULL;
  memset(&hints, 0, sizeof(hints));
  hints.ai_family = family;
  hints.ai_socktype = SOCK_STREAM;
  char portstr[8]; snprintf(portstr, sizeof(portstr), "%u", port);
  if (getaddrinfo(name, portstr, &hints, &res) != 0 || !res) { if (res) freeaddrinfo(res); return -1; }
  int got = 0, keep = 0;
  uint8_t kept[DOH_MAX_ADDRS][16];
  for (struct addrinfo *ai = res; ai && got < max; ai = ai->ai_next) {
    if ((size_t)ai->ai_addrlen > sizeof(struct sockaddr_storage)) continue;
    struct sockaddr_storage cand; memset(&cand, 0, sizeof(cand));
    memcpy(&cand, ai->ai_addr, ai->ai_addrlen);
    if (sys_answer_refused(&cand, trusted)) continue;  /* OS DNS was poisoned too */
    memcpy(&out[got], &cand, sizeof(cand));
    outlen[got] = (socklen_t)ai->ai_addrlen;
    got++;
    if (keep < DOH_MAX_ADDRS && cand.ss_family == family) {
      memset(kept[keep], 0, 16);
      if (family == AF_INET) memcpy(kept[keep], &((struct sockaddr_in *)&cand)->sin_addr, 4);
      else memcpy(kept[keep], &((struct sockaddr_in6 *)&cand)->sin6_addr, 16);
      keep++;
    }
  }
  freeaddrinfo(res);
  if (keep > 0 && !portal_name(name)) {
    mutex_lock(&g_cache_mx);
    cache_put(name, family, kept, keep, TTL_MIN_S);
    mutex_unlock(&g_cache_mx);
  }
  return got > 0 ? got : -1;
}

/* A name that says its own address: Roblox's regions are called by it
 * (fra2-128-116-5-3.roblox.com is 128.116.5.3). The player opens every one of
 * them as it starts and times them, to be sent to the nearest: a DNS question
 * first, over encrypted DNS and dozens at once, was part of what it timed.
 * The address is taken from the name, and nothing is asked. Only under a site
 * known to name its servers this way: elsewhere four numbers in a name may be
 * a version, or the customer's address and not the server's. A name whose
 * address is no public one is looked up like any other. */
static const char *const OWN_ADDRESS_SITES[] = { ".roblox.com", NULL };
static int name_says_address(const char *name, uint8_t out[4]) {
  size_t n = strlen(name);
  if (n && name[n - 1] == '.') n--;
  for (int i = 0; OWN_ADDRESS_SITES[i]; i++) {
    size_t m = strlen(OWN_ADDRESS_SITES[i]), k = 0;
    if (n <= m) continue;
    while (k < m && tolower((unsigned char)name[n - m + k]) == OWN_ADDRESS_SITES[i][k]) k++;
    if (k < m) continue;
    /* <place>-a-b-c-d, the place in letters and digits only. */
    size_t p = 0, end = n - m;
    while (p < end && isalnum((unsigned char)name[p])) p++;
    if (p == 0) return 0;
    for (int o = 0; o < 4; o++) {
      if (p >= end || name[p] != '-') return 0;
      int v = 0, d = 0;
      for (p++; p < end && isdigit((unsigned char)name[p]) && d < 3; p++, d++) v = v * 10 + (name[p] - '0');
      if (d == 0 || v > 255) return 0;
      out[o] = (uint8_t)v;
    }
    if (p != end) return 0;
    uint32_t ip = ((uint32_t)out[0] << 24) | ((uint32_t)out[1] << 16) | ((uint32_t)out[2] << 8) | out[3];
    return !is_bogon_v4(ip) && !is_blockpage_v4(ip);
  }
  return 0;
}

/* A lookup of the name, the cache aside: the forwarder, then the fallbacks.
 * Its answer is cached. */
static int resolve_fresh(const char *name, uint16_t port, int want6,
                         struct sockaddr_storage *out, socklen_t *outlen, int max) {
  int family = want6 ? AF_INET6 : AF_INET;
  uint8_t addrs[DOH_MAX_ADDRS][16];
  int n = 0;
  uint32_t ttl = 0;
  /* The system resolver's private answer is believed: only for a local name. */
  int trusted = 0;

  /* 0. A name only the local network knows ("nas.lan", "router"): the public
   * resolvers would only see it and say it does not exist. */
  if (doh_local_name(name)) trusted = 1;
  if (!want6 && !trusted && name_says_address(name, addrs[0])) return answer(name, port, family, addrs, 1, 3600, out, outlen, max);

  /* 1. Real encrypted DNS via the local forwarder, if the app started one. */
  udp_ask fwd;
  memset(&fwd, 0, sizeof(fwd));
  fwd.s = SOCK_INVALID;
  uint64_t asked = 0;
  if (g_fwd_port && !trusted && udp_ask_open(&fwd, g_fwd_ip, g_fwd_port, name, want6) == 0) {
    asked = now_ms();
    /* It said a moment ago that it has no route (fwd_heard): waited for only
     * briefly, then the fallback is asked while it is still listened to. */
    mutex_lock(&g_cache_mx);
    int dead = asked < g_fwd_dead_until;
    mutex_unlock(&g_cache_mx);
    fwd.is_fwd = 1;
    int fr = udp_ask_wait(&fwd, dead ? FWD_DEAD_WAIT_MS : FWD_WAIT_MS, addrs, &n, &ttl);
    fwd_heard(fr);
    if (fr == 0) { udp_ask_close(&fwd); return answer(name, port, family, addrs, n, ttl, out, outlen, max); }
    /* It says the name has no address of this family. That is an answer, not
     * a failure, and one nobody on the path could forge: asking the plaintext
     * resolvers below as well would only show the name to whoever watches the
     * network, and wait seconds where they are blocked. The dialler asks for
     * the other family whenever a connect is slow, so this is common.
     * Or it says the name is published with only a private address. Its
     * owner may mean that, but so may an attacker who points a public name
     * at the LAN (DNS rebinding), and a private address is also what a censor
     * answers with: refused, as the plaintext resolvers' would be.
     * Or it says the server failed (DNS_SERVFAIL). The forwarder passes that
     * on only from the user's own server or when two operators of encrypted
     * DNS agree (see the forwarders): mostly a name whose DNSSEC signatures
     * are wrong. Taken for "ask the next" (issue #34), it was then asked of
     * the plaintext resolvers and the system's, not all of which check
     * signatures: a forged answer passed as good, and each of them saw the
     * name, after a 4 s wait. */
    if (fr == DNS_NODATA || fr == DNS_PRIVATE || fr == DNS_SERVFAIL) { udp_ask_close(&fwd); return -1; }
    if (fr == DNS_NXDOMAIN) nx_put(name);
    if (fr == -1 && !dead) {
      /* No answer in time. The forwarder goes on looking, and may only now
       * be getting its routes back (a network that has just returned, its
       * connections gone with the old one): ask once more, so a fresh try
       * runs while the fallback below is asked, and keep listening for an
       * answer to either (see fwd_late). On a network that forges plaintext
       * answers the fallback has nothing to give for a filtered name, and
       * that name failed although encrypted DNS answered a moment later. */
      udp_ask_again(&fwd);
    } else if (fr == -1 || fr == DNS_NOROUTE) {
      /* It has no route, or said so lately and has no answer yet: the
       * fallback now. It is still listened to, and asked once more where
       * the wait above would have ended, should the fallback still be
       * running or have found nothing by then. */
      fwd.again_at = asked + FWD_WAIT_MS;
    } else {
      /* "No such name" (DNS_NXDOMAIN) falls through: a hosts-file entry may
       * still know it, but the system resolver's private answer is taken only
       * for a name doh_local_name() calls local, never for a public-looking
       * one, whatever encrypted DNS said about it. */
      udp_ask_close(&fwd);
    }
  }

  /* Strict (the user's own server and nothing else): no fallback; the
   * forwarder's late answer below is all there is. */
  int got = doh_strict() && !trusted ? -1 : resolve_fallback(name, port, want6, trusted, &fwd, out, outlen, max);
  /* Nothing usable from the fallback either: the forwarder's answer, if it
   * comes before FWD_LATE_MS from the first question. */
  if (got <= 0 && fwd.s != SOCK_INVALID) {
    uint64_t t = now_ms();
    int left = t - asked < FWD_LATE_MS ? (int)(FWD_LATE_MS - (t - asked)) : 0;
    if (fwd_late(&fwd, left, addrs, &n, &ttl) == 1) got = answer(name, port, family, addrs, n, ttl, out, outlen, max);
  }
  udp_ask_close(&fwd);
  return got;
}

/* A stale answer's fresh one, fetched in the background. */
typedef struct { char name[256]; int family; } refresh_job;

static void refresh_done(const char *name, int family, int ok) {
  mutex_lock(&g_cache_mx);
  cache_entry *e = cache_find(name, family, 1, NULL);
  if (e && e->refreshing) {
    e->refreshing = 0;
    if (!ok) e->refresh_after = now_ms() + REFRESH_RETRY_MS;
  }
  g_refreshing--;
  mutex_unlock(&g_cache_mx);
}

static void *refresh_thread(void *p) {
  refresh_job *j = (refresh_job *)p;
  struct sockaddr_storage out[DOH_MAX_ADDRS]; socklen_t ol[DOH_MAX_ADDRS];
  int n = resolve_fresh(j->name, 0, j->family == AF_INET6, out, ol, DOH_MAX_ADDRS);
  refresh_done(j->name, j->family, n > 0);
  free(j);
  return NULL;
}

static void refresh_start(const char *name, int family) {
  refresh_job *j = (refresh_job *)calloc(1, sizeof(*j));
  if (j) {
    snprintf(j->name, sizeof(j->name), "%s", name);
    j->family = family;
    if (thread_spawn(refresh_thread, j, 256 * 1024) == 0) return;
    free(j);
  }
  refresh_done(name, family, 0);
}

int doh_resolve_all(const char *name, uint16_t port, int want6,
                    struct sockaddr_storage *out, socklen_t *outlen, int max) {
  if (!g_init) doh_init(NULL, NULL);
  if (!name || max <= 0) return -1;
  int family = want6 ? AF_INET6 : AF_INET;

  /* literal IP? */
  struct in_addr a4; struct in6_addr a6;
  if (inet_pton(AF_INET, name, &a4) == 1) {
    outlen[0] = addr_out(AF_INET, (const uint8_t *)&a4, port, &out[0]); return 1;
  }
  if (inet_pton(AF_INET6, name, &a6) == 1) {
    outlen[0] = addr_out(AF_INET6, (const uint8_t *)&a6, port, &out[0]); return 1;
  }

  int portal = portal_name(name);
  /* Cached: handed out at once. Past its TTL, a fresh one is fetched
   * meanwhile, one fetch per name. */
  mutex_lock(&g_cache_mx);
  int stale = 0;
  cache_entry *c = portal ? NULL : cache_find(name, family, 1, &stale);
  if (c) {
    int n = cache_copy(c, port, out, outlen, max);
    int refresh = stale && !c->refreshing && now_ms() >= c->refresh_after && g_refreshing < REFRESH_MAX;
    if (refresh) { c->refreshing = 1; g_refreshing++; }
    mutex_unlock(&g_cache_mx);
    if (refresh) refresh_start(name, family);
    return n;
  }
  mutex_unlock(&g_cache_mx);
  return resolve_fresh(name, port, want6, out, outlen, max);
}

int doh_reply_usable(const uint8_t *r, int len, uint16_t qtype) {
  if (!r || len < 12 || (r[3] & 0x0f) != 0) return 0;
  if (qtype != 1 && qtype != 28) return 1;
  uint8_t addrs[DOH_MAX_ADDRS][16];
  int n = 0;
  uint32_t ttl = 0;
  int pr = dns_parse(r, len, qtype == 28, addrs, DOH_MAX_ADDRS, &n, &ttl);
  /* One that did not fit (TC) is the asker's to have: it asks again over TCP. */
  return pr == 0 || pr == DNS_NODATA || (r[2] & 0x02);
}

int doh_resolve(const char *name, uint16_t port, int want6,
                struct sockaddr_storage *out, socklen_t *outlen) {
  return doh_resolve_all(name, port, want6, out, outlen, 1) > 0 ? 0 : -1;
}
