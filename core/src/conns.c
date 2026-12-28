/* Connections, by name (conns.h, issue #74). */
#include "conns.h"
#include "engine.h"
#include "families.h"

#include <ctype.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
  char host[256];
  int active;
  uint64_t conns, blocked;
  _Atomic uint64_t up, down, last;   /* moved by the relays without the lock */
  int route;   /* the last connection's way out */
} host_row;

static host_row g_h[CONNS_HOSTS];
static struct { int used; atomic_int h; sock_t a, b; app_flow from; int app; } g_act[CONNS_ACTIVE];

/* What conns_begin hands out is the slot and the start it belongs to: in an
 * app that starts the engine again in the same process, a connection of the
 * start before ends a moment later, and must not touch the slot that is
 * another one's by then (conns_forget). */
#define CONNS_RUNS 4096
static atomic_int g_run_no;
static int slot_of(int id) {
  if (id < 0 || id / CONNS_ACTIVE != atomic_load(&g_run_no)) return -1;
  return id % CONNS_ACTIVE;
}
static char g_block[CONNS_BLOCK][256];
static int g_nblock;
/* Names the user sends through Tor (TOR), and the only names Shroudly
 * works on when that is chosen (ONLY, with ONLY-MODE 1). */
static char g_tor[CONNS_BLOCK][256];
static int g_ntor;
/* Address ranges sent through Tor (TOR <address>/<bits>). */
#define CONNS_TOR_RANGES 128
static struct { int fam, bits; unsigned char net[16]; char text[64]; } g_torr[CONNS_TOR_RANGES];
static int g_ntorr;
static char g_only[CONNS_BLOCK][256];
static int g_nonly;
static int g_only_mode;
static mutex_t g_mx;
static struct { char host[128]; uint64_t n, last; } g_ads[CONNS_ADS];
static atomic_int g_ready;

void conns_init(void) {
  int expected = 0;
  if (atomic_compare_exchange_strong(&g_ready, &expected, 1)) mutex_init(&g_mx);
}

static void lower(char *out, size_t cap, const char *in) {
  size_t i = 0;
  for (; in && in[i] && i + 1 < cap; i++) out[i] = (char)tolower((unsigned char)in[i]);
  out[i] = 0;
  /* A trailing dot is the same name. */
  if (i > 0 && out[i - 1] == '.') out[i - 1] = 0;
}

/* An empty row. The counters one by one: conns_bytes adds to them without
 * the lock. */
static void row_clear(host_row *r) {
  memset(r->host, 0, sizeof(r->host));
  r->active = r->route = 0;
  r->conns = r->blocked = 0;
  atomic_store(&r->up, 0); atomic_store(&r->down, 0); atomic_store(&r->last, 0);
}

/* The row for host, made if missing (the longest idle row with nothing open
 * makes room). Under the lock. */
static int row_for(const char *host) {
  int empty = -1, idle = -1;
  for (int i = 0; i < CONNS_HOSTS; i++) {
    if (!g_h[i].host[0]) { if (empty < 0) empty = i; continue; }
    if (!strcmp(g_h[i].host, host)) return i;
    if (g_h[i].active == 0 && (idle < 0 || g_h[i].last < g_h[idle].last)) idle = i;
  }
  int r = empty >= 0 ? empty : idle;
  if (r < 0) return -1;
  row_clear(&g_h[r]);
  snprintf(g_h[r].host, sizeof(g_h[r].host), "%s", host);
  return r;
}

int conns_begin(const char *host) {
  if (!atomic_load(&g_ready) || !host || !host[0]) return -1;
  char h[256];
  lower(h, sizeof(h), host);
  mutex_lock(&g_mx);
  int slot = -1;
  for (int i = 0; i < CONNS_ACTIVE; i++) if (!g_act[i].used) { slot = i; break; }
  int r = slot >= 0 ? row_for(h) : -1;
  if (r < 0) { mutex_unlock(&g_mx); return -1; }
  g_act[slot].used = 1; g_act[slot].h = r; g_act[slot].a = g_act[slot].b = SOCK_INVALID;
  memset(&g_act[slot].from, 0, sizeof(g_act[slot].from)); g_act[slot].app = 0;
  g_h[r].active++; g_h[r].conns++; g_h[r].last = now_ms();
  int id = slot + CONNS_ACTIVE * atomic_load(&g_run_no);
  mutex_unlock(&g_mx);
  return id;
}

void conns_name(int id, const char *host) {
  if (id < 0 || !host || !host[0]) return;
  char h[256];
  lower(h, sizeof(h), host);
  mutex_lock(&g_mx);
  int slot = slot_of(id);   /* under the lock: a new start (conns_forget) cannot come in between */
  if (slot >= 0 && g_act[slot].used && strcmp(g_h[g_act[slot].h].host, h) != 0) {
    int old = g_act[slot].h;
    int r = row_for(h);
    if (r >= 0) {
      g_h[old].active--;
      /* Counted under the name only: the address it was asked by goes when
       * nothing else came for it. */
      if (g_h[old].conns > 0) g_h[old].conns--;
      if (g_h[old].conns == 0 && g_h[old].active == 0) g_h[old].host[0] = 0;
      g_act[slot].h = r;
      g_h[r].active++; g_h[r].conns++; g_h[r].last = now_ms();
    }
  }
  mutex_unlock(&g_mx);
}

void conns_route(int id, int route) {
  if (id < 0) return;
  mutex_lock(&g_mx);
  int slot = slot_of(id);
  if (slot >= 0 && g_act[slot].used) g_h[g_act[slot].h].route = route;
  mutex_unlock(&g_mx);
}

void conns_sockets(int id, sock_t a, sock_t b) {
  if (id < 0) return;
  mutex_lock(&g_mx);
  int slot = slot_of(id);
  if (slot >= 0 && g_act[slot].used) { g_act[slot].a = a; g_act[slot].b = b; }
  mutex_unlock(&g_mx);
}

void conns_bytes(int id, uint64_t up, uint64_t down) {
  int slot = slot_of(id);
  if (slot < 0) return;
  /* The row of a used slot stays while it is open (row_for never takes one
   * with anything open), so the counters need no lock. */
  int r = g_act[slot].h;
  if (r < 0 || r >= CONNS_HOSTS) return;
  if (up) atomic_fetch_add(&g_h[r].up, up);
  if (down) atomic_fetch_add(&g_h[r].down, down);
  g_h[r].last = now_ms();
}

void conns_end(int id) {
  if (id < 0) return;
  mutex_lock(&g_mx);
  int slot = slot_of(id);
  if (slot >= 0 && g_act[slot].used) {
    host_row *row = &g_h[g_act[slot].h];
    if (row->active > 0) row->active--;
    row->last = now_ms();
    g_act[slot].used = 0;
    g_act[slot].a = g_act[slot].b = SOCK_INVALID;
  }
  mutex_unlock(&g_mx);
}

/* host is name or a name under it. */
static int under(const char *host, const char *name) {
  size_t hl = strlen(host), nl = strlen(name);
  if (hl < nl) return 0;
  if (strcmp(host + hl - nl, name) != 0) return 0;
  return hl == nl || host[hl - nl - 1] == '.';
}

int conns_blocked(const char *host) {
  if (!atomic_load(&g_ready) || !host || !host[0]) return 0;
  char h[256];
  lower(h, sizeof(h), host);
  int yes = 0;
  mutex_lock(&g_mx);
  for (int i = 0; i < g_nblock && !yes; i++) if (under(h, g_block[i])) yes = 1;
  if (yes) {
    int r = row_for(h);
    if (r >= 0) { g_h[r].blocked++; g_h[r].last = now_ms(); }
  }
  mutex_unlock(&g_mx);
  return yes;
}

/* A name as the user gives it: letters, digits, dots, dashes, underscores,
 * colons (an IPv6 address); 1..253 characters. */
static int name_ok(const char *h) {
  size_t n = strlen(h);
  if (n == 0 || n > 253) return 0;
  for (size_t i = 0; i < n; i++) {
    unsigned char c = (unsigned char)h[i];
    if (!(isalnum(c) || c == '.' || c == '-' || c == '_' || c == ':')) return 0;
  }
  return 1;
}

int conns_block(const char *host) {
  if (!atomic_load(&g_ready)) conns_init();
  char h[256];
  while (host && *host == ' ') host++;
  lower(h, sizeof(h), host);
  if (!name_ok(h)) return -1;
  mutex_lock(&g_mx);
  int have = 0;
  for (int i = 0; i < g_nblock; i++) if (!strcmp(g_block[i], h)) have = 1;
  if (!have && g_nblock < CONNS_BLOCK) snprintf(g_block[g_nblock++], sizeof(g_block[0]), "%s", h);
  /* Open connections to it end now: shut both ways, the relay sees the end. */
  int ended = 0;
  for (int i = 0; i < CONNS_ACTIVE; i++) {
    if (!g_act[i].used || !under(g_h[g_act[i].h].host, h)) continue;
    if (g_act[i].a != SOCK_INVALID) shutdown(g_act[i].a, SHUT_RDWR_C);
    if (g_act[i].b != SOCK_INVALID) shutdown(g_act[i].b, SHUT_RDWR_C);
    ended++;
  }
  mutex_unlock(&g_mx);
  return ended;
}

int conns_unblock(const char *host) {
  char h[256];
  while (host && *host == ' ') host++;
  lower(h, sizeof(h), host);
  int found = 0;
  if (!atomic_load(&g_ready)) return 0;
  mutex_lock(&g_mx);
  for (int i = 0; i < g_nblock; i++) {
    if (strcmp(g_block[i], h) != 0) continue;
    memmove(g_block[i], g_block[i + 1], (size_t)(g_nblock - i - 1) * sizeof(g_block[0]));
    g_nblock--; found = 1; break;
  }
  mutex_unlock(&g_mx);
  return found;
}

void conns_block_clear(void) {
  if (!atomic_load(&g_ready)) return;
  mutex_lock(&g_mx);
  g_nblock = 0;
  mutex_unlock(&g_mx);
}

/* ── lists of names the user keeps (TOR, ONLY) ───────────────────────────
 * As the blocked names: a name covers every name under it; the app gives
 * the lists again at every start. */
static int list_has(char (*list)[256], int n, const char *host) {
  for (int i = 0; i < n; i++) if (under(host, list[i])) return 1;
  return 0;
}

static int list_add(char (*list)[256], int *n, const char *host) {
  if (!atomic_load(&g_ready)) conns_init();
  char h[256];
  while (host && *host == ' ') host++;
  lower(h, sizeof(h), host);
  if (!name_ok(h)) return -1;
  mutex_lock(&g_mx);
  int have = 0;
  for (int i = 0; i < *n; i++) if (!strcmp(list[i], h)) have = 1;
  if (!have && *n < CONNS_BLOCK) snprintf(list[(*n)++], 256, "%s", h);
  mutex_unlock(&g_mx);
  return 0;
}

static int list_del(char (*list)[256], int *n, const char *host) {
  char h[256];
  while (host && *host == ' ') host++;
  lower(h, sizeof(h), host);
  if (!atomic_load(&g_ready)) return 0;
  int found = 0;
  mutex_lock(&g_mx);
  for (int i = 0; i < *n; i++) {
    if (strcmp(list[i], h) != 0) continue;
    memmove(list[i], list[i + 1], (size_t)(*n - i - 1) * 256);
    (*n)--; found = 1; break;
  }
  mutex_unlock(&g_mx);
  return found;
}

/* Open connections to the name end now, so the app's next ones take the
 * new way (through Tor, or back). */
static int end_open(const char *host) {
  char h[256];
  lower(h, sizeof(h), host);
  int ended = 0;
  mutex_lock(&g_mx);
  for (int i = 0; i < CONNS_ACTIVE; i++) {
    if (!g_act[i].used || !under(g_h[g_act[i].h].host, h)) continue;
    if (g_act[i].a != SOCK_INVALID) shutdown(g_act[i].a, SHUT_RDWR_C);
    if (g_act[i].b != SOCK_INVALID) shutdown(g_act[i].b, SHUT_RDWR_C);
    ended++;
  }
  mutex_unlock(&g_mx);
  return ended;
}

/* An address, as bytes: 4 or 16 of them, 0 when s is not one ("[v6]" too). */
static int addr_of(const char *s, unsigned char out[16]) {
  char b[64];
  size_t n = strlen(s);
  if (n >= sizeof(b)) return 0;
  if (n > 2 && s[0] == '[' && s[n - 1] == ']') { memcpy(b, s + 1, n - 2); b[n - 2] = 0; }
  else memcpy(b, s, n + 1);
  struct in_addr a4;
  struct in6_addr a6;
  if (inet_pton(AF_INET, b, &a4) == 1) { memcpy(out, &a4, 4); return 4; }
  if (strchr(b, ':') && inet_pton(AF_INET6, b, &a6) == 1) { memcpy(out, &a6, 16); return 16; }
  return 0;
}

static int in_range(const unsigned char *a, int fam, const unsigned char *net, int bits) {
  (void)fam;
  int full = bits / 8, rest = bits % 8;
  if (memcmp(a, net, (size_t)full) != 0) return 0;
  if (!rest) return 1;
  unsigned char m = (unsigned char)(0xff << (8 - rest));
  return (a[full] & m) == (net[full] & m);
}

/* "address/bits", read strictly: the range's first address kept. */
static int range_of(const char *s, unsigned char net[16], int *fam, int *bits) {
  const char *sl = strchr(s, '/');
  if (!sl || sl == s || !sl[1]) return -1;
  char a[64];
  size_t n = (size_t)(sl - s);
  if (n >= sizeof(a)) return -1;
  memcpy(a, s, n); a[n] = 0;
  char *end = NULL;
  long b = strtol(sl + 1, &end, 10);
  int f = addr_of(a, net);
  if (!f || !end || *end || b < 0 || b > f * 8) return -1;
  *fam = f; *bits = (int)b;
  for (int i = (int)b; i < f * 8; i++) net[i / 8] &= (unsigned char)~(0x80 >> (i % 8));
  return 0;
}

/* Whether host is an address in one of the ranges. Under the lock. */
static int ranges_have(const char *host) {
  if (!g_ntorr) return 0;
  unsigned char a[16];
  int f = addr_of(host, a);
  if (!f) return 0;
  for (int i = 0; i < g_ntorr; i++)
    if (g_torr[i].fam == f && in_range(a, f, g_torr[i].net, g_torr[i].bits)) return 1;
  return 0;
}

/* Open connections to addresses in the range end now (as end_open). */
static int end_open_range(int fam, const unsigned char *net, int bits) {
  int ended = 0;
  mutex_lock(&g_mx);
  for (int i = 0; i < CONNS_ACTIVE; i++) {
    if (!g_act[i].used) continue;
    unsigned char a[16];
    if (addr_of(g_h[g_act[i].h].host, a) != fam || !in_range(a, fam, net, bits)) continue;
    if (g_act[i].a != SOCK_INVALID) shutdown(g_act[i].a, SHUT_RDWR_C);
    if (g_act[i].b != SOCK_INVALID) shutdown(g_act[i].b, SHUT_RDWR_C);
    ended++;
  }
  mutex_unlock(&g_mx);
  return ended;
}

int conns_in_range(const char *range, const char *host) {
  unsigned char net[16], a[16];
  int fam = 0, bits = 0;
  if (!range || !host || range_of(range, net, &fam, &bits) != 0) return 0;
  return addr_of(host, a) == fam && in_range(a, fam, net, bits);
}

int conns_tor(const char *host) {
  if (!atomic_load(&g_ready) || !host || !host[0]) return 0;
  char h[256];
  lower(h, sizeof(h), host);
  mutex_lock(&g_mx);
  int yes = list_has(g_tor, g_ntor, h) || ranges_have(h);
  mutex_unlock(&g_mx);
  return yes;
}

int conns_tor_add(const char *host) {
  while (host && *host == ' ') host++;
  if (host && strchr(host, '/')) {
    unsigned char net[16] = { 0 };
    int fam = 0, bits = 0;
    if (range_of(host, net, &fam, &bits) != 0) return -1;
    if (!atomic_load(&g_ready)) conns_init();
    mutex_lock(&g_mx);
    int have = 0;
    for (int i = 0; i < g_ntorr; i++) if (g_torr[i].fam == fam && g_torr[i].bits == bits && !memcmp(g_torr[i].net, net, (size_t)fam)) have = 1;
    if (!have && g_ntorr < CONNS_TOR_RANGES) {
      g_torr[g_ntorr].fam = fam; g_torr[g_ntorr].bits = bits;
      memcpy(g_torr[g_ntorr].net, net, 16);
      snprintf(g_torr[g_ntorr].text, sizeof(g_torr[0].text), "%s", host);
      g_ntorr++;
    }
    mutex_unlock(&g_mx);
    return end_open_range(fam, net, bits);
  }
  if (list_add(g_tor, &g_ntor, host) != 0) return -1;
  return end_open(host);
}

int conns_tor_del(const char *host) {
  while (host && *host == ' ') host++;
  if (host && strchr(host, '/')) {
    unsigned char net[16];
    int fam = 0, bits = 0, found = 0;
    if (range_of(host, net, &fam, &bits) != 0 || !atomic_load(&g_ready)) return 0;
    mutex_lock(&g_mx);
    for (int i = 0; i < g_ntorr; i++) {
      if (g_torr[i].fam != fam || g_torr[i].bits != bits || memcmp(g_torr[i].net, net, (size_t)fam)) continue;
      memmove(&g_torr[i], &g_torr[i + 1], (size_t)(g_ntorr - i - 1) * sizeof(g_torr[0]));
      g_ntorr--; found = 1; break;
    }
    mutex_unlock(&g_mx);
    if (found) end_open_range(fam, net, bits);
    return found;
  }
  int found = list_del(g_tor, &g_ntor, host);
  if (found) end_open(host);
  return found;
}

void conns_tor_clear(void (*each)(const char *)) {
  if (!atomic_load(&g_ready)) return;
  static char was[CONNS_BLOCK + CONNS_TOR_RANGES][256];
  int n = 0;
  mutex_lock(&g_mx);
  for (int i = 0; i < g_ntor; i++) snprintf(was[n++], 256, "%s", g_tor[i]);
  for (int i = 0; i < g_ntorr; i++) snprintf(was[n++], 256, "%s", g_torr[i].text);
  g_ntor = 0;
  g_ntorr = 0;
  mutex_unlock(&g_mx);
  /* Outside the lock: what each did is the caller's (the last way out's
   * memory of what it carried). Only TOR-CLEAR calls it, one at a time. */
  if (each) for (int i = 0; i < n; i++) each(was[i]);
}

/* A service is listed whole: roblox.com typed alone means its games' files
 * (rbxcdn.com), its sign-in and its captcha too, or the app opens and no game
 * does. As on the desktop, whose list has every service's names. */
static int family_has(const char *const *names, const char *host) {
  for (; *names; names++) if (under(host, *names)) return 1;
  return 0;
}

/* Under the lock. */
static int only_by_family(const char *host) {
  int captcha = family_has(FAMILY_CAPTCHA, host);
  for (int f = 0; f < FAMILIES_N; f++) {
    if (!(captcha && FAMILIES[f].captcha) && !family_has(FAMILIES[f].names, host)) continue;
    for (int i = 0; i < g_nonly; i++) if (family_has(FAMILIES[f].names, g_only[i])) return 1;
  }
  return 0;
}

int conns_only_add(const char *host) { return list_add(g_only, &g_nonly, host); }
int conns_only_del(const char *host) { return list_del(g_only, &g_nonly, host); }

void conns_only_clear(void) {
  if (!atomic_load(&g_ready)) return;
  mutex_lock(&g_mx);
  g_nonly = 0;
  mutex_unlock(&g_mx);
}

void conns_only_mode(int on) {
  if (!atomic_load(&g_ready)) conns_init();
  mutex_lock(&g_mx);
  g_only_mode = on ? 1 : 0;
  mutex_unlock(&g_mx);
}

/* 1 when only listed names are worked on and this one is not among them, nor
 * another name of a service that is: it goes out as it is, untouched. The
 * mode with nothing listed changes nothing: every name is worked on, as
 * without it (an Iran report: the switch turned on, no site added, and
 * nothing opened any more). */
int conns_only_skip(const char *host) {
  if (!atomic_load(&g_ready) || !host || !host[0]) return 0;
  char h[256];
  lower(h, sizeof(h), host);
  mutex_lock(&g_mx);
  int skip = g_only_mode && g_nonly > 0 && !list_has(g_only, g_nonly, h) && !only_by_family(h);
  mutex_unlock(&g_mx);
  return skip;
}

static const char *route_name(int r) {
  return r == CONN_TECHNIQUE ? "technique" : r == CONN_SERVER ? "server" : r == CONN_TOR ? "tor" : r == CONN_UDP ? "udp" : "direct";
}

/* A row and when it was last used, as it was when the list was asked for: the
 * connections go on moving `last` while it is put in order. */
typedef struct { int i; uint64_t last; } row_at;
static int by_last(const void *a, const void *b) {
  uint64_t x = ((const row_at *)a)->last, y = ((const row_at *)b)->last;
  return x < y ? 1 : x > y ? -1 : 0;
}

/* The open connections whose program can be asked for, copied out: the
 * system is asked without the lock. at[i] is where each one is. */
static int flows(app_flow **f, int **at, int **app) {
  int n = 0;
  *f = (app_flow *)malloc(CONNS_ACTIVE * sizeof(app_flow));
  *at = (int *)malloc(CONNS_ACTIVE * sizeof(int));
  *app = (int *)malloc(CONNS_ACTIVE * sizeof(int));
  if (!*f || !*at || !*app) return 0;
  mutex_lock(&g_mx);
  for (int i = 0; i < CONNS_ACTIVE; i++)
    if (g_act[i].used && g_act[i].from.set) { (*f)[n] = g_act[i].from; (*app)[n] = g_act[i].app; (*at)[n++] = i; }
  mutex_unlock(&g_mx);
  return n;
}

static int same_flow(const app_flow *a, const app_flow *b) {
  return a->set == b->set && a->proto == b->proto && a->sport == b->sport && a->dport == b->dport &&
         !memcmp(a->src, b->src, 16) && !memcmp(a->dst, b->dst, 16);
}

void conns_from(int id, sock_t client, const app_flow *f) {
  if (id < 0 || !f->set) return;
  mutex_lock(&g_mx);
  int slot = slot_of(id);
  if (slot >= 0 && g_act[slot].used) { g_act[slot].from = *f; g_act[slot].a = client; }
  mutex_unlock(&g_mx);
}

int conns_app_end(const char *key) {
  if (!atomic_load(&g_ready)) return 0;
  app_flow *f; int *at, *app, ended = 0;
  int n = flows(&f, &at, &app);
  uint8_t *mine = (uint8_t *)calloc((size_t)n + 1, 1);
  if (mine && n) {
    appof_whose(f, n, key, mine);
    mutex_lock(&g_mx);
    for (int i = 0; i < n; i++) {
      int k = at[i];
      /* Still the same one: another may have its place by now. */
      if (!mine[i] || !g_act[k].used || !same_flow(&g_act[k].from, &f[i])) continue;
      if (g_act[k].a != SOCK_INVALID) shutdown(g_act[k].a, SHUT_RDWR_C);
      if (g_act[k].b != SOCK_INVALID) shutdown(g_act[k].b, SHUT_RDWR_C);
      ended++;
    }
    mutex_unlock(&g_mx);
  }
  free(mine); free(f); free(at); free(app);
  return ended;
}

void conns_apps_emit(void) {
  if (!atomic_load(&g_ready)) { engine_printf("{\"type\":\"apps_end\",\"n\":0}\n"); return; }
  app_flow *f; int *at, *app;
  int n = flows(&f, &at, &app);
  if (f && at && app) {
    appof_emit(f, app, n);
    mutex_lock(&g_mx);
    for (int i = 0; i < n; i++) if (g_act[at[i]].used && same_flow(&g_act[at[i]].from, &f[i])) g_act[at[i]].app = app[i];
    mutex_unlock(&g_mx);
  } else engine_printf("{\"type\":\"apps_end\",\"n\":0}\n");
  free(f); free(at); free(app);
}

void conns_ad(const char *host) {
  if (!atomic_load(&g_ready) || !host || !host[0]) return;
  char h[128];
  lower(h, sizeof(h), host);
  mutex_lock(&g_mx);
  int slot = -1, old = 0;
  for (int i = 0; i < CONNS_ADS; i++) {
    if (g_ads[i].host[0] && strcmp(g_ads[i].host, h) == 0) { slot = i; break; }
    if (g_ads[i].last < g_ads[old].last) old = i;   /* else the oldest (or an empty one) */
  }
  if (slot < 0) { slot = old; memset(&g_ads[slot], 0, sizeof(g_ads[slot])); snprintf(g_ads[slot].host, sizeof(g_ads[slot].host), "%s", h); }
  g_ads[slot].n++;
  g_ads[slot].last = now_ms();
  mutex_unlock(&g_mx);
}

void conns_emit(void) {
  if (!atomic_load(&g_ready)) { engine_printf("{\"type\":\"conns_end\",\"n\":0}\n"); return; }
  row_at idx[CONNS_HOSTS]; int n = 0;
  mutex_lock(&g_mx);
  uint64_t now = now_ms();
  for (int i = 0; i < CONNS_HOSTS; i++) if (g_h[i].host[0]) { idx[n].i = i; idx[n++].last = g_h[i].last; }
  qsort(idx, (size_t)n, sizeof(idx[0]), by_last);
  for (int k = 0; k < n; k++) {
    host_row *r = &g_h[idx[k].i];
    /* Names are checked when they come in (proto.c, socks); any other
     * character is left out rather than escaped. */
    char h[256]; size_t o = 0;
    for (size_t i = 0; r->host[i] && o + 1 < sizeof(h); i++) {
      unsigned char c = (unsigned char)r->host[i];
      if (c > 0x20 && c < 0x7f && c != '"' && c != '\\') h[o++] = (char)c;
    }
    h[o] = 0;
    int blocked = 0;
    for (int i = 0; i < g_nblock && !blocked; i++) if (under(r->host, g_block[i])) blocked = 1;
    int tor = list_has(g_tor, g_ntor, r->host) || ranges_have(r->host);
    engine_printf("{\"type\":\"conn\",\"host\":\"%s\",\"active\":%d,\"conns\":%llu,\"up\":%llu,\"down\":%llu,"
                  "\"route\":\"%s\",\"blocked\":%d,\"refused\":%llu,\"ago\":%llu,\"tor\":%d}\n",
                  h, r->active, (unsigned long long)r->conns, (unsigned long long)atomic_load(&r->up),
                  (unsigned long long)atomic_load(&r->down), route_name(r->route), blocked,
                  (unsigned long long)r->blocked, (unsigned long long)(now > idx[k].last ? now - idx[k].last : 0), tor);
  }
  for (int i = 0; i < CONNS_ADS; i++) {
    if (!g_ads[i].host[0]) continue;
    char h[128]; size_t o = 0;
    for (size_t j = 0; g_ads[i].host[j] && o + 1 < sizeof(h); j++) {
      unsigned char c = (unsigned char)g_ads[i].host[j];
      if (c > 0x20 && c < 0x7f && c != '"' && c != '\\') h[o++] = (char)c;
    }
    h[o] = 0;
    engine_printf("{\"type\":\"ad\",\"host\":\"%s\",\"count\":%llu,\"ago\":%llu}\n", h,
                  (unsigned long long)g_ads[i].n, (unsigned long long)(now > g_ads[i].last ? now - g_ads[i].last : 0));
  }
  mutex_unlock(&g_mx);
  engine_printf("{\"type\":\"conns_end\",\"n\":%d}\n", n);
}

void conns_forget(void) {
  if (!atomic_load(&g_ready)) return;
  mutex_lock(&g_mx);
  /* One field at a time: conns_bytes adds to these without the lock. */
  for (int i = 0; i < CONNS_HOSTS; i++) row_clear(&g_h[i]);
  for (int i = 0; i < CONNS_ACTIVE; i++) { g_act[i].used = 0; atomic_store(&g_act[i].h, 0); }
  memset(g_ads, 0, sizeof(g_ads));
  atomic_store(&g_run_no, (atomic_load(&g_run_no) + 1) % CONNS_RUNS);
  for (int i = 0; i < CONNS_ACTIVE; i++) g_act[i].a = g_act[i].b = SOCK_INVALID;
  mutex_unlock(&g_mx);
}
