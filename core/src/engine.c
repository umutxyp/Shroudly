#include "engine.h"
#include "platform.h"
#include "proto.h"
#include "strategy.h"
#include "desync.h"
#include "doh.h"
#include "fake.h"
#include "socksudp.h"
#include "adblock.h"
#include "appof.h"
#include "conns.h"
#include "udpdpi.h"
#include <ctype.h>
#include <string.h>
#include <stdlib.h>
#include <stdio.h>
#include <stdarg.h>

#define RELAY_BUF   32768
#define FIRST_WAIT  4000   /* ms to gather the client's first payload */
#define QUIET_WAIT   400   /* ms to decide nobody is going to speak first */
/* Hard cap on concurrent connections (loopback). A build may set a lower one
 * (-DMAX_CONNS=...): the Apple app's packet tunnel, which iOS ends when it
 * holds more than about 50 MB, and a connection can hold over 100 KB. */
#ifndef MAX_CONNS
#define MAX_CONNS   2048
#endif

/* ── attempt ladder ──────────────────────────────────────────────────────
 * A censored connection must never reach the browser as an error page. The
 * client's first payload is buffered, so when the filter kills an attempt we
 * can open a fresh connection and replay it with a different desync — the
 * browser only ever sees the attempt that worked. This is what removes the
 * "failed once, works when I reload" behaviour.
 *
 * The first attempt for an unknown host is deliberately PLAIN: a site that is
 * not blocked answers immediately and is then relayed untouched, so ordinary
 * browsing carries no desync, no risk and no added latency. Only when that
 * attempt is refused do we start trying desync strategies, and the one that
 * works is remembered per host, so the cost is paid once.
 *
 * What is remembered is only ever what the network showed: a technique is
 * learned when the untouched request was refused, or was still unanswered
 * while the technique got through on a connection of its own (see
 * ladder_won). A server that is slow, or down for a while, shows neither. */
#define ATT_PLAIN      (-2)    /* send the payload unmodified */
#define ATT_RAW_BASE   1000    /* raw technique i (see "streams that are not TLS or HTTP") */
/* Room for every preset plus an untouched attempt at either end. It used to
 * be 12, which silently cut the last few presets off the ladder; the time
 * budget, not this count, is what bounds a connection. */
#define ATT_MAX         (STRATEGY_MAX_PRESETS + 2)
#define ATT_BUDGET_MS   15000
/* An attempt given less than this to be answered is not an attempt: it is not
 * started, and not counted. */
#define ATT_MIN_WAIT_MS  500
/* Less budget than this left after an attempt: no room for a re-dial and then
 * ATT_MIN_WAIT_MS of waiting, so the ladder ends there. */
#define ATT_MIN_LEFT_MS 1000
#define VERIFY_PLAIN_MS 5000
#define VERIFY_DESYNC_MS 3500
/* Once an attempt has gone unanswered and nothing has been refused, the next
 * one starts sooner: a technique that gets through is usually answered within
 * a round trip or two, and the shorter wait is what lets several of them fit
 * in the budget. Starting the next one does not end the last: every attempt's
 * connection stays open and is listened to until one of them answers (see
 * "legs" below), so an answer that takes longer than this — a slow server, a
 * slow or lossy path — is still used, however many attempts went out since. */
#define VERIFY_SILENT_MS 2500
/* An untouched request raced against a technique (a ladder resuming a silent
 * search, or checking a technique learned long ago) has this long to itself
 * before the technique goes out beside it: two of the first connect's round
 * trips and some, which a server that is not filtered needs to answer it
 * first, held between these bounds. A silent network pays at most this. */
#define RACE_HEAD_MIN_MS 250
#define RACE_HEAD_MAX_MS 1000
/* A ladder keeps at most LEG_OPEN connections open (LEG_MAX while it goes
 * through the rest of its list at once, see BURST_BATCH). Past it, the oldest
 * technique's goes; the untouched request's never does (see legs_add). */
#define LEG_OPEN 6
/* The whole list and the untouched request: 24 techniques since 2.6.83 (a
 * plain HTTP name walks them all, the HTTP-only one too), and room for two. */
#define LEG_MAX  26
/* On a network that drops without a word every attempt costs its whole wait,
 * so a ladder that took them one by one got through the untouched request
 * and four techniques in its 15 seconds, and no further. Once two attempts
 * have gone unanswered with nothing refused, the rest of the list goes out
 * BURST_BATCH at a time, each batch given one wait: every technique has had
 * its turn by about the time the old ladder gave up. That matters twice.
 * The technique that opens a site may come late in the list (Türk Telekom,
 * Turkcell Superonline): it is found on the first visit, not the third. And
 * the last way out is for a name every technique failed on, never for one a
 * ladder merely ran out of time on: from 2.6.54 to 2.6.74 a ladder's time
 * running out was enough, the name went to Tor and the search stopped there,
 * so on such networks sites lived on Tor, slowly, that a technique opens
 * ("it worked in the old version"). LEG_MAX holds the whole list beside the
 * untouched request, so no connection has to go while the ladder runs: a
 * technique whose answer comes seconds late (a slow path) is still the one
 * that opens the site. ATT_BUDGET_ALL_MS: the most a ladder that does this
 * may take in all. */
/* Sized to the list: three batches for the whole of it, two for a name whose
 * site the last way out carries, so that its time to the last way out stays
 * what it was. They were 7 and 10 for the 19 or 20 techniques of 2.6.82; the
 * three added after them (22 or 23) would have made four batches and three,
 * a wait of VERIFY_SILENT_MS more before the last way out for a name nothing
 * opens, and an app that gives up on a connection in two seconds (Instagram
 * on Irancell) no longer sent there at once after a few. One more connection
 * a batch keeps the count. */
#define BURST_BATCH        8
#define BURST_SITE         12   /* a name whose site the last way out carries: two batches */
#define BURST_GAP_MS       40
#define ATT_BUDGET_ALL_MS  24000
/* The first attempt's wait is long, for a server that is slow. But when
 * what it sent is still unacknowledged this long after it went out (and
 * three round trips), nobody is being slow: the network took it (see
 * legs_unheard), and the rest of the list goes out at once instead of after
 * the whole wait. The connection stays open all the same. */
#define UNHEARD_MS         1200
#define UNHEARD_MAX_MS     3000
/* After the ladder is over with nothing answered, its connections are still
 * listened to for this long; then the oldest is simply relayed. */
#define RACE_MAX_MS 30000
/* The same wait where the last way out (--fallback-file) is there and has
 * carried something lately: the better bet by then. */
#define RACE_FB_MS  3000
/* How many re-dialled connections all ladders together may hold open at once.
 * A ladder's first connection is the client's own and is not counted. Many
 * computers behind one small router (an internet cafe, a school) share its
 * table of connections, and an endpoint that takes connections and never
 * answers — a dead server, a black-holed tracker its app retries all day —
 * would otherwise cost up to five more per connection made to it. A ladder
 * that finds no room listens to what it has open until there is (see
 * wait_room). Enough for nine silent ladders going through the rest of
 * their lists at once (BURST_BATCH); a name that came to nothing keeps to
 * two connections for a while after (COOL_MS), so this is not what an
 * endpoint retried all day costs. */
#define EXTRA_LEGS_MAX 128
/* A host whose last ladder came to nothing (nothing answered) in this long
 * keeps at most LEG_COOL_MAX connections open on its next ladders: the
 * untouched request and the newest technique. The search goes on at the same
 * pace, so a site behind a silent filter still gets every technique its turn;
 * it just stops piling connections up on what is most likely a dead endpoint.
 * Anything answering for the host ends it. */
#define COOL_MS      60000
#define LEG_COOL_MAX 2

/* Outcome of one attempt. */
#define ATT_OK      1   /* server answered */
#define ATT_REFUSED 0   /* reset or closed: the connection was refused */
#define ATT_SILENT  2   /* nothing came back at all: could be a slow server */
#define ATT_LOCAL  (-1) /* our own send failed */
#define ATT_ALERT   3   /* (TLS) the far end answered with an alert: refused, but by a TLS speaker */

/* The running engine's settings. Each start gets a copy of its own and the
 * pointer moves to it; a copy is never freed, as connections of an earlier
 * start in the same process (embedded, see engine_main) may still be
 * reading theirs. Until the first start (and in the white-box tests) it is
 * g_cfg_first. */
static engine_config  g_cfg_first;
static _Atomic(engine_config *) g_cfg_ptr = &g_cfg_first;
typedef struct cfg_copy { engine_config cfg; struct cfg_copy *prev; } cfg_copy;
static cfg_copy *g_cfg_kept = NULL;
#define g_cfg (*atomic_load(&g_cfg_ptr))
static engine_stats   g_stats;
static _Atomic(sock_t) g_listener = SOCK_INVALID;
static _Atomic uint64_t g_listen_at;   /* where it listens: the IPv4 address (network order) << 16 | the port; 0: nowhere */
static _Atomic int    g_running  = 0;
/* Which start the accept loop running now belongs to: a loop left from an
 * earlier start in the same process (embedded) sees it changed and ends. */
static _Atomic unsigned g_generation = 0;

/* ── output ─────────────────────────────────────────────────────────────
 * Every JSON line goes through engine_printf. NULL is stdout. g_out_mx is
 * made once, before the first engine starts (engine_init_once); until then
 * (the tests, an error before the start) lines are written without it, as
 * nothing else can be writing yet. */
static FILE   *g_out = NULL;
static int     g_out_off = 0;
static mutex_t g_out_mx;
static int     g_out_mx_ready = 0;

void engine_set_output(FILE *out) {
  if (g_out_mx_ready) mutex_lock(&g_out_mx);
  g_out = out;
  g_out_off = 0;
  if (g_out_mx_ready) mutex_unlock(&g_out_mx);
}

void engine_output_off(void) {
  if (g_out_mx_ready) mutex_lock(&g_out_mx);
  g_out_off = 1;
  g_out = NULL;
  if (g_out_mx_ready) mutex_unlock(&g_out_mx);
}

void engine_printf(const char *fmt, ...) {
  int locked = g_out_mx_ready;
  if (locked) mutex_lock(&g_out_mx);
  FILE *f = g_out_off ? NULL : (g_out ? g_out : stdout);
  if (f) {
    va_list ap;
    va_start(ap, fmt);
    vfprintf(f, fmt, ap);
    va_end(ap);
    fflush(f);
  }
  if (locked) mutex_unlock(&g_out_mx);
}

static int ip_literal(const char *h) {
  struct in_addr a4; struct in6_addr a6;
  return inet_pton(AF_INET, h, &a4) == 1 || inet_pton(AF_INET6, h, &a6) == 1;
}

/* ── one site, many names ────────────────────────────────────────────────
 * A site is reached under many names — www., api., cdn., gateway-us-east1-b.
 * — and a filter almost always treats them alike. So what one name teaches is
 * kept for its site as well, and a name with nothing of its own starts from
 * the site's, instead of paying the whole ladder again: a refusal for every
 * new name, or five seconds each on a network that drops silently. A name's
 * own entry always wins.
 *
 * The site is the registrable domain, by a deliberately small rule: the last
 * two labels, or three under a second level that is itself a public suffix
 * (example.co.uk, example.com.tr, ankara.bel.tr, example.uk.com). Where
 * unrelated people own the names under one parent — hosting and blog
 * platforms, shops, CDN customer names, dynamic DNS — there is no site to
 * share, and neither is there for an address. A list can never be complete,
 * so it leans one way: grouping strangers would give one of them another's
 * technique, while not grouping a real site only costs its names a ladder
 * each. When unsure, a name is left out of any group. Writes the site to out
 * and returns 1, or returns 0 when the host stands alone. */

/* Nothing under these is grouped. */
static const char *const SHARED_SUFFIX[] = {
  /* code, app and static-site hosting */
  "github.io", "githubusercontent.com", "gitlab.io", "bitbucket.io", "codeberg.page",
  "pages.dev", "vercel.app", "netlify.app", "surge.sh", "glitch.me", "neocities.org",
  "replit.app", "repl.co", "onrender.com", "fly.dev", "railway.app", "deno.dev",
  "herokuapp.com", "appspot.com", "run.app", "cloudfunctions.net", "firebaseapp.com",
  "web.app", "workers.dev", "r2.dev", "azurewebsites.net", "azureedge.net", "azurefd.net",
  "azurestaticapps.net", "cloudapp.net", "cloudapp.azure.com", "trafficmanager.net",
  "core.windows.net", "amazonaws.com", "elasticbeanstalk.com", "cloudfront.net",
  "googleusercontent.com", "storage.googleapis.com", "webflow.io",
  /* blogs, shops and personal pages */
  "blogspot.com", "wordpress.com", "tumblr.com", "wixsite.com", "weebly.com",
  "myshopify.com", "substack.com", "itch.io", "livejournal.com", "carrd.co",
  "ucoz.ru", "narod.ru",
  /* CDN customer names */
  "akamaized.net", "akamaihd.net", "akamaiedge.net", "edgekey.net", "edgesuite.net",
  "fastly.net", "fastlylb.net", "b-cdn.net", "kxcdn.com",
  /* dynamic DNS and tunnels */
  "duckdns.org", "ddns.net", "no-ip.org", "hopto.org", "zapto.org", "sytes.net",
  "dyndns.org", "ngrok.io", "ngrok.app", "ngrok-free.app", "trycloudflare.com",
  /* a public suffix a level deeper than the rule below sees: every name right
   * under it is a suffix of its own (a local education authority) */
  "sch.uk",
  NULL
};

/* Second levels under which people register their own names, under any
 * two-letter country domain (co.uk, com.tr, ac.ir, gob.mx, k12.tr). */
static const char *const GENERIC_SLD[] = {
  "co", "com", "net", "org", "gov", "edu", "ac", "gen", "biz", "info", "or", "ne", "go",
  "mil", "int", "nom", "ltd", "plc", "sch", "k12", "gob", "gouv", "govt", NULL
};

/* And these particular ones (the generic ones above, under one country only,
 * would split real sites such as web.de or ad.nl). */
static const char *const PUBLIC_2LD[] = {
  /* Turkey */
  "av.tr", "bbs.tr", "bel.tr", "dr.tr", "kep.tr", "name.tr", "nc.tr", "pol.tr",
  "tel.tr", "tsk.tr", "tv.tr", "web.tr",
  /* United Kingdom, Japan, Iran */
  "me.uk", "nhs.uk", "police.uk", "ad.jp", "ed.jp", "gr.jp", "lg.jp", "id.ir",
  /* Russia, Ukraine */
  "msk.ru", "spb.ru", "nov.ru", "msk.su", "spb.su", "kiev.ua", "kyiv.ua", "in.ua", "pp.ua",
  /* elsewhere */
  "id.au", "asn.au", "firm.in", "ind.in", "my.id", "web.id", "blog.br", "eti.br",
  "muni.il", "school.nz", "geek.nz", "kiwi.nz",
  /* second levels sold under generic domains (CentralNic and others) */
  "uk.com", "us.com", "eu.com", "gb.com", "de.com", "br.com", "cn.com", "jpn.com",
  "ru.com", "sa.com", "za.com", "kr.com", "hu.com", "no.com", "se.com", "qc.com",
  "uy.com", "gr.com", "ae.org", "us.org", "uk.net", "gb.net", "se.net", "hu.net",
  "in.net", "jp.net",
  NULL
};

/* One service under several registrable domains: what its first name
 * teaches is kept for all of them, under the first domain listed. Discord
 * opens discord.com, gateway.discord.gg, cdn.discordapp.com,
 * media.discordapp.net and discord.media one after another, and each paid a
 * ladder of its own on first contact while the app's loading screen waited.
 * Only one owner's domains for one product, filtered alike; a name's own
 * entry still wins, and a technique that fails there is let go
 * (hs_unlearn). */
static const char *const SITE_FAMILY[][8] = {
  { "discord.com", "discord.gg", "discordapp.com", "discordapp.net", "discord.media", "discordcdn.com", "discord.co", NULL },
  { "youtube.com", "youtu.be", "ytimg.com", "googlevideo.com", "ggpht.com", "youtube-nocookie.com", NULL },
  { "x.com", "twitter.com", "twimg.com", "t.co", NULL },
  { "instagram.com", "cdninstagram.com", NULL },
  { "facebook.com", "fbcdn.net", "fb.com", "fbsbx.com", "messenger.com", NULL },
  { "whatsapp.com", "whatsapp.net", NULL },
  { "telegram.org", "t.me", "telegram.me", "telesco.pe", "tdesktop.com", "telegra.ph", NULL },
  { "roblox.com", "rbxcdn.com", "rbx.com", NULL },
  { "riotgames.com", "leagueoflegends.com", "pvp.net", "riotcdn.net", "playvalorant.com", "lolstatic.com", NULL },
  { "twitch.tv", "ttvnw.net", "jtvnw.net", NULL },
  { "spotify.com", "scdn.co", "spotifycdn.com", NULL },
  { "reddit.com", "redd.it", "redditmedia.com", "redditstatic.com", NULL },
  { "tiktok.com", "tiktokcdn.com", "tiktokv.com", NULL },
  { "signal.org", "whispersystems.org", NULL },
  { NULL }
};

/* The family's first domain for site, or site itself. */
static const char *site_family(const char *site) {
  for (int f = 0; SITE_FAMILY[f][0]; f++)
    for (int i = 0; SITE_FAMILY[f][i]; i++)
      if (strcmp(site, SITE_FAMILY[f][i]) == 0) return SITE_FAMILY[f][0];
  return site;
}

/* h (n characters) is suf, or ends in "." + suf. */
static int under(const char *h, size_t n, const char *suf) {
  size_t m = strlen(suf);
  return n >= m && strcmp(h + n - m, suf) == 0 && (n == m || h[n - m - 1] == '.');
}

/* The registrable domain alone, without SITE_FAMILY (see site_of). */
static int site_reg(const char *h, char *out, size_t cap) {
  char low[256];
  size_t n = 0;
  out[0] = 0;
  for (; h[n] && n + 1 < sizeof(low); n++)
    low[n] = (h[n] >= 'A' && h[n] <= 'Z') ? (char)(h[n] + 32) : h[n];
  if (h[n]) return 0;                          /* longer than a name can be */
  if (n && low[n - 1] == '.') n--;             /* "example.com." */
  low[n] = 0;
  if (n == 0 || ip_literal(low)) return 0;
  for (int i = 0; SHARED_SUFFIX[i]; i++)
    if (under(low, n, SHARED_SUFFIX[i])) return 0;
  /* Where the last three labels start: dot[0] is the last dot, dot[1] the one
   * before it, dot[2] the one before that (-1 when there is none). */
  int dot[3] = { -1, -1, -1 }, nd = 0;
  for (int i = (int)n - 1; i >= 0 && nd < 3; i--) if (low[i] == '.') dot[nd++] = i;
  if (nd == 0) return 0;                       /* one label: "localhost" */
  int keep = 2;
  const char *sld = low + (dot[1] + 1);        /* the second-level label (dot[1] may be -1) */
  size_t sld_len = (size_t)(dot[0] - (dot[1] + 1));
  if (n - (size_t)dot[0] - 1 == 2) {           /* a two-letter country domain */
    for (int i = 0; GENERIC_SLD[i]; i++)
      if (strlen(GENERIC_SLD[i]) == sld_len && strncmp(sld, GENERIC_SLD[i], sld_len) == 0) keep = 3;
    /* Every two-letter name right under .us is a state, and the names under
     * a state are towns, schools and libraries: nobody's one site. */
    if (sld_len == 2 && strcmp(low + dot[0] + 1, "us") == 0) return 0;
  }
  for (int i = 0; PUBLIC_2LD[i]; i++)
    if (strcmp(sld, PUBLIC_2LD[i]) == 0) keep = 3;
  if (nd < keep - 1) return 0;                 /* "co.uk" itself is no one's site */
  int start = nd >= keep ? dot[keep - 1] + 1 : 0;
  /* example.blogspot.de, example.blogspot.com.tr: Blogger's country names */
  if (strncmp(low + start, "blogspot.", 9) == 0) return 0;
  if (n - (size_t)start + 1 > cap) return 0;
  memcpy(out, low + start, n - (size_t)start);
  out[n - (size_t)start] = 0;
  return 1;
}

/* The site a technique is shared across: the registrable domain, or its
 * service's first domain (SITE_FAMILY). */
static int site_of(const char *h, char *out, size_t cap) {
  if (!site_reg(h, out, cap)) return 0;
  const char *fam = site_family(out);
  if (fam != out) {
    if (strlen(fam) + 1 > cap) return 0;
    memmove(out, fam, strlen(fam) + 1);
  }
  return 1;
}

/* The site to keep alongside h, if it is not h itself. */
static int site_key(const char *h, char *out, size_t cap) {
  return site_of(h, out, cap) && strcmp(out, h) != 0;
}

/* age_ms, used before its definition below. */
static uint64_t age_ms(uint64_t now, uint64_t t);

/* ── sites seen working ─────────────────────────────────────────────────
 * A connection to some name of a site that answered a request and was never
 * cut shows the site works through Shroudly. A ladder that gives up on
 * another of its names soon after is about that name alone (an API, a
 * tracker or a WebSocket that turns this client away): not the network
 * blocking the site, and the report says so, so the app does not raise an
 * alarm over a page that loads. Keyed by site, or by the name itself where it
 * has none (an address, a name under a shared suffix). */
#define OK_SLOTS     128
#define OK_RECENT_MS (10 * 60 * 1000)
static struct { char site[256]; uint64_t t; } g_ok[OK_SLOTS];
static mutex_t g_ok_mx;

/* By the registrable domain, never SITE_FAMILY: a service's other domains
 * are often other addresses (i.ytimg.com, googlevideo.com beside
 * youtube.com), which a network blocks on their own (issue #79). Their
 * failing while youtube.com works is still a block, told as one. */
static void ok_key(const char *h, char *out, size_t cap) {
  if (!site_reg(h, out, cap)) { strncpy(out, h, cap - 1); out[cap - 1] = 0; }
}

static void front_put(const char *host, const uint8_t a[4]);   /* see "Google's front ends" */
static void kin_put(const char *host, const uint8_t a[4]);     /* see "a site's other servers" */

static void ok_put(const char *h) {
  char k[256];
  ok_key(h, k, sizeof(k));
  if (!k[0]) return;
  uint64_t now = now_ms();
  mutex_lock(&g_ok_mx);
  int slot = 0;
  for (int i = 0; i < OK_SLOTS; i++) {
    if (g_ok[i].site[0] && strcmp(g_ok[i].site, k) == 0) { slot = i; break; }
    if (g_ok[i].t < g_ok[slot].t) slot = i;   /* else the oldest (or an empty one) */
  }
  memcpy(g_ok[slot].site, k, strlen(k) + 1);
  g_ok[slot].t = now;
  mutex_unlock(&g_ok_mx);
}

static int ok_recent(const char *h) {
  char k[256];
  ok_key(h, k, sizeof(k));
  if (!k[0]) return 0;
  int yes = 0;
  mutex_lock(&g_ok_mx);
  uint64_t now = now_ms();
  for (int i = 0; i < OK_SLOTS; i++)
    if (g_ok[i].site[0] && strcmp(g_ok[i].site, k) == 0) { yes = age_ms(now, g_ok[i].t) < OK_RECENT_MS; break; }
  mutex_unlock(&g_ok_mx);
  return yes;
}

/* ── hosts that came to nothing ──────────────────────────────────────────
 * The names whose last ladder ended with nothing answered, and when (see
 * COOL_MS). Keyed by the name itself: one dead endpoint says nothing about
 * the other names of its site. */
#define COOL_SLOTS 64
static struct { char host[256]; uint64_t t; } g_cool[COOL_SLOTS];
static mutex_t g_cool_mx;

static void cool_put(const char *h) {
  if (!h[0]) return;
  mutex_lock(&g_cool_mx);
  int slot = 0;
  for (int i = 0; i < COOL_SLOTS; i++) {
    if (g_cool[i].host[0] && strcmp(g_cool[i].host, h) == 0) { slot = i; break; }
    if (g_cool[i].t < g_cool[slot].t) slot = i;   /* else the oldest (or an empty one) */
  }
  snprintf(g_cool[slot].host, sizeof(g_cool[slot].host), "%s", h);
  g_cool[slot].t = now_ms();
  mutex_unlock(&g_cool_mx);
}

/* ── names every technique failed on ─────────────────────────────────────
 * The last way out takes a name over only from a ladder that tried its whole
 * list (see BURST_BATCH). For EX_MS after one that did, the name's next
 * ladders keep to two connections, as a name that rests does (COOL_MS: what
 * failed whole a moment ago is not sent twenty connections each time an app
 * tries again), and may hand it over without getting through the list again. Anything
 * answering for the name ends it (cool_drop). */
#define EX_SLOTS 128
#define EX_MS    (15 * 60 * 1000)
static struct { char host[256]; uint64_t t; } g_ex[EX_SLOTS];

static void ex_put(const char *h) {
  if (!h[0] || strlen(h) >= sizeof(g_ex[0].host)) return;
  mutex_lock(&g_cool_mx);
  int slot = 0;
  for (int i = 0; i < EX_SLOTS; i++) {
    if (g_ex[i].host[0] && strcmp(g_ex[i].host, h) == 0) { slot = i; break; }
    if (g_ex[i].t < g_ex[slot].t) slot = i;   /* else the oldest (or an empty one) */
  }
  snprintf(g_ex[slot].host, sizeof(g_ex[slot].host), "%s", h);
  g_ex[slot].t = now_ms();
  mutex_unlock(&g_cool_mx);
}

static int ex_recent(const char *h) {
  int yes = 0;
  mutex_lock(&g_cool_mx);
  uint64_t now = now_ms();
  for (int i = 0; i < EX_SLOTS; i++)
    if (g_ex[i].host[0] && strcmp(g_ex[i].host, h) == 0) { yes = age_ms(now, g_ex[i].t) < EX_MS; break; }
  mutex_unlock(&g_cool_mx);
  return yes;
}

/* One connection goes through the rest of the list for a name (BURST_BATCH);
 * a browser opens several to a site at once, and the others wait for what
 * that one finds instead of each sending the server twenty handshakes
 * (burst_take: 1 for the one that does it; burst_on: someone is). */
#define BURST_SLOTS 32
static struct { char host[256]; } g_burst[BURST_SLOTS];

static int burst_take(const char *h) {
  int slot = -1, got = 0;
  if (!h[0] || strlen(h) >= sizeof(g_burst[0].host)) return 1;
  mutex_lock(&g_cool_mx);
  for (int i = 0; i < BURST_SLOTS; i++) {
    if (g_burst[i].host[0] && strcmp(g_burst[i].host, h) == 0) { slot = -2; break; }
    if (!g_burst[i].host[0] && slot == -1) slot = i;
  }
  if (slot >= 0) { snprintf(g_burst[slot].host, sizeof(g_burst[slot].host), "%s", h); got = 1; }
  mutex_unlock(&g_cool_mx);
  /* No slot left: it does its own, rather than wait for nobody. */
  return got || slot == -1;
}

static int burst_on(const char *h) {
  int yes = 0;
  mutex_lock(&g_cool_mx);
  for (int i = 0; i < BURST_SLOTS && !yes; i++) yes = g_burst[i].host[0] && strcmp(g_burst[i].host, h) == 0;
  mutex_unlock(&g_cool_mx);
  return yes;
}

static void burst_give(const char *h) {
  mutex_lock(&g_cool_mx);
  for (int i = 0; i < BURST_SLOTS; i++)
    if (g_burst[i].host[0] && strcmp(g_burst[i].host, h) == 0) { g_burst[i].host[0] = 0; break; }
  mutex_unlock(&g_cool_mx);
}

static void ex_forget(void) {
  mutex_lock(&g_cool_mx);
  memset(g_ex, 0, sizeof(g_ex));
  mutex_unlock(&g_cool_mx);
}

static int cool_is(const char *h) {
  int yes = 0;
  mutex_lock(&g_cool_mx);
  uint64_t now = now_ms();   /* under the lock: see age_ms */
  for (int i = 0; i < COOL_SLOTS; i++)
    if (g_cool[i].host[0] && strcmp(g_cool[i].host, h) == 0) { yes = age_ms(now, g_cool[i].t) < COOL_MS; break; }
  mutex_unlock(&g_cool_mx);
  return yes;
}

/* ── names the last way out carries ──────────────────────────────────────
 * A name that nothing but the last way out (--fallback-file) got through to,
 * and when it first did: its next connections go straight there instead of
 * paying the whole ladder again, for FB_MS. Then the techniques are tried
 * again: until 2.6.74 each connection Tor carried renewed the time, so a
 * name Tor took once (a moment the network failed, a wake from sleep) stayed
 * on Tor for as long as it was used, and everything crawled ("since the Tor
 * feature it always uses Tor"). Keyed by the name itself, never its site:
 * one name of a site needing it says nothing about the others (an API that
 * turns this client away, say). */
#define FB_SLOTS 128
#define FB_MS    (15 * 60 * 1000)
static struct { char host[256]; char site[256]; uint64_t t; } g_fb[FB_SLOTS];
static mutex_t g_fb_mx;

/* Kept, or its time renewed. 1 if it was not kept before. */
static int fb_put(const char *h) {
  if (!h[0] || strlen(h) >= sizeof(g_fb[0].host)) return 0;
  mutex_lock(&g_fb_mx);
  uint64_t now = now_ms();
  int slot = 0, had = 0;
  for (int i = 0; i < FB_SLOTS; i++) {
    if (g_fb[i].host[0] && strcmp(g_fb[i].host, h) == 0) { slot = i; had = age_ms(now, g_fb[i].t) < FB_MS; break; }
    if (g_fb[i].t < g_fb[slot].t) slot = i;   /* else the oldest (or an empty one) */
  }
  /* Kept already: its time stays, so the techniques get their turn again. */
  if (!had) {
    snprintf(g_fb[slot].host, sizeof(g_fb[slot].host), "%s", h);
    if (!site_reg(h, g_fb[slot].site, sizeof(g_fb[slot].site))) g_fb[slot].site[0] = 0;
    g_fb[slot].t = now;
  }
  mutex_unlock(&g_fb_mx);
  return !had;
}

/* ── names the network keeps cutting ─────────────────────────────────────
 * A name a technique opens but the network cuts each time soon after (in
 * Iran, WhatsApp's and Instagram's: they connect, then nothing comes back):
 * another technique is tried for its next connection (hs_on_cut), and once
 * its cuts within CUTS_WIN_MS weigh CUTS_TO_FB (three sure ones, see
 * CUT_W_SURE), while no connection to the site was answered (report: not
 * site_ok), its next connections go to
 * the last way out first, where one is set and may be used (fallback_ok).
 * Not running yet, that is said (fallback, ok 0) with the name, which starts
 * it or asks the user; the techniques go on meanwhile. Per name, as g_fb. */
#define CUT_SLOTS   128
#define CUTS_TO_FB  6
/* What one cut weighs toward CUTS_TO_FB: a connection that stopped in the
 * middle of a record or was reset on a request in flight is the network's
 * doing, three of them are enough; a request nobody answered (noreply) is
 * what a server holding a request open looks like too (a long poll, a video
 * server that never got to it), so it takes six of those. Until 2.6.75 every
 * cut counted alike: on Türk Telekom three connections to one of YouTube's
 * video servers going unanswered at the same moment were enough to send it
 * to Tor, on a network that blocks none of it. */
#define CUT_W_SURE  2
#define CUT_W_WEAK  1
#define CUTS_WIN_MS (10 * 60 * 1000)
static struct { char host[256]; int n; uint64_t t; } g_cuts[CUT_SLOTS];
static mutex_t g_cuts_mx;

static void cuts_note(const char *h, int w) {
  if (!h || !h[0] || strlen(h) >= sizeof(g_cuts[0].host)) return;
  mutex_lock(&g_cuts_mx);
  uint64_t now = now_ms();
  int slot = 0, had = 0;
  for (int i = 0; i < CUT_SLOTS; i++) {
    if (g_cuts[i].host[0] && strcmp(g_cuts[i].host, h) == 0) { slot = i; had = 1; break; }
    if (g_cuts[i].t < g_cuts[slot].t) slot = i;   /* else the oldest (or an empty one) */
  }
  if (!had || age_ms(now, g_cuts[slot].t) >= CUTS_WIN_MS) {
    snprintf(g_cuts[slot].host, sizeof(g_cuts[slot].host), "%s", h);
    g_cuts[slot].n = 0;
  }
  g_cuts[slot].n += w;
  g_cuts[slot].t = now;
  mutex_unlock(&g_cuts_mx);
}

static int cuts_many(const char *h) {
  int yes = 0;
  mutex_lock(&g_cuts_mx);
  uint64_t now = now_ms();
  for (int i = 0; i < CUT_SLOTS; i++)
    if (g_cuts[i].host[0] && strcmp(g_cuts[i].host, h) == 0) { yes = g_cuts[i].n >= CUTS_TO_FB && age_ms(now, g_cuts[i].t) < CUTS_WIN_MS; break; }
  mutex_unlock(&g_cuts_mx);
  return yes;
}

/* ── a network that freezes a name after so many bytes ───────────────────
 * Connections to one name that each stop in the middle of a TLS record at
 * about the same amount from the server: what a filter does that lets a
 * connection open and then starves it (Russia: about 16 KB to Cloudflare's
 * addresses; Iran, Shatel: abs.twimg.com and pbs.twimg.com at 43 to 46 KB,
 * eighteen times in six minutes, so X opened and never finished loading).
 * It is the address and the amount, not the name in the handshake, so no
 * technique gets past it: after FRZ_SAME of them the name's next
 * connections go to the last way out. Counted whether or not the site's
 * other connections answer (site_ok): a server holding a request open does
 * not stop in the middle of a record at the same byte each time. */
#define FRZ_SLOTS 64
#define FRZ_SAME  3
#define FRZ_MIN_KB 4
static struct { char host[256]; int kb, same; uint64_t t; } g_frz[FRZ_SLOTS];

static void cuts_freeze(const char *h, int kb) {
  if (!h || !h[0] || strlen(h) >= sizeof(g_frz[0].host) || kb < FRZ_MIN_KB) return;
  int reached = 0;
  mutex_lock(&g_cuts_mx);
  uint64_t now = now_ms();
  int slot = 0, had = 0;
  for (int i = 0; i < FRZ_SLOTS; i++) {
    if (g_frz[i].host[0] && strcmp(g_frz[i].host, h) == 0) { slot = i; had = 1; break; }
    if (g_frz[i].t < g_frz[slot].t) slot = i;
  }
  int alike = had && age_ms(now, g_frz[slot].t) < CUTS_WIN_MS;
  if (alike) {
    int d = kb > g_frz[slot].kb ? kb - g_frz[slot].kb : g_frz[slot].kb - kb;
    int tol = g_frz[slot].kb / 8 > 2 ? g_frz[slot].kb / 8 : 2;
    alike = d <= tol;
  }
  if (!alike) {
    snprintf(g_frz[slot].host, sizeof(g_frz[slot].host), "%s", h);
    g_frz[slot].kb = kb;
    g_frz[slot].same = 0;
  }
  g_frz[slot].same++;
  g_frz[slot].t = now;
  reached = g_frz[slot].same >= FRZ_SAME;
  mutex_unlock(&g_cuts_mx);
  if (reached) cuts_note(h, CUTS_TO_FB);
}

static void cuts_forget(void) {
  mutex_lock(&g_cuts_mx);
  memset(g_cuts, 0, sizeof(g_cuts));
  memset(g_frz, 0, sizeof(g_frz));
  mutex_unlock(&g_cuts_mx);
}

/* Another name of a site the last way out carries now (issue #77): its
 * ladder is quick where the last way out is up, so a page's images and API
 * names do not each wait as long as the first did. The untouched request
 * gets a moment, not its five seconds, and the whole list goes out at once
 * (BURST_SITE). Until 2.6.75 it was short instead: six seconds, which the
 * untouched request alone used up, and then the last way out, with no
 * technique tried. One name of Roblox that answers nobody had sent the
 * game's other names to Tor like that (Türk Telekom: "it freezes, it cuts
 * out halfway"), where a technique opens every one of them. */
static int fb_site_is(const char *h) {
  char site[256];
  /* By the registrable domain, never SITE_FAMILY (as ok_key, #79): since
   * 2.6.58 one Roblox name the last way out carried (a stats server that
   * does not answer) gave every rbxcdn.com name the short ladder too, and
   * the game's maps and items went to Tor after 6 s, where they crawl. */
  if (!site_reg(h, site, sizeof(site))) return 0;
  int yes = 0;
  mutex_lock(&g_fb_mx);
  uint64_t now = now_ms();
  for (int i = 0; i < FB_SLOTS && !yes; i++)
    if (g_fb[i].host[0] && g_fb[i].site[0] && strcmp(g_fb[i].site, site) == 0) yes = age_ms(now, g_fb[i].t) < FB_MS;
  mutex_unlock(&g_fb_mx);
  return yes;
}

static int fb_is(const char *h) {
  int yes = 0;
  mutex_lock(&g_fb_mx);
  uint64_t now = now_ms();
  for (int i = 0; i < FB_SLOTS; i++)
    if (g_fb[i].host[0] && strcmp(g_fb[i].host, h) == 0) { yes = age_ms(now, g_fb[i].t) < FB_MS; break; }
  mutex_unlock(&g_fb_mx);
  return yes;
}

static void fb_drop(const char *h) {
  mutex_lock(&g_fb_mx);
  for (int i = 0; i < FB_SLOTS; i++)
    if (g_fb[i].host[0] && strcmp(g_fb[i].host, h) == 0) { g_fb[i].host[0] = 0; g_fb[i].t = 0; }
  mutex_unlock(&g_fb_mx);
}

/* The other names of h's site the last way out keeps, let go. */
static void fb_drop_site(const char *h) {
  char site[256];
  if (!site_reg(h, site, sizeof(site))) return;
  mutex_lock(&g_fb_mx);
  for (int i = 0; i < FB_SLOTS; i++)
    if (g_fb[i].host[0] && g_fb[i].site[0] && strcmp(g_fb[i].site, site) == 0) { g_fb[i].host[0] = 0; g_fb[i].t = 0; }
  mutex_unlock(&g_fb_mx);
}

/* Something answered for the host. */
static void cool_drop(const char *h) {
  mutex_lock(&g_cool_mx);
  for (int i = 0; i < COOL_SLOTS; i++)
    if (g_cool[i].host[0] && strcmp(g_cool[i].host, h) == 0) { g_cool[i].host[0] = 0; g_cool[i].t = 0; break; }
  for (int i = 0; i < EX_SLOTS; i++)
    if (g_ex[i].host[0] && strcmp(g_ex[i].host, h) == 0) { g_ex[i].host[0] = 0; g_ex[i].t = 0; break; }
  mutex_unlock(&g_cool_mx);
}

/* Room for one more re-dialled connection (see EXTRA_LEGS_MAX): 1 with it
 * taken, to be given back with room_give once that connection is closed or
 * becomes the one relayed. */
static _Atomic int g_extra_legs = 0;

static int room_take(void) {
  if (atomic_fetch_add(&g_extra_legs, 1) < EXTRA_LEGS_MAX) return 1;
  atomic_fetch_sub(&g_extra_legs, 1);
  return 0;
}
static void room_give(void) { atomic_fetch_sub(&g_extra_legs, 1); }

/* ── per-host learned strategy (auto-probe cache) ───────────────────────── */
/* t: when it was learned, or last opened the name (hs_keep); proved: when
 * the untouched request was last shown blocked beside it (learned, or
 * confirmed by a race); told: when the app was last told it still works
 * (the "kept" line). */
typedef struct { char host[256]; int preset; uint64_t t; int used; uint64_t proved, told; } hoststrat;
#define HS_SIZE 512
/* A technique unused this long is checked again before it is relied on: the
 * next ladder races the untouched request against it (see handle). A block
 * that was lifted, or a technique learned from a fluke, is then let go, and
 * one still needed costs that check next to nothing.
 *
 * Counted from the last time it opened the name, not from when it was
 * learned. Until 2.6.82 it counted from the learning alone, and the race to
 * confirm a technique taught the app nothing new, so the age the app keeps
 * (LEARN, after every start) only ever grew: from half an hour after a site
 * was learned, every start of the engine (a reboot, Android ending the app,
 * an update) had every site the user opens race the untouched request
 * first, its moment alone (race_head, up to a second) paid on each site's
 * first connection, for a month, where ByeByeDPI pays nothing (a report
 * from Türk Telekom). Now a technique that opens the name moves t on
 * (hs_keep), and the app is told so (the "kept" line, at most every
 * HS_TELL_MS for a name), so a site in use keeps its technique across
 * restarts without that race.
 *
 * Its use is not proof the block is still there, though, and a lifted one
 * must still be found: one in use for HS_RECHECK_MS since it was last shown
 * needed (proved) is raced all the same. The app keeps one time only, so
 * after a restart `proved` is the time it gives back (the last use): a
 * site in use all day across restarts is then checked once it rests half
 * an hour, which every site does at night. Fewer checks also means fewer of
 * the wrong letting-go that a throttled check can cause (issue #89). */
#define HS_VERIFY_MS  (30 * 60 * 1000)
#define HS_RECHECK_MS (6 * 60 * 60 * 1000)
#define HS_TELL_MS    (10 * 60 * 1000)
static hoststrat g_hs[HS_SIZE];
static mutex_t   g_hs_mx;
/* Moves on each time something is learned (hs_put): a ladder under way
 * looks for what another name of its site found only when it has. */
static _Atomic unsigned g_hs_gen = 0;

/* Per host, the technique a silent ladder did not get to (see below). Long
 * enough to live through a browser's retries; short enough that a lifted
 * block, or another network, gets its untouched attempt back soon. */
typedef struct { char host[256]; int next; uint64_t t; int used;  int plain; /* left by a plain-HTTP ladder */ } hostresume;
#define RS_SIZE   128
#define RS_TTL_MS (10 * 60 * 1000)
static hostresume g_rs[RS_SIZE];

/* How long ago t was. Another thread may have stored t after the caller read
 * the clock, which makes t the later of the two: that is no time at all, not
 * an unsigned wrap to half a billion years. */
static uint64_t age_ms(uint64_t now, uint64_t t) { return t > now ? 0 : now - t; }

/* Caller holds g_hs_mx. */
static int hs_find(const char *k) {
  for (int i = 0; i < HS_SIZE; i++)
    if (g_hs[i].used && strcmp(g_hs[i].host, k) == 0) return i;
  return -1;
}
static int rs_find(const char *k) {
  for (int i = 0; i < RS_SIZE; i++)
    if (g_rs[i].used && strcmp(g_rs[i].host, k) == 0) return i;
  return -1;
}

/* The host's own entry, else its site's; *inherited says which (may be NULL). */
static int hs_get(const char *h, int *inherited) {
  char site[256];
  int has_site = site_key(h, site, sizeof(site));
  mutex_lock(&g_hs_mx);
  int r = -1, inh = 0, i = hs_find(h);
  if (i >= 0) r = g_hs[i].preset;
  else if (has_site && (i = hs_find(site)) >= 0) { r = g_hs[i].preset; inh = 1; }
  mutex_unlock(&g_hs_mx);
  if (inherited) *inherited = inh;
  return r;
}

/* Caller holds g_hs_mx. Only the technique: where a silent search left off is
 * not this function's business (see hs_put and hs_on_cut). */
static void hs_store(const char *k, int preset) {
  /* The key's own entry first: a host that is learned again must replace
   * what was known, not sit behind it where hs_get would never look. */
  int slot = hs_find(k);
  uint64_t old = (uint64_t)-1;
  if (slot < 0) {   /* else a free slot, else the least recently learned */
    for (int i = 0; i < HS_SIZE; i++) {
      if (!g_hs[i].used) { slot = i; break; }
      if (g_hs[i].t < old) { old = g_hs[i].t; slot = i; }
    }
  }
  if (slot < 0) slot = 0;
  memset(&g_hs[slot], 0, sizeof(g_hs[slot]));
  strncpy(g_hs[slot].host, k, sizeof(g_hs[slot].host) - 1);
  g_hs[slot].preset = preset; g_hs[slot].t = now_ms(); g_hs[slot].used = 1;
  g_hs[slot].proved = g_hs[slot].told = g_hs[slot].t;
}

/* Learned for the host, and for its site: the network showed this host needs
 * it (see ladder_won), which is what makes it worth sharing. */
static void hs_put(const char *h, int preset) {
  char site[256], other[256];
  int in_site = site_of(h, site, sizeof(site));       /* its site, perhaps h itself */
  mutex_lock(&g_hs_mx);
  hs_store(h, preset);
  if (in_site && strcmp(site, h) != 0) hs_store(site, preset);
  atomic_fetch_add(&g_hs_gen, 1);
  /* Something works here now, so where a silent search left off no longer
   * matters: not for this name, and not for any name of its site, which take
   * this instead. */
  for (int i = 0; i < RS_SIZE; i++)
    if (g_rs[i].used && (strcmp(g_rs[i].host, h) == 0 ||
        (in_site && site_of(g_rs[i].host, other, sizeof(other)) && strcmp(other, site) == 0)))
      g_rs[i].used = 0;
  mutex_unlock(&g_hs_mx);
}

/* Learned for this one name: nothing was shown about its site. */
static void hs_put_own(const char *h, int preset) {
  mutex_lock(&g_hs_mx);
  hs_store(h, preset);
  atomic_fetch_add(&g_hs_gen, 1);
  mutex_unlock(&g_hs_mx);
}

/* The technique a ladder started with failed, and the untouched request then
 * got through: forget it where it came from — the host's own entry, or the
 * site's, so a stale site entry does not go on costing every other name of the
 * site a failed attempt. */
static void hs_unlearn(const char *h, int inherited) {
  char site[256];
  if (inherited && !site_key(h, site, sizeof(site))) return;
  mutex_lock(&g_hs_mx);
  int i = hs_find(inherited ? site : h);
  if (i >= 0) g_hs[i].used = 0;
  mutex_unlock(&g_hs_mx);
}

/* The technique the ladder opened with, `preset`, opened the name again:
 * where it came from (the name's own entry, or its site's when inherited),
 * it is as fresh as now (see HS_VERIFY_MS); proven: and the untouched
 * request was shown blocked beside it. 1 with the entry's key in out when
 * the app is to be told (at most every HS_TELL_MS for it, unless proven):
 * another thread may have learned another technique for it meanwhile, which
 * is then left alone. */
static int hs_keep(const char *h, int inherited, int preset, int proven, char *out, size_t cap) {
  char site[256];
  if (inherited && !site_key(h, site, sizeof(site))) return 0;
  const char *k = inherited ? site : h;
  int tell = 0;
  mutex_lock(&g_hs_mx);
  uint64_t now = now_ms();
  int i = hs_find(k);
  if (i >= 0 && g_hs[i].preset == preset) {
    g_hs[i].t = now;
    if (proven) g_hs[i].proved = now;
    if (proven || age_ms(now, g_hs[i].told) >= HS_TELL_MS) { g_hs[i].told = now; tell = 1; }
  }
  mutex_unlock(&g_hs_mx);
  if (tell) snprintf(out, cap, "%s", k);
  return tell;
}

/* Tell the app a technique it keeps still works for host (see hs_keep). */
static void json_host(char *out, size_t cap, const char *in);
static void tell_kept(const char *host, int preset) {
  char h[256];
  json_host(h, sizeof(h), host);
  engine_printf("{\"type\":\"kept\",\"host\":\"%s\",\"strategy\":\"%s\"}\n", h, strategy_preset(preset)->name);
}

/* ── what opens sites on this network ───────────────────────────────────
 * A filter is one machine with one way of reading a handshake, so the
 * technique that gets past it for one blocked site nearly always gets past
 * it for the next. Yet a name with nothing learned for it, nor for its site,
 * started from the untouched request every time: behind a filter that drops
 * without a word, that is a second or more of silence (UNHEARD_MS) before
 * any technique goes out, then the list a batch at a time, for every new
 * blocked name, every time. ByeByeDPI, which applies one fixed method to
 * everything from the first packet, opened the same sites visibly sooner on
 * the same line (a report from Türk Telekom), with the line itself just as
 * fast through Shroudly as without it.
 *
 * So the engine keeps, for this run, which TLS technique opened which
 * sites, from proof alone: a ladder that learned it the way ladder_won
 * learns (the untouched request refused, or still unanswered while the
 * technique got through). Once one technique has opened two different
 * sites like that (by site, so two names of one site count once), a name
 * with nothing of its own races it against the untouched request
 * (net_best, see handle): the untouched request still goes first, with the
 * same short moment to itself as a technique learned long ago is raced
 * with (race_head), so a site that is not blocked answers it and is relayed
 * untouched, as before; a blocked one is answered through the technique a
 * moment later, instead of after the silence and the batches. It is a
 * presumption, never evidence: nothing is learned for the name from it
 * unless the untouched request is shown blocked (see ladder_won).
 *
 * Of a network, and this engine is not told which network it is on, so it
 * is forgotten when the app says the network changed (NET-CHANGED) and at
 * every start; not kept across restarts, where a few blocked sites learn
 * it again within the first minute. On a network it no longer fits it costs
 * nothing a fresh ladder would not: the untouched request has its moment,
 * and the technique that fails there is followed at the same time as a
 * fresh ladder would start on its list. The most recently proven technique
 * of those that opened two sites is the one used, so a filter that changes
 * what it looks at is followed within two sites. Under g_hs_mx. */
#define NET_SITES 2
typedef struct { char site[NET_SITES][256]; int n; uint64_t t; } netbest;
static netbest g_net[STRATEGY_MAX_PRESETS];

/* Caller holds g_hs_mx. h was shown blocked here and opened with preset. */
static void net_note(const char *h, int preset) {
  if (preset < 0 || preset >= STRATEGY_MAX_PRESETS || !h[0]) return;
  char site[256];
  if (!site_of(h, site, sizeof(site))) snprintf(site, sizeof(site), "%s", h);
  netbest *b = &g_net[preset];
  int k = 0;
  while (k < b->n && strcmp(b->site[k], site) != 0) k++;
  if (k == b->n && b->n < NET_SITES) memcpy(b->site[b->n++], site, strlen(site) + 1);
  b->t = now_ms();
}

/* The technique that opened NET_SITES sites here, the most recently proven
 * of them, or -1. */
static int net_best(void) {
  int best = -1, np = strategy_preset_count();
  mutex_lock(&g_hs_mx);
  for (int i = 0; i < np && i < STRATEGY_MAX_PRESETS; i++)
    if (g_net[i].n >= NET_SITES && (best < 0 || g_net[i].t > g_net[best].t)) best = i;
  mutex_unlock(&g_hs_mx);
  return best;
}

static void net_forget(void) {
  mutex_lock(&g_hs_mx);
  memset(g_net, 0, sizeof(g_net));
  mutex_unlock(&g_hs_mx);
}

/* The app says the network changed (NET-CHANGED). */
static _Atomic int g_udp_ask;   /* the way this network's questions start with (udp_ask) */
void engine_network_changed(void) { net_forget(); atomic_store(&g_udp_ask, 0); }

/* Advanced mode beside the engine (engine_set_advanced). */
static atomic_int g_advanced;
void engine_set_advanced(int on) { atomic_store(&g_advanced, on ? 1 : 0); }

/* ── where a silent ladder left off ──────────────────────────────────────
 * On a network that drops a blocked handshake without a word, every attempt
 * costs its whole wait, so one connection's budget covers the untouched
 * attempt and the first four techniques, no more. A site that only a later
 * one opens would never be reached: every connection would try the same few
 * and fail. So when a ladder runs out with nothing answered and nothing
 * refused, the first technique it did not get to is remembered, and the host's
 * next connection carries on from there and wraps around the list. Browsers
 * retry a page that failed, so a few connections give every technique its
 * turn; once one works the learned strategy above takes over and this entry
 * goes.
 *
 * A server that is down looks exactly the same, so this is a place to search
 * from, never evidence: the resumed ladder still sends the untouched request
 * first, races the technique beside it, and learns only if the untouched one
 * is still unanswered when the technique gets through. And it is kept for the
 * one name only: an outage of api. says nothing about www. Under the same lock
 * as the learned strategies. */

/* Caller holds g_hs_mx. The live resume entry for k, or -1; an expired one
 * is let go. */
static int rs_live(const char *k, uint64_t now) {
  int i = rs_find(k);
  if (i < 0) return -1;
  if (age_ms(now, g_rs[i].t) < RS_TTL_MS) return i;
  g_rs[i].used = 0;
  return -1;
}

/* Where a host's ladder starts: *from >= 0 to carry on its own silent search
 * from there, else *learned >= 0 to open with a known technique (*inherited
 * when it is the site's; *stale when it was learned so long ago that it is to
 * be checked again, see HS_VERIFY_MS), else neither. A resume point comes
 * before a learned technique: it means the last ladder, that technique
 * included, came to nothing. resume: 0 to ignore resume points, 1 a TLS
 * ladder, 2 a plain-HTTP one, which carries on only where a plain-HTTP
 * ladder left off (one the network dropped the request of: a name's
 * handshake being dropped says nothing about its http:// requests, and a
 * slow server is not to be sent the request twice for it). With nothing of its own and nothing
 * learned for its site, a name carries on where its site's last name left
 * off (*site_from): a site of many names, a video CDN's (googlevideo.com,
 * issue #37), then has every technique tried across its names rather than
 * the same first few on each, which the budget of one ladder allows. */
static void ladder_start(const char *h, int resume, int *from, int *learned, int *inherited,
                         int *stale, int *site_from) {
  char site[256];
  int has_site = site_key(h, site, sizeof(site));
  *from = -1; *learned = -1; *inherited = 0; *stale = 0; *site_from = 0;
  mutex_lock(&g_hs_mx);
  uint64_t now = now_ms();   /* under the lock, so no entry is newer than it */
  int r = resume ? rs_live(h, now) : -1, l = hs_find(h);
  if (r >= 0 && resume == 2 && !g_rs[r].plain) r = -1;
  if (r >= 0) *from = g_rs[r].next;
  else {
    if (l < 0 && has_site && (l = hs_find(site)) >= 0) *inherited = 1;
    if (l >= 0) {
      *learned = g_hs[l].preset;
      *stale = age_ms(now, g_hs[l].t) >= HS_VERIFY_MS || age_ms(now, g_hs[l].proved) >= HS_RECHECK_MS;
    } else if (resume && has_site && (r = rs_live(site, now)) >= 0 && (resume != 2 || g_rs[r].plain)) {
      *from = g_rs[r].next;
      *site_from = 1;
    }
  }
  mutex_unlock(&g_hs_mx);
}

/* Caller holds g_hs_mx. */
static void rs_store(const char *k, int next, int plain) {
  int slot = rs_find(k);
  uint64_t old = (uint64_t)-1;
  if (slot < 0) {   /* else a free slot, else the one left alone longest */
    for (int i = 0; i < RS_SIZE; i++) {
      if (!g_rs[i].used) { slot = i; break; }
      if (g_rs[i].t < old) { old = g_rs[i].t; slot = i; }
    }
  }
  if (slot < 0) slot = 0;
  memset(&g_rs[slot], 0, sizeof(g_rs[slot]));
  strncpy(g_rs[slot].host, k, sizeof(g_rs[slot].host) - 1);
  g_rs[slot].next = next; g_rs[slot].t = now_ms(); g_rs[slot].used = 1; g_rs[slot].plain = plain;
}

static void rs_put(const char *h, int next, int plain) {
  mutex_lock(&g_hs_mx);
  rs_store(h, next, plain);
  mutex_unlock(&g_hs_mx);
}

/* Something got through for this host: its search is over. */
static void rs_drop(const char *h) {
  mutex_lock(&g_hs_mx);
  int i = rs_find(h);
  if (i >= 0) g_rs[i].used = 0;
  mutex_unlock(&g_hs_mx);
}

/* A preset that can do nothing on this platform (a decoy where decoys are not
 * built, see fake.h) would only send the payload untouched under another
 * name: a wasted attempt, and a false "opened with" if it ever got through. */
static int preset_usable(const strategy *st) {
  for (int i = 0; i < st->n_ops; i++)
    if (st->ops[i].kind != OP_FAKE || fake_available()) return 1;
  return 0;
}

/* The techniques a ladder can walk here: the length of a TLS site's list,
 * which is what "N techniques" means wherever it is said. One that only
 * rewrites plain HTTP (TRAIT_HTTP) is not in a TLS ladder, so not counted. */
static int preset_http_only(const strategy *st) {
  for (int i = 0; i < st->n_ops; i++) if (st->ops[i].kind == OP_HTTP) return 1;
  return 0;
}
static int usable_presets(void) {
  int n = 0;
  for (int i = 0; i < strategy_preset_count(); i++) {
    const strategy *st = strategy_preset(i);
    n += preset_usable(st) && !preset_http_only(st);
  }
  return n;
}

/* The network let a connection to this host start and then cut it. Whatever
 * opened it is not enough here, so the next connection starts with the next
 * technique. Cycling is cheap — every technique still has to produce a real
 * handshake before it is used — and it settles on the first one that is not
 * cut. This is what keeps working when a filter changes what it looks at.
 * Only techniques that can do something here are cycled onto: one that cannot
 * would send the request untouched, and be remembered as what works. */
/* Only rewrites a plain HTTP request (http(...)): on any other connection it
 * would be the cut beside it alone, a technique already in the list, so it is
 * left out there (TLS ladders, and the next technique after a cut or a
 * refusal, which are TLS ones). */
#define TRAIT_HTTP   4u
static unsigned av_get(const char *h);
static int preset_fits(int i, unsigned avoid);

static void hs_on_cut(const char *h) {
  int np = strategy_preset_count();
  if (np <= 0 || !g_cfg.auto_probe) return;
  int cur = hs_get(h, NULL);
  unsigned avoid = av_get(h) | TRAIT_HTTP;
  for (int k = 1; k <= np; k++) {
    int next = (cur + k) % np;             /* cur is -1 when nothing is learned */
    if (!preset_fits(next, avoid)) continue;
    /* For this name only: a cut is one connection's word, a guess to try next
     * rather than something learned, and not enough to move the whole site.
     * Nor to end a silent search: a resume point stays where it is. */
    mutex_lock(&g_hs_mx);
    hs_store(h, next);
    mutex_unlock(&g_hs_mx);
    return;
  }
}

/* ── what a host's server cannot take ───────────────────────────────────
 * A few servers mishandle what some techniques send though it is all legal:
 * DDoS-Guard, given a ClientHello in two TLS records, answers with its own
 * certificate instead of the site's (#68), and a decoy that reaches a server
 * close by is taken for the request. The handshake still completes, so the
 * ladder takes it for success; only the browser, refusing the certificate,
 * says otherwise (client_refused). Such a technique's kind is then left out
 * for that name for a while: every record split behaves alike there, and
 * trying them one by one would cost the user one certificate error each. */
#define TRAIT_TLSREC 1u
#define TRAIT_FAKE   2u
#define AV_SIZE      64
#define AV_TTL_MS    (6 * 60 * 60 * 1000)
typedef struct { char host[256]; unsigned mask; uint64_t t; int used; } hostavoid;
static hostavoid g_av[AV_SIZE];

static unsigned preset_traits(const strategy *st) {
  unsigned m = 0;
  for (int i = 0; i < st->n_ops; i++) {
    if (st->ops[i].kind == OP_TLSREC) m |= TRAIT_TLSREC;
    if (st->ops[i].kind == OP_FAKE) m |= TRAIT_FAKE;
    if (st->ops[i].kind == OP_HTTP) m |= TRAIT_HTTP;
  }
  return m;
}

/* A ladder's next steps, those that keep the ClientHello in one record
 * first, each kind in its order: a server that said nothing to one record
 * split says nothing to the others either. */
static void one_record_first(int *cand, int n) {
  int late[ATT_MAX], nl = 0, k = 0;
  for (int i = 0; i < n; i++) {
    if (cand[i] >= 0 && (preset_traits(strategy_preset(cand[i])) & TRAIT_TLSREC)) { if (nl < ATT_MAX) late[nl++] = cand[i]; }
    else cand[k++] = cand[i];
  }
  for (int i = 0; i < nl; i++) cand[k++] = late[i];
}

/* The kinds left out for this name (0: none). */
static unsigned av_get(const char *h) {
  unsigned m = 0;
  uint64_t now = now_ms();
  mutex_lock(&g_hs_mx);
  for (int i = 0; i < AV_SIZE; i++) {
    if (!g_av[i].used || strcmp(g_av[i].host, h) != 0) continue;
    if (age_ms(now, g_av[i].t) < AV_TTL_MS) m = g_av[i].mask;
    else g_av[i].used = 0;
    break;
  }
  mutex_unlock(&g_hs_mx);
  return m;
}

/* Caller holds g_hs_mx. */
static void av_add(const char *h, unsigned mask) {
  int slot = -1, oldest = 0;
  for (int i = 0; i < AV_SIZE; i++) {
    if (g_av[i].used && strcmp(g_av[i].host, h) == 0) { slot = i; break; }
    if (!g_av[i].used) { if (slot < 0) slot = i; continue; }
    if (g_av[i].t < g_av[oldest].t) oldest = i;
  }
  if (slot < 0) slot = oldest;
  if (!(g_av[slot].used && strcmp(g_av[slot].host, h) == 0)) {
    memset(&g_av[slot], 0, sizeof(g_av[slot]));
    strncpy(g_av[slot].host, h, sizeof(g_av[slot].host) - 1);
    g_av[slot].used = 1;
  }
  g_av[slot].mask |= mask;
  g_av[slot].t = now_ms();
}

/* A technique the ladder may use for a name that cannot take `avoid`. */
static int preset_fits(int i, unsigned avoid) {
  const strategy *st = strategy_preset(i);
  return preset_usable(st) && !(preset_traits(st) & avoid);
}

/* The browser turned down the handshake a technique produced (client_refused):
 * that technique's kind is left out for this name, and its next connection
 * opens with the next technique of another kind. Returns that one, or -1.
 * presumed: the technique was only presumed from other sites (net_best), and
 * the name was never shown blocked: the kind is left out all the same, but
 * nothing is stored for the name, whose next connection then starts
 * untouched like any name with nothing known (a server that is not blocked,
 * DDoS-Guard's #68, then simply opens as it did before). */
static int hs_on_refused(const char *h, int cand, int presumed) {
  int np = strategy_preset_count();
  if (np <= 0 || cand < 0 || cand >= np || !g_cfg.auto_probe) return -1;
  unsigned mask = preset_traits(strategy_preset(cand));
  unsigned avoid = mask | av_get(h) | TRAIT_HTTP;
  int next = -1;
  for (int k = 1; k < np && next < 0 && !presumed; k++)
    if (preset_fits((cand + k) % np, avoid)) next = (cand + k) % np;
  mutex_lock(&g_hs_mx);
  if (mask) av_add(h, mask);
  if (presumed) { mutex_unlock(&g_hs_mx); return -1; }
  if (next >= 0) hs_store(h, next);
  else { int i = hs_find(h); if (i >= 0) g_hs[i].used = 0; }
  mutex_unlock(&g_hs_mx);
  return next;
}

const engine_stats *engine_get_stats(void) { return &g_stats; }
int engine_is_running(void) { return atomic_load(&g_running); }

void engine_emit_stats(void) {
  engine_printf("{\"type\":\"stats\",\"conns_total\":%llu,\"conns_active\":%llu,"
         "\"bytes_up\":%llu,\"bytes_down\":%llu,\"desync\":%llu,"
         "\"tls\":%llu,\"http\":%llu,\"probe_ok\":%llu,\"probe_fail\":%llu,\"blocked\":%llu,\"fallback\":%llu,"
         "\"udp_in\":%llu}\n",
         (unsigned long long)atomic_load(&g_stats.conns_total),
         (unsigned long long)atomic_load(&g_stats.conns_active),
         (unsigned long long)atomic_load(&g_stats.bytes_up),
         (unsigned long long)atomic_load(&g_stats.bytes_down),
         (unsigned long long)atomic_load(&g_stats.desync_applied),
         (unsigned long long)atomic_load(&g_stats.tls_seen),
         (unsigned long long)atomic_load(&g_stats.http_seen),
         (unsigned long long)atomic_load(&g_stats.probe_success),
         (unsigned long long)atomic_load(&g_stats.probe_fail),
         (unsigned long long)adblock_total(),
         (unsigned long long)atomic_load(&g_stats.fallback),
         (unsigned long long)atomic_load(&g_stats.udp_in));
}

/* ── SOCKS handshake (client side) ──────────────────────────────────────── */
/* Reads the greeting and the CONNECT (or SOCKS5 UDP ASSOCIATE) request, fills
 * in what the client asked for.
 * Does NOT send the final reply — the caller dials upstream first and then
 * calls socks_reply(), per RFC 1928, so the client learns the true connect
 * result.
 *
 * SOCKS4 and SOCKS4a are accepted as well as SOCKS5 (unless --auth-file asks
 * for a password, which they cannot give). Plenty of clients fall back to
 * them: Firefox's system "SOCKS" setting, WinINet's "socks=" (what a Windows
 * program reading the system proxy gets), a PAC file's "SOCKS". */
typedef struct {
  char     host[256];
  uint16_t port;
  /* 4 or 5, 1 for HTTP CONNECT, 2 for a plain http:// request through the
   * HTTP proxy port (see http_forward_accept): decides the reply format */
  int      ver;
  /* 0x01 CONNECT, or (SOCKS5 only) 0x03 UDP ASSOCIATE: host and port are
   * then where the client says it will send its datagrams from; see
   * udp_associate() for when that is used. */
  int      cmd;
  uint8_t  atyp;       /* SOCKS5: 1 IPv4, 3 name, 4 IPv6 */
  uint8_t  addr[16];   /* SOCKS5 ATYP 1 (first 4 bytes) or 4: the address as sent */
  /* A SOCKS4 client resolved the name itself, through the system's DNS, and
   * asks for a known block page: that DNS was poisoned. The real name is in
   * the first payload; see handle(). 0.0.0.0 and loopback do not count — a
   * hosts file, an ad blocker or the user's own filtering DNS answers with
   * those on purpose, and they are connected to as asked. */
  int      blockpage;
  /* ver 2: the request's head, as the server is to get it, sent as the
   * client's first payload (first_payload); NULL otherwise. Freed by handle().
   * Also what a client that asked for an outlived stand-in address sent
   * first (standin_name). */
  char    *head;
  int      head_len;
  /* The client has been told yes already (standin_name): nothing more is
   * said to it in its protocol, whatever comes of the connection. */
  int      answered;
  /* ver 2: the request can share its server connection with the client's
   * next ones (http_keepalive): HTTP/1.1, no body, nothing that changes the
   * connection (Expect, Upgrade, a client's own "close"). */
  int      ka;
  /* Advanced mode's UDP gate (socks_accept, --gate-auth-file). */
  int      gate;
  /* SOCKS5, the reserved byte SOCKS_PUBLIC: asked for someone else (the
   * people a connection is shared with, electron/share.js), who are never to
   * reach this computer or its network: see t_public. */
  int      public_only;
  /* Whose connection it is, when whoever passes it on said so (appof.h). */
  app_flow from;
} socks_req;
#define SOCKS_PUBLIC 0x50

static int recv_exact(sock_t c, uint8_t *b, int n) {
  int got = 0;
  while (got < n) {
    int r = recv(c, (char *)b + got, n - got, 0);
    if (r <= 0) return -1;
    got += r;
  }
  return 0;
}

/* A NUL-terminated SOCKS4 field (user id, SOCKS4a host name). out may be NULL
 * to skip it. Anything longer than a host name can be is refused. */
static int recv_cstr(sock_t c, char *out, size_t cap) {
  size_t n = 0;
  for (;;) {
    uint8_t ch;
    if (recv_exact(c, &ch, 1) != 0) return -1;
    if (ch == 0) break;
    if (++n > 255) return -1;
    if (out && n < cap) out[n - 1] = (char)ch;
  }
  if (out) out[n < cap ? n : cap - 1] = 0;
  return 0;
}

/* rep: 0x5A granted, 0x5B rejected or failed. */
static int socks4_reply(sock_t c, uint8_t rep) {
  uint8_t r[8] = { 0x00, rep, 0,0, 0,0,0,0 };
  return sock_send_all(c, r, 8, 0);
}

/* rep: 0x00 success, 0x05 refused, 0x04 host unreachable, 0x01 general. */
static int socks5_reply(sock_t c, uint8_t rep) {
  uint8_t r[10] = { 0x05, rep, 0, 0x01, 0,0,0,0, 0,0 };
  return sock_send_all(c, r, 10, 0);
}

static int send_str(sock_t c, const char *s) { return sock_send_all(c, (const uint8_t *)s, strlen(s), 0); }

/* Tell the client whether its connection is up, in its own protocol. A plain
 * http:// request (ver 2) is answered by the server itself once it is up. */
static int socks_reply(sock_t c, const socks_req *rq, int ok) {
  if (rq->answered) return 0;
  if (rq->ver == 1 || rq->ver == 2) {
    static const char yes[] = "HTTP/1.1 200 Connection established\r\n\r\n";
    static const char no[]  = "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
    if (ok) return rq->ver == 1 ? send_str(c, yes) : 0;
    return send_str(c, no);
  }
  if (rq->ver == 4) return socks4_reply(c, ok ? 0x5A : 0x5B);
  return socks5_reply(c, ok ? 0x00 : 0x04);
}

/* SOCKS4: VN CD DSTPORT DSTIP USERID\0, and for SOCKS4a (DSTIP 0.0.0.x, x
 * not 0) the host name\0 after that. VN and CD are already read. */
/* A name an app may ask for: no control character, space, quote or
 * backslash, and nothing after a NUL. It goes into requests to the user's
 * own HTTP proxy and into the log's lines, where such a byte would be read as
 * something else than a name. Bytes above 0x7e pass (a name typed raw). */
static int name_clean(const char *h, size_t l) {
  for (size_t i = 0; i < l; i++) {
    unsigned char c = (unsigned char)h[i];
    if (c <= 0x20 || c == 0x7f || c == '"' || c == '\\') return 0;
  }
  return l > 0;
}

/* An HTTP answer's status, from the three digits after "HTTP/1.x "; 0 when
 * they are not digits. p holds at least 12 bytes. */
static int http_code(const uint8_t *p) {
  for (int i = 9; i < 12; i++) if (p[i] < '0' || p[i] > '9') return 0;
  return (p[9] - '0') * 100 + (p[10] - '0') * 10 + (p[11] - '0');
}

static int socks4_accept(sock_t c, int cmd, socks_req *rq) {
  uint8_t h[6];
  if (recv_exact(c, h, 6) != 0) return -1;
  rq->ver = 4;
  rq->cmd = cmd;
  rq->port = (uint16_t)((h[0] << 8) | h[1]);
  if (recv_cstr(c, NULL, 0) != 0) return -1;            /* user id: unused */
  if (cmd != 0x01) { socks4_reply(c, 0x5B); return -1; } /* only CONNECT */
  if (h[2] == 0 && h[3] == 0 && h[4] == 0 && h[5] != 0) {
    /* SOCKS4a: the client left the name to us, so it goes through our own
     * resolver like any SOCKS5 name. */
    if (recv_cstr(c, rq->host, sizeof(rq->host)) != 0 || !name_clean(rq->host, strlen(rq->host))) {
      socks4_reply(c, 0x5B); return -1;
    }
    return 0;
  }
  snprintf(rq->host, sizeof(rq->host), "%u.%u.%u.%u", h[2], h[3], h[4], h[5]);
  uint32_t ip = ((uint32_t)h[2] << 24) | ((uint32_t)h[3] << 16) | ((uint32_t)h[4] << 8) | h[5];
  rq->blockpage = doh_ipv4_is_blockpage(ip);
  return 0;
}

/* ── authentication (optional) ───────────────────────────────────────────
 * With --auth-file the port is not open to everything on this machine: a
 * SOCKS5 client must offer username/password (method 0x02, RFC 1929) and
 * give the ones in the file; SOCKS4, which has no password, is refused.
 * Without it nothing changes. */
static int load_user_pass(const char *path, char *user, char *pass) {
  FILE *f = fopen_utf8(path, "rb");
  if (!f) return -1;
  char line[600];
  size_t n = fread(line, 1, sizeof(line) - 1, f);
  fclose(f);
  line[n] = 0;
  if (strlen(line) != n) return -1;                   /* a NUL byte inside */
  while (n > 0 && (line[n - 1] == '\n' || line[n - 1] == '\r')) line[--n] = 0;
  if (strpbrk(line, "\r\n")) return -1;               /* more than one line */
  char *colon = strchr(line, ':');
  if (!colon) return -1;
  size_t ul = (size_t)(colon - line), pl = n - ul - 1;
  if (ul < 1 || ul > 255 || pl < 1 || pl > 255) return -1;
  memcpy(user, line, ul); user[ul] = 0;
  memcpy(pass, colon + 1, pl); pass[pl] = 0;
  memset(line, 0, sizeof(line));
  return 0;
}

int engine_load_auth(engine_config *cfg, const char *path) { return load_user_pass(path, cfg->auth_user, cfg->auth_pass); }
int engine_load_gate_auth(engine_config *cfg, const char *path) { return load_user_pass(path, cfg->gate_user, cfg->gate_pass); }

/* --upstream-file: "socks5://[user:pass@]host:port" or "http://..." on one
 * line. The user name and password may hold any character but "@" and a
 * line end; the password is what follows the first ":". */
static int load_proxy_line(const char *path, int *kind_out, char *host_out, uint16_t *port_out,
                           char *user_out, char *pass_out) {
  FILE *f = fopen_utf8(path, "rb");
  if (!f) return -1;
  char line[1100];
  size_t n = fread(line, 1, sizeof(line) - 1, f);
  fclose(f);
  line[n] = 0;
  if (strlen(line) != n) return -1;
  while (n > 0 && (line[n - 1] == '\n' || line[n - 1] == '\r')) line[--n] = 0;
  if (strpbrk(line, "\r\n")) return -1;
  int kind = 0;
  const char *p = line;
  if (!strncmp(p, "socks5://", 9)) { kind = 1; p += 9; }
  else if (!strncmp(p, "http://", 7)) { kind = 2; p += 7; }
  else return -1;
  char user[256] = "", pass[256] = "";
  const char *at = strrchr(p, '@');
  if (at) {
    const char *colon = memchr(p, ':', (size_t)(at - p));
    size_t ul = colon ? (size_t)(colon - p) : (size_t)(at - p);
    size_t pl = colon ? (size_t)(at - colon - 1) : 0;
    if (ul < 1 || ul > 255 || pl > 255) return -1;
    memcpy(user, p, ul); user[ul] = 0;
    if (colon) { memcpy(pass, colon + 1, pl); pass[pl] = 0; }
    p = at + 1;
  }
  char host[256];
  const char *portp;
  if (*p == '[') {                              /* [IPv6]:port */
    const char *end = strchr(p, ']');
    if (!end || end[1] != ':' || (size_t)(end - p - 1) >= sizeof(host) || end == p + 1) return -1;
    memcpy(host, p + 1, (size_t)(end - p - 1)); host[end - p - 1] = 0;
    portp = end + 2;
  } else {
    const char *colon = strrchr(p, ':');
    if (!colon || colon == p || (size_t)(colon - p) >= sizeof(host)) return -1;
    memcpy(host, p, (size_t)(colon - p)); host[colon - p] = 0;
    portp = colon + 1;
  }
  char *endp = NULL;
  long port = strtol(portp, &endp, 10);
  if (!endp || *endp || port < 1 || port > 65535) return -1;
  for (const char *c = host; *c; c++) if (*c == '/' || *c == '@' || *c == ' ') return -1;
  *kind_out = kind;
  snprintf(host_out, 256, "%s", host);
  *port_out = (uint16_t)port;
  snprintf(user_out, 256, "%s", user);
  snprintf(pass_out, 256, "%s", pass);
  memset(line, 0, sizeof(line));
  memset(pass, 0, sizeof(pass));
  return 0;
}

int engine_load_upstream(engine_config *cfg, const char *path) {
  return load_proxy_line(path, &cfg->upstream_kind, cfg->upstream_host, &cfg->upstream_port,
                         cfg->upstream_user, cfg->upstream_pass);
}

/* --fallback-file: the same line, for the last way out. */
int engine_load_fallback(engine_config *cfg, const char *path) {
  return load_proxy_line(path, &cfg->fallback_kind, cfg->fallback_host, &cfg->fallback_port,
                         cfg->fallback_user, cfg->fallback_pass);
}

/* ── stand-in addresses (--fake-net) ─────────────────────────────────────
 * A tunnel that answers names with made-up addresses from a pool of its own
 * (Android's: 198.18.0.0/15) maps them back to names before they get here.
 * One that does arrive outlived its mapping and leads nowhere, so it is
 * refused at once rather than dialled until the connect times out. */
int engine_add_fake_net(engine_config *cfg, const char *spec) {
  char buf[512];
  if (!spec || strlen(spec) >= sizeof(buf)) return -1;
  strcpy(buf, spec);
  int any = 0;
  for (char *next = buf; next; ) {
    char *tok = next, *comma = strchr(tok, ',');
    if (comma) { *comma = 0; next = comma + 1; } else next = NULL;
    while (*tok == ' ') tok++;
    for (char *e = tok + strlen(tok); e > tok && e[-1] == ' '; ) *--e = 0;
    if (!*tok) continue;
    if (cfg->fake_net_n >= ENGINE_FAKE_NET_MAX) return -1;
    char *slash = strchr(tok, '/');
    long bits = -1;
    if (slash) {
      char *end = NULL;
      *slash = 0;
      if (!slash[1]) return -1;
      bits = strtol(slash + 1, &end, 10);
      if (!end || *end) return -1;
    }
    struct in_addr a4; struct in6_addr a6;
    int fam, max;
    uint8_t addr[16] = { 0 };
    if (inet_pton(AF_INET, tok, &a4) == 1) { fam = AF_INET; max = 32; memcpy(addr, &a4, 4); }
    else if (inet_pton(AF_INET6, tok, &a6) == 1) { fam = AF_INET6; max = 128; memcpy(addr, &a6, 16); }
    else return -1;
    if (bits < 0) bits = max;
    if (bits > max) return -1;
    int k = cfg->fake_net_n++;
    cfg->fake_net[k].fam = fam;
    cfg->fake_net[k].bits = (int)bits;
    memcpy(cfg->fake_net[k].addr, addr, 16);
    any = 1;
  }
  return any ? 0 : -1;
}

/* ── names the app watches (--watch) ─────────────────────────────────────
 * See engine.h. A small table of the names told lately, so a page or a call
 * that opens many connections to one name is one event every
 * ENGINE_WATCH_EVERY_MS, not one per connection. A full table reuses its
 * oldest slot. */
#define WATCH_SLOTS 64
static struct { char host[256]; uint64_t t; } g_seen[WATCH_SLOTS];
static mutex_t g_seen_mx;

int engine_add_watch(engine_config *cfg, const char *domain) {
  if (!cfg || !domain || cfg->watch_n >= ENGINE_WATCH_MAX) return -1;
  size_t n = strlen(domain);
  if (n && domain[n - 1] == '.') n--;
  if (n < 3 || n >= sizeof(cfg->watch[0]) || domain[0] == '.' || !memchr(domain, '.', n)) return -1;
  char *d = cfg->watch[cfg->watch_n];
  for (size_t i = 0; i < n; i++) {
    char c = (char)tolower((unsigned char)domain[i]);
    if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '.')) return -1;
    d[i] = c;
  }
  d[n] = 0;
  cfg->watch_n++;
  return 0;
}

/* a and b are the same name, whatever the case of their letters. */
static int name_eq(const char *a, const char *b) {
  for (; *a && *b; a++, b++)
    if (tolower((unsigned char)*a) != tolower((unsigned char)*b)) return 0;
  return *a == *b;
}

/* host is one of the watched domains or a name under one. */
static int watched(const char *host) {
  size_t hl = strlen(host);
  for (int i = 0; i < g_cfg.watch_n; i++) {
    const char *d = g_cfg.watch[i];
    size_t dl = strlen(d);
    if (hl == dl && name_eq(host, d)) return 1;
    if (hl > dl && host[hl - dl - 1] == '.' && name_eq(host + hl - dl, d)) return 1;
  }
  return 0;
}

/* Whether a connection to host is news to tell now; noted as told. */
static int watch_due(const char *host, uint64_t now) {
  if (!g_cfg.watch_n || !host || !host[0] || strlen(host) >= sizeof(g_seen[0].host) || !watched(host)) return 0;
  int due = 1, slot = 0;
  mutex_lock(&g_seen_mx);
  for (int i = 0; i < WATCH_SLOTS; i++) {
    if (g_seen[i].host[0] && name_eq(g_seen[i].host, host)) {
      slot = i;
      due = age_ms(now, g_seen[i].t) >= ENGINE_WATCH_EVERY_MS;
      break;
    }
    if (!g_seen[i].host[0] || g_seen[i].t < g_seen[slot].t) slot = i;
  }
  if (due) { snprintf(g_seen[slot].host, sizeof(g_seen[slot].host), "%s", host); g_seen[slot].t = now; }
  mutex_unlock(&g_seen_mx);
  return due;
}

static void json_host(char *out, size_t cap, const char *in);
static void dns_way(int by_address, const char *name);

static void watch_note(const char *host) {
  if (!watch_due(host, now_ms())) return;
  char h[256];
  json_host(h, sizeof(h), host);
  engine_printf("{\"type\":\"seen\",\"host\":\"%s\"}\n", h);
}

/* The first bits of a and b (byte strings) are the same. */
static int prefix_eq(const uint8_t *a, const uint8_t *b, int bits) {
  int whole = bits / 8, rest = bits % 8;
  if (memcmp(a, b, (size_t)whole) != 0) return 0;
  if (!rest) return 1;
  uint8_t m = (uint8_t)(0xff << (8 - rest));
  return (a[whole] & m) == (b[whole] & m);
}

/* Is this address (raw bytes of family fam; an IPv4-mapped IPv6 one counts
 * as IPv4) inside one of the --fake-net ranges? */
static int in_fake_net(int fam, const uint8_t *addr) {
  static const uint8_t mapped[12] = { 0,0,0,0, 0,0,0,0, 0,0,0xff,0xff };
  if (fam == AF_INET6 && memcmp(addr, mapped, 12) == 0) { fam = AF_INET; addr += 12; }
  for (int i = 0; i < g_cfg.fake_net_n; i++)
    if (g_cfg.fake_net[i].fam == fam && prefix_eq(addr, g_cfg.fake_net[i].addr, g_cfg.fake_net[i].bits))
      return 1;
  return 0;
}

static int sa_in_fake_net(const struct sockaddr_storage *ss) {
  if (ss->ss_family == AF_INET)
    return in_fake_net(AF_INET, (const uint8_t *)&((const struct sockaddr_in *)ss)->sin_addr);
  if (ss->ss_family == AF_INET6)
    return in_fake_net(AF_INET6, (const uint8_t *)&((const struct sockaddr_in6 *)ss)->sin6_addr);
  return 0;
}

/* A literal address (as a SOCKS request carries it) inside a --fake-net range. */
static int host_in_fake_net(const char *h) {
  struct in_addr a4; struct in6_addr a6;
  if (!g_cfg.fake_net_n) return 0;
  if (inet_pton(AF_INET, h, &a4) == 1) return in_fake_net(AF_INET, (const uint8_t *)&a4);
  if (inet_pton(AF_INET6, h, &a6) == 1) return in_fake_net(AF_INET6, (const uint8_t *)&a6);
  return 0;
}

/* Equal, in a time that does not depend on where they differ. Both are at
 * most 255 bytes; the whole field is always compared. */
static int same_secret(const uint8_t *a, size_t al, const char *b) {
  size_t bl = strlen(b);
  unsigned diff = (unsigned)(al ^ bl);
  for (size_t i = 0; i < 255; i++) {
    uint8_t x = i < al ? a[i] : 0, y = i < bl ? (uint8_t)b[i] : 0;
    diff |= (unsigned)(x ^ y);
  }
  return diff == 0;
}

/* RFC 1929: VER(1) ULEN(1) UNAME PLEN(1) PASSWD, answered 01 00 or 01 01. */
static int socks5_auth_as(sock_t c, const char *user, const char *pass) {
  uint8_t h[2], u[255], p[255], pl;
  if (recv_exact(c, h, 2) != 0 || h[0] != 0x01 || h[1] == 0) return -1;
  if (recv_exact(c, u, h[1]) != 0) return -1;
  if (recv_exact(c, &pl, 1) != 0 || pl == 0) return -1;
  if (recv_exact(c, p, pl) != 0) return -1;
  /* Both are checked whatever the first gives. */
  int ok = same_secret(u, h[1], user) & same_secret(p, pl, pass);
  uint8_t rep[2] = { 0x01, ok ? 0x00 : 0x01 };
  sock_send_all(c, rep, 2, 0);
  return ok ? 0 : -1;
}
static int socks5_auth(sock_t c) { return socks5_auth_as(c, g_cfg.auth_user, g_cfg.auth_pass); }

/* HTTP CONNECT, for the programs that can be given only an HTTP proxy.
 * Windows' WinHTTP drops a PAC's SOCKS entries (it answers "no proxy"), so a
 * program that asks it for the system proxy (Qt programs such as Telegram
 * Desktop, .NET) would otherwise go around Shroudly; the PAC offers it this
 * port as a "PROXY" for https:// as well (system-proxy.js). Only a tunnel:
 * "CONNECT host:port HTTP/1.x", headers to the blank line (read to the byte,
 * so nothing of the tunnel is taken with them), then the same connection as
 * a SOCKS one. Never with --auth-file (Android), which no HTTP client here
 * would answer; and a web page cannot send CONNECT. The two bytes "CO" are
 * already read. */
static int http_connect_accept(sock_t c, socks_req *rq) {
  char h[2048];
  int n = 2;
  h[0] = 'C'; h[1] = 'O';
  while (n < (int)sizeof(h) - 1) {
    if (recv_exact(c, (uint8_t *)h + n, 1) != 0) return -1;
    n++;
    if (n >= 4 && memcmp(h + n - 4, "\r\n\r\n", 4) == 0) break;
  }
  h[n] = 0;
  static const char bad[] = "HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
  if (n < 4 || memcmp(h + n - 4, "\r\n\r\n", 4) != 0 || strncmp(h, "CONNECT ", 8) != 0) {
    send_str(c, bad); return -1;
  }
  const char *t = h + 8, *sp = strchr(t, ' ');
  if (!sp || strncmp(sp, " HTTP/1.", 8) != 0 || sp - t <= 0 || sp - t > 262) {
    send_str(c, bad); return -1;
  }
  char target[264];
  memcpy(target, t, (size_t)(sp - t)); target[sp - t] = 0;
  char *colon = strrchr(target, ':');
  long port = colon ? strtol(colon + 1, NULL, 10) : 0;
  if (!colon || port <= 0 || port > 65535) { send_str(c, bad); return -1; }
  *colon = 0;
  char *host = target;
  if (host[0] == '[') {
    size_t l = strlen(host);
    if (l < 3 || host[l - 1] != ']') { send_str(c, bad); return -1; }
    host[l - 1] = 0; host++;
    struct in6_addr a6;
    if (inet_pton(AF_INET6, host, &a6) != 1) { send_str(c, bad); return -1; }
  }
  if (!host[0] || strlen(host) > 253) { send_str(c, bad); return -1; }
  for (const char *q = host; *q; q++) {
    char ch = *q;
    if (!((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '.' || ch == '-' || ch == ':' || ch == '_')) {
      send_str(c, bad); return -1;
    }
  }
  rq->ver = 1;
  rq->cmd = 0x01;
  snprintf(rq->host, sizeof(rq->host), "%s", host);
  rq->port = (uint16_t)port;
  return 0;
}

/* ── plain http:// through the HTTP proxy port ───────────────────────────
 * An HTTP proxy is asked for an https:// site with CONNECT, and for a plain
 * http:// one with the request itself, its whole URL in it: "GET
 * http://example.com/page HTTP/1.1". Android's Wi-Fi proxy, set to the
 * engine's port for Proxy only, is such a proxy for every app that follows
 * it (Chrome among them), and up to 2.6.44 every such request got an empty
 * answer: http-only sites, a captive portal's page, apps' plain-HTTP APIs.
 * Taken here: dialled at the URL's host and port like a CONNECT, the server
 * given the request as a browser sends it straight ("GET /page", the Host
 * from the URL), techniques and all. The head says "Connection: close", so
 * that the next request on the client's connection, which may be for another
 * site, comes on a new one; a request without a body is then kept open after
 * all where the engine reads the answers itself (http_keepalive: the next
 * request for the same site goes on the same server connection, one for
 * another site through a new one). Only an absolute http:// URL is served: a web page
 * fetching this port itself sends "GET /page" and is refused, as it cannot
 * send a CONNECT either. Never with --auth-file. */
#define HTTP_HEAD_MAX 16384

static int is_hop_header(const char *name, size_t n) {
  static const char *const hop[] = { "host", "connection", "proxy-connection", "keep-alive", "proxy-authorization" };
  for (size_t i = 0; i < sizeof(hop) / sizeof(hop[0]); i++) {
    size_t l = strlen(hop[i]);
    if (n != l) continue;
    size_t k = 0;
    while (k < l && tolower((unsigned char)name[k]) == hop[i][k]) k++;
    if (k == l) return 1;
  }
  return 0;
}

/* in: a request head to its blank line (n bytes). Writes the head the server
 * is to get to out (at most cap bytes) and the URL's host and port. Returns
 * its length, or -1 for anything but "METHOD http://host[:port][/...]
 * HTTP/1.x". */
/* A header's value, from just after its colon to the end of its line, holds
 * word (any case)? */
static int hdr_has(const char *v, const char *ve, const char *word) {
  size_t wl = strlen(word);
  for (const char *q = v; q + wl <= ve; q++) {
    size_t k = 0;
    while (k < wl && tolower((unsigned char)q[k]) == word[k]) k++;
    if (k == wl) return 1;
  }
  return 0;
}

static int hdr_is(const char *name, size_t n, const char *want) {
  size_t l = strlen(want);
  if (n != l) return 0;
  for (size_t k = 0; k < l; k++) if (tolower((unsigned char)name[k]) != want[k]) return 0;
  return 1;
}

static int http_forward_head(const char *in, int n, char *out, int cap, char *host, size_t hostcap, uint16_t *port, int *ka) {
  const char *end = in + n;
  const char *eol = NULL;
  for (const char *q = in; q + 1 < end; q++) if (q[0] == '\r' && q[1] == '\n') { eol = q; break; }
  if (!eol) return -1;
  /* The method: capitals only. */
  const char *m = in, *sp = m;
  while (sp < eol && *sp >= 'A' && *sp <= 'Z') sp++;
  if (sp == m || sp - m > 16 || sp >= eol || *sp != ' ') return -1;
  const char *t = sp + 1, *sp2 = t;
  while (sp2 < eol && *sp2 != ' ') sp2++;
  if (sp2 >= eol || eol - (sp2 + 1) != 8 || strncmp(sp2 + 1, "HTTP/1.", 7) != 0 || (sp2[8] != '0' && sp2[8] != '1')) return -1;
  static const char scheme[] = "http://";
  if (sp2 - t < 8) return -1;
  for (int i = 0; i < 7; i++) if (tolower((unsigned char)t[i]) != scheme[i]) return -1;
  const char *a = t + 7, *ae = a;
  while (ae < sp2 && *ae != '/' && *ae != '?' && *ae != '#') ae++;
  if (ae == a || ae - a > 262) return -1;
  for (const char *q = a; q < ae; q++) if (*q == '@') return -1;   /* no user:password@ */
  char auth[264];
  memcpy(auth, a, (size_t)(ae - a)); auth[ae - a] = 0;
  /* host, [v6] or a name, and the port (80 when none is given) */
  char h[264];
  long pt = 80;
  if (auth[0] == '[') {
    char *rb = strchr(auth, ']');
    if (!rb) return -1;
    size_t hl = (size_t)(rb - auth - 1);
    memcpy(h, auth + 1, hl); h[hl] = 0;
    struct in6_addr a6;
    if (inet_pton(AF_INET6, h, &a6) != 1) return -1;
    if (rb[1] == ':') { char *e; pt = strtol(rb + 2, &e, 10); if (*e || e == rb + 2) return -1; }
    else if (rb[1]) return -1;
  } else {
    char *colon = strchr(auth, ':');
    size_t hl = colon ? (size_t)(colon - auth) : strlen(auth);
    memcpy(h, auth, hl); h[hl] = 0;
    if (colon) { char *e; pt = strtol(colon + 1, &e, 10); if (*e || e == colon + 1) return -1; }
    for (const char *q = h; *q; q++) {
      char ch = *q;
      if (!((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '.' || ch == '-' || ch == '_')) return -1;
    }
  }
  if (!h[0] || strlen(h) > 253 || strlen(h) >= hostcap || pt <= 0 || pt > 65535) return -1;
  /* The path, "/" when the URL has none; never the #fragment. */
  const char *p = ae, *pe = sp2;
  for (const char *q = p; q < pe; q++) if (*q == '#') { pe = q; break; }
  int w = snprintf(out, (size_t)cap, "%.*s %s%.*s %.8s\r\nHost: %s\r\n",
                   (int)(sp - m), m, (p == pe || *p == '?') ? "/" : "", (int)(pe - p), p, sp2 + 1, auth);
  if (w < 0 || w >= cap) return -1;
  /* The headers, but those that were for the proxy or this one hop. */
  const char *line = eol + 2;
  int skipping = 0;
  /* Kept open (http_keepalive) only for HTTP/1.1 with nothing that makes
   * the connection's next bytes anything but the next request. */
  int keep = sp2[8] == '1';
  while (line + 1 < end && !(line[0] == '\r' && line[1] == '\n')) {
    const char *le = line;
    while (le + 1 < end && !(le[0] == '\r' && le[1] == '\n')) le++;
    if (le + 1 >= end) return -1;
    if (*line == ' ' || *line == '\t') {
      /* folded onto the line before: goes where that one went */
      keep = 0;
    } else {
      const char *colon = memchr(line, ':', (size_t)(le - line));
      if (!colon) return -1;
      size_t nl = (size_t)(colon - line);
      skipping = is_hop_header(line, nl);
      if (hdr_is(line, nl, "transfer-encoding") || hdr_is(line, nl, "expect") || hdr_is(line, nl, "upgrade")) keep = 0;
      else if (hdr_is(line, nl, "content-length")) {
        const char *v = colon + 1;
        while (v < le && (*v == ' ' || *v == '\t')) v++;
        while (v < le && *v == '0') v++;
        while (v < le && (*v == ' ' || *v == '\t')) v++;
        if (v != le) keep = 0;   /* a body: the old way */
      } else if ((hdr_is(line, nl, "connection") || hdr_is(line, nl, "proxy-connection")) && hdr_has(colon + 1, le, "close")) keep = 0;
    }
    if (!skipping) {
      int l = (int)(le - line) + 2;
      if (w + l >= cap) return -1;
      memcpy(out + w, line, (size_t)l);
      w += l;
    }
    line = le + 2;
  }
  static const char close_[] = "Connection: close\r\n\r\n";
  if (w + (int)sizeof(close_) > cap) return -1;
  memcpy(out + w, close_, sizeof(close_));
  w += (int)sizeof(close_) - 1;
  snprintf(host, hostcap, "%s", h);
  *port = (uint16_t)pt;
  if (ka) *ka = keep;
  return w;
}

/* The head of a plain http:// proxy request, read to its blank line (to the
 * byte: a body after it is the relay's), rewritten for the server. The two
 * bytes already read are in b2. */
static int http_forward_accept(sock_t c, socks_req *rq, const uint8_t *b2) {
  static const char bad[] = "HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
  char *h = (char *)malloc(HTTP_HEAD_MAX + 1);
  char *out = (char *)malloc(HTTP_HEAD_MAX + 512);
  if (!h || !out) { free(h); free(out); return -1; }
  int n = 2;
  h[0] = (char)b2[0]; h[1] = (char)b2[1];
  while (n < HTTP_HEAD_MAX) {
    if (recv_exact(c, (uint8_t *)h + n, 1) != 0) { free(h); free(out); return -1; }
    n++;
    if (n >= 4 && memcmp(h + n - 4, "\r\n\r\n", 4) == 0) break;
  }
  h[n] = 0;
  int len = n >= 4 && memcmp(h + n - 4, "\r\n\r\n", 4) == 0
    ? http_forward_head(h, n, out, HTTP_HEAD_MAX + 512, rq->host, sizeof(rq->host), &rq->port, &rq->ka) : -1;
  free(h);
  if (len < 0) { free(out); send_str(c, bad); return -1; }
  rq->ver = 2;
  rq->cmd = 0x01;
  rq->head = out;
  rq->head_len = len;
  return 0;
}

/* The client's first bytes: the head a plain http:// request came with
 * (taken at accept), else what it sends now (read_first). */
static int read_first(sock_t c, sock_t up, uint8_t *buf, int cap);
static int first_payload(sock_t c, sock_t up, socks_req *rq, uint8_t *buf, int cap) {
  if (rq->head) {
    int n = rq->head_len < cap ? rq->head_len : cap;
    memcpy(buf, rq->head, (size_t)n);
    free(rq->head);
    rq->head = NULL;
    return n;
  }
  return read_first(c, up, buf, cap);
}

/* ── a stand-in address that outlived its mapping ───────────────────────
 * On a phone the tunnel answers every name with a stand-in address
 * (--fake-net) and maps it back before the connection reaches the engine;
 * a new tunnel (the phone moved to another network, IPv6 came or went)
 * starts with other addresses, and one from before reaches the engine as
 * it is, a bare address nobody can connect to. It used to be refused at
 * once, so that the app looks the name up again. Browsers do. An app that
 * keeps addresses itself does not: TikTok went on asking for the old ones
 * (three hundred connections in the minute after a network change, on a
 * phone that changed network six times in an evening: "it freezes all the
 * time"), until its own cache ran out.
 *
 * The app says which site it means in the first thing it sends: the server
 * name of its TLS handshake, or the Host of an http:// request. So the
 * client is told yes, that is read, and the connection goes on by that name
 * as if it had been asked for by name: our own lookup, the techniques, the
 * user's lists. Nothing is trusted that was not before: the app checks the
 * certificate of the name it asked for, as always. A connection that names
 * nothing (no TLS, no HTTP, or the server is to speak first) is closed: an
 * address that stands for nothing cannot be dialled. 1: rq is that name now,
 * with what the client sent kept as its first payload (rq->head). */
static int standin_name(sock_t c, socks_req *rq) {
  uint8_t *buf = (uint8_t *)malloc(RELAY_BUF);
  if (!buf) { socks_reply(c, rq, 0); return 0; }
  if (socks_reply(c, rq, 1) != 0) { free(buf); return 0; }
  rq->answered = 1;
  int n = read_first(c, SOCK_INVALID, buf, RELAY_BUF);
  proto_info pi;
  memset(&pi, 0, sizeof(pi));
  if (n > 0) proto_inspect(buf, (size_t)n, &pi);
  if (n <= 0 || !pi.host[0] || strlen(pi.host) >= sizeof(rq->host) || ip_literal(pi.host)) { free(buf); return 0; }
  snprintf(rq->host, sizeof(rq->host), "%s", pi.host);
  rq->atyp = 3;
  rq->blockpage = 0;
  free(rq->head);
  rq->head = (char *)buf;
  rq->head_len = n;
  return 1;
}

static int socks_accept(sock_t c, socks_req *rq) {
  uint8_t b[300];
  memset(rq, 0, sizeof(*rq));
  int auth = g_cfg.auth_user[0] != 0;
  if (sock_wait_readable(c, 5000) != 1) return -1;
  if (recv_exact(c, b, 2) != 0) return -1;
  /* The tunnel, or the desktop's own proxy, says whose connection it passes
   * on (appof.h); the protocol itself follows. */
  if (b[0] == APP_NOTE_0 && b[1] == APP_NOTE_1) {
    if (recv_exact(c, b, APP_NOTE_LEN - 2) != 0 || appof_note(b, &rq->from) != 0) return -1;
    if (recv_exact(c, b, 2) != 0) return -1;
  }
  if (b[0] == 'C' && b[1] == 'O') {
    if (auth && !g_cfg.http_open) {
      static const char no[] = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
      send_str(c, no);
      return -1;
    }
    return http_connect_accept(c, rq);
  }
  /* Any other request in capitals: a plain http:// one, or refused. */
  if (b[0] >= 'A' && b[0] <= 'Z' && b[1] >= 'A' && b[1] <= 'Z') {
    if (auth && !g_cfg.http_open) {
      static const char no[] = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
      send_str(c, no);
      return -1;
    }
    return http_forward_accept(c, rq, b);
  }
  if (b[0] == 0x04) {
    if (auth) { socks4_reply(c, 0x5B); return -1; }
    return socks4_accept(c, b[1], rq);
  }
  if (b[0] != 0x05) return -1;
  rq->ver = 5;
  int nm = b[1];
  if (nm > 0) { if (recv_exact(c, b, nm) != 0) return -1; }
  /* Advanced mode's UDP gate offers username/password alone, and gives its
   * own (--gate-auth-file): known as the gate from then on. */
  int gate = !auth && g_cfg.gate_user[0] && nm == 1 && b[0] == 0x02;
  uint8_t want = auth || gate ? 0x02 : 0x00;
  int offered = !auth;   /* without authentication every client is taken, as always */
  for (int i = 0; i < nm; i++) if (b[i] == want) offered = 1;
  uint8_t rep[2] = { 0x05, offered ? want : 0xFF };
  if (sock_send_all(c, rep, 2, 0) != 0 || !offered) return -1;
  if (auth && socks5_auth(c) != 0) return -1;
  if (gate && socks5_auth_as(c, g_cfg.gate_user, g_cfg.gate_pass) != 0) return -1;
  rq->gate = gate;

  if (recv_exact(c, b, 4) != 0) return -1;
  if (b[0] != 0x05 || (b[1] != 0x01 && b[1] != 0x03)) {   /* CONNECT, UDP ASSOCIATE */
    uint8_t f[10] = { 0x05, 0x07, 0, 0x01, 0,0,0,0, 0,0 };
    sock_send_all(c, f, 10, 0); return -1;
  }
  rq->cmd = b[1];
  rq->public_only = b[2] == SOCKS_PUBLIC;
  int atyp = b[3];
  rq->atyp = (uint8_t)atyp;
  if (atyp == 0x01) {
    uint8_t a[4]; if (recv_exact(c, a, 4) != 0) return -1;
    memcpy(rq->addr, a, 4);
    snprintf(rq->host, sizeof(rq->host), "%u.%u.%u.%u", a[0], a[1], a[2], a[3]);
  } else if (atyp == 0x03) {
    uint8_t l; if (recv_exact(c, &l, 1) != 0) return -1;
    if (l == 0) return -1;                      /* 255 at most: always fits */
    if (recv_exact(c, (uint8_t *)rq->host, l) != 0) return -1;
    rq->host[l] = 0;
    if (!name_clean(rq->host, l)) { socks5_reply(c, 0x04); return -1; }
  } else if (atyp == 0x04) {
    uint8_t a[16]; if (recv_exact(c, a, 16) != 0) return -1;
    memcpy(rq->addr, a, 16);
    char tmp[64]; inet_ntop(AF_INET6, a, tmp, sizeof(tmp));
    snprintf(rq->host, sizeof(rq->host), "%s", tmp);
  } else {
    uint8_t f[10] = { 0x05, 0x08, 0, 0x01, 0,0,0,0, 0,0 };
    sock_send_all(c, f, 10, 0); return -1;
  }
  uint8_t pb[2]; if (recv_exact(c, pb, 2) != 0) return -1;
  rq->port = (uint16_t)((pb[0] << 8) | pb[1]);
  return 0;
}

/* ── dialling ────────────────────────────────────────────────────────────
 * Connect to the first address that answers. A name often has both IPv4 and
 * IPv6 addresses while the network only routes one of them (AAAA records
 * handed out right after Wi-Fi comes up with no IPv6 route; a site's IPv4
 * addresses blocked by address while its IPv6 ones are not), so the families
 * take turns, the preferred one first (IPv4 unless --ipv6): its first
 * address, the other family's first, its second, and so on (RFC 8305). An
 * address that has not connected after DIAL_STAGGER_MS does not hold up the
 * next one: that starts beside it, and whichever connects first is used. On a
 * working path the first connect is done long before, so nothing changes
 * there; a dead address now costs a second rather than eight, and a dead
 * family can no longer use up the time the other one needed.
 *
 * With our own resolver the other family is looked up only once it may be
 * needed — the first try is slow, or has failed — and then on a thread of its
 * own: a lookup can take seconds when a resolver does not answer, and a
 * connect that completes meanwhile must not wait for it. An address that
 * failed is dropped from the resolver's cache, so the next connection does not
 * wait on it again; one that was merely overtaken is kept.
 *
 * Every dial has a time limit. budget_ms > 0 is what the attempt ladder has
 * left, counted from now. 0 is a connection's first dial, made before the
 * client has its SOCKS reply: it gets DIAL_FIRST_MS, so a name whose every
 * address is dead fails in about as long as the old two tries took, however
 * many addresses it has — not the half minute after which a browser gives up
 * on the proxy, and pays again on every new connection. */
#define DIAL_MAX_TRIES   6
#define DIAL_FIRST_MS    14000
#define DIAL_TRY_MS      8000   /* each address, from when it was started */
/* Longer than the 250 ms RFC 8305 suggests: a connect over satellite or a
 * congested mobile link can take most of a second, and racing it there would
 * only double the connections. */
#define DIAL_STAGGER_MS  1000
typedef struct {
  int resolved;   /* addresses the name has */
  int tried;      /* how many of them were tried */
  /* The time ran out before every address had its full try: a failure then
   * says nothing about the host, only that the budget was spent. */
  int cut;
  int rtt_ms;     /* how long the connect that won took: about one round trip */
  int local;      /* how many of those tried are on this computer or its network */
  int noroute;    /* how many of those failed for want of a route from here */
  uint32_t first4; /* the first IPv4 address tried (host order), 0 for none (see "a site's other servers") */
} dial_info;
static int udp_dst_forbidden(const struct sockaddr_storage *ss);
static int udp_dst_private(const struct sockaddr_storage *ss);
static int has_route(const struct sockaddr_storage *sa);

typedef struct { struct sockaddr_storage sa; socklen_t sl; } dial_addr;

/* The other family's addresses, looked up beside the connects. Shared by the
 * dial and the lookup thread; whichever is done with it last frees it. */
typedef struct {
  char host[256];
  uint16_t port;
  int want6;
  struct sockaddr_storage sa[DOH_MAX_ADDRS];
  socklen_t sl[DOH_MAX_ADDRS];
  _Atomic int n;      /* -1 while looking, then how many addresses */
  _Atomic int refs;
} other_lookup;

static void lookup_release(other_lookup *j) {
  if (atomic_fetch_sub(&j->refs, 1) == 1) free(j);
}

static void *lookup_thread(void *p) {
  other_lookup *j = (other_lookup *)p;
  int n = doh_resolve_all(j->host, j->port, j->want6, j->sa, j->sl, DOH_MAX_ADDRS);
  atomic_store(&j->n, n > 0 ? n : 0);
  lookup_release(j);
  return NULL;
}

/* The address that last won a dial for a name when it was not the first one
 * tried: the next dial tries it first, so a dead address ahead of it in the
 * answer costs nothing more — not on the next connection, and not on each
 * re-dial of a ladder, whose budget a second per dial would eat. Its family
 * goes first for that name too. Let go once it fails, or after a while. */
#define WINNER_SLOTS  128
#define WINNER_TTL_MS (10 * 60 * 1000)
static struct { char host[256]; struct sockaddr_storage sa; uint64_t t; int used; } g_win[WINNER_SLOTS];
static mutex_t g_win_mx;

static int same_addr(const struct sockaddr_storage *a, const struct sockaddr_storage *b) {
  if (a->ss_family != b->ss_family) return 0;
  if (a->ss_family == AF_INET)
    return memcmp(&((const struct sockaddr_in *)a)->sin_addr, &((const struct sockaddr_in *)b)->sin_addr, 4) == 0;
  if (a->ss_family == AF_INET6)
    return memcmp(&((const struct sockaddr_in6 *)a)->sin6_addr, &((const struct sockaddr_in6 *)b)->sin6_addr, 16) == 0;
  return 0;
}

/* Caller holds g_win_mx. */
static int winner_find(const char *host) {
  for (int i = 0; i < WINNER_SLOTS; i++)
    if (g_win[i].used && strcmp(g_win[i].host, host) == 0) return i;
  return -1;
}

static int winner_get(const char *host, struct sockaddr_storage *out) {
  mutex_lock(&g_win_mx);
  int i = winner_find(host);
  if (i >= 0 && age_ms(now_ms(), g_win[i].t) >= WINNER_TTL_MS) { g_win[i].used = 0; i = -1; }
  if (i >= 0) *out = g_win[i].sa;
  mutex_unlock(&g_win_mx);
  return i >= 0;
}

static void winner_put(const char *host, const struct sockaddr_storage *sa) {
  mutex_lock(&g_win_mx);
  int slot = winner_find(host);
  uint64_t old = (uint64_t)-1;
  for (int i = 0; slot < 0 && i < WINNER_SLOTS; i++) {   /* else free, else the oldest */
    if (!g_win[i].used) { slot = i; break; }
    if (g_win[i].t < old) { old = g_win[i].t; slot = i; }
  }
  if (slot < 0) slot = 0;
  snprintf(g_win[slot].host, sizeof(g_win[slot].host), "%s", host);
  g_win[slot].sa = *sa; g_win[slot].t = now_ms(); g_win[slot].used = 1;
  mutex_unlock(&g_win_mx);
}

/* sa failed: if it is the address remembered for host, it is no longer. */
static void winner_drop(const char *host, const struct sockaddr_storage *sa) {
  mutex_lock(&g_win_mx);
  int i = winner_find(host);
  if (i >= 0 && same_addr(&g_win[i].sa, sa)) g_win[i].used = 0;
  mutex_unlock(&g_win_mx);
}

/* ── a family a name is blocked on ────────────────────────────────────────
 * A name every technique failed on over one family (IPv4, say) may open over
 * the other: in Iran pbs.twimg.com and video.twimg.com were blocked on IPv4
 * after all 24 techniques, and opened over IPv6 in 3 to 13 tries. The address
 * that connects first stays the IPv4 one (the connect itself works), so every
 * new connection went through the whole IPv4 ladder again first, and X was
 * slow or did not load. For FAMBAD_TTL_MS after such a ladder, the name is
 * dialled on the other family first (dial falls back to the first family by
 * itself where the other has no address or does not connect); a technique
 * getting through on the blocked family ends it. */
#define FAMBAD_SLOTS   64
#define FAMBAD_TTL_MS  (10 * 60 * 1000)
static struct { char host[256]; int fam; uint64_t t; int used; } g_fambad[FAMBAD_SLOTS];
static mutex_t g_fambad_mx;

static int same_ci(const char *a, const char *b);
static int fambad_find(const char *host) {
  for (int i = 0; i < FAMBAD_SLOTS; i++)
    if (g_fambad[i].used && same_ci(g_fambad[i].host, host)) return i;
  return -1;
}

static void fambad_put(const char *host, int fam) {
  if (!host || !*host || g_cfg.ipv4_only) return;
  mutex_lock(&g_fambad_mx);
  int slot = fambad_find(host);
  uint64_t old = (uint64_t)-1;
  for (int i = 0; slot < 0 && i < FAMBAD_SLOTS; i++) {
    if (!g_fambad[i].used) { slot = i; break; }
    if (g_fambad[i].t < old) { old = g_fambad[i].t; slot = i; }
  }
  if (slot < 0) slot = 0;
  snprintf(g_fambad[slot].host, sizeof(g_fambad[slot].host), "%s", host);
  g_fambad[slot].fam = fam; g_fambad[slot].t = now_ms(); g_fambad[slot].used = 1;
  mutex_unlock(&g_fambad_mx);
}

/* The family host is blocked on, or 0. */
static int fambad_get(const char *host) {
  if (!host || !*host) return 0;
  int fam = 0;
  mutex_lock(&g_fambad_mx);
  int i = fambad_find(host);
  if (i >= 0) {
    if (age_ms(now_ms(), g_fambad[i].t) < FAMBAD_TTL_MS) fam = g_fambad[i].fam;
    else g_fambad[i].used = 0;
  }
  mutex_unlock(&g_fambad_mx);
  return fam;
}

/* A technique got through on fam: the name is not blocked on it after all. */
static void fambad_clear(const char *host, int fam) {
  if (!host || !*host) return;
  mutex_lock(&g_fambad_mx);
  int i = fambad_find(host);
  if (i >= 0 && g_fambad[i].fam == fam) g_fambad[i].used = 0;
  mutex_unlock(&g_fambad_mx);
}

/* Move the address equal to hint, if list has it, to the front. */
static void hint_first(dial_addr *list, int n, const struct sockaddr_storage *hint) {
  for (int i = 1; i < n; i++) {
    if (!same_addr(&list[i].sa, hint)) continue;
    dial_addr d = list[i];
    memmove(&list[1], &list[0], (size_t)i * sizeof(dial_addr));
    list[0] = d;
    return;
  }
}

/* Our own resolver's addresses of one family into list; how many. */
static int resolve_family(const char *host, uint16_t port, int want6, dial_addr *list) {
  struct sockaddr_storage sa[DOH_MAX_ADDRS]; socklen_t sl[DOH_MAX_ADDRS];
  int n = doh_resolve_all(host, port, want6, sa, sl, DOH_MAX_ADDRS);
  for (int i = 0; i < n; i++) { list[i].sa = sa[i]; list[i].sl = sl[i]; }
  return n > 0 ? n : 0;
}

/* The connection being handled was asked for by someone else (socks_req,
 * public_only): no address of this computer or its network is connected to,
 * whatever its name says and whoever answered for it. The app cannot tell by
 * looking the name up itself: its server may say one thing to the app and
 * another here, a moment later. */
static _Thread_local int t_public;
static int dst_public(const struct sockaddr_storage *ss);

static sock_t dial(const char *host, uint16_t port, int prefer6, int use_doh,
                   int budget_ms, int *out_family, dial_info *di) {
  dial_info local;
  if (!di) di = &local;
  memset(di, 0, sizeof(*di));
  uint64_t t0 = now_ms();
  uint64_t end = t0 + (uint64_t)(budget_ms > 0 ? budget_ms : DIAL_FIRST_MS);
  struct sockaddr_storage hint;
  int has_hint = winner_get(host, &hint);
  if (has_hint && g_cfg.ipv4_only && hint.ss_family == AF_INET6) has_hint = 0;
  /* A family every technique failed on for this name lately: the other first,
   * and the address that connected on it is no hint. */
  int bad = g_cfg.ipv4_only ? 0 : fambad_get(host);
  if (bad && has_hint && hint.ss_family == bad) has_hint = 0;
  if (has_hint) prefer6 = hint.ss_family == AF_INET6;   /* the family that worked last */
  if (bad) prefer6 = bad == AF_INET;
  if (g_cfg.ipv4_only) prefer6 = 0;
  dial_addr ad[2][DOH_MAX_ADDRS];   /* [0] the preferred family, [1] the other */
  int cnt[2] = { 0, 0 }, nxt[2] = { 0, 0 };
  int other = 2;                    /* the other family: 0 not looked up, 1 being looked up, 2 known */
  other_lookup *job = NULL;

  if (use_doh) {
    cnt[0] = resolve_family(host, port, prefer6, ad[0]);
    /* The name has nothing on the other family: going there first only costs
     * a lookup per connection (an empty answer is not kept), so it ends. */
    if (bad && cnt[0] == 0) fambad_clear(host, bad);
    /* An address literal is all there is; IPv4 only: no other family. */
    other = ip_literal(host) || g_cfg.ipv4_only ? 2 : 0;
  } else {
    struct addrinfo hints, *res = NULL;
    memset(&hints, 0, sizeof(hints));
    hints.ai_family = g_cfg.ipv4_only ? AF_INET : AF_UNSPEC; hints.ai_socktype = SOCK_STREAM;
    hints.ai_flags = AI_ADDRCONFIG; /* no AAAA answers on an IPv4-only machine */
    char ps[8]; snprintf(ps, sizeof(ps), "%u", port);
    if (getaddrinfo(host, ps, &hints, &res) != 0 || !res) { if (res) freeaddrinfo(res); return SOCK_INVALID; }
    for (struct addrinfo *p = res; p; p = p->ai_next) {
      if (p->ai_family != AF_INET && p->ai_family != AF_INET6) continue;
      if ((size_t)p->ai_addrlen > sizeof(struct sockaddr_storage)) continue;
      int k = (p->ai_family == AF_INET6) == !!prefer6 ? 0 : 1;
      if (cnt[k] >= DOH_MAX_ADDRS) continue;
      memset(&ad[k][cnt[k]].sa, 0, sizeof(ad[k][cnt[k]].sa));
      memcpy(&ad[k][cnt[k]].sa, p->ai_addr, p->ai_addrlen);
      ad[k][cnt[k]].sl = (socklen_t)p->ai_addrlen;
      cnt[k]++;
    }
    freeaddrinfo(res);
    if (bad && cnt[0] == 0) fambad_clear(host, bad);
  }
  di->resolved = cnt[0] + cnt[1];
  if (has_hint) hint_first(ad[0], cnt[0], &hint);

  /* The connects under way, oldest first. */
  sock_t ps[DIAL_MAX_TRIES]; uint64_t pstart[DIAL_MAX_TRIES]; dial_addr *pa[DIAL_MAX_TRIES];
  int np = 0, tries = 0, turn = 0, failed = 0, won_fam = 0;
  sock_t won = SOCK_INVALID;
  dial_addr *first_try = NULL, *won_addr = NULL;
  uint64_t next_at = t0;
  for (;;) {
    uint64_t t = now_ms();
    if (other == 1 && atomic_load(&job->n) >= 0) {
      int n = atomic_load(&job->n);
      for (int i = 0; i < n; i++) { ad[1][i].sa = job->sa[i]; ad[1][i].sl = job->sl[i]; }
      cnt[1] = n; di->resolved += n;
      lookup_release(job); job = NULL;
      other = 2;
      /* The family that was missing goes next, without waiting its turn. */
      if (n > 0) { turn = 1; next_at = t; }
    }
    int can_more = tries < DIAL_MAX_TRIES;
    /* The other family may be needed: a try has failed or is slow, or the
     * preferred family has nothing at all left to try. */
    if (other == 0 && can_more &&
        (failed || t >= t0 + DIAL_STAGGER_MS || (np == 0 && nxt[0] >= cnt[0]))) {
      if (np == 0 && nxt[0] >= cnt[0]) {
        /* Nothing else to do meanwhile: look it up here. */
        cnt[1] = resolve_family(host, port, !prefer6, ad[1]);
        di->resolved += cnt[1];
        other = 2;
        continue;
      }
      job = (other_lookup *)calloc(1, sizeof(*job));
      if (job) {
        snprintf(job->host, sizeof(job->host), "%s", host);
        job->port = port; job->want6 = !prefer6;
        atomic_store(&job->n, -1); atomic_store(&job->refs, 2);
        if (thread_spawn(lookup_thread, job, 256 * 1024) == 0) { other = 1; continue; }
        free(job); job = NULL;
      }
      cnt[1] = resolve_family(host, port, !prefer6, ad[1]);   /* no thread: here, then */
      di->resolved += cnt[1];
      other = 2;
      continue;
    }

    int left_to_try = can_more && (nxt[0] < cnt[0] || nxt[1] < cnt[1]);
    int more_coming = can_more && other < 2;   /* the other family's lookup is still out */
    if (t >= end) {
      /* Out of time with addresses still connecting or untried: no verdict. */
      if (np > 0 || left_to_try || more_coming) di->cut = 1;
      break;
    }
    if (left_to_try && t >= next_at) {
      int k = nxt[turn] < cnt[turn] ? turn : !turn;
      dial_addr *d = &ad[k][nxt[k]++];
      turn = !k;
      tries++;
      if (udp_dst_forbidden(&d->sa) || udp_dst_private(&d->sa)) di->local++;
      if (t_public && !dst_public(&d->sa)) { winner_drop(host, &d->sa); failed = 1; next_at = t; continue; }
      if (!first_try) first_try = d;
      if (!di->first4 && d->sa.ss_family == AF_INET)
        di->first4 = ntohl(((const struct sockaddr_in *)&d->sa)->sin_addr.s_addr);
      else if (!di->first4 && d->sa.ss_family == AF_INET6 && IN6_IS_ADDR_V4MAPPED(&((const struct sockaddr_in6 *)&d->sa)->sin6_addr)) {
        const uint8_t *m = ((const struct sockaddr_in6 *)&d->sa)->sin6_addr.s6_addr + 12;
        di->first4 = ((uint32_t)m[0] << 24) | ((uint32_t)m[1] << 16) | ((uint32_t)m[2] << 8) | m[3];
      }
      sock_t s = socket(d->sa.ss_family, SOCK_STREAM, IPPROTO_TCP);
      int r = s == SOCK_INVALID ? -1 : sock_connect_start(s, (struct sockaddr *)&d->sa, (int)d->sl);
      if (r == 0) { won = s; won_fam = d->sa.ss_family; won_addr = d; break; }
      if (r < 0) {
        /* Refused or unreachable before it started: the next one goes now. */
        sock_close(s);
        if (!has_route(&d->sa)) di->noroute++;
        if (use_doh) doh_forget(host, &d->sa);
        winner_drop(host, &d->sa);
        failed = 1;
        next_at = t;
        continue;
      }
      ps[np] = s; pstart[np] = t; pa[np] = d; np++;
      next_at = t + DIAL_STAGGER_MS;
      continue;
    }
    if (np == 0 && !left_to_try && !more_coming) break;   /* every address failed */

    /* Wait for a connect, for the next one to be due, for the lookup. */
    uint64_t until = end;
    for (int i = 0; i < np; i++) if (pstart[i] + DIAL_TRY_MS < until) until = pstart[i] + DIAL_TRY_MS;
    if (left_to_try && next_at < until) until = next_at;
    if (other == 0 && can_more && t < t0 + DIAL_STAGGER_MS && t0 + DIAL_STAGGER_MS < until)
      until = t0 + DIAL_STAGGER_MS;
    if (other == 1 && t + 20 < until) until = t + 20;   /* look in on the lookup */
    int ms = until > t ? (int)(until - t) : 0;
    if (np == 0) { sleep_ms(ms > 0 ? ms : 1); continue; }
    int done[DIAL_MAX_TRIES];
    if (sock_connect_wait(ps, np, ms, done) < 0) break;
    t = now_ms();
    int w = -1;
    for (int i = 0; i < np && w < 0; i++) if (done[i] == 1) w = i;   /* the oldest that made it */
    if (w >= 0) {
      won = ps[w]; won_fam = pa[w]->sa.ss_family; won_addr = pa[w];
      di->rtt_ms = (int)age_ms(t, pstart[w]);
      ps[w] = SOCK_INVALID;
      break;
    }
    for (int i = np - 1; i >= 0; i--) {
      /* Refused, unreachable, or silent for its whole try (not merely cut
       * short by the dial's own time): the address's own doing. */
      int timed_out = pstart[i] + DIAL_TRY_MS <= t && pstart[i] + DIAL_TRY_MS <= end;
      if (done[i] != -1 && !timed_out) continue;
      sock_close(ps[i]);
      if (!has_route(&pa[i]->sa)) di->noroute++;
      if (use_doh) doh_forget(host, &pa[i]->sa);
      winner_drop(host, &pa[i]->sa);
      failed = 1;
      next_at = t;
      memmove(&ps[i], &ps[i + 1], (size_t)(np - i - 1) * sizeof(ps[0]));
      memmove(&pstart[i], &pstart[i + 1], (size_t)(np - i - 1) * sizeof(pstart[0]));
      memmove(&pa[i], &pa[i + 1], (size_t)(np - i - 1) * sizeof(pa[0]));
      np--;
    }
  }
  for (int i = 0; i < np; i++) sock_close(ps[i]);   /* overtaken, or out of time */
  if (job) lookup_release(job);
  if (won != SOCK_INVALID) {
    sock_set_nodelay(won, 1);
    sock_set_keepalive(won);
    if (out_family) *out_family = won_fam;
    /* Something ahead of it failed or was overtaken, or it is the one
     * remembered: remember it (again). */
    if (won_addr != first_try || has_hint) winner_put(host, &won_addr->sa);
  }
  di->tried = tries;
  return won;
}

/* dial() to a proxy of ours (Tor, the user's own server): where it is was
 * said by the app, not by whoever asked for the connection (t_public). */
static sock_t dial_proxy(const char *host, uint16_t port, int prefer6, int use_doh,
                         uint32_t budget_ms, int *out_family, dial_info *di) {
  int was = t_public;
  t_public = 0;
  sock_t s = dial(host, port, prefer6, use_doh, budget_ms, out_family, di);
  t_public = was;
  return s;
}

/* ── cut detection ───────────────────────────────────────────────────────
 * Some filters let a connection start and then stop it: the handshake goes
 * through, the page never arrives (Iran's stateful filtering, Russia's 16 KB
 * freeze). From the browser that looks like a blank page, and from the
 * handshake check like success. Three signs, watched on TLS connections only,
 * while fewer than CUT_MAX_BYTES have come back:
 *   stall   — the server goes silent halfway through a TLS record. A real
 *             server does not pause mid-record for seconds; a filter that
 *             drops the rest of the flow does exactly that.
 *   reset   — "the server" resets the connection.
 *   noreply — the browser sent a request and nothing at all came back.
 *             Weakest of the three (a long-poll looks the same); the app
 *             needs more of these before it believes them.
 * A filter acts on a connection's first request: it lets the handshake through
 * and stops what follows. Once the server has answered a request on the
 * connection (application data back after the client's own), the connection
 * is past that point, and what a long-lived one does later is its own
 * business: a WebSocket or a long-poll sends and waits as long as it likes,
 * and its server closes it when idle. From then on only a stall mid-record
 * counts (a filter that freezes a transfer after so many bytes).
 * Each connection reports at most once; the app decides from several. */
#define CUT_MAX_BYTES  (64 * 1024)
#define CUT_STALL_MS   8000
#define CUT_NOREPLY_MS 15000

/* apps: application-data records; alerts: plaintext alert records; app1: the
 * length of the first application-data record (see client_refused). */
typedef struct { int have; uint8_t hdr[5]; uint32_t left; int lost; uint32_t apps; uint32_t alerts; uint32_t app1; uint32_t ccs; } tls_track;

/* Follow the server's TLS record boundaries. */
static void tls_follow(tls_track *t, const uint8_t *p, int n) {
  while (n > 0 && !t->lost) {
    if (t->left == 0) {
      int take = 5 - t->have; if (take > n) take = n;
      memcpy(t->hdr + t->have, p, (size_t)take);
      t->have += take; p += take; n -= take;
      if (t->have == 5) {
        t->have = 0;
        if (t->hdr[0] < 20 || t->hdr[0] > 24 || t->hdr[1] != 3) { t->lost = 1; return; }
        t->left = ((uint32_t)t->hdr[3] << 8) | t->hdr[4];
        if (t->hdr[0] == 23) {                   /* application data */
          if (t->apps == 0) t->app1 = t->left;
          t->apps++;
        }
        if (t->hdr[0] == 21) t->alerts++;
        if (t->hdr[0] == 20) t->ccs++;
      }
    } else {
      uint32_t take = t->left < (uint32_t)n ? t->left : (uint32_t)n;
      t->left -= take; p += take; n -= (int)take;
    }
  }
}
static int tls_mid_record(const tls_track *t) { return !t->lost && (t->left > 0 || t->have > 0); }

typedef struct {
  const char *host;   /* for the report; NULL = not watched */
  int fam;
  uint64_t down;      /* bytes from the server so far, handshake included */
  /* When the request that is still unanswered went out. The relay sets it for
   * what it forwards; the first payload went out before the relay started, so
   * the caller sets it when that one is still waiting for its answer —
   * otherwise a ClientHello nobody ever answers is never reported. */
  uint64_t waiting;
  /* The ladder gave up on this connection and relays it only in case it is
   * answered late. Until it is, nothing that happens to it is a cut: no byte
   * of an answer ever came, so there is nothing to have been cut, and a
   * filter that resets a connection it has been swallowing for a while would
   * otherwise be taken for one that cuts working ones. */
  int gave_up;
  tls_track tt;       /* the server's records */
  tls_track ct;       /* the client's records */
  int answered;       /* the server has answered a request after the handshake */
  int site_marked;    /* ok_put done for it */
  int ended;          /* who ended the relay: 1 the server (closed or reset), 2 the client */
  int cand;           /* the technique the request went out with (a preset), or ATT_PLAIN */
  uint8_t peer4[4];   /* the server's IPv4 address, taken when the relay starts (report_cut_addr) */
  int has_peer4;
} cut_watch;

/* The client turned the server's handshake down: the server answered, and
 * before any request the client's only word was an alert. In TLS 1.2 that is
 * a plaintext alert record before its ChangeCipherSpec (a client that took
 * the certificate sends that and its Finished first; an alert after them is
 * its close_notify, sent when it closes a connection it never used, which is
 * no refusal: so taken, every unused TLS 1.2 connection left a technique out
 * of its name for hours); in TLS 1.3 an encrypted one, a single record of
 * 19 bytes (two bytes of alert, its type, a 16-byte tag), where a client that
 * goes on sends its Finished (53 bytes or more) first. A browser does this
 * when the certificate is not the site's (#68: DDoS-Guard, given a
 * ClientHello in two records, answered with its own certificate). */
static int client_refused(const cut_watch *cw) {
  if (cw->down == 0 || cw->answered || cw->ct.lost) return 0;
  if (cw->ct.alerts > 0 && cw->ct.apps == 0 && cw->ct.ccs == 0) return 1;
  return cw->ct.alerts == 0 && cw->ct.apps == 1 && cw->ct.app1 == 19;
}

static void report(const char *ev, const char *host, const char *strat, int attempts, int fam,
                   const char *note);

/* A connection cut after its handshake was answered (a stall or a reset once
 * data had come): the server's IPv4 address, for Advanced mode, which then
 * sends that server's next first segments the stronger way (rawscope.h,
 * rawscope_escalate_request: the decoy the filter takes for the connection's
 * own ClientHello keeps Russia's filter from ending the connection after its
 * first 16 to 20 KB). Said only for an address of the internet; nothing
 * learned from it here. */
static void note_peer4(sock_t b, cut_watch *cw) {
  struct sockaddr_storage ss; socklen_t sl = sizeof(ss);
  cw->has_peer4 = 0;
  if (getpeername(b, (struct sockaddr *)&ss, &sl) != 0) return;
  if (ss.ss_family == AF_INET) memcpy(cw->peer4, &((struct sockaddr_in *)&ss)->sin_addr, 4);
  else if (ss.ss_family == AF_INET6 && IN6_IS_ADDR_V4MAPPED(&((struct sockaddr_in6 *)&ss)->sin6_addr))
    memcpy(cw->peer4, ((struct sockaddr_in6 *)&ss)->sin6_addr.s6_addr + 12, 4);   /* an IPv4 server all the same */
  else return;
  cw->has_peer4 = 1;
}
static void report_cut_addr(const cut_watch *cw) {
  if (!cw->host || !cw->has_peer4) return;
  const uint8_t *a = cw->peer4;
  if (!(g_cfg.cut_addr_local && a[0] == 127) && (a[0] == 0 || a[0] == 10 || a[0] == 127 || (a[0] == 169 && a[1] == 254) || (a[0] == 172 && (a[1] & 0xf0) == 16) ||
      (a[0] == 192 && a[1] == 168) || (a[0] == 100 && (a[1] & 0xc0) == 64) || a[0] >= 224)) return;
  char h[256];
  json_host(h, sizeof(h), cw->host);
  engine_printf("{\"type\":\"cut_addr\",\"host\":\"%s\",\"addr\":\"%u.%u.%u.%u\"}\n", h, a[0], a[1], a[2], a[3]);
}

/* Bidirectional relay until either side closes. a = client, b = server. */
/* This thread's connection in the list by name (conns.h), or -1. */
static _Thread_local int t_conn = -1;
/* Whose it is (appof.h): as noted before it, or its own two ends. */
static _Thread_local app_flow t_from;

static void relay(sock_t a, sock_t b, cut_watch *cw) {
  uint8_t *buf = (uint8_t *)malloc(RELAY_BUF);
  if (!buf) return;
  conns_sockets(t_conn, a, b);
  if (cw && cw->host) note_peer4(b, cw);
  int reported = 0;
  uint64_t t = now_ms(), last_down = t;
  uint64_t waiting_since = cw ? cw->waiting : 0;   /* client sent something the server has not answered */
  for (;;) {
    int w = sock_wait_either(a, b, 1000);
    if (w < 0) break;
    t = now_ms();
    if (cw && cw->host && !reported && cw->down < CUT_MAX_BYTES && (cw->down > 0 || !cw->gave_up)) {
      if (tls_mid_record(&cw->tt) && t - last_down >= CUT_STALL_MS) {
        report("cut", cw->host, "stall", (int)(cw->down / 1024), cw->fam, ok_recent(cw->host) ? "site_ok" : NULL); reported = 1;
        hs_on_cut(cw->host);
        if (cw->down > 0) report_cut_addr(cw);
      } else if (waiting_since && !cw->answered && t - waiting_since >= CUT_NOREPLY_MS) {
        report("cut", cw->host, "noreply", (int)(cw->down / 1024), cw->fam, ok_recent(cw->host) ? "site_ok" : NULL); reported = 1;
      }
    }
    if (w == 0) continue;
    if (w & 1) {
      int n = recv(a, (char *)buf, RELAY_BUF, 0);
      if (n <= 0) { if (cw) cw->ended = 2; break; }
      if (sock_send_all(b, buf, (size_t)n, 0) != 0) break;
      atomic_fetch_add(&g_stats.bytes_up, (uint64_t)n);
      conns_bytes(t_conn, (uint64_t)n, 0);
      if (!waiting_since) waiting_since = t;   /* oldest request still unanswered */
      if (cw) tls_follow(&cw->ct, buf, n);
    }
    if (w & 2) {
      int n = recv(b, (char *)buf, RELAY_BUF, 0);
      if (n <= 0) {
        /* A reset is a censor's cut only when it lands on business in flight:
         * a request still unanswered, a record arriving in pieces, or a
         * connection that never got a byte. A reset after a completed
         * exchange, with nothing outstanding, is an ordinary keep-alive
         * teardown (Microsoft, Instagram, Discord's gateway all do it), not a
         * cut, and must not be reported as one or learned from. */
        if (n < 0 && sock_errno() == SE_CONNRESET && cw && cw->host && !reported &&
            cw->down < CUT_MAX_BYTES && (cw->down > 0 || !cw->gave_up) &&
            ((waiting_since && !cw->answered) || tls_mid_record(&cw->tt) || cw->down == 0))
        { report("cut", cw->host, "reset", (int)(cw->down / 1024), cw->fam, ok_recent(cw->host) ? "site_ok" : NULL); hs_on_cut(cw->host); reported = 1;
          if (cw->down > 0) report_cut_addr(cw); }
        if (cw) cw->ended = 1;
        break;
      }
      if (sock_send_all(a, buf, (size_t)n, 0) != 0) break;
      atomic_fetch_add(&g_stats.bytes_down, (uint64_t)n);
      conns_bytes(t_conn, 0, (uint64_t)n);
      last_down = t;
      waiting_since = 0;
      if (cw) {
        uint32_t apps = cw->tt.apps;
        cw->down += (uint64_t)n;
        tls_follow(&cw->tt, buf, n);
        if (cw->ct.apps > 0 && cw->tt.apps > apps) cw->answered = 1;
        /* Past the size a filter freezes a transfer at: this one got through. */
        if (cw->host && cw->answered && !reported && cw->down >= CUT_MAX_BYTES && !cw->site_marked) {
          ok_put(cw->host); cw->site_marked = 1;
          if (cw->has_peer4) { front_put(cw->host, cw->peer4); kin_put(cw->host, cw->peer4); }
        }
      }
    }
  }
  /* A connection that answered a request and was never cut: the site works. */
  if (cw && cw->host && cw->answered && !reported && !cw->site_marked) {
    ok_put(cw->host);
    if (cw->has_peer4) { front_put(cw->host, cw->peer4); kin_put(cw->host, cw->peer4); }
  }
  /* The caller closes the server's side next, and its number may be another
   * connection's a moment later: nothing may be shut by it from here on. */
  conns_sockets(t_conn, a, SOCK_INVALID);
  free(buf);
}

/* Read the first client payload (ClientHello / HTTP request). For TLS we wait
 * until the whole first record has arrived so multi-segment ClientHellos are
 * handled correctly. Returns bytes read, or -1. */
static int read_first(sock_t c, sock_t up, uint8_t *buf, int cap) {
  int total = 0;
  uint64_t deadline = now_ms() + FIRST_WAIT;
  int want = 0;
  while (total < cap) {
    uint64_t t = now_ms();
    if (t >= deadline) break;
    int left = (int)(deadline - t);
    int w;
    if (total == 0) {
      /* Nothing from the client yet. In plenty of protocols the server speaks
       * first — SMTP, IMAP, SSH, game clients — and a browser also opens
       * connections it never sends anything on. Waiting out the whole window
       * for a payload that is never coming stalls those connections for four
       * seconds each and pins a thread while it happens, so watch both sides
       * and stop as soon as it is clear the client is not the one talking. */
      int quiet = left < QUIET_WAIT ? left : QUIET_WAIT;
      /* No upstream yet (a SOCKS4 block page, see handle): only the client. */
      w = up == SOCK_INVALID ? sock_wait_readable(c, quiet) : sock_wait_either(c, up, quiet);
      if (w <= 0) break;            /* neither spoke: hand over to the relay */
      if (!(w & 1)) break;          /* the server spoke first */
    } else {
      w = sock_wait_readable(c, left);
      if (w <= 0) break;
    }
    int n = recv(c, (char *)buf + total, cap - total, 0);
    if (n <= 0) break;
    total += n;
    /* tls_expected_len answers 5 while it has only part of the header, so keep
     * asking until it knows the real record length — otherwise a ClientHello
     * that arrives in pieces is cut off after five bytes. */
    if (want == 0 || want == 5) {
      want = tls_expected_len(buf, (size_t)total);
      if (want == 0) break;          /* not TLS: first recv is the HTTP request */
    }
    if (want > 5 && total >= want) break;
  }
  return total > 0 ? total : -1;
}


/* Replaying a payload must be harmless. A TLS ClientHello always is; for HTTP
 * only idempotent methods qualify, so a POST is never sent twice. */
static int retry_safe(const proto_info *pi, const uint8_t *b, int len) {
  if (pi->kind == PROTO_TLS) return 1;
  if (pi->kind == PROTO_HTTP && len >= 5)
    return memcmp(b, "GET ", 4) == 0 || memcmp(b, "HEAD ", 5) == 0;
  return 0;
}

/* One line of JSON per interesting event, read by the app and written to the
 * log the user can send us. Hosts are reported because the user asked for the
 * site, but nothing is sent anywhere: it only reaches the local log file. */
/* The host comes from whatever asked us to connect, so it cannot be pasted
 * into JSON as-is: one quote would corrupt this line and every line after it,
 * and the app parses these. Keep it to characters a host name may contain. */
static void json_host(char *out, size_t cap, const char *in) {
  size_t j = 0;
  for (size_t i = 0; in && in[i] && j + 1 < cap; i++) {
    unsigned char c = (unsigned char)in[i];
    int ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
             (c >= '0' && c <= '9') || c == '.' || c == '-' || c == ':' || c == '_';
    out[j++] = ok ? (char)c : '?';
  }
  out[j] = 0;
}

/* note: NULL, or "silent" when the network dropped the attempts without a
 * word rather than refusing them — worth knowing when reading a report, since
 * it is a different kind of filter. */
static void report(const char *ev, const char *host, const char *strat,
                   int attempts, int fam, const char *note) {
  /* Counted toward the last way out only while the site works nowhere
   * else: a cut beside its other connections answering (site_ok) is that
   * server's own way (a request it holds open), not a block. */
  /* Frozen at the same amount again and again (cuts_freeze): the network's
   * doing, site_ok or not. For a stall, attempts is the KB that came. */
  if (strcmp(ev, "cut") == 0 && strat && strcmp(strat, "stall") == 0) cuts_freeze(host, attempts);
  if (strcmp(ev, "cut") == 0 && !(note && strcmp(note, "site_ok") == 0)) {
    cuts_note(host, strat && strcmp(strat, "noreply") == 0 ? CUT_W_WEAK : CUT_W_SURE);
    /* Frozen after about 16 KB from the server: what Russia's filters do to
     * the addresses of Cloudflare and other hosts abroad. No technique gets
     * past it, since it is the address and the amount, not the name, so the
     * next connection goes to the last way out at once instead of after two
     * more broken pages (freeip.me on T2 in Moscow). */
    /* With Advanced mode beside it, that server's next connections go the
     * stronger way (cut_addr, rawscope.h), whose decoy the filter takes for
     * the connection's own ClientHello, which zapret's users get past it
     * with: given its chance, the name goes to the last way out only if
     * the cuts go on (three sure ones, or the same amount three times,
     * cuts_freeze). Rostelecom, 2.6.85: x.com was sent to Tor at its first
     * cut, a Tor that could not start there, and never had the chance. */
    if (strat && strcmp(strat, "stall") == 0 && attempts >= 12 && attempts <= 24 && !atomic_load(&g_advanced))
      cuts_note(host, CUTS_TO_FB);
  }
  /* Every technique failed for a name while another name of its site goes
   * through the last way out already: counted like a cut, so after a few its
   * next connections go there at once. An app that gives up on a connection
   * in two or three seconds (Instagram on Irancell: i.instagram.com, dozens
   * a minute) left before the ladder reached Tor, every time, and never got
   * a byte, while test-gateway.instagram.com worked through Tor beside it. */
  if (strcmp(ev, "blocked") == 0 && g_cfg.fallback_kind && !g_cfg.upstream_kind && fb_site_is(host)) cuts_note(host, CUT_W_SURE);
  char h[256];
  json_host(h, sizeof(h), host);
  engine_printf("{\"type\":\"%s\",\"host\":\"%s\",\"strategy\":\"%s\","
                "\"attempts\":%d,\"family\":\"%s\"%s%s%s}\n",
                ev, h, strat ? strat : "", attempts, fam == AF_INET6 ? "ipv6" : "ipv4",
                note ? ",\"note\":\"" : "", note ? note : "", note ? "\"" : "");
}

/* A host we could not connect to at all: its name did not resolve, or none of
 * its addresses answered. Without this the browser just shows its own error
 * and the log has nothing to say about why. A dead host is retried by the
 * browser over and over, so each one is told at most once a minute.
 *
 * Only a site name on the web ports is told. Peer-to-peer and game clients
 * that follow the system proxy try dead addresses on every sort of port all
 * day, and a bare address says nothing a reader of the log could act on;
 * reporting those would bury the lines that matter. */
#define UNREACH_SLOTS     64
#define UNREACH_REPEAT_MS 60000
static struct { char host[256]; uint64_t t; } g_unreach[UNREACH_SLOTS];
static mutex_t g_unreach_mx;

static void report_unreachable(const char *host, uint16_t port, const dial_info *di) {
  if (!host || !host[0] || ip_literal(host) || (port != 80 && port != 443)) return;
  char h[256];
  json_host(h, sizeof(h), host);
  int slot = -1, oldest = 0;
  mutex_lock(&g_unreach_mx);
  uint64_t t = now_ms();   /* under the lock: see age_ms */
  for (int i = 0; i < UNREACH_SLOTS; i++) {
    if (g_unreach[i].host[0] && strcmp(g_unreach[i].host, h) == 0) { slot = i; break; }
    if (g_unreach[i].t < g_unreach[oldest].t) oldest = i;
  }
  if (slot >= 0 && age_ms(t, g_unreach[slot].t) < UNREACH_REPEAT_MS) { mutex_unlock(&g_unreach_mx); return; }
  if (slot < 0) { slot = oldest; snprintf(g_unreach[slot].host, sizeof(g_unreach[slot].host), "%s", h); }
  g_unreach[slot].t = t;
  mutex_unlock(&g_unreach_mx);
  engine_printf("{\"type\":\"unreachable\",\"host\":\"%s\",\"stage\":\"%s\",\"ips\":%d}\n",
                h, di && di->resolved > 0 ? "connect" : "dns", di ? di->tried : 0);
}

/* The filter can answer *instead* of the server: an injected block page, a
 * forged handshake, or a plaintext redirect. So bytes arriving is not proof
 * that an attempt worked — when we sent a ClientHello the reply has to be a
 * real TLS handshake record, and a ServerHello if it is a handshake at all.
 * Without this check a block page counts as success and gets cached. */
static int tls_reply_ok(const uint8_t *b, int n) {
  if (n < 3) return 0;
  /* Only a handshake counts. An alert (0x15) is the server saying the
   * handshake failed — which is exactly what a technique that corrupts the
   * request produces, so accepting it would cache the corruption and keep
   * using it for that site. */
  if (b[0] != 0x16) return 0;
  if (b[1] != 0x03) return 0;                    /* legacy record version */
  if (n >= 6 && b[5] != 0x02) return 0;          /* a handshake, but not ServerHello */
  return 1;
}

/* One upstream connection of the ladder: the socket, its address family, how
 * much of the client's payload it carries, when that went out, with which
 * technique, as which attempt (0: the ladder's first), and whether it holds
 * room among the re-dialled connections (see room_take). */
typedef struct { sock_t s; int fam; int sent; uint64_t at; int cand; int idx; int room; } leg;

/* Send the first payload using `preset` (or unmodified for ATT_PLAIN).
 * Returns 0; ATT_REFUSED when the connection was reset or closed under us
 * while the payload went out — a filter that resets a handshake after its
 * first piece makes a technique's later writes fail exactly so, and that is
 * the network refusing, not us failing; ATT_LOCAL for any other failure of
 * our own send. */
static int attempt_send(sock_t up, int fam, uint8_t *payload, int pcap, int len,
                        const proto_info *pi, int preset) {
  int rc;
  if (preset >= ATT_RAW_BASE) {
    /* A raw technique: cuts at fixed places, for a payload of any kind. */
    rc = desync_send_first(up, fam, payload, len, pcap, pi, strategy_raw(preset - ATT_RAW_BASE),
                           &g_stats.desync_applied);
  } else if (preset == ATT_PLAIN || pi->kind == PROTO_UNKNOWN) {
    rc = sock_send_all(up, payload, (size_t)len, 0);
  } else {
    const strategy *st = (preset >= 0) ? strategy_preset(preset) : &g_cfg.strat;
    rc = desync_send_first(up, fam, payload, len, pcap, pi, st, &g_stats.desync_applied);
  }
  /* Read straight away: the failing call is the last socket call made. */
  if (rc != 0) return sock_err_peer_gone(sock_errno()) ? ATT_REFUSED : ATT_LOCAL;
  atomic_fetch_add(&g_stats.bytes_up, (uint64_t)len);
  return 0;
}

/* An address in a plain-HTTP reply's text ("http://10.10.34.34/..."): what
 * follows the scheme, as an IPv4 address, or 0. */
static int http_ip_at(const char *p, uint32_t *ip) {
  char host[16]; int k = 0;
  while (k < 15 && (isdigit((unsigned char)p[k]) || p[k] == '.')) { host[k] = p[k]; k++; }
  host[k] = 0;
  if (k < 7 || (p[k] && p[k] != '/' && p[k] != ':' && p[k] != '?' && p[k] != '"' && p[k] != '\'' && p[k] != '\r' && p[k] != ' ')) return 0;
  struct in_addr a;
  if (inet_pton(AF_INET, host, &a) != 1) return 0;
  *ip = ntohl(a.s_addr);
  return 1;
}

/* A plain-HTTP reply that is a filter's, not the site's: a redirect (30x) to
 * a block page, or a refusal (403) that frames one, where the block page is
 * an address the block-page list knows or one no public site has (private,
 * loopback, link-local). Iran's 10.10.34.34 frame, TTNET's 195.175.254.2
 * and many ISPs' warning redirects look like this; taken for the site's
 * answer, the HTTP techniques that get past them were never tried. */
static int http_reply_blocked(const uint8_t *b, int n) {
  if (n < 12 || memcmp(b, "HTTP/1.", 7) != 0) return 0;
  char t[1600];
  int m = n < (int)sizeof t - 1 ? n : (int)sizeof t - 1;
  for (int i = 0; i < m; i++) t[i] = b[i] ? (char)tolower(b[i]) : ' ';
  t[m] = 0;
  int code = atoi(t + 9);
  const char *from = NULL;
  if (code >= 300 && code < 400) {
    from = strstr(t, "\nlocation:");
    if (!from) return 0;
    const char *eol = strchr(from + 1, '\n');
    const char *u = strstr(from, "http://");
    if (!u || (eol && u > eol)) { u = strstr(from, "https://"); if (!u || (eol && u > eol)) return 0; }
    uint32_t ip;
    return http_ip_at(u + (u[4] == 's' ? 8 : 7), &ip) && doh_addr_v4_is_block(ip);
  }
  if (code != 403) return 0;
  for (const char *u = strstr(t, "http://"); u; u = strstr(u + 7, "http://")) {
    uint32_t ip;
    if (http_ip_at(u + 7, &ip) && doh_addr_v4_is_block(ip)) return 1;
  }
  return 0;
}

/* Read the server's first bytes from a socket that has become readable: ATT_OK
 * with them left in `rbuf` and their length in `*rlen`, or ATT_REFUSED —
 * ATT_ALERT when (TLS) what came back was a well-formed alert: a refusal all
 * the same, but one made by something that speaks TLS. judge_http: a plain
 * HTTP reply that is a filter's block page counts as a refusal too (a
 * ladder's; elsewhere it is passed on as it came). */
static int read_reply(sock_t up, const proto_info *pi, uint8_t *rbuf, int rcap, int *rlen, int judge_http) {
  *rlen = 0;
  int n = recv(up, (char *)rbuf, rcap, 0);
  if (n <= 0) return ATT_REFUSED;        /* RST or FIN injected by the filter */

  if (pi->kind == PROTO_TLS) {
    /* Top up to the first six bytes so the record header can be judged. */
    while (n < 6 && n < rcap && sock_wait_readable(up, 400) == 1) {
      int m = recv(up, (char *)rbuf + n, rcap - n, 0);
      if (m <= 0) break;
      n += m;
    }
    if (!tls_reply_ok(rbuf, n))
      return (n >= 7 && rbuf[0] == 0x15 && rbuf[1] == 0x03 && rbuf[3] == 0 && rbuf[4] == 2) ? ATT_ALERT : ATT_REFUSED;
  } else if (judge_http && pi->kind == PROTO_HTTP && n >= 12 && memcmp(rbuf, "HTTP/1.", 7) == 0) {
    int code = http_code(rbuf);
    if ((code >= 300 && code < 400) || code == 403) {
      /* The headers (and a 403's first lines) in full before judging. */
      while (n < rcap && n < 1536 && sock_wait_readable(up, 300) == 1) {
        int m = recv(up, (char *)rbuf + n, rcap - n < 1536 - n ? rcap - n : 1536 - n, 0);
        if (m <= 0) break;
        n += m;
        if (code < 400 && n >= 4) {
          int end = 0;
          for (int i = 3; i < n; i++) if (rbuf[i] == '\n' && rbuf[i - 1] == '\r' && rbuf[i - 2] == '\n' && rbuf[i - 3] == '\r') { end = 1; break; }
          if (end) break;
        }
      }
      if (http_reply_blocked(rbuf, n)) return ATT_REFUSED;
    }
  }
  *rlen = n;
  return ATT_OK;
}

/* ── legs ────────────────────────────────────────────────────────────────
 * Every connection a ladder opens stays open until one of them answers: an
 * attempt that went unanswered may only be slow, and moving on to the next
 * must not throw its answer away. So the ladder listens to all of them at
 * once and uses whichever answers first (the oldest, when several do at
 * once) — and which one that was, set against the untouched request, is what
 * it learns from. */
typedef struct { leg l[LEG_MAX]; int n; int max; /* at most this many open, <= LEG_MAX */ } legset;

static void legs_drop(legset *L, int i) {
  sock_close(L->l[i].s);
  if (L->l[i].room) room_give();
  memmove(&L->l[i], &L->l[i + 1], (size_t)(L->n - i - 1) * sizeof(leg));
  L->n--;
}

/* Take connection i out of the set, still open: the one to relay, no longer
 * one of the ladder's extra connections. */
static leg legs_take(legset *L, int i) {
  leg g = L->l[i];
  if (g.room) { room_give(); g.room = 0; }
  memmove(&L->l[i], &L->l[i + 1], (size_t)(L->n - i - 1) * sizeof(leg));
  L->n--;
  return g;
}

static void legs_close(legset *L) { while (L->n > 0) legs_drop(L, L->n - 1); }

/* Make room for one more connection, before it is dialled, so the set never
 * has more than L->max open even for a moment. With none left, the oldest
 * technique's connection goes: a later one is as likely to be answered, while
 * the untouched request is never let go — it is what tells a slow server from
 * a filter. */
static void legs_make_room(legset *L) {
  while (L->n > 0 && L->n >= L->max) {
    int k = 0;
    while (k < L->n - 1 && L->l[k].cand == ATT_PLAIN) k++;
    legs_drop(L, k);
  }
}

static int sock_peer_local(sock_t s);

/* Did the request reach anyone? The ladder's untouched request (its oldest
 * connection, when it opened with a technique) has been out for seconds by
 * the time this is asked: a server that is only slow acknowledged it long
 * ago, and what is still unacknowledged then was taken on the way, which is
 * how a filter drops a request without a word. 1: taken; 0: it arrived, or
 * the system does not say (sock_unacked). */
static int legs_unheard(const legset *L) {
  if (L->n == 0) return 0;
  int k = 0;
  for (int i = 0; i < L->n; i++) if (L->l[i].cand == ATT_PLAIN) { k = i; break; }
  if (g_cfg.local_unacked && sock_peer_local(L->l[k].s)) return 1;
  return sock_unacked(L->l[k].s) > 0;
}

/* Add the attempt just made. */
static void legs_add(legset *L, leg g) {
  legs_make_room(L);
  L->l[L->n++] = g;
}

/* What a ladder started from, and what it has seen so far. */
typedef struct {
  const char *key;
  const proto_info *pi;
  int tls;
  int learned, inherited;  /* the technique known for the host (-1: none), and whether it is the site's */
  int opened_learned;      /* the ladder opened with that technique */
  int race;                /* the ladder raced the untouched request against a technique */
  int presumed;            /* ... one that opened other sites on this network (net_best), nothing
                            * known for this name: a place to start, not evidence */
  int saw_refusal;         /* some attempt was refused */
  int plain_refused;       /* the untouched request was */
  int plain_alert;         /* ... with a TLS alert */
  int hard_refusals;       /* refusals that were not alerts: resets, closes, anything else */
  int first_failed;        /* the technique it opened with was refused, or (TLS) went unanswered */
  int hurried;             /* ... unanswered for a moment only: a record split of the site's (see handle) */
  int made;                /* attempts that went out */
  int silent;              /* attempts whose wait ran out unanswered */
  int dropped;             /* plain HTTP: the network took the request (legs_unheard) */
  uint64_t t0;             /* when it started: how long a new site took to open (bypass) */
  legset L;
} ladder_st;

static void note_refused(ladder_st *st, const leg *g, int alert) {
  st->saw_refusal = 1;
  if (g->cand == ATT_PLAIN) { st->plain_refused = 1; if (alert) st->plain_alert = 1; }
  if (!alert) st->hard_refusals++;
  if (g->idx == 0 && st->opened_learned) st->first_failed = 1;
}

/* Read whatever is ready on the ladder's connections (ready[] from
 * sock_wait_any): ATT_OK with *win set at the first, oldest, that answered;
 * otherwise each that was refused is noted and closed, and *newest_gone says
 * whether the attempt made last was among them. */
static int read_legs(ladder_st *st, const int *ready, uint8_t *rbuf, int rcap, int *rlen,
                     int *win, int *newest_gone) {
  legset *L = &st->L;
  int n = L->n, newest = n > 0 ? L->l[n - 1].idx : -1, gone[LEG_MAX];
  *newest_gone = 0;
  for (int i = 0; i < n; i++) {
    gone[i] = 0;
    if (!ready[i]) continue;
    /* A name only the LAN knows (a router's page) may well redirect to a
     * private address of its own: never taken for a block page. */
    int r = read_reply(L->l[i].s, st->pi, rbuf, rcap, rlen, st->key && !doh_local_name(st->key) && !ip_literal(st->key));
    if (r == ATT_OK) { *win = i; return ATT_OK; }
    note_refused(st, &L->l[i], r == ATT_ALERT);
    gone[i] = 1;
  }
  for (int i = n - 1; i >= 0; i--) {
    if (!gone[i]) continue;
    if (L->l[i].idx == newest) *newest_gone = 1;
    legs_drop(L, i);
  }
  return ATT_REFUSED;
}

/* Wait up to wait_ms for an answer on any of the ladder's connections.
 * ATT_OK with *win set (its first bytes in rbuf); ATT_REFUSED when the newest
 * — the attempt just made — was refused, and is closed; ATT_SILENT when the
 * time ran out with it still unanswered. An older one refused meanwhile is
 * closed and noted, and the wait goes on. */
static int await_legs(ladder_st *st, int wait_ms, uint8_t *rbuf, int rcap, int *rlen, int *win) {
  legset *L = &st->L;
  uint64_t end = now_ms() + (uint64_t)(wait_ms > 0 ? wait_ms : 0);
  *rlen = 0;
  for (;;) {
    if (L->n == 0) return ATT_REFUSED;
    uint64_t t = now_ms();
    if (t >= end) return ATT_SILENT;
    sock_t s[LEG_MAX]; int ready[LEG_MAX], gone = 0;
    for (int i = 0; i < L->n; i++) s[i] = L->l[i].s;
    int w = sock_wait_any(s, L->n, (int)(end - t), ready);
    if (w < 0) { legs_drop(L, L->n - 1); return ATT_REFUSED; }
    if (w == 0) return ATT_SILENT;           /* blackholed, or merely slow */
    if (read_legs(st, ready, rbuf, rcap, rlen, win, &gone) == ATT_OK) return ATT_OK;
    if (gone) return ATT_REFUSED;
  }
}

/* await_legs until the time `end`, going on past connections refused
 * meanwhile: ATT_OK with *win set, ATT_SILENT when the time ran out with some
 * still open, ATT_REFUSED when every one of them was refused. */
static int await_until(ladder_st *st, uint64_t end, uint8_t *rbuf, int rcap, int *rlen, int *win) {
  for (;;) {
    uint64_t t = now_ms();
    if (t >= end) return ATT_SILENT;
    int r = await_legs(st, (int)(end - t), rbuf, rcap, rlen, win);
    if (r != ATT_REFUSED || st->L.n == 0) return r;
  }
}

/* Room for the next attempt's connection (see EXTRA_LEGS_MAX). While there is
 * none, the ladder's open connections are listened to, a little at a time,
 * so an answer on one of them is not kept waiting. 1 with room taken; 2 when
 * one of them answered meanwhile (*win set, as in await_legs); 0 when there
 * is no longer budget enough for another attempt. */
#define ROOM_POLL_MS 200
static int wait_room(ladder_st *st, uint64_t deadline, uint8_t *rbuf, int rcap, int *rlen, int *win) {
  legset *L = &st->L;
  for (;;) {
    if (room_take()) return 1;
    if (now_ms() + ATT_MIN_LEFT_MS > deadline) return 0;
    if (L->n == 0) { sleep_ms(ROOM_POLL_MS); continue; }
    sock_t s[LEG_MAX]; int ready[LEG_MAX], gone = 0;
    for (int i = 0; i < L->n; i++) s[i] = L->l[i].s;
    int w = sock_wait_any(s, L->n, ROOM_POLL_MS, ready);
    if (w < 0) sleep_ms(ROOM_POLL_MS);
    else if (w > 0 && read_legs(st, ready, rbuf, rcap, rlen, win, &gone) == ATT_OK) return 2;
  }
}

/* The ladder is over with nothing answered, but its connections are still
 * open and one may yet be: a server that is only slow, a path that takes
 * longer than the ladder waited. Go on listening to all of them, and to the
 * client, until one answers (1, *win set), all are gone or the client has
 * left (0), or (2) the oldest should simply be relayed: the client has sent
 * more than can be held meanwhile, or max_ms (RACE_MAX_MS, or RACE_FB_MS)
 * went by. */
static int race_legs(ladder_st *st, sock_t client, uint8_t *rbuf, int rcap, int *rlen, int *win,
                     uint8_t *first, int *flen, uint64_t max_ms) {
  legset *L = &st->L;
  uint64_t end = now_ms() + max_ms;
  *rlen = 0;
  for (;;) {
    if (L->n == 0) return 0;
    uint64_t t = now_ms();
    if (t >= end) return 2;
    sock_t s[LEG_MAX + 1]; int ready[LEG_MAX + 1], gone = 0, n = L->n;
    for (int i = 0; i < n; i++) s[i] = L->l[i].s;
    s[n] = client;
    int w = sock_wait_any(s, n + 1, (int)(end - t), ready);
    if (w < 0) return 2;
    if (w == 0) continue;
    if (read_legs(st, ready, rbuf, rcap, rlen, win, &gone) == ATT_OK) return 1;
    if (ready[n]) {
      if (*flen >= RELAY_BUF) return 2;
      int m = recv(client, (char *)first + *flen, RELAY_BUF - *flen, 0);
      if (m <= 0) return 0;
      *flen += m;
    }
  }
}

/* Connection w (still in the set) answered. What does that teach? Only what
 * the network showed. A technique is learned — for this name and its site —
 * when the untouched request was refused, or (TLS, where only a real
 * handshake counts as an answer) was still unanswered on its own connection
 * while the technique got through on another; or when the ladder opened with
 * a technique learned like that before, and this one replaced it after it
 * failed here. Anything else teaches nothing: the known technique answering
 * at once, or the untouched request answering, however late. */
static int ladder_won(ladder_st *st, const leg *w) {
  atomic_fetch_add(&g_stats.probe_success, 1);
  fambad_clear(st->key, w->fam);
  cool_drop(st->key);   /* it answers: whatever came to nothing before is over */
  if (w->cand == ATT_PLAIN) {
    /* The untouched request got through: whatever technique this ladder had
     * to go on — one that failed first, or one it was checking — is not
     * needed here, and a silent search is over. */
    if (st->learned >= 0) hs_unlearn(st->key, st->inherited);
    if (st->tls || st->dropped) rs_drop(st->key);
    return 0;
  }
  if (w->cand < 0) return 0;
  int plain_open = 0;
  uint64_t plain_at = 0;
  for (int i = 0; i < st->L.n; i++) if (st->L.l[i].cand == ATT_PLAIN) { plain_open = 1; plain_at = st->L.l[i].at; }
  /* Plain HTTP: only when the untouched request never arrived (legs_unheard);
   * unanswered alone, it may be a slow server's. */
  int untouched_blocked = st->plain_refused || (plain_open && (st->tls || st->dropped || legs_unheard(&st->L)));
  /* A ladder that raced a technique only because it opened other sites on
   * this network (net_best) gave the untouched request a moment alone
   * (race_head), not the seconds a fresh ladder gives it, so "still
   * unanswered" proves nothing yet: a server that is slow to answer a
   * handshake would have its name learned as blocked. It is shown blocked
   * when it was refused, when it never arrived (legs_unheard: unacknowledged
   * a while after it went out, which a slow server does not do), or when it
   * went unanswered for as long as a technique is given to answer
   * (VERIFY_DESYNC_MS) while one got through. */
  if (st->presumed)
    untouched_blocked = st->plain_refused ||
      (plain_open && (legs_unheard(&st->L) || age_ms(now_ms(), plain_at) >= VERIFY_DESYNC_MS));
  int replaces = st->opened_learned && st->first_failed && w->idx != 0;
  if (untouched_blocked || replaces) {
    /* The site's record split was only given a moment, and this answered:
     * right for this name, and no word against the split for the others. */
    int own = !untouched_blocked && st->hurried;
    if (own) hs_put_own(st->key, w->cand); else hs_put(st->key, w->cand);
    /* What opens sites on this network (net_best): only from proof, the
     * same proof that is learned from. */
    if (st->tls && !own) {
      mutex_lock(&g_hs_mx);
      net_note(st->key, w->cand);
      mutex_unlock(&g_hs_mx);
    }
    /* News only when it is new, not when a known technique is confirmed. And
     * "silent" when nothing was ever refused: a different kind of filter, and
     * worth telling apart when reading a report. */
    if (w->cand != st->learned) {
      /* "ms": how long the site took to open, from the client's request to
       * the answer, so a report says what the first visit cost (a
       * report from Türk Telekom had only "slower than ByeByeDPI"). */
      char h[256];
      json_host(h, sizeof(h), st->key);
      engine_printf("{\"type\":\"bypass\",\"host\":\"%s\",\"strategy\":\"%s\",\"attempts\":%d,\"family\":\"%s\"%s,\"ms\":%llu}\n",
                    h, strategy_preset(w->cand)->name, st->made, w->fam == AF_INET6 ? "ipv6" : "ipv4",
                    st->saw_refusal ? "" : ",\"note\":\"silent\"", (unsigned long long)age_ms(now_ms(), st->t0));
    } else {
      /* The technique it knew, confirmed (a race against the untouched
       * request, see HS_VERIFY_MS): learned again just now, so the app is
       * told, or the age it keeps would have the next start race it again. */
      char k[256];
      if (hs_keep(st->key, 0, w->cand, 1, k, sizeof(k))) tell_kept(k, w->cand);
    }
    return 1;
  } else if (st->tls || st->dropped) {
    rs_drop(st->key);
  }
  /* The technique it opened with answered first, as known: nothing new, but
   * it is in use, which keeps it from being raced again for a while and
   * keeps the app's copy as fresh (hs_keep, HS_VERIFY_MS). */
  if (st->opened_learned && w->idx == 0 && w->cand == st->learned) {
    char k[256];
    if (hs_keep(st->key, st->inherited, w->cand, 0, k, sizeof(k))) tell_kept(k, w->cand);
  }
  return 0;
}

/* How long a raced untouched request has to itself (see RACE_HEAD_MIN_MS),
 * from how long the first connect took. */
static int race_head_ms(int rtt_ms) {
  int h = 2 * rtt_ms + RACE_HEAD_MIN_MS;
  return h > RACE_HEAD_MAX_MS ? RACE_HEAD_MAX_MS : h;
}

/* The ladder's last word when nothing got through: "blocked" — unless every
 * attempt made failed in our own send, which says nothing about the network,
 * and is reported as that instead. st->made: the attempts that actually went
 * out. Two things the app needs to judge it come with it:
 *   site_ok — another name of the same site answered requests through
 *             Shroudly in the last OK_RECENT_MS: the site itself is not
 *             blocked, this one name does not answer this client;
 *   alert   — the untouched request was answered with a TLS alert and nothing
 *             was ever reset or closed: the server turned the handshake down
 *             itself (a client it does not accept, a name it does not serve). */
static void report_gave_up(const ladder_st *st, int local_fails, int fam) {
  if (st->made > 0 && local_fails == st->made) { report("send_failed", st->key, "", st->made, fam, NULL); return; }
  fambad_put(st->key, fam);
  char h[256];
  json_host(h, sizeof(h), st->key);
  int alert = st->plain_alert && st->hard_refusals == 0;
  engine_printf("{\"type\":\"blocked\",\"host\":\"%s\",\"strategy\":\"\",\"attempts\":%d,\"family\":\"%s\"%s%s%s}\n",
                h, st->made, fam == AF_INET6 ? "ipv6" : "ipv4",
                st->saw_refusal ? "" : ",\"note\":\"silent\"",
                ok_recent(st->key) ? ",\"site_ok\":true" : "",
                alert ? ",\"alert\":true" : "");
}

/* ── UDP ASSOCIATE (RFC 1928 section 7) ──────────────────────────────────
 * Games, voice calls and an app's own DNS go over UDP, which a CONNECT can
 * not carry: on Android every packet of the phone reaches us through a
 * tun2socks, and its UDP arrives here as associations. Each one is a plain
 * relay, no desync — a datagram has no handshake to hide and nothing to
 * replay — run on the connection's own thread like a CONNECT:
 *
 *   - the client's TCP control connection asks for it and gets a relay port,
 *     a UDP socket on 127.0.0.1 of its own, on an ephemeral port the system
 *     picks; the association lives exactly as long as that connection, or
 *     until UDP_IDLE_MS pass with no datagram either way, and everything it
 *     holds is closed with it;
 *   - only a loopback client may ask, and the association belongs to one
 *     client endpoint, address and port: the one the request names (when it
 *     gives a port, and as address 0.0.0.0 or the control connection's own),
 *     else the one the first well-formed datagram comes from. It is fixed
 *     from then on; a datagram from any other port is dropped, so another
 *     program on this machine can neither send through the association nor
 *     take its replies. A fragment (FRAG != 0) or a malformed header is
 *     dropped too. hev-socks5-tunnel (the Android app's tun2socks) asks with
 *     0.0.0.0:0, so there it is always the first well-formed datagram that
 *     pins it. That leaves a window, from our reply to the client's first
 *     datagram, in which another local program that found the new relay
 *     port could send first and take the association; the port is
 *     ephemeral, on loopback, and only told to the client that asked, and
 *     with --auth-file only a client that gave the password can create an
 *     association at all. That residual race is accepted;
 *   - each datagram goes out, without its header, from an outbound socket of
 *     the association's own (one per address family, opened when first
 *     needed) to the address or name in its header — a name through our own
 *     resolver, as CONNECT does. Never to a loopback or unspecified address:
 *     nothing a tunnelled app sends needs one, and it would let one relay
 *     feed another, or itself. Nor to a --fake-net address: dropped;
 *   - plain DNS (a query to port 53) goes to our encrypted-DNS forwarder
 *     instead, when the engine has one (--doh with --doh-port), so an app
 *     with a resolver of its own still gets answers nobody on the path can
 *     read or forge. Only a well-formed standard query (QR clear, opcode 0,
 *     one question), and not one for a resolver at a private or link-local
 *     address nor about a name only the LAN knows (doh_local_name): those go
 *     where they were sent, as does anything else on port 53. Each one
 *     carries an id of its own to the forwarder; the answer gets the app's
 *     id back and is headed with the address the app asked, as if that one
 *     had answered. One not answered within UDP_DNS_PLAIN_MS is also sent
 *     where it was headed, in plaintext, as before there was a forwarder,
 *     and that answer is relayed like any datagram; so is one the forwarder
 *     says it has no route for (doh_reply_noroute), at once. An answer
 *     longer than 512 bytes to a query without EDNS comes back as the
 *     question with TC set, so the app asks again over TCP;
 *   - whatever comes back to an outbound socket goes to the client, headed
 *     with where it came from: nothing is sent anywhere that did not send
 *     first, so the relay cannot be used to amplify.
 * At most UDP_ASSOC_MAX associations at once; one more is refused, and the
 * log is told (at most once a minute, "udp_full"). The tun2socks opens one
 * per flow, every QUIC connection and every app's own DNS socket a flow of
 * its own, and each one lives on for UDP_IDLE_MS: 256 was reached on a busy
 * phone, and then a game, a call or a page's QUIC got no answer at all. An
 * association that only ever carried DNS (port 53) ends after
 * UDP_DNS_IDLE_MS instead: an app's lookup is answered within a second, and
 * its next one opens another. One that nothing ever came back to ends after
 * UDP_NEW_IDLE_MS, as at a home router: no far side knows its port, and an
 * app trying QUIC on a network that lets none through opens one after
 * another (an iPhone holds 160 connections in all, TunnelConfig.swift). Once
 * answered, a game may load in silence for two minutes and keep its port. */
#ifndef UDP_ASSOC_MAX           /* a build may set a lower one, as for MAX_CONNS */
#if UINTPTR_MAX > 0xffffffffu
#define UDP_ASSOC_MAX    1024
#else
#define UDP_ASSOC_MAX    256    /* a 32-bit process: a thread and a buffer each */
#endif
#endif
#define UDP_IDLE_MS      120000
#define UDP_DNS_IDLE_MS  15000
#define UDP_NEW_IDLE_MS  30000   /* nothing has come back yet */
#define UDP_MAX_PAYLOAD  65507   /* the most an IPv4 datagram can carry */
#define UDP_DRAIN        64      /* datagrams read from one socket per wake-up */
#define UDP_SOCK_BUF     (256 * 1024)
#define UDP_NAME_OK_MS   30000   /* how long a name's address is reused */
#define UDP_NAME_BAD_MS  5000    /* and how long a name that did not resolve is not asked again */
#define UDP_DNS_SLOTS    32      /* DNS queries waiting for the forwarder, per association */
#define UDP_DNS_WAIT_MS  10000   /* and how long one waits before its slot is let go */
#define UDP_DNS_PLAIN_MS 2500    /* unanswered by then: also sent where the app sent it */
#define UDP_DNS_Q_MAX    1232    /* the longest query redirected (a common EDNS size) */

static _Atomic int g_udp_assocs = 0;
static _Atomic uint64_t g_udp_full_told = 0;   /* when the log was last told it was full */

static void sa_set_port(struct sockaddr_storage *ss, uint16_t port) {
  if (ss->ss_family == AF_INET) ((struct sockaddr_in *)ss)->sin_port = htons(port);
  else if (ss->ss_family == AF_INET6) ((struct sockaddr_in6 *)ss)->sin6_port = htons(port);
}
static uint16_t sa_port(const struct sockaddr_storage *ss) {
  if (ss->ss_family == AF_INET) return ntohs(((const struct sockaddr_in *)ss)->sin_port);
  return ss->ss_family == AF_INET6 ? ntohs(((const struct sockaddr_in6 *)ss)->sin6_port) : 0;
}

static int is_loopback4(const struct sockaddr_storage *ss) {
  return ss->ss_family == AF_INET &&
         (ntohl(((const struct sockaddr_in *)ss)->sin_addr.s_addr) >> 24) == 127;
}

/* An IPv4 address (host order) a datagram must not go to: 0.0.0.0/8 and
 * loopback. */
static int udp_v4_forbidden(uint32_t a) {
  return (a >> 24) == 0 || (a >> 24) == 127;
}

/* A destination the relay refuses: loopback or unspecified, in either family,
 * IPv4-mapped IPv6 included, and anything that is neither family. */
static int udp_dst_forbidden(const struct sockaddr_storage *ss) {
  if (ss->ss_family == AF_INET)
    return udp_v4_forbidden(ntohl(((const struct sockaddr_in *)ss)->sin_addr.s_addr));
  if (ss->ss_family != AF_INET6) return 1;
  const uint8_t *a = (const uint8_t *)&((const struct sockaddr_in6 *)ss)->sin6_addr;
  static const uint8_t zero[16] = { 0 };
  if (memcmp(a, zero, 15) == 0 && (a[15] == 0 || a[15] == 1)) return 1;   /* ::, ::1 */
  if (memcmp(a, zero, 10) == 0 && a[10] == 0xff && a[11] == 0xff)           /* ::ffff:a.b.c.d */
    return udp_v4_forbidden(((uint32_t)a[12] << 24) | ((uint32_t)a[13] << 16) |
                            ((uint32_t)a[14] << 8) | a[15]);
  return 0;
}

/* A non-blocking UDP socket of family fam, with room for a burst. */
static sock_t udp_socket(int fam) {
  sock_t s = socket(fam, SOCK_DGRAM, IPPROTO_UDP);
  if (s == SOCK_INVALID) return SOCK_INVALID;
  int v = UDP_SOCK_BUF;
  /* Besides the room: macOS will not send a datagram larger than the send
   * buffer, 9216 bytes by default. */
  setsockopt(s, SOL_SOCKET, SO_SNDBUF, (const char *)&v, sizeof(v));
  setsockopt(s, SOL_SOCKET, SO_RCVBUF, (const char *)&v, sizeof(v));
  if (fam == AF_INET6) {
    int one = 1;
    setsockopt(s, IPPROTO_IPV6, IPV6_V6ONLY, (const char *)&one, sizeof(one));
  }
  if (sock_set_nonblock(s, 1) != 0) { sock_close(s); return SOCK_INVALID; }
  return s;
}

/* A name's address for a datagram, the preferred family first: our own
 * resolver when the engine uses it (as a CONNECT would), else the system's.
 * 0 on success. */
static int udp_resolve(const char *host, uint16_t port, struct sockaddr_storage *out, socklen_t *ol) {
  int pref6 = g_cfg.prefer_ipv6 && !g_cfg.ipv4_only;
  if (g_cfg.use_doh) {
    if (doh_resolve(host, port, pref6, out, ol) == 0) return 0;
    return g_cfg.ipv4_only ? -1 : doh_resolve(host, port, !pref6, out, ol);
  }
  struct addrinfo hints, *res = NULL;
  memset(&hints, 0, sizeof(hints));
  hints.ai_family = g_cfg.ipv4_only ? AF_INET : AF_UNSPEC; hints.ai_socktype = SOCK_DGRAM;
  hints.ai_flags = AI_ADDRCONFIG;
  char ps[8]; snprintf(ps, sizeof(ps), "%u", port);
  if (getaddrinfo(host, ps, &hints, &res) != 0 || !res) { if (res) freeaddrinfo(res); return -1; }
  const struct addrinfo *pick = NULL;
  for (const struct addrinfo *p = res; p; p = p->ai_next) {
    if ((p->ai_family != AF_INET && p->ai_family != AF_INET6) ||
        (size_t)p->ai_addrlen > sizeof(struct sockaddr_storage)) continue;
    if (!pick) pick = p;
    if ((p->ai_family == AF_INET6) == !!pref6) { pick = p; break; }
  }
  if (pick) {
    memset(out, 0, sizeof(*out));
    memcpy(out, pick->ai_addr, pick->ai_addrlen);
    *ol = (socklen_t)pick->ai_addrlen;
  }
  freeaddrinfo(res);
  return pick ? 0 : -1;
}

/* SOCKS5 reply carrying an IPv4 BND.ADDR / BND.PORT (network order). */
static int socks5_reply_bnd(sock_t c, uint8_t rep, uint32_t addr_n, uint16_t port_n) {
  uint8_t r[10] = { 0x05, rep, 0, 0x01 };
  memcpy(r + 4, &addr_n, 4);
  memcpy(r + 8, &port_n, 2);
  return sock_send_all(c, r, 10, 0);
}

/* A DNS query sent on to the forwarder. It carries an id of its own there,
 * unique among the queries waiting, so two apps (or one app's two resolvers)
 * that picked the same id cannot get each other's answers; the app's id and
 * the header it gave (where it sent the query) head the answer on the way
 * back. The query itself is kept for the plaintext fallback. */
typedef struct {
  uint16_t fid;                          /* the id it carries to the forwarder */
  uint16_t aid;                          /* the app's own id */
  uint16_t hl;                           /* header length */
  uint16_t ql;                           /* query length */
  uint16_t qend;                         /* where its question ends */
  uint8_t  edns;                         /* it has an OPT record: answers over 512 bytes are fine */
  uint8_t  plain;                        /* also sent where it was headed */
  uint8_t  used;
  uint64_t t;
  uint8_t  hdr[SUDP_HDR_MAX];
  uint8_t  q[UDP_DNS_Q_MAX];             /* as the app sent it, its own id included */
} udp_dns_q;

#define UDP_FLOWS 8

/* The association's state: its sockets, the client's endpoint, and the last
 * name it sent to. Lives on the connection thread's stack; buf on the heap. */
typedef struct {
  sock_t relay, out4, out6;
  sock_t dns;                            /* to the encrypted-DNS forwarder, once used */
  struct sockaddr_in self;               /* the relay port's own address */
  struct sockaddr_storage peer;          /* the control connection's client */
  struct sockaddr_in client;             /* the one endpoint datagrams are taken from */
  int have_client;                       /* client is set, for good */
  struct { char host[256]; struct sockaddr_storage sa; socklen_t sl; int ok; uint64_t t; } name;
  udp_dns_q *dq;                         /* UDP_DNS_SLOTS of them, once used */
  uint32_t idseq;                        /* where the next forwarder id comes from */
  uint8_t *buf;
  uint64_t last;                         /* last datagram either way */
  int other;                             /* a datagram went to a port other than 53 */
  int answered;                          /* one came back from the far side */
  /* Where its datagrams went (not DNS), for the Connections list: the name
   * or address, the address replies come from, its row (conns). */
  struct { char host[256]; uint16_t port; struct sockaddr_storage sa; int slot;
           uint64_t t0; unsigned sent; int back, told; } flow[UDP_FLOWS];   /* for udp_mute */
  int nflow;
  /* Port 443 with QUIC turned off: 0 nothing sent there yet, 1 QUIC (its
   * Initial refused, the rest dropped), 2 not QUIC (a call's or a game's
   * own datagrams on 443: sent like any other). */
  int quic443;
  /* A program the user sends through Tor (appof.h), which carries no
   * datagrams: its QUIC is refused, so that it uses TCP; a call's or a
   * game's go as ever. As of which change of the list that was looked at. */
  app_flow from;
  int app_tor, quic_seen;
  unsigned app_gen;
  /* Through the user's own server (udp_up_ready): the association's control
   * connection there, a socket connected to the relay it named, and when
   * one was last asked for (0: never). */
  sock_t up_ctl, up_udp;
  uint64_t up_t;
  /* Advanced mode's UDP gate: through the user's own server or dropped. */
  int gate;
  /* A call's or a game's first question (udp_ask): when it was last asked
   * anew, which way (0: as it is), the ways tried (bits), and whom the decoys
   * went to already. */
  uint64_t ask_t;
  int ask_way, ask_done, ask_n;
  uint32_t ask_to[UDP_FLOWS];
} udp_assoc;

/* Private and link-local ranges (a LAN's own resolver lives there): IPv4
 * 10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10; IPv6 fc00::/7,
 * fe80::/10, and the IPv4 ones mapped. */
static int udp_v4_private(uint32_t a) {
  return (a >> 24) == 10 || (a >> 20) == 0xac1 || (a >> 16) == 0xc0a8 ||
         (a >> 16) == 0xa9fe || (a >> 22) == (0x64400000u >> 22);
}
static int udp_dst_private(const struct sockaddr_storage *ss) {
  if (ss->ss_family == AF_INET)
    return udp_v4_private(ntohl(((const struct sockaddr_in *)ss)->sin_addr.s_addr));
  if (ss->ss_family != AF_INET6) return 0;
  const uint8_t *a = (const uint8_t *)&((const struct sockaddr_in6 *)ss)->sin6_addr;
  static const uint8_t mapped[12] = { 0,0,0,0, 0,0,0,0, 0,0,0xff,0xff };
  if (memcmp(a, mapped, 12) == 0)
    return udp_v4_private(((uint32_t)a[12] << 24) | ((uint32_t)a[13] << 16) |
                          ((uint32_t)a[14] << 8) | a[15]);
  return (a[0] & 0xfe) == 0xfc || (a[0] == 0xfe && (a[1] & 0xc0) == 0x80);
}

/* An address on the internet, the only kind connected to for someone else
 * (t_public): none of the above, no multicast or reserved one (224/3), no
 * range kept for protocols and tests (192.0.0/24, 198.18/15); and not one of
 * those inside an IPv6 address that leads to it (mapped, NAT64, 6to4). The
 * same list as electron/upnp.js, privateAddress(). */
static int v4_public(uint32_t a) {
  return !udp_v4_forbidden(a) && !udp_v4_private(a) && (a >> 29) != 7 &&
         (a >> 8) != 0xc00000 && (a >> 17) != (0xc6120000u >> 17);
}
static int dst_public(const struct sockaddr_storage *ss) {
  if (ss->ss_family == AF_INET)
    return v4_public(ntohl(((const struct sockaddr_in *)ss)->sin_addr.s_addr));
  if (udp_dst_forbidden(ss) || udp_dst_private(ss)) return 0;
  const uint8_t *a = (const uint8_t *)&((const struct sockaddr_in6 *)ss)->sin6_addr;
  static const uint8_t zero[12] = { 0 }, mapped[12] = { 0,0,0,0, 0,0,0,0, 0,0,0xff,0xff };
  static const uint8_t nat64[12] = { 0,0x64,0xff,0x9b, 0,0,0,0, 0,0,0,0 };
  if (a[0] == 0xff || memcmp(a, zero, 12) == 0) return 0;         /* multicast; ::a.b.c.d, used by nobody */
  if (memcmp(a, mapped, 12) == 0 || memcmp(a, nat64, 12) == 0)
    return v4_public(((uint32_t)a[12] << 24) | ((uint32_t)a[13] << 16) | ((uint32_t)a[14] << 8) | a[15]);
  if (memcmp(a, nat64, 4) == 0) return 0;                          /* 64:ff9b:1::/48, a network's own NAT64 */
  if (a[0] == 0x20 && a[1] == 0x02)                                /* 2002:a.b.c.d:: */
    return v4_public(((uint32_t)a[2] << 24) | ((uint32_t)a[3] << 16) | ((uint32_t)a[4] << 8) | a[5]);
  return 1;
}

/* Is q (n bytes) a well-formed standard query: QR clear, opcode 0 (QUERY),
 * exactly one question, and every record after it whole? Then 0, with the
 * question's name (dotted; "" for the root) in name, where the question ends
 * in *qend, and whether an OPT record (EDNS) is among the additional ones in
 * *edns. -1 for anything else. A name in the question is plain labels; a
 * label holding a NUL or a dot is refused, as it would read as another name. */
static int dns_query_parse(const uint8_t *q, size_t n, char *name, size_t cap,
                           size_t *qend, int *edns) {
  if (n < 12 + 5 || cap < 256) return -1;
  if ((q[2] & 0x80) || ((q[2] >> 3) & 0x0f) != 0) return -1;
  if (q[4] != 0 || q[5] != 1) return -1;
  unsigned an = (unsigned)((q[6] << 8) | q[7]), ns = (unsigned)((q[8] << 8) | q[9]),
           ar = (unsigned)((q[10] << 8) | q[11]);
  size_t p = 12, k = 0;
  for (;;) {
    if (p >= n) return -1;
    uint8_t l = q[p++];
    if (l == 0) break;
    if (l > 63 || p + l > n || k + l + 1 > 254) return -1;
    if (k) name[k++] = '.';
    for (uint8_t i = 0; i < l; i++) {
      uint8_t c = q[p + i];
      if (c == 0 || c == '.') return -1;
      name[k++] = (char)c;
    }
    p += l;
  }
  name[k] = 0;
  if (p + 4 > n) return -1;
  p += 4;
  *qend = p;
  *edns = 0;
  for (unsigned r = 0; r < an + ns + ar; r++) {
    /* The owner name: labels, ended by a zero or by a pointer. */
    for (;;) {
      if (p >= n) return -1;
      uint8_t l = q[p];
      if ((l & 0xc0) == 0xc0) { if (p + 2 > n) return -1; p += 2; break; }
      if (l & 0xc0) return -1;
      p += 1 + (size_t)l;
      if (l == 0) break;
    }
    if (p + 10 > n) return -1;
    uint16_t type = (uint16_t)((q[p] << 8) | q[p + 1]);
    size_t rdlen = (size_t)((q[p + 8] << 8) | q[p + 9]);
    p += 10;
    if (p + rdlen > n) return -1;
    p += rdlen;
    if (r >= an + ns && type == 41) *edns = 1;
  }
  return 0;
}

/* A datagram from the client, without its header, to where the header says:
 * a name through our resolver (the last one is remembered), never into this
 * machine nor to a stand-in address. 0 when it went. */
/* An address as text (no port); 0 when it cannot be written. */
static int sa_text(const struct sockaddr_storage *sa, char *out, size_t n) {
  const void *a = sa->ss_family == AF_INET6 ? (const void *)&((const struct sockaddr_in6 *)sa)->sin6_addr
                                            : (const void *)&((const struct sockaddr_in *)sa)->sin_addr;
  return inet_ntop(sa->ss_family, a, out, (socklen_t)n) != NULL;
}

/* The same address and port. */
static int sa_same(const struct sockaddr_storage *a, const struct sockaddr_storage *b) {
  if (a->ss_family != b->ss_family) return 0;
  if (a->ss_family == AF_INET) {
    const struct sockaddr_in *x = (const struct sockaddr_in *)a, *y = (const struct sockaddr_in *)b;
    return x->sin_port == y->sin_port && x->sin_addr.s_addr == y->sin_addr.s_addr;
  }
  const struct sockaddr_in6 *x = (const struct sockaddr_in6 *)a, *y = (const struct sockaddr_in6 *)b;
  return x->sin6_port == y->sin6_port && memcmp(&x->sin6_addr, &y->sin6_addr, sizeof(x->sin6_addr)) == 0;
}

/* A game or a call whose server never answers says nothing itself: it stays on
 * its loading screen, and the log had not one line about it (a December 2026
 * report: nothing told whether Roblox's game server had been reached). So once
 * UDP_MUTE_SENT datagrams went to one destination over UDP_MUTE_MS and none
 * came back, that is said ("udp_mute"): once per destination in ten minutes,
 * and UDP_MUTE_BURST a minute in all (peer-to-peer programs try dead addresses
 * all day). Not for the local network, where many a datagram wants no answer. */
#define UDP_MUTE_MS     5000
#define UDP_MUTE_SENT   5
#define UDP_MUTE_AGAIN  600     /* seconds */
#define UDP_MUTE_BURST  10
static _Atomic uint64_t g_udp_mute_seen[64];   /* a destination's hash, and when (s) */
static _Atomic uint64_t g_udp_mute_min;        /* the minute, and how many in it */

static void udp_flow_new(udp_assoc *u, int k) {
  u->flow[k].t0 = now_ms();
  u->flow[k].sent = 1;
  u->flow[k].back = u->flow[k].told = 0;
}

static void udp_mute_look(udp_assoc *u) {
  uint64_t t = now_ms();
  for (int i = 0; i < u->nflow; i++) {
    if (u->flow[i].back || u->flow[i].told || u->flow[i].sent < UDP_MUTE_SENT || age_ms(t, u->flow[i].t0) < UDP_MUTE_MS) continue;
    u->flow[i].told = 1;
    int server = u->flow[i].sa.ss_family == 0;   /* through the user's own (udp_flow_up) */
    if (!server && udp_dst_private(&u->flow[i].sa)) continue;
    uint32_t h = 2166136261u;
    for (const char *p = u->flow[i].host; *p; p++) h = (h ^ (uint8_t)*p) * 16777619u;
    h = ((h ^ u->flow[i].port) * 16777619u) | 1u;
    uint64_t s = t / 1000, was = atomic_load(&g_udp_mute_seen[h % 64]);
    if ((uint32_t)(was >> 32) == h && s - (uint32_t)was < UDP_MUTE_AGAIN) continue;
    uint64_t m = atomic_load(&g_udp_mute_min);
    if ((m >> 8) != s / 60) m = (s / 60) << 8;
    if ((m & 0xff) >= UDP_MUTE_BURST) continue;
    /* Two of its flows (a game asks again from a new port) can look at once. */
    if (!atomic_compare_exchange_strong(&g_udp_mute_seen[h % 64], &was, ((uint64_t)h << 32) | (uint32_t)s)) continue;
    atomic_store(&g_udp_mute_min, m + 1);
    char name[256];
    json_host(name, sizeof(name), u->flow[i].host);
    engine_printf("{\"type\":\"udp_mute\",\"host\":\"%s\",\"port\":%u,\"sent\":%u,\"secs\":%u,\"server\":%d}\n",
                  name, (unsigned)u->flow[i].port, u->flow[i].sent, (unsigned)(age_ms(t, u->flow[i].t0) / 1000), server);
  }
}

/* A datagram out to d (at `to`): counted under its name or address in the
 * Connections list, a row per destination while the association lives. */
static void udp_flow_out(udp_assoc *u, const sudp_dst *d, const struct sockaddr_storage *to, size_t plen) {
  char host[256];
  if (d->atyp == 3) snprintf(host, sizeof(host), "%s", d->host);
  else if (!sa_text(to, host, sizeof(host))) return;
  for (int i = 0; i < u->nflow; i++) {
    if (u->flow[i].port == d->port && strcmp(u->flow[i].host, host) == 0) { u->flow[i].sent++; conns_bytes(u->flow[i].slot, plen, 0); return; }
  }
  if (u->nflow >= UDP_FLOWS) return;
  int slot = conns_begin(host);
  if (slot < 0) return;
  conns_route(slot, CONN_UDP);
  conns_bytes(slot, plen, 0);
  int k = u->nflow++;
  snprintf(u->flow[k].host, sizeof(u->flow[k].host), "%s", host);
  u->flow[k].port = d->port;
  u->flow[k].sa = *to;
  u->flow[k].slot = slot;
  udp_flow_new(u, k);
}

/* A datagram back from `from`: counted under the destination it answers. */
static void udp_flow_back(udp_assoc *u, const struct sockaddr_storage *from, size_t n) {
  for (int i = 0; i < u->nflow; i++) {
    if (sa_same(&u->flow[i].sa, from)) { u->flow[i].back = 1; conns_bytes(u->flow[i].slot, 0, n); return; }
  }
}

/* ── a call's or a game's first question ────────────────────────────────
 * Before a call or a game speaks to its server it asks a small question that
 * looks the same everywhere (a STUN binding request; Discord's own "what is
 * my address"), and a filter knows it by that look: it drops the question,
 * and everything after it from that port. The app only waits (forty seconds,
 * by STUN's own timing), and Advanced mode, which hides these behind decoys,
 * needs rights a phone does not give.
 *
 * What it takes needs no rights: a filter judges a port by its first
 * datagrams. So a question asked again with nothing back yet, not even from
 * another server, goes out from a new port, a few empty datagrams first, with
 * few hops to live: they pass the filter and die on the way. They must not
 * arrive: Roblox's servers give a port no answer any more once a single
 * datagram from it made no sense (measured, December 2026; Google's and
 * Cloudflare's do not mind). So the next try has fewer hops still, for a
 * server that near.
 *
 * A line that answers never sees any of it: its first question is answered
 * before the app asks again. On a slow one the answer to the first is lost
 * with its port, and the second's comes: nobody knew that port yet. What got
 * an answer is what this network's next questions start with. */
#define UDP_ASK_MS      400   /* STUN asks again after 500 ms at the soonest (RFC 5389) */
#define UDP_ASK_DECOYS  6
#define UDP_ASK_LEN     64
enum { UDP_ASK_PLAIN = 0, UDP_ASK_FAR = 1, UDP_ASK_NEAR = 2, UDP_ASK_WAYS = 3 };   /* g_udp_ask, above */
static const int UDP_ASK_HOPS[UDP_ASK_WAYS] = { 0, 8, 4 };

static void udp_ask_decoys(sock_t s, const struct sockaddr_storage *to, socklen_t tl, int hops) {
  static const char empty[UDP_ASK_LEN];
  int six = to->ss_family == AF_INET6;
  int lvl = six ? IPPROTO_IPV6 : IPPROTO_IP, opt = six ? IPV6_UNICAST_HOPS : IP_TTL;
  int own = 0;
  socklen_t ol = sizeof(own);
  if (getsockopt(s, lvl, opt, (char *)&own, &ol) != 0 ||
      setsockopt(s, lvl, opt, (const char *)&hops, sizeof(hops)) != 0) return;   /* none that would arrive */
  for (int i = 0; i < UDP_ASK_DECOYS; i++) (void)!sendto(s, empty, UDP_ASK_LEN, 0, (const struct sockaddr *)to, tl);
  setsockopt(s, lvl, opt, (const char *)&own, sizeof(own));
}

/* A question about to go out of *os to `to`: what has to go before it. */
static void udp_ask(udp_assoc *u, sock_t *os, const struct sockaddr_storage *to, socklen_t tl) {
  static const int order[UDP_ASK_WAYS] = { UDP_ASK_FAR, UDP_ASK_NEAR, UDP_ASK_PLAIN };
  if (u->answered) return;
  uint64_t t = now_ms();
  if (!u->ask_t) {
    u->ask_t = t;
    u->ask_way = atomic_load(&g_udp_ask);
    u->ask_done = 1 << u->ask_way;
  } else if (age_ms(t, u->ask_t) >= UDP_ASK_MS) {
    int way = -1;
    for (int i = 0; i < UDP_ASK_WAYS && way < 0; i++) if (!(u->ask_done & (1 << order[i]))) way = order[i];
    sock_t s = way < 0 ? SOCK_INVALID : udp_socket(to->ss_family);
    if (s != SOCK_INVALID) {
      sock_close(*os);
      *os = s;
      u->ask_t = t; u->ask_way = way; u->ask_done |= 1 << way; u->ask_n = 0;
    }
  }
  if (u->ask_way == UDP_ASK_PLAIN) return;
  /* Each destination once a port: an app asks several servers. */
  uint32_t h = 2166136261u;
  const uint8_t *p = to->ss_family == AF_INET6 ? (const uint8_t *)&((const struct sockaddr_in6 *)to)->sin6_addr
                                               : (const uint8_t *)&((const struct sockaddr_in *)to)->sin_addr;
  for (int i = 0; i < (to->ss_family == AF_INET6 ? 16 : 4); i++) h = (h ^ p[i]) * 16777619u;
  h = (h ^ sa_port(to)) * 16777619u;
  for (int i = 0; i < u->ask_n; i++) if (u->ask_to[i] == h) return;
  if (u->ask_n >= UDP_FLOWS) return;
  u->ask_to[u->ask_n++] = h;
  udp_ask_decoys(*os, to, tl, UDP_ASK_HOPS[u->ask_way]);
}

/* The association's first answer. */
static void udp_ask_answered(const udp_assoc *u, const struct sockaddr_storage *from) {
  if (!u->ask_t || atomic_exchange(&g_udp_ask, u->ask_way) == u->ask_way || u->ask_way == UDP_ASK_PLAIN) return;
  char host[256];
  if (!sa_text(from, host, sizeof(host))) return;
  engine_printf("{\"type\":\"udp_ask\",\"host\":\"%s\",\"port\":%u,\"way\":%d}\n", host, (unsigned)sa_port(from), u->ask_way);
}

static int udp_send_out(udp_assoc *u, const sudp_dst *d, const uint8_t *payload, size_t plen) {
  struct sockaddr_storage to; socklen_t tl;
  if (sudp_dst_addr(d, &to, &tl) != 0) {
    uint64_t t = now_ms();
    if (!(u->name.host[0] && strcmp(u->name.host, d->host) == 0 &&
          age_ms(t, u->name.t) < (u->name.ok ? UDP_NAME_OK_MS : UDP_NAME_BAD_MS))) {
      snprintf(u->name.host, sizeof(u->name.host), "%s", d->host);
      u->name.ok = udp_resolve(d->host, d->port, &u->name.sa, &u->name.sl) == 0;
      u->name.t = now_ms();
    }
    if (!u->name.ok) return -1;
    to = u->name.sa; tl = u->name.sl;
    sa_set_port(&to, d->port);
  }
  /* Not into this machine: not into the relay port itself, nor into
   * another association's. */
  if (udp_dst_forbidden(&to) || sa_in_fake_net(&to)) return -1;
  sock_t *os = to.ss_family == AF_INET6 ? &u->out6 : &u->out4;
  if (*os == SOCK_INVALID) *os = udp_socket(to.ss_family);
  if (*os == SOCK_INVALID) return -1;
  if (udp_is_discord_voice(payload, (int)plen) && !udp_dst_private(&to)) udp_ask(u, os, &to, tl);
  /* A datagram the network cannot take now is dropped, as UDP would. */
  if (sendto(*os, (const char *)payload, (int)plen, 0, (struct sockaddr *)&to, tl) < 0) return -1;
  u->last = now_ms();
  atomic_fetch_add(&g_stats.bytes_up, (uint64_t)plen);
  if (d->port != 53) udp_flow_out(u, d, &to, plen);
  return 0;
}

/* The next id towards the forwarder: not one a waiting query has. Only the
 * forwarder (on loopback, the socket is connected to it) can answer, so the
 * ids need to be distinct more than unguessable. */
static uint16_t udp_dns_fid(udp_assoc *u) {
  for (;;) {
    uint32_t x = u->idseq;
    x ^= x << 13; x ^= x >> 17; x ^= x << 5;
    u->idseq = x ? x : 0x9e3779b9u;
    uint16_t id = (uint16_t)(x ^ (x >> 16));
    int taken = 0;
    for (int i = 0; i < UDP_DNS_SLOTS && !taken; i++) taken = u->dq[i].used && u->dq[i].fid == id;
    if (!taken) return id;
  }
}

/* A query about a name only the LAN knows, to a resolver on the LAN. */
static int udp_dns_lan_only(const sudp_dst *d, const uint8_t *q, size_t ql) {
  struct sockaddr_storage to; socklen_t tl;
  if (sudp_dst_addr(d, &to, &tl) != 0 || !udp_dst_private(&to)) return 0;
  char name[256]; size_t qend; int edns;
  if (dns_query_parse(q, ql, name, sizeof(name), &qend, &edns) != 0) return 0;
  return doh_local_name(name);
}

/* Plain DNS from the client, sent to the forwarder instead of where it was
 * headed. 1 when it went (it is done with), 0 when it should go out as any
 * other datagram: the engine has no forwarder, the datagram is not a
 * well-formed standard query, it is for a resolver on the LAN or about a name
 * only the LAN knows, it is too long to keep, or every slot is waiting on a
 * query that has not been answered at all yet. */
static int udp_dns_redirect(udp_assoc *u, const sudp_dst *d, const uint8_t *hdr,
                            const uint8_t *q, size_t ql) {
  if (!g_cfg.use_doh || ql > UDP_DNS_Q_MAX) return 0;
  struct sockaddr_in fwd;
  if (doh_local_addr(&fwd) != 0) return 0;
  char name[256]; size_t qend; int edns;
  if (dns_query_parse(q, ql, name, sizeof(name), &qend, &edns) != 0) return 0;
  if (doh_local_name(name)) return 0;
  struct sockaddr_storage to; socklen_t tl;
  /* A resolver on the LAN (the router) asks the provider in turn: with the
   * user's own server set, a public name goes to the forwarder (and on
   * through the server) wherever the app sent it (issue #67). */
  if (sudp_dst_addr(d, &to, &tl) == 0) { if (udp_dst_private(&to) && !g_cfg.upstream_kind) return 0; }
  else if (doh_local_name(d->host)) return 0;
  if (!u->dq) {
    u->dq = (udp_dns_q *)calloc(UDP_DNS_SLOTS, sizeof(udp_dns_q));
    if (!u->dq) return 0;
    u->idseq = (uint32_t)now_ms() ^ (uint32_t)(uintptr_t)u ^ 0x5bd1e995u;
  }
  if (u->dns == SOCK_INVALID) {
    u->dns = udp_socket(AF_INET);
    if (u->dns == SOCK_INVALID) return 0;
    /* Bound to the forwarder: nothing else can answer on this socket. */
    if (connect(u->dns, (struct sockaddr *)&fwd, sizeof(fwd)) != 0) {
      sock_close(u->dns); u->dns = SOCK_INVALID; return 0;
    }
  }
  uint64_t t = now_ms();
  /* A free or expired slot, else the oldest one already sent in plaintext
   * too (it has had its answer, or soon will), else none. */
  int slot = -1, oldest = -1;
  for (int i = 0; i < UDP_DNS_SLOTS && slot < 0; i++) {
    udp_dns_q *e = &u->dq[i];
    if (!e->used || age_ms(t, e->t) >= UDP_DNS_WAIT_MS) slot = i;
    else if (e->plain && (oldest < 0 || e->t < u->dq[oldest].t)) oldest = i;
  }
  if (slot < 0) slot = oldest;
  if (slot < 0) return 0;
  udp_dns_q *e = &u->dq[slot];
  e->used = 0;
  e->fid = udp_dns_fid(u);
  e->aid = (uint16_t)((q[0] << 8) | q[1]);
  e->hl = (uint16_t)d->hdr_len; e->ql = (uint16_t)ql; e->qend = (uint16_t)qend;
  e->edns = (uint8_t)edns; e->plain = 0; e->t = t;
  memcpy(e->hdr, hdr, d->hdr_len);
  e->hdr[0] = e->hdr[1] = e->hdr[2] = 0;                 /* RSV, FRAG */
  memcpy(e->q, q, ql);
  uint8_t out[UDP_DNS_Q_MAX];
  memcpy(out, q, ql);
  out[0] = (uint8_t)(e->fid >> 8); out[1] = (uint8_t)e->fid;
  if (send(u->dns, (const char *)out, (int)ql, 0) < 0) return 0;
  e->used = 1;
  u->last = t;
  atomic_fetch_add(&g_stats.bytes_up, (uint64_t)ql);
  return 1;
}

/* Queries the forwarder has not answered within UDP_DNS_PLAIN_MS go where
 * the app sent them, in plaintext, as they would have without the
 * forwarder; the answer comes back like any other datagram's. A late answer
 * from the forwarder is still passed on: the app takes whichever is first.
 * Returns how long until the next one is due (ms), at most max. */
static int udp_dns_tick(udp_assoc *u, int max) {
  if (!u->dq) return max;
  uint64_t t = now_ms();
  int next = max;
  for (int i = 0; i < UDP_DNS_SLOTS; i++) {
    udp_dns_q *e = &u->dq[i];
    if (!e->used) continue;
    uint64_t age = age_ms(t, e->t);
    if (age >= UDP_DNS_WAIT_MS) { e->used = 0; continue; }
    if (e->plain) continue;
    /* With the user's own server, DNS never goes out past it: the forwarder
     * answers through the server, or the app asks again (issue #67). */
    if (g_cfg.upstream_kind) continue;
    if (age < UDP_DNS_PLAIN_MS) {
      int left = (int)(UDP_DNS_PLAIN_MS - age);
      if (left < next) next = left;
      continue;
    }
    e->plain = 1;
    sudp_dst d;
    if (sudp_parse(e->hdr, e->hl, &d) == SUDP_OK) udp_send_out(u, &d, e->q, e->ql);
  }
  return next;
}

/* Answers from the forwarder: to the client, with the app's id and headed
 * with the address its query was sent to. An app that did not say it takes
 * more than 512 bytes (no EDNS) and would get more gets the question with TC
 * set instead, and asks again over TCP, which the engine carries. */
static void udp_dns_answers(udp_assoc *u) {
  for (int i = 0; i < UDP_DRAIN; i++) {
    int n = (int)recv(u->dns, (char *)u->buf + SUDP_HDR_MAX, 65536 - SUDP_HDR_MAX, 0);
    if (n < 0) break;
    if (n < 12 || !u->have_client || !u->dq) continue;
    uint8_t *a = u->buf + SUDP_HDR_MAX;
    if (!(a[2] & 0x80)) continue;                         /* not an answer */
    uint16_t fid = (uint16_t)((a[0] << 8) | a[1]);
    uint64_t t = now_ms();
    udp_dns_q *e = NULL;
    for (int k = 0; k < UDP_DNS_SLOTS && !e; k++)
      if (u->dq[k].used && u->dq[k].fid == fid && age_ms(t, u->dq[k].t) < UDP_DNS_WAIT_MS) e = &u->dq[k];
    if (!e) continue;
    /* "No route" (doh_reply_noroute): encrypted DNS has no answer for now,
     * and the app is not told "refused". Its query goes where it was sent,
     * now rather than after UDP_DNS_PLAIN_MS, and an answer the forwarder
     * may still find is passed on too. */
    if (doh_reply_noroute(a, n)) {
      if (!e->plain && !g_cfg.upstream_kind) {
        e->plain = 1;
        sudp_dst d;
        if (sudp_parse(e->hdr, e->hl, &d) == SUDP_OK) udp_send_out(u, &d, e->q, e->ql);
      }
      continue;
    }
    e->used = 0;
    a[0] = (uint8_t)(e->aid >> 8); a[1] = (uint8_t)e->aid;
    if (!e->edns && n > 512) {
      a[2] |= 0x02;                                       /* TC */
      a[4] = 0; a[5] = 1;
      memset(a + 6, 0, 6);
      memcpy(a + 12, e->q + 12, (size_t)e->qend - 12);
      n = e->qend;
    }
    uint8_t *start = a - e->hl;
    memcpy(start, e->hdr, e->hl);
    if (sendto(u->relay, (const char *)start, (int)e->hl + n, 0,
               (struct sockaddr *)&u->client, sizeof(u->client)) < 0) continue;
    u->last = t;
    atomic_fetch_add(&g_stats.bytes_down, (uint64_t)n);
  }
}

/* Plain DNS from the client asking for a name on the ad and tracker list:
 * answered here, as if the resolver it asked had answered, with 0.0.0.0 or
 * :: (adb_dns_answer). Not NXDOMAIN: "no such name" sends some resolvers on
 * to the next server or the LAN's search domain, and is cached the longer;
 * an address that leads nowhere ends the attempt on the spot, which is what
 * AdGuard and Pi-hole answer too. 1 when it was answered. */
static int udp_dns_blocked(udp_assoc *u, const sudp_dst *d, const uint8_t *hdr,
                           const uint8_t *q, size_t ql) {
  if (!adblock_on() || !u->have_client) return 0;
  char name[256]; size_t qend; int edns;
  if (dns_query_parse(q, ql, name, sizeof(name), &qend, &edns) != 0) return 0;
  if (!adblock_blocked(name)) return 0;
  uint8_t out[SUDP_HDR_MAX + 512];
  memcpy(out, hdr, d->hdr_len);
  out[0] = out[1] = out[2] = 0;                           /* RSV, FRAG */
  int n = adb_dns_answer(q, qend, out + d->hdr_len, sizeof(out) - d->hdr_len);
  if (n < 0) return 0;
  adblock_count(); conns_ad(name);
  sendto(u->relay, (const char *)out, (int)d->hdr_len + n, 0,
         (struct sockaddr *)&u->client, sizeof(u->client));
  u->last = now_ms();
  return 1;
}

/* QUIC that is turned off: its Initial is answered here, as if the server
 * had, with a Version Negotiation offering no version the app knows
 * (quic_version_negotiation), so the app gives QUIC up at once and uses TCP.
 * Dropped unanswered, the app first waited for its own QUIC timeout:
 * Instagram's comments came late or minutes later (SR-Y78G, Turkey). Any
 * other datagram to port 443 is dropped as before. */
static void udp_quic_refused(udp_assoc *u, const sudp_dst *d, const uint8_t *hdr,
                             const uint8_t *q, size_t ql) {
  if (!u->have_client || d->hdr_len > SUDP_HDR_MAX) return;
  uint8_t out[SUDP_HDR_MAX + 64];
  int n = quic_version_negotiation(q, (int)(ql > 65535 ? 65535 : ql), out + d->hdr_len,
                                   (int)sizeof(out) - (int)d->hdr_len);
  if (n <= 0) return;
  memcpy(out, hdr, d->hdr_len);
  out[0] = out[1] = out[2] = 0;                           /* RSV, FRAG */
  sendto(u->relay, (const char *)out, (int)d->hdr_len + n, 0,
         (struct sockaddr *)&u->client, sizeof(u->client));
  u->last = now_ms();
}

/* A STUN binding request (RFC 5389): type 0x0001, its length, the magic
 * cookie. */
static int stun_binding(const uint8_t *p, size_t n) {
  if (n < 20 || p[0] != 0x00 || p[1] != 0x01) return 0;
  if (p[4] != 0x21 || p[5] != 0x12 || p[6] != 0xa4 || p[7] != 0x42) return 0;
  return (size_t)(((unsigned)p[2] << 8) | p[3]) + 20 == n;
}

/* The destination is on this device's network (an address, private). */
static int udp_dst_lan(const sudp_dst *d) {
  struct sockaddr_storage to; socklen_t tl;
  return d->atyp != 3 && sudp_dst_addr(d, &to, &tl) == 0 && udp_dst_private(&to);
}

/* Through the user's own server (defined with proxy_open, below). */
static int udp_up_ready(udp_assoc *u);
static void udp_up_close(udp_assoc *u);
static void udp_up_note(int heard);
static int up_relay_is(const sudp_dst *d);

/* A datagram's destination or source as text (a name as it is). */
static int sudp_text(const sudp_dst *d, char *out, size_t n) {
  if (d->atyp == 3) { snprintf(out, n, "%s", d->host); return 1; }
  return inet_ntop(d->atyp == 4 ? AF_INET6 : AF_INET, d->addr, out, (socklen_t)n) != NULL;
}

/* A datagram that went through the user's own server: counted under its
 * destination in the Connections list, as the server's (no address of ours
 * to match replies by: they are matched by what their header names). */
static void udp_flow_up(udp_assoc *u, const sudp_dst *d, size_t plen) {
  char host[256];
  if (!sudp_text(d, host, sizeof(host))) return;
  for (int i = 0; i < u->nflow; i++) {
    if (u->flow[i].port == d->port && strcmp(u->flow[i].host, host) == 0) { u->flow[i].sent++; conns_bytes(u->flow[i].slot, plen, 0); return; }
  }
  if (u->nflow >= UDP_FLOWS) return;
  int slot = conns_begin(host);
  if (slot < 0) return;
  conns_route(slot, CONN_SERVER);
  conns_bytes(slot, plen, 0);
  int k = u->nflow++;
  snprintf(u->flow[k].host, sizeof(u->flow[k].host), "%s", host);
  u->flow[k].port = d->port;
  memset(&u->flow[k].sa, 0, sizeof(u->flow[k].sa));   /* never matches a direct reply */
  u->flow[k].slot = slot;
  udp_flow_new(u, k);
}

/* A reply through the server: under the flow its header names, else (the
 * server answered a name with its address) the one flow to that port. */
static void udp_flow_up_back(udp_assoc *u, const sudp_dst *src, size_t n) {
  char host[256];
  int any = -1, many = 0;
  if (!sudp_text(src, host, sizeof(host))) return;
  for (int i = 0; i < u->nflow; i++) {
    if (u->flow[i].sa.ss_family != 0 || u->flow[i].port != src->port) continue;
    if (strcmp(u->flow[i].host, host) == 0) { u->flow[i].back = 1; conns_bytes(u->flow[i].slot, 0, n); return; }
    if (any >= 0) many = 1;
    any = i;
  }
  if (any >= 0 && !many) { u->flow[any].back = 1; conns_bytes(u->flow[any].slot, 0, n); }
}

/* Datagrams back from the user's own server's relay, already headed with
 * where they come from: to the client as they are. */
static void udp_up_to_client(udp_assoc *u) {
  for (int i = 0; i < UDP_DRAIN; i++) {
    int n = (int)recv(u->up_udp, (char *)u->buf, 65536 + SUDP_HDR_MAX, 0);
    if (n < 0) break;
    if (!u->have_client) continue;
    sudp_dst src;
    if (sudp_parse(u->buf, (size_t)n, &src) != SUDP_OK) continue;
    size_t plen = (size_t)n - src.hdr_len;
    if (plen > UDP_MAX_PAYLOAD) continue;
    u->buf[0] = u->buf[1] = 0;
    udp_up_note(1);
    if (sendto(u->relay, (const char *)u->buf, n, 0, (struct sockaddr *)&u->client, sizeof(u->client)) < 0) continue;
    u->last = now_ms();
    u->answered = 1;
    atomic_fetch_add(&g_stats.bytes_down, (uint64_t)plen);
    udp_flow_up_back(u, &src, plen);
  }
}

/* Datagrams from the client: each one, unwrapped, goes to its destination. */
/* 1 while the program behind it is one the user sends through Tor. Asked
 * again only after a change: QUIC it had open by then is let go too, and
 * taken as before once it is off the list. */
static int udp_app_tor(udp_assoc *u) {
  unsigned gen = appof_gen();
  if (u->app_gen != gen) {
    int was = u->app_tor;
    u->app_gen = gen;
    u->app_tor = g_cfg.fallback_kind && !g_cfg.upstream_kind && appof_tor(&u->from);
    if (u->app_tor && !was && u->quic_seen) u->quic443 = 1;
    else if (was && !u->app_tor) u->quic443 = 0;
  }
  return u->app_tor;
}

static void udp_from_client(udp_assoc *u) {
  for (int i = 0; i < UDP_DRAIN; i++) {
    struct sockaddr_storage from; socklen_t fl = sizeof(from);
    int n = (int)recvfrom(u->relay, (char *)u->buf, 65536, 0, (struct sockaddr *)&from, &fl);
    if (n < 0) break;   /* nothing more (or an error report): back to waiting */
    /* Counted before anything is let go: Android's tunnel check (HevWatch)
     * takes any datagram here as hev working, whatever becomes of it. */
    atomic_fetch_add(&g_stats.udp_in, 1);
    /* Only the client: its address, over IPv4 loopback, and once known its
     * port. */
    const struct sockaddr_in *f4 = (const struct sockaddr_in *)&from;
    if (from.ss_family != AF_INET ||
        f4->sin_addr.s_addr != ((struct sockaddr_in *)&u->peer)->sin_addr.s_addr)
      continue;
    if (u->have_client && f4->sin_port != u->client.sin_port) continue;
    sudp_dst d;
    if (sudp_parse(u->buf, (size_t)n, &d) != SUDP_OK) continue;
    if (!u->have_client) {
      /* The first well-formed datagram names the client, for good: junk
       * cannot claim the association. */
      memcpy(&u->client, f4, sizeof(u->client));
      u->have_client = 1;
    }
    size_t plen = (size_t)n - d.hdr_len;
    if (plen > UDP_MAX_PAYLOAD) continue;
    const uint8_t *payload = u->buf + d.hdr_len;
    /* A stand-in address leads nowhere: dropped, DNS to it included. */
    struct sockaddr_storage to; socklen_t tl;
    if (sudp_dst_addr(&d, &to, &tl) == 0 && sa_in_fake_net(&to)) continue;
    /* To a name on the ad and tracker list: dropped (an app then tries TCP,
     * which ends the same way). A lookup of one is answered here. */
    if (d.atyp == 3 && adblock_blocked(d.host)) continue;
    /* A name the user blocked in the Connections list: its datagrams too. */
    if (d.atyp == 3 && conns_blocked(d.host)) continue;
    /* QUIC turned off (--drop-quic): the app falls back to TCP. An
     * association that only ever carried it ends like a DNS one. */
    /* With the user's own server every site goes through it over TCP; QUIC
     * would leave from this device's own address (issue #67), so it is
     * dropped and browsers and apps use TCP. */
    /* Only QUIC: a flow starts with a long header (its Initial), and one
     * that starts with anything else is not QUIC and goes as any UDP does.
     * Every datagram to 443 dropped had cut what uses UDP 443 for itself
     * (calls' relays among them: SR-F040, WhatsApp calls stuck on
     * "connecting"). */
    if (d.port == 443 && (g_cfg.drop_quic || g_cfg.upstream_kind || udp_app_tor(u))) {
      int long_hdr = plen >= 5 && (payload[0] & 0xc0) == 0xc0 &&
                     (payload[1] | payload[2] | payload[3] | payload[4]) != 0;
      if (u->quic443 != 2 && long_hdr) { u->quic443 = 1; udp_quic_refused(u, &d, u->buf, payload, plen); continue; }
      if (u->quic443 == 1) continue;
      u->quic443 = 2;
    } else if (d.port == 443 && plen >= 5 && (payload[0] & 0xc0) == 0xc0) u->quic_seen = 1;
    /* With the user's own server taking datagrams too (udp_up_ready), every
     * one but DNS (the encrypted forwarder's) and the local network's goes
     * through it, as it came, header and all: calls and games leave from
     * the server, and no STUN answer can tell this device's own address.
     * One the server's relay cannot take now is dropped, as UDP would. */
    /* A datagram of the gate's to the server's own relay is this engine's
     * own, taken on its way out before the app left that address out: never
     * carried again (it would go round and round). */
    if (u->gate && up_relay_is(&d)) continue;
    if (g_cfg.upstream_kind == 1 && d.port != 53 && !udp_dst_lan(&d) && udp_up_ready(u)) {
      u->other = 1;
      u->buf[0] = u->buf[1] = 0;
      if (send(u->up_udp, (const char *)u->buf, n, 0) >= 0) {
        u->last = now_ms();
        atomic_fetch_add(&g_stats.bytes_up, (uint64_t)plen);
        udp_flow_up(u, &d, plen);
        udp_up_note(0);
      }
      continue;
    }
    /* The gate's datagrams went past the system proxy to begin with: sent
     * straight from here they would only be taken by it again. Without the
     * server they are dropped (the app then stops the gate: upstream_udp). */
    if (u->gate) continue;
    /* With the user's own server, a STUN binding request to the internet:
     * dropped. Its answer says the address it came from, and a web page
     * reads that through WebRTC: this device's own address, beside the
     * server's (issues #58, #59, #67, browserleaks.com/webrtc). WebRTC then
     * goes through a TURN relay over TCP, through the server; games and
     * calls on their own UDP go on as before. */
    if (g_cfg.upstream_kind && stun_binding(payload, plen) && !udp_dst_lan(&d)) continue;
    if (g_cfg.ipv4_only && d.atyp == 4) continue;
    if (d.port != 53) u->other = 1;
    if (d.port == 53 && udp_dns_blocked(u, &d, u->buf, payload, plen)) continue;
    /* Plain DNS: to the encrypted forwarder, when it is a query for it. */
    if (d.port == 53 && udp_dns_redirect(u, &d, u->buf, payload, plen)) continue;
    /* DNS the forwarder could not take, with the user's own server set: only
     * a LAN name to a LAN resolver goes; anything else would tell the
     * provider which sites are visited (issue #67). */
    if (d.port == 53 && g_cfg.upstream_kind && !udp_dns_lan_only(&d, payload, plen)) continue;
    udp_send_out(u, &d, payload, plen);
  }
}

/* Datagrams back from the far side: headed with their source, to the client. */
static void udp_to_client(udp_assoc *u, sock_t s) {
  uint8_t *data = u->buf + SUDP_REPLY_HDR_MAX;
  for (int i = 0; i < UDP_DRAIN; i++) {
    struct sockaddr_storage from; socklen_t fl = sizeof(from);
    int n = (int)recvfrom(s, (char *)data, 65536, 0, (struct sockaddr *)&from, &fl);
    if (n < 0) break;
    if (!u->have_client || n > UDP_MAX_PAYLOAD) continue;
    uint8_t h[SUDP_REPLY_HDR_MAX];
    int hl = sudp_build((struct sockaddr *)&from, h, sizeof(h));
    if (hl < 0) continue;
    memcpy(data - hl, h, (size_t)hl);
    if (sendto(u->relay, (const char *)data - hl, hl + n, 0,
               (struct sockaddr *)&u->client, sizeof(u->client)) < 0) continue;
    u->last = now_ms();
    if (!u->answered) udp_ask_answered(u, &from);
    u->answered = 1;
    atomic_fetch_add(&g_stats.bytes_down, (uint64_t)n);
    udp_flow_back(u, &from, (size_t)n);
  }
}

/* The request names the client's endpoint when it gives a port and, as the
 * address, 0.0.0.0 (or ::) or the control connection's own address (plain
 * or IPv4-mapped). 1 and the endpoint in out when it does. */
static int udp_request_endpoint(const socks_req *rq, const struct sockaddr_storage *peer,
                                struct sockaddr_in *out) {
  if (rq->port == 0) return 0;
  uint32_t peer_n = ((const struct sockaddr_in *)peer)->sin_addr.s_addr, a_n;
  static const uint8_t mapped[12] = { 0,0,0,0, 0,0,0,0, 0,0,0xff,0xff };
  static const uint8_t zero[16] = { 0 };
  if (rq->atyp == 0x01) memcpy(&a_n, rq->addr, 4);
  else if (rq->atyp == 0x04 && memcmp(rq->addr, zero, 16) == 0) a_n = 0;
  else if (rq->atyp == 0x04 && memcmp(rq->addr, mapped, 12) == 0) memcpy(&a_n, rq->addr + 12, 4);
  else return 0;
  if (a_n != 0 && a_n != peer_n) return 0;
  memset(out, 0, sizeof(*out));
  out->sin_family = AF_INET;
  out->sin_addr.s_addr = peer_n;
  out->sin_port = htons(rq->port);
  return 1;
}

static void udp_associate(sock_t client, const socks_req *rq) {
  udp_assoc u;
  memset(&u, 0, sizeof(u));
  u.relay = u.out4 = u.out6 = u.dns = u.up_ctl = u.up_udp = SOCK_INVALID;
  u.gate = rq->gate;
  u.from = t_from;
  u.app_gen = appof_gen() - 1;   /* not looked at yet */
  socklen_t pl = sizeof(u.peer);
  if (getpeername(client, (struct sockaddr *)&u.peer, &pl) != 0 || !is_loopback4(&u.peer)) {
    socks5_reply(client, 0x02);   /* not allowed: datagrams are for this machine only */
    return;
  }
  if (atomic_fetch_add(&g_udp_assocs, 1) >= UDP_ASSOC_MAX) {
    atomic_fetch_sub(&g_udp_assocs, 1);
    socks5_reply(client, 0x01);
    uint64_t t = now_ms(), told = atomic_load(&g_udp_full_told);
    if ((told == 0 || t - told >= 60000) && atomic_compare_exchange_strong(&g_udp_full_told, &told, t))
      engine_printf("{\"type\":\"udp_full\",\"max\":%d}\n", UDP_ASSOC_MAX);
    return;
  }
  u.have_client = udp_request_endpoint(rq, &u.peer, &u.client);
  u.buf = (uint8_t *)malloc(65536 + SUDP_HDR_MAX);
  u.relay = udp_socket(AF_INET);
  socklen_t sl = sizeof(u.self);
  u.self.sin_family = AF_INET;
  u.self.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  u.self.sin_port = 0;
  if (!u.buf || u.relay == SOCK_INVALID ||
      bind(u.relay, (struct sockaddr *)&u.self, sizeof(u.self)) != 0 ||
      getsockname(u.relay, (struct sockaddr *)&u.self, &sl) != 0) {
    socks5_reply(client, 0x01);
    goto out;
  }
  if (socks5_reply_bnd(client, 0x00, u.self.sin_addr.s_addr, u.self.sin_port) != 0) goto out;

  u.last = now_ms();
  while (atomic_load(&g_running)) {
    /* First: a plaintext fallback it sends may open an outbound socket,
     * which must be in the set waited on below. */
    int wait_ms = udp_dns_tick(&u, 1000);
    sock_t s[7]; int ready[7], n = 0, i4 = -1, i6 = -1, id = -1, iuc = -1, iuu = -1;
    s[n++] = client; s[n++] = u.relay;
    if (u.out4 != SOCK_INVALID) { i4 = n; s[n++] = u.out4; }
    if (u.out6 != SOCK_INVALID) { i6 = n; s[n++] = u.out6; }
    if (u.dns != SOCK_INVALID) { id = n; s[n++] = u.dns; }
    if (u.up_ctl != SOCK_INVALID) { iuc = n; s[n++] = u.up_ctl; iuu = n; s[n++] = u.up_udp; }
    int r = sock_wait_any(s, n, wait_ms, ready);
    if (r < 0) break;
    if (r > 0 && ready[0]) {
      /* The control connection says nothing more after the request: anything
       * it sends is let go, and its end is the association's. */
      char tmp[512];
      int k = (int)recv(client, tmp, sizeof(tmp), 0);
      if (k == 0) break;
      if (k < 0 && sock_errno() != SE_INTR && sock_errno() != SE_WOULDBLOCK) break;
    }
    if (r > 0 && ready[1]) udp_from_client(&u);
    if (r > 0 && i4 >= 0 && ready[i4]) udp_to_client(&u, u.out4);
    if (r > 0 && i6 >= 0 && ready[i6]) udp_to_client(&u, u.out6);
    if (r > 0 && id >= 0 && ready[id]) udp_dns_answers(&u);
    if (r > 0 && iuu >= 0 && ready[iuu]) udp_up_to_client(&u);
    if (r > 0 && iuc >= 0 && ready[iuc]) {
      /* The server's control connection: nothing is expected on it, and its
       * end is the end of the server's association (asked again, later). */
      char tmp[256];
      int k = (int)recv(u.up_ctl, tmp, sizeof(tmp), 0);
      if (k == 0 || (k < 0 && sock_errno() != SE_INTR && sock_errno() != SE_WOULDBLOCK)) udp_up_close(&u);
    }
    udp_mute_look(&u);
    /* The gate's flows have a limit of their own (udpgate.c). */
    if (age_ms(now_ms(), u.last) >= (!u.other ? UDP_DNS_IDLE_MS : u.answered || u.gate ? UDP_IDLE_MS : UDP_NEW_IDLE_MS)) break;
  }

out:
  for (int i = 0; i < u.nflow; i++) conns_end(u.flow[i].slot);
  sock_close(u.relay); sock_close(u.out4); sock_close(u.out6); sock_close(u.dns);
  udp_up_close(&u);
  free(u.dq);
  free(u.buf);
  atomic_fetch_sub(&g_udp_assocs, 1);
}

/* ── streams that are not TLS or HTTP ────────────────────────────────────
 * Messengers (Telegram's MTProto), games, and anything else that opens with
 * bytes of its own rather than a ClientHello or a request line: there is no
 * name to cut around, and the first payload cannot be replayed on a second
 * connection, because nothing says doing it twice is harmless for a protocol
 * we do not know. So the search for a technique runs across the app's own
 * connections instead of inside one: a destination whose untouched
 * connection gets no answer (refused, or silent until the app gives up) has
 * its next connection cut with the first technique of the raw list, the one
 * after that with the next, and so on. Apps whose servers stop answering
 * reconnect by themselves within seconds, so the first technique that gets
 * an answer is found after a few of their retries, and it is learned for
 * that destination (and tried first for its neighbours: the rest of its /24,
 * or /48 in IPv6, where a service's servers sit together).
 *
 * Safe for any protocol: every raw technique only changes how the bytes are
 * cut into segments, never the bytes the server receives (see strategy.h).
 *
 * Bounded: once every technique has failed for a destination, that is said
 * once (a "blocked" line marked raw) and its connections go out untouched
 * for RAW_REST_MS before another round may start. Never a search forever.
 *
 * What it cannot change: a destination whose address itself is blocked (its
 * connection never opens). That is told too (an "unreachable" line marked
 * raw), since an app the user is waiting on cannot say it — but only when it
 * is the network's doing: never when this computer has no route there (no
 * IPv6, offline), never for a name that did not resolve, and never while
 * the same address or its neighbours (/24, /48) took a connection lately.
 *
 * Careful with what is not evidence:
 *  - one failed connection is not a block (a server restarting): the search
 *    starts at the second failure, RAW_SECOND_FAIL_MS or more after the
 *    first;
 *  - an app that leaves before RAW_SILENT_MS with nothing back (a protocol
 *    that only sends: syslog, metrics, printing) told nothing;
 *  - this computer, its network (LAN, loopback, link-local, unique-local)
 *    are never searched: no filter sits there, and a decoy could reach a
 *    device that does not honour RFC 2385;
 *  - a learned technique is set aside for one connection every
 *    RAW_RECHECK_MS, so one learned from a fluke, or no longer needed, goes. */
#define RAW_SLOTS      256
#define RAW_REST_MS    (10 * 60 * 1000)
/* With nothing back after this long, an attempt the app then closed was
 * not answered: a slow server answers well within it. */
#define RAW_SILENT_MS  4000
/* Each raw destination's unreachable line at most once a minute (an app
 * retrying one address all along says so again, which is what tells a
 * blocked address from one that failed once), and no more than
 * RAW_UNREACH_BURST of them a minute in all: peer-to-peer and game clients
 * try dead addresses all day. */
#define RAW_UNREACH_REPEAT_MS 60000
#define RAW_UNREACH_BURST     20
/* After a raw line about a connection whose app is still connected to us,
 * that connection stays open this long before it is answered, so the app
 * reading the line can still see which program holds it (desktop). */
#define RAW_HOLD_MS    1200
#define RAW_SECOND_FAIL_MS 1000
#define RAW_RECHECK_MS (30 * 60 * 1000)
/* An address (or its /24, /48) that took a connection this recently is not
 * told unreachable: the network reaches it. */
#define RAW_SEEN_MS    (10 * 60 * 1000)
#define RAW_SEEN_SLOTS 256

typedef struct {
  char key[256];
  int used;
  int learned;      /* raw technique that works here, or -1 */
  int next;         /* raw technique the next connection uses, or -1 */
  int start;        /* where this round of the search began */
  int round;        /* techniques failed in this round */
  int tries;        /* connections that failed before one got through */
  int refused;      /* any of them refused (else they all went unanswered) */
  int plain_fails;  /* untouched connections that failed, before a search */
  uint64_t first_fail;
  uint64_t checked; /* when the learned technique was last set aside for a check */
  int rechecking;   /* one untouched connection is out to check it */
  uint64_t rest_until;
  uint64_t t;
} raw_ent;

static raw_ent g_raw[RAW_SLOTS];
static mutex_t g_raw_mx;
static int g_raw_good = -1;      /* the raw technique that last opened something */
static struct { char host[256]; uint64_t t; } g_raw_unreach[UNREACH_SLOTS];
static uint64_t g_raw_unreach_win;   /* the minute the burst count is for */
static int g_raw_unreach_n;
/* Addresses that took a connection lately (any connection, any protocol). */
static struct { int fam; uint8_t a[16]; uint64_t t; } g_raw_seen[RAW_SEEN_SLOTS];
static int g_raw_seen_at;

/* A connection to `sa` opened: the network reaches it and its neighbours. */
static void raw_seen_put(const struct sockaddr_storage *sa) {
  mutex_lock(&g_raw_mx);
  int i = g_raw_seen_at++ % RAW_SEEN_SLOTS;
  g_raw_seen[i].fam = sa->ss_family;
  memset(g_raw_seen[i].a, 0, 16);
  if (sa->ss_family == AF_INET) memcpy(g_raw_seen[i].a, &((const struct sockaddr_in *)sa)->sin_addr, 4);
  else memcpy(g_raw_seen[i].a, &((const struct sockaddr_in6 *)sa)->sin6_addr, 16);
  g_raw_seen[i].t = now_ms();
  mutex_unlock(&g_raw_mx);
}

/* Caller holds g_raw_mx. Did the address literal h, or a neighbour, take a
 * connection lately? */
static int raw_seen_near(const char *h, uint64_t now) {
  uint8_t x[16]; int fam = 0, bits = 0;
  memset(x, 0, sizeof(x));
  if (inet_pton(AF_INET, h, x) == 1) { fam = AF_INET; bits = 24; }
  else if (inet_pton(AF_INET6, h, x) == 1) { fam = AF_INET6; bits = 48; }
  else return 0;
  for (int i = 0; i < RAW_SEEN_SLOTS; i++)
    if (g_raw_seen[i].t && g_raw_seen[i].fam == fam && age_ms(now, g_raw_seen[i].t) < RAW_SEEN_MS &&
        prefix_eq(x, g_raw_seen[i].a, bits)) return 1;
  return 0;
}

/* This computer has a route to sa (asked of the routing table with a UDP
 * connect, which sends nothing). No route — no IPv6 on this network, or no
 * network at all — is not a block. */
static int has_route(const struct sockaddr_storage *sa) {
  sock_t u = socket(sa->ss_family, SOCK_DGRAM, IPPROTO_UDP);
  if (u == SOCK_INVALID) return 1;   /* cannot tell: assume yes */
  socklen_t l = sa->ss_family == AF_INET6 ? (socklen_t)sizeof(struct sockaddr_in6) : (socklen_t)sizeof(struct sockaddr_in);
  int r = connect(u, (const struct sockaddr *)sa, l);
  sock_close(u);
  return r == 0;
}

/* The far end of a connection is this computer or its network. */
static int sock_peer_local(sock_t s) {
  struct sockaddr_storage ss;
  socklen_t l = sizeof(ss);
  if (getpeername(s, (struct sockaddr *)&ss, &l) != 0) return 0;
  return udp_dst_forbidden(&ss) || udp_dst_private(&ss);
}

static int raw_usable(int i) { return preset_usable(strategy_raw(i)); }

/* Caller holds g_raw_mx. */
static int raw_find(const char *k) {
  for (int i = 0; i < RAW_SLOTS; i++)
    if (g_raw[i].used && strcmp(g_raw[i].key, k) == 0) return i;
  return -1;
}

/* Caller holds g_raw_mx. The key's entry, made (in a free slot, else the
 * one left alone longest) when there is none. */
static int raw_add(const char *k) {
  int slot = raw_find(k);
  if (slot >= 0) return slot;
  uint64_t old = (uint64_t)-1;
  for (int i = 0; i < RAW_SLOTS; i++) {
    if (!g_raw[i].used) { slot = i; break; }
    if (g_raw[i].t < old) { old = g_raw[i].t; slot = i; }
  }
  if (slot < 0) slot = 0;
  memset(&g_raw[slot], 0, sizeof(g_raw[slot]));
  snprintf(g_raw[slot].key, sizeof(g_raw[slot].key), "%s", k);
  g_raw[slot].used = 1;
  g_raw[slot].learned = -1;
  g_raw[slot].next = -1;
  g_raw[slot].t = now_ms();
  return slot;
}

/* The usable raw technique after i (from the top when i < 0), wrapping. */
static int raw_after(int i) {
  int n = strategy_raw_count();
  for (int k = 1; k <= n; k++) {
    int j = ((i < 0 ? -1 : i) + k) % n;
    if (raw_usable(j)) return j;
  }
  return -1;
}

static int raw_usable_count(void) {
  int n = 0;
  for (int i = 0; i < strategy_raw_count(); i++) n += raw_usable(i);
  return n;
}

/* Two address literals in the same /24 (IPv4) or /48 (IPv6). */
static int raw_neighbours(const char *a, const char *b) {
  uint8_t x[16], y[16];
  if (inet_pton(AF_INET, a, x) == 1 && inet_pton(AF_INET, b, y) == 1) return prefix_eq(x, y, 24);
  if (inet_pton(AF_INET6, a, x) == 1 && inet_pton(AF_INET6, b, y) == 1) return prefix_eq(x, y, 48);
  return 0;
}

/* What this destination's next connection goes out with: ATT_PLAIN, or
 * ATT_RAW_BASE + a raw technique. *inherited when it is a neighbour's. */
static int raw_pick(const char *k, int *inherited) {
  *inherited = 0;
  int c = ATT_PLAIN;
  mutex_lock(&g_raw_mx);
  int i = raw_find(k);
  if (i >= 0) {
    uint64_t now = now_ms();
    if (g_raw[i].learned >= 0) {
      c = ATT_RAW_BASE + g_raw[i].learned;
      /* Now and then one connection goes untouched, to see whether the
       * technique is still needed (see raw_result). */
      if (!g_raw[i].rechecking && age_ms(now, g_raw[i].checked) >= RAW_RECHECK_MS) {
        g_raw[i].rechecking = 1;
        g_raw[i].checked = now;
        c = ATT_PLAIN;
      }
    }
    else if (g_raw[i].next >= 0) c = ATT_RAW_BASE + g_raw[i].next;
  } else if (ip_literal(k)) {
    for (int j = 0; j < RAW_SLOTS; j++)
      if (g_raw[j].used && g_raw[j].learned >= 0 && raw_neighbours(k, g_raw[j].key)) {
        c = ATT_RAW_BASE + g_raw[j].learned; *inherited = 1; break;
      }
  }
  mutex_unlock(&g_raw_mx);
  return c;
}

/* The client's own port on its connection to us: what a desktop app looks
 * up to name the program behind a line. 0 when it cannot be had. */
static int peer_port(sock_t c) {
  struct sockaddr_storage ss;
  socklen_t l = sizeof(ss);
  if (getpeername(c, (struct sockaddr *)&ss, &l) != 0) return 0;
  return sa_port(&ss);
}

/* A program of this computer connected to us itself: its two ends, for who
 * it is (appof.h). Nothing for a client from elsewhere (a router's). */
static void client_flow(sock_t c, app_flow *f) {
  struct sockaddr_storage p, m;
  socklen_t pl = sizeof(p), ml = sizeof(m);
  memset(f, 0, sizeof(*f));
  if (getpeername(c, (struct sockaddr *)&p, &pl) != 0 || getsockname(c, (struct sockaddr *)&m, &ml) != 0) return;
  if (!is_loopback4(&p) || p.ss_family != AF_INET || m.ss_family != AF_INET) return;
  f->proto = 6; f->fam = 4;
  f->sport = (uint16_t)sa_port(&p); f->dport = (uint16_t)sa_port(&m);
  memcpy(f->src, &((struct sockaddr_in *)&p)->sin_addr, 4);
  memcpy(f->dst, &((struct sockaddr_in *)&m)->sin_addr, 4);
  f->set = f->sport != 0;
}

#define RAW_FAIL_REFUSED 0
#define RAW_FAIL_SILENT  1

/* What one connection to a raw destination showed: ok (the server answered),
 * or a failure of kind how. Only the attempt the destination is currently
 * on counts: several connections are often open to one server at once, and
 * the late word of one that went out with an earlier technique must not move
 * the search twice. Returns 1 when it printed a line (the caller may hold
 * the client a moment, see RAW_HOLD_MS). */
static void raw_to_fallback(const char *k);

static int raw_result(const char *k, uint16_t port, int cand, int inherited, int ok, int how,
                      int fam, int cport) {
  char h[256];
  int printed = 0, tech = cand >= ATT_RAW_BASE ? cand - ATT_RAW_BASE : -1;
  json_host(h, sizeof(h), k);
  mutex_lock(&g_raw_mx);
  uint64_t now = now_ms();
  int i = raw_find(k);
  if (ok) {
    if (tech < 0) {
      /* Untouched and answered: whatever this destination was searching for
       * is over (a block lifted, or a server that was only down), and a
       * learned technique that an untouched check got past is not needed. */
      if (i >= 0 && (g_raw[i].learned < 0 || g_raw[i].rechecking)) g_raw[i].used = 0;
    } else if (i < 0 ? inherited : (g_raw[i].learned != tech && g_raw[i].next == tech)) {
      if (i < 0) i = raw_add(k);
      int tries = g_raw[i].tries + 1;
      g_raw[i].learned = tech; g_raw[i].next = -1; g_raw[i].round = 0;
      g_raw[i].tries = 0; g_raw[i].refused = 0; g_raw[i].rest_until = 0; g_raw[i].t = now;
      g_raw[i].plain_fails = 0; g_raw[i].checked = now; g_raw[i].rechecking = 0;
      g_raw_good = tech;
      engine_printf("{\"type\":\"bypass\",\"host\":\"%s\",\"strategy\":\"%s\",\"attempts\":%d,"
                    "\"family\":\"%s\",\"raw\":true,\"port\":%u,\"cport\":%d%s}\n",
                    h, strategy_raw(tech)->name, tries, fam == AF_INET6 ? "ipv6" : "ipv4",
                    (unsigned)port, cport, inherited ? ",\"note\":\"neighbour\"" : "");
    } else if (i >= 0 && g_raw[i].learned == tech) {
      g_raw[i].t = now;
    }
    mutex_unlock(&g_raw_mx);
    return printed;
  }

  int from = -2;   /* where the search goes on from; -2: this result moves nothing */
  if (tech < 0) {
    if (i >= 0 && g_raw[i].learned >= 0) {
      /* The untouched check of a learned technique failed: still needed. */
      g_raw[i].rechecking = 0;
      mutex_unlock(&g_raw_mx);
      return 0;
    }
    /* Untouched, and not answered: start a search, unless one is under
     * way or the destination is resting — and only at the second such
     * failure, a moment after the first: one is a server restarting as
     * often as a filter, and connections that went out together and
     * failed together are one failure. */
    if (i < 0 || (g_raw[i].next < 0 && now >= g_raw[i].rest_until)) {
      if (i < 0 || g_raw[i].plain_fails == 0 || age_ms(now, g_raw[i].first_fail) >= RAW_REST_MS) {
        if (i < 0) i = raw_add(k);
        g_raw[i].plain_fails = 1; g_raw[i].first_fail = now; g_raw[i].t = now;
        if (how == RAW_FAIL_REFUSED) g_raw[i].refused = 1;
        g_raw[i].tries = 1;
        mutex_unlock(&g_raw_mx);
        return 0;
      }
      if (age_ms(now, g_raw[i].first_fail) < RAW_SECOND_FAIL_MS) { mutex_unlock(&g_raw_mx); return 0; }
      from = -1;
    }
  } else if (i < 0) {
    if (inherited) from = tech;                         /* a neighbour's technique: not this one's */
  } else if (g_raw[i].learned == tech) {
    from = tech;                                        /* what worked here does not any more */
  } else if (g_raw[i].learned < 0 && g_raw[i].next == tech) {
    from = tech;
  }
  if (from == -2) { mutex_unlock(&g_raw_mx); return 0; }
  if (i < 0) i = raw_add(k);
  raw_ent *e = &g_raw[i];
  e->t = now;
  e->tries++;
  e->plain_fails = 0;
  if (how == RAW_FAIL_REFUSED) e->refused = 1;
  if (tech < 0 || e->learned == tech || (inherited && e->next < 0)) {
    /* A new round: from the technique that last opened something here or
     * nearby, else from the top. */
    e->learned = -1;
    e->round = tech >= 0 ? 1 : 0;
    int s = tech >= 0 ? raw_after(tech) : (g_raw_good >= 0 && raw_usable(g_raw_good) ? g_raw_good : raw_after(-1));
    e->start = s; e->next = s;
  } else {
    e->round++;
    e->next = raw_after(tech);
  }
  if (e->next < 0 || e->round >= raw_usable_count()) {
    /* Every technique has had its turn: say so once, and leave the
     * destination untouched for a while. */
    engine_printf("{\"type\":\"blocked\",\"host\":\"%s\",\"strategy\":\"\",\"attempts\":%d,"
                  "\"family\":\"%s\",\"raw\":true,\"port\":%u,\"cport\":%d%s}\n",
                  h, e->tries, fam == AF_INET6 ? "ipv6" : "ipv4", (unsigned)port, cport,
                  e->refused ? "" : ",\"note\":\"silent\"");
    printed = 1;
    e->next = -1; e->round = 0; e->tries = 0; e->refused = 0;
    e->rest_until = now + RAW_REST_MS;
    mutex_unlock(&g_raw_mx);
    raw_to_fallback(k);
    return printed;
  }
  mutex_unlock(&g_raw_mx);
  return printed;
}

/* Not worth a line: this computer, its network, or a stand-in address. */
static int raw_local_dest(const char *h) {
  struct in_addr a4; struct in6_addr a6;
  if (inet_pton(AF_INET, h, &a4) == 1) {
    uint32_t a = ntohl(a4.s_addr);
    return (a >> 24) == 0 || (a >> 24) == 127 || udp_v4_private(a) || (a >> 28) >= 14 || host_in_fake_net(h);
  }
  if (inet_pton(AF_INET6, h, &a6) == 1) {
    struct sockaddr_storage ss;
    memset(&ss, 0, sizeof(ss));
    ss.ss_family = AF_INET6;
    memcpy(&((struct sockaddr_in6 *)&ss)->sin6_addr, &a6, 16);
    return udp_dst_forbidden(&ss) || udp_dst_private(&ss) || host_in_fake_net(h) || a6.s6_addr[0] == 0xff;
  }
  return 0;
}

/* A connection that could not be opened at all, to an address or to a name
 * on a port that is not the web's (those are report_unreachable's): the
 * address itself is blocked, or the server is gone. Returns 1 when it
 * printed a line. */
static int report_raw_unreachable(const char *host, uint16_t port, const dial_info *di, int cport) {
  if (!host || !host[0] || raw_local_dest(host)) return 0;
  if (!ip_literal(host) && (port == 80 || port == 443)) return 0;
  if (di && di->cut) return 0;   /* the dial's own time ran out, not the address's */
  if (di && di->tried > 0 && di->local == di->tried) return 0;   /* a name for a local address */
  if (!di || di->resolved <= 0) return 0;   /* the name did not resolve: DNS, not this address */
  if (di->noroute > 0) return 0;            /* no route from this computer: no IPv6, offline */
  char h[256];
  json_host(h, sizeof(h), host);
  int slot = -1, oldest = 0;
  mutex_lock(&g_raw_mx);
  uint64_t t = now_ms();
  for (int i = 0; i < UNREACH_SLOTS; i++) {
    if (g_raw_unreach[i].host[0] && strcmp(g_raw_unreach[i].host, h) == 0) { slot = i; break; }
    if (g_raw_unreach[i].t < g_raw_unreach[oldest].t) oldest = i;
  }
  if (slot >= 0 && age_ms(t, g_raw_unreach[slot].t) < RAW_UNREACH_REPEAT_MS) { mutex_unlock(&g_raw_mx); return 0; }
  if (raw_seen_near(host, t)) { mutex_unlock(&g_raw_mx); return 0; }   /* it, or its neighbours, answer */
  if (age_ms(t, g_raw_unreach_win) >= 60000) { g_raw_unreach_win = t; g_raw_unreach_n = 0; }
  if (g_raw_unreach_n >= RAW_UNREACH_BURST) { mutex_unlock(&g_raw_mx); return 0; }
  g_raw_unreach_n++;
  if (slot < 0) { slot = oldest; snprintf(g_raw_unreach[slot].host, sizeof(g_raw_unreach[slot].host), "%s", h); }
  g_raw_unreach[slot].t = t;
  mutex_unlock(&g_raw_mx);
  engine_printf("{\"type\":\"unreachable\",\"host\":\"%s\",\"stage\":\"%s\",\"ips\":%d,"
                "\"raw\":true,\"port\":%u,\"cport\":%d}\n",
                h, "connect", di->tried, (unsigned)port, cport);
  return 1;
}

/* A raw technique learned by an earlier run (see engine_restore). */
static int raw_restore(const char *k, const char *technique, uint64_t age) {
  int p = -1;
  for (int i = 0; i < strategy_raw_count(); i++) if (strcmp(strategy_raw(i)->name, technique) == 0) { p = i; break; }
  if (p < 0 || !raw_usable(p)) return -1;
  mutex_lock(&g_raw_mx);
  int i = raw_add(k);
  g_raw[i].learned = p; g_raw[i].next = -1; g_raw[i].round = 0; g_raw[i].tries = 0;
  uint64_t now = now_ms();
  g_raw[i].checked = now > age ? now - age : 0;   /* one learned long ago is checked soon */
  mutex_unlock(&g_raw_mx);
  return 0;
}

/* ── names only this computer's own DNS knows ───────────────────────────
 * A company's intranet, a VPN's split DNS, a hosts-file entry: the system's
 * resolver answers them with a private address, and public DNS does not know
 * them at all, so asking only our own resolver would fail the connection.
 * The connection is made with our own resolver (encrypted DNS, or the user's
 * own server) first; only a name it has no address for (it does not know it,
 * or knows it only by a private or loopback address) is asked of the system,
 * so the system's DNS, which is the network's and in plain text, is never
 * shown a public name (issue #34; it was asked about every name before).
 * Then, as the program proxy does (electron/app-proxy.js), a name the system
 * resolves to private addresses only, none of them a known block page, or to
 * loopback or 0.0.0.0 (a hosts file, an ad blocker), is connected to where
 * the system says. A hosts-file entry for a name public DNS knows is not
 * followed. Decided once a minute per name; the system is given
 * OSDNS_WAIT_MS to answer (it may be the one that is broken). */
#define OSDNS_SLOTS   128
#define OSDNS_TTL_MS  60000
#define OSDNS_WAIT_MS 1500
static struct { char host[256]; int follow; uint64_t t; } g_osdns[OSDNS_SLOTS];
static mutex_t g_osdns_mx;
/* The system's resolver did not answer in time: not asked again for a
 * while, so a broken one costs one wait, not one per name. */
static uint64_t g_osdns_slow_until;

typedef struct { char host[256]; _Atomic int state; /* 0 asking, 1 private, 2 loopback, 3 other */ _Atomic int refs; } osdns_job;

static void osdns_release(osdns_job *j) { if (atomic_fetch_sub(&j->refs, 1) == 1) free(j); }

/* 1: every address private (RFC 1918, CGNAT, link-local, unique-local) and
 * none a known block page; 2: every address private or loopback/unspecified,
 * at least one of the latter; 3: anything else (a public address, none). */
static int osdns_classify(const char *host) {
  struct addrinfo hints, *res = NULL;
  memset(&hints, 0, sizeof(hints));
  hints.ai_family = AF_UNSPEC; hints.ai_socktype = SOCK_STREAM;
  if (getaddrinfo(host, NULL, &hints, &res) != 0 || !res) { if (res) freeaddrinfo(res); return 3; }
  int n = 0, priv = 0, loop = 0, other = 0;
  for (struct addrinfo *ai = res; ai; ai = ai->ai_next) {
    if ((size_t)ai->ai_addrlen > sizeof(struct sockaddr_storage)) continue;
    struct sockaddr_storage ss; memset(&ss, 0, sizeof(ss));
    memcpy(&ss, ai->ai_addr, ai->ai_addrlen);
    n++;
    if (ss.ss_family == AF_INET) {
      uint32_t ip = ntohl(((struct sockaddr_in *)&ss)->sin_addr.s_addr);
      if (doh_ipv4_is_blockpage(ip)) other++;
      else if ((ip >> 24) == 0 || (ip >> 24) == 127) loop++;
      else if (udp_v4_private(ip)) priv++;
      else other++;
    } else if (ss.ss_family == AF_INET6) {
      if (udp_dst_forbidden(&ss)) loop++;
      else if (udp_dst_private(&ss)) priv++;
      else other++;
    }
  }
  freeaddrinfo(res);
  if (!n || other || !(priv || loop)) return 3;
  return loop ? 2 : 1;
}

static void *osdns_thread(void *p) {
  osdns_job *j = (osdns_job *)p;
  atomic_store(&j->state, osdns_classify(j->host));
  osdns_release(j);
  return NULL;
}

/* Connect to host where the system's resolver says, rather than ask ours? */
static int osdns_follow(const char *host) {
  if (!g_cfg.use_doh || doh_strict() || !host[0] || ip_literal(host) || doh_local_name(host)) return 0;
  mutex_lock(&g_osdns_mx);
  uint64_t now = now_ms();
  int slot = -1, oldest = 0;
  for (int i = 0; i < OSDNS_SLOTS; i++) {
    if (g_osdns[i].host[0] && strcmp(g_osdns[i].host, host) == 0) { slot = i; break; }
    if (g_osdns[i].t < g_osdns[oldest].t) oldest = i;
  }
  if (slot >= 0 && age_ms(now, g_osdns[slot].t) < OSDNS_TTL_MS) { int f = g_osdns[slot].follow; mutex_unlock(&g_osdns_mx); return f; }
  if (now < g_osdns_slow_until) { mutex_unlock(&g_osdns_mx); return 0; }
  mutex_unlock(&g_osdns_mx);

  /* Asked only once our own resolver had no address for the name (the
   * caller), so a loopback or 0.0.0.0 answer is followed as well. */
  osdns_job *j = (osdns_job *)calloc(1, sizeof(*j));
  if (!j) return 0;
  snprintf(j->host, sizeof(j->host), "%s", host);
  atomic_store(&j->refs, 2);
  if (thread_spawn(osdns_thread, j, 256 * 1024) != 0) { free(j); return 0; }
  uint64_t end = now + OSDNS_WAIT_MS;
  int st;
  while ((st = atomic_load(&j->state)) == 0 && now_ms() < end) sleep_ms(5);
  osdns_release(j);
  int follow = st == 1 || st == 2;
  mutex_lock(&g_osdns_mx);
  if (st == 0) g_osdns_slow_until = now_ms() + OSDNS_TTL_MS;   /* decided: ours, for a while */
  /* Looked for anew: while the system was asked, others wrote here, this
   * name's own second connection among them. */
  slot = -1; oldest = 0;
  for (int i = 0; i < OSDNS_SLOTS; i++) {
    if (g_osdns[i].host[0] && strcmp(g_osdns[i].host, host) == 0) { slot = i; break; }
    if (g_osdns[i].t < g_osdns[oldest].t) oldest = i;
  }
  if (slot < 0) slot = oldest;
  snprintf(g_osdns[slot].host, sizeof(g_osdns[slot].host), "%s", host);
  g_osdns[slot].follow = follow;
  g_osdns[slot].t = now_ms();
  mutex_unlock(&g_osdns_mx);
  return follow;
}

/* ── Google's front ends ──────────────────────────────────────────────────
 * Google serves YouTube's pictures (i.ytimg.com, yt3.ggpht.com), its app's
 * data (youtubei.googleapis.com), Google's static files and its own pages
 * from the same front-end servers: any of them answers for any of these
 * names, by the name in the TLS handshake. A network that blocks some of
 * Google's addresses (a Russian mobile operator, t2: i.ytimg.com "no answer
 * after 24 techniques" at 192.178.40.6, its network's DNS giving the same
 * address, while www.google.com and youtubei.googleapis.com opened) leaves
 * the others: the address a connection to one of these names last got an
 * answer at is kept (FRONT_TTL_MS), and a name of theirs whose addresses get
 * nowhere tries it as the network's DNS's address would be (nd_lookup): the
 * same states, kept and dropped the same way. YouTube's videos come from
 * other servers (googlevideo.com), which are not among them. */
#define FRONT_TTL_MS (10 * 60 * 1000)
/* Several are kept, the latest first: on t2 one of Google's ranges answers
 * and another does not, and the one kept was at times the very address a
 * name had just failed at ("this network's DNS gives the same addresses",
 * then images shut for half an hour). */
#define FRONT_KEEP 4
static const char *const FRONT_SUFFIXES[] = {
  "google.com", "googleapis.com", "gstatic.com", "ytimg.com", "ggpht.com", "youtube.com",
  "youtu.be", "youtube-nocookie.com", "googleusercontent.com", NULL
};
static struct { uint32_t ip; uint64_t t; } g_front[FRONT_KEEP];
static mutex_t g_front_mx;

static int front_name(const char *host) {
  if (!host || !host[0] || ip_literal(host)) return 0;
  size_t hl = strlen(host);
  if (hl && host[hl - 1] == '.') hl--;
  for (int i = 0; FRONT_SUFFIXES[i]; i++) {
    size_t sl = strlen(FRONT_SUFFIXES[i]);
    if (hl < sl || (hl > sl && host[hl - sl - 1] != '.')) continue;
    /* Compared by hand, ASCII case ignored (no strncasecmp on Windows on ARM). */
    size_t k = 0;
    while (k < sl && tolower((unsigned char)host[hl - sl + k]) == FRONT_SUFFIXES[i][k]) k++;
    if (k == sl) return 1;
  }
  return 0;
}

/* An IPv4 address that may be one of Google's front ends: public, and not a
 * known block page. */
static int front_ip_ok(uint32_t ip) {
  uint8_t a0 = (uint8_t)(ip >> 24);
  return a0 != 0 && a0 != 127 && a0 < 224 && !udp_v4_private(ip) && !doh_ipv4_is_blockpage(ip);
}

static int front_parse(const char *addr, uint32_t *ip) {
  struct in_addr in;
  if (!addr || !addr[0] || inet_pton(AF_INET, addr, &in) != 1) return 0;
  *ip = ntohl(in.s_addr);
  return 1;
}

/* A connection to host got an answer at the IPv4 address a: kept first. */
static void front_put(const char *host, const uint8_t a[4]) {
  if (!front_name(host)) return;
  uint32_t ip = ((uint32_t)a[0] << 24) | ((uint32_t)a[1] << 16) | ((uint32_t)a[2] << 8) | a[3];
  if (!front_ip_ok(ip)) return;
  mutex_lock(&g_front_mx);
  int at = FRONT_KEEP - 1;
  for (int i = 0; i < FRONT_KEEP; i++) if (g_front[i].ip == ip) { at = i; break; }
  for (int i = at; i > 0; i--) g_front[i] = g_front[i - 1];
  g_front[0].ip = ip;
  g_front[0].t = now_ms();
  mutex_unlock(&g_front_mx);
}

/* The kept front ends still fresh, the latest first: how many, in out. */
static int front_list(uint32_t out[FRONT_KEEP]) {
  int n = 0;
  mutex_lock(&g_front_mx);
  uint64_t t = now_ms();
  for (int i = 0; i < FRONT_KEEP; i++)
    if (g_front[i].t && g_front[i].ip && age_ms(t, g_front[i].t) < FRONT_TTL_MS) out[n++] = g_front[i].ip;
  mutex_unlock(&g_front_mx);
  return n;
}

static void front_text(uint32_t ip, char *out, size_t cap) {
  snprintf(out, cap, "%u.%u.%u.%u", (ip >> 24) & 255, (ip >> 16) & 255, (ip >> 8) & 255, ip & 255);
}

/* Is addr one of the kept front ends (for what the log says about it)? */
static int front_is(const char *host, const char *addr) {
  uint32_t ip, l[FRONT_KEEP];
  if (!front_name(host) || !front_parse(addr, &ip)) return 0;
  int n = front_list(l);
  for (int i = 0; i < n; i++) if (l[i] == ip) return 1;
  return 0;
}

/* ── a site's other servers, for a name whose own get nowhere ────────────
 * A network that blocks a site by its addresses often blocks only those its
 * censor's list was made from: TTNet in Turkey cuts the address roblox.com
 * itself has (128.116.121.3 there), and the Roblox names that share it with
 * roblox.com (pulsar.roblox.com, silver.roblox.com: Roblox Studio waits on
 * them) went nowhere, every try "could not be reached", while www.roblox.com
 * and apis.roblox.com opened at 128.116.50.3. A company's edge servers in one
 * network block answer for all of its names, by the name in the TLS
 * handshake, as Google's front ends do (see there) — but not every name of a
 * site is on them (create.roblox.com is on CloudFront and gets a 404 there).
 * So an address a TLS connection to one of a site's names was answered at is
 * kept for the site (KIN_TTL_MS), and a name of it whose every IPv4 address
 * got nowhere at all is tried at one of them in the same /16 as its own
 * (the same company's network, not another CDN's): if that connects, the
 * name goes there for KIN_GOOD_MS from its last success, and its TLS
 * handshake is still checked by the app against the name, so a server that
 * is not the site's own cannot pass for it. One that does not get through is
 * not tried for that name again for a while. Only port 443 (any under
 * --raw-local, for the tests), for names, not with "Only this server"
 * (doh_strict): the user wants that server's answers. */
#define KIN_SLOTS   64
#define KIN_KEEP    4
#define KIN_TTL_MS  (10 * 60 * 1000)
#define KIN_GOOD_MS (30 * 60 * 1000)
static struct { char site[256]; uint32_t ip[KIN_KEEP]; uint64_t t[KIN_KEEP]; } g_kin[KIN_SLOTS];
/* Per name: the server of its site it goes to (good), and those it got
 * nowhere at (bad, BAD_KEEP of them, kept as long). */
#define KIN_BAD_KEEP 4
static struct { char host[256]; uint32_t good; uint64_t t; uint32_t bad[KIN_BAD_KEEP]; int nbad; } g_kinr[KIN_SLOTS];
static mutex_t g_kin_mx;

static int kin_ip_ok(uint32_t ip) {
  if ((ip >> 24) == 127) return g_cfg.raw_local;   /* the tests' servers */
  return front_ip_ok(ip);
}

/* A TLS connection to host was answered at the IPv4 address a. */
static void kin_put(const char *host, const uint8_t a[4]) {
  if (!host || !host[0] || ip_literal(host)) return;
  uint32_t ip = ((uint32_t)a[0] << 24) | ((uint32_t)a[1] << 16) | ((uint32_t)a[2] << 8) | a[3];
  if (!kin_ip_ok(ip)) return;
  char k[256];
  ok_key(host, k, sizeof(k));
  if (!k[0]) return;
  mutex_lock(&g_kin_mx);
  uint64_t t = now_ms();
  int slot = -1, oldest = 0;
  for (int i = 0; i < KIN_SLOTS; i++) {
    if (g_kin[i].site[0] && strcmp(g_kin[i].site, k) == 0) { slot = i; break; }
    if (g_kin[i].t[0] < g_kin[oldest].t[0]) oldest = i;
  }
  if (slot < 0) {
    slot = oldest;
    memset(&g_kin[slot], 0, sizeof(g_kin[slot]));
    snprintf(g_kin[slot].site, sizeof(g_kin[slot].site), "%s", k);
  }
  int at = KIN_KEEP - 1;   /* the oldest makes way, unless it is there already */
  for (int i = 0; i < KIN_KEEP; i++) if (g_kin[slot].ip[i] == ip) { at = i; break; }
  for (int i = at; i > 0; i--) { g_kin[slot].ip[i] = g_kin[slot].ip[i - 1]; g_kin[slot].t[i] = g_kin[slot].t[i - 1]; }
  g_kin[slot].ip[0] = ip;
  g_kin[slot].t[0] = t;
  mutex_unlock(&g_kin_mx);
}

/* host's own entry (under g_kin_mx), made when make is set; -1 without. */
static int kinr_slot(const char *host, int make) {
  int oldest = 0;
  for (int i = 0; i < KIN_SLOTS; i++) {
    if (g_kinr[i].host[0] && strcmp(g_kinr[i].host, host) == 0) return i;
    if (g_kinr[i].t < g_kinr[oldest].t) oldest = i;
  }
  if (!make) return -1;
  memset(&g_kinr[oldest], 0, sizeof(g_kinr[oldest]));
  snprintf(g_kinr[oldest].host, sizeof(g_kinr[oldest].host), "%s", host);
  return oldest;
}

static int kin_usable(const char *host, uint16_t port) {
  return (port == 443 || g_cfg.raw_local) && host && host[0] && !ip_literal(host) && g_cfg.use_doh && !doh_strict() && !doh_local_name(host);
}

/* The server of its site host went to lately and got through at: 1 with it
 * in out. */
static int kin_get(const char *host, char *out, size_t cap) {
  uint32_t ip = 0;
  mutex_lock(&g_kin_mx);
  int i = kinr_slot(host, 0);
  if (i >= 0 && g_kinr[i].good && age_ms(now_ms(), g_kinr[i].t) < KIN_GOOD_MS) ip = g_kinr[i].good;
  mutex_unlock(&g_kin_mx);
  if (!ip) return 0;
  front_text(ip, out, cap);
  return 1;
}

/* A server of host's site in the same /16 as own (an address of host's that
 * got nowhere), not own itself and not one host got nowhere at lately: 1
 * with it in out. */
static int kin_pick(const char *host, uint32_t own, char *out, size_t cap) {
  if (!own) return 0;
  char k[256];
  ok_key(host, k, sizeof(k));
  if (!k[0]) return 0;
  uint32_t ip = 0;
  mutex_lock(&g_kin_mx);
  uint64_t t = now_ms();
  int r = kinr_slot(host, 0);
  if (r >= 0 && age_ms(t, g_kinr[r].t) >= KIN_GOOD_MS) { memset(&g_kinr[r], 0, sizeof(g_kinr[r])); r = -1; }
  for (int i = 0; i < KIN_SLOTS && !ip; i++) {
    if (!g_kin[i].site[0] || strcmp(g_kin[i].site, k) != 0) continue;
    for (int j = 0; j < KIN_KEEP && !ip; j++) {
      uint32_t c = g_kin[i].ip[j];
      if (!c || age_ms(t, g_kin[i].t[j]) >= KIN_TTL_MS || c == own || (c >> 16) != (own >> 16)) continue;
      int bad = 0;
      for (int b = 0; r >= 0 && b < g_kinr[r].nbad && !bad; b++) bad = g_kinr[r].bad[b] == c;
      if (!bad) ip = c;
    }
  }
  mutex_unlock(&g_kin_mx);
  if (!ip) return 0;
  front_text(ip, out, cap);
  return 1;
}

/* host got through at addr (good) or did not. */
static void kin_mark(const char *host, const char *addr, int good) {
  uint32_t ip;
  if (!front_parse(addr, &ip)) return;
  mutex_lock(&g_kin_mx);
  int i = kinr_slot(host, 1);
  g_kinr[i].t = now_ms();
  if (good) g_kinr[i].good = ip;
  else {
    if (g_kinr[i].good == ip) g_kinr[i].good = 0;
    int seen = 0;
    for (int b = 0; b < g_kinr[i].nbad && !seen; b++) seen = g_kinr[i].bad[b] == ip;
    if (!seen) {
      if (g_kinr[i].nbad == KIN_BAD_KEEP) { memmove(g_kinr[i].bad, g_kinr[i].bad + 1, sizeof(uint32_t) * (KIN_BAD_KEEP - 1)); g_kinr[i].nbad--; }
      g_kinr[i].bad[g_kinr[i].nbad++] = ip;
    }
  }
  mutex_unlock(&g_kin_mx);
}

static void kin_tell(const char *host, const char *addr, const char *stage) {
  char h[256], a[80];
  json_host(h, sizeof(h), host);
  json_host(a, sizeof(a), addr);
  engine_printf("{\"type\":\"netdns\",\"host\":\"%s\",\"addr\":\"%s\",\"stage\":\"%s\",\"via\":\"kin\"}\n", h, a, stage);
}

/* ── the network's own DNS, for a site encrypted DNS's addresses fail ────
 * In some countries a site's servers get through only at the addresses the
 * network's own DNS gives: a CDN's cache inside the country (Google's caches,
 * which serve YouTube's videos in Iran, issue #37), while the addresses
 * encrypted DNS gives are abroad, blocked by address or filtered past every
 * technique. ByeByeDPI with the country's DNS plays the videos; with a
 * foreign one it does not.
 * So once every technique failed on a name of a site, or none of its
 * addresses answered, the site's next names are also asked of the system's
 * resolver (the network's DNS, in plain text: it learns only of a site that
 * is failing anyway) and connected to where it says, when that is a public
 * address our own resolver did not give: never a private, loopback or
 * block-page address, which is what a censor answers with. Kept for the site
 * while it works (NETDNS_TTL_MS from its last success); left alone for as
 * long when that address does not get through either. Not with "Only this
 * server" (doh_strict): the user wants that server's answers and no other. */
#define NETDNS_SLOTS   64
#define NETDNS_TTL_MS  (30 * 60 * 1000)
#define NETDNS_WAIT_MS 1500
/* After our own addresses have just failed, the connection is waiting for
 * an answer anyway: the system's resolver gets longer (a slow network's DNS
 * took more than 1.5 s, issue #43, and the site was then given up on). */
#define NETDNS_FALLBACK_WAIT_MS 5000
enum { ND_NONE = 0, ND_TRY, ND_GOOD, ND_BAD };
/* bad: Google's front ends tried for the site that got nowhere (see "Google's
 * front ends"), so another is tried instead, never the same one twice. */
static struct { char site[256]; int state; uint64_t t; uint32_t bad[FRONT_KEEP + 1]; int nbad; } g_nd[NETDNS_SLOTS];
static mutex_t g_nd_mx;

/* The front ends tried for host's site that got nowhere: how many, in out
 * (under g_nd_mx). */
static int nd_bad_of(const char *k, uint32_t out[FRONT_KEEP + 1]) {
  for (int i = 0; i < NETDNS_SLOTS; i++)
    if (g_nd[i].site[0] && strcmp(g_nd[i].site, k) == 0) {
      memcpy(out, g_nd[i].bad, sizeof(g_nd[i].bad));
      return g_nd[i].nbad;
    }
  return 0;
}

/* A kept front end of Google's not yet tried for host's site and found
 * wanting, other than skip ("" for none): 1 with it in out. */
static int front_pick(const char *host, const char *skip, char *out, size_t cap) {
  if (!front_name(host)) return 0;
  uint32_t l[FRONT_KEEP], bad[FRONT_KEEP + 1], sk = 0;
  int n = front_list(l);
  if (!n) return 0;
  char k[256];
  ok_key(host, k, sizeof(k));
  mutex_lock(&g_nd_mx);
  int nb = nd_bad_of(k, bad);
  mutex_unlock(&g_nd_mx);
  int has_skip = front_parse(skip, &sk);
  for (int i = 0; i < n; i++) {
    int no = has_skip && l[i] == sk;
    for (int b = 0; b < nb && !no; b++) no = bad[b] == l[i];
    if (!no) { front_text(l[i], out, cap); return 1; }
  }
  return 0;
}

/* host's state: its site's, or its own where it has none. One of Google's
 * names whose last try got nowhere tries again once a front end it has not
 * tried answers elsewhere (see "Google's front ends"). */
static int nd_state(const char *host) {
  char k[256];
  ok_key(host, k, sizeof(k));
  int st = ND_NONE;
  mutex_lock(&g_nd_mx);
  uint64_t t = now_ms();
  for (int i = 0; i < NETDNS_SLOTS; i++)
    if (g_nd[i].site[0] && strcmp(g_nd[i].site, k) == 0) { if (age_ms(t, g_nd[i].t) < NETDNS_TTL_MS) st = g_nd[i].state; break; }
  mutex_unlock(&g_nd_mx);
  if (st == ND_BAD) {
    char fa[64];
    if (front_pick(host, "", fa, sizeof(fa))) st = ND_TRY;
  }
  return st;
}

static void nd_put(const char *host, int st) {
  char k[256];
  ok_key(host, k, sizeof(k));
  mutex_lock(&g_nd_mx);
  uint64_t t = now_ms();
  int slot = -1, oldest = 0;
  for (int i = 0; i < NETDNS_SLOTS; i++) {
    if (g_nd[i].site[0] && strcmp(g_nd[i].site, k) == 0) { slot = i; break; }
    if (g_nd[i].t < g_nd[oldest].t) oldest = i;
  }
  if (slot < 0) {
    slot = oldest;
    snprintf(g_nd[slot].site, sizeof(g_nd[slot].site), "%s", k);
    g_nd[slot].nbad = 0;
  }
  g_nd[slot].state = st;
  g_nd[slot].t = t;
  mutex_unlock(&g_nd_mx);
}

/* Our own resolver's addresses for host got nowhere: its site's next names
 * try the network's DNS too, unless that was found no better lately. 1 when
 * that starts now. */
static int nd_failed(const char *host) {
  if (!g_cfg.use_doh || doh_strict() || !host[0] || ip_literal(host) || doh_local_name(host)) return 0;
  if (nd_state(host) != ND_NONE) return 0;
  nd_put(host, ND_TRY);
  return 1;
}

/* addr, where the network's DNS or a front end of Google's sent host, got
 * nowhere. Left alone for a while, unless it is one of Google's names with
 * another front end still to try: that one, next time. */
static void nd_bad(const char *host, const char *addr) {
  uint32_t ip;
  if (front_name(host) && front_parse(addr, &ip)) {
    char k[256];
    ok_key(host, k, sizeof(k));
    mutex_lock(&g_nd_mx);
    for (int i = 0; i < NETDNS_SLOTS; i++)
      if (g_nd[i].site[0] && strcmp(g_nd[i].site, k) == 0) {
        int seen = 0;
        for (int b = 0; b < g_nd[i].nbad && !seen; b++) seen = g_nd[i].bad[b] == ip;
        if (!seen) {
          if (g_nd[i].nbad == FRONT_KEEP + 1) { memmove(g_nd[i].bad, g_nd[i].bad + 1, sizeof(uint32_t) * FRONT_KEEP); g_nd[i].nbad--; }
          g_nd[i].bad[g_nd[i].nbad++] = ip;
        }
        break;
      }
    mutex_unlock(&g_nd_mx);
  }
  nd_put(host, ND_BAD);
}

static void nd_tell(const char *host, const char *addr, const char *stage) {
  char h[256], k[256], a[80];
  ok_key(host, k, sizeof(k));
  json_host(h, sizeof(h), k);
  json_host(a, sizeof(a), addr);
  /* At a front end of Google's (see there), not where the network's DNS says. */
  const char *via = strcmp(stage, "same") != 0 && front_is(host, addr) ? "front" : "netdns";
  engine_printf("{\"type\":\"netdns\",\"host\":\"%s\",\"addr\":\"%s\",\"stage\":\"%s\",\"via\":\"%s\"}\n", h, a, stage, via);
}

/* An address the network's DNS may send a connection to: public, and not a
 * known block page (loopback too under --raw-local, for the tests). */
static int nd_usable(const struct sockaddr_storage *ss) {
  if (ss->ss_family == AF_INET) {
    uint32_t ip = ntohl(((const struct sockaddr_in *)ss)->sin_addr.s_addr);
    if ((ip >> 24) == 127) return g_cfg.raw_local;
    if (doh_ipv4_is_blockpage(ip) || (ip >> 24) == 0 || (ip >> 24) >= 224 || udp_v4_private(ip)) return 0;
    return 1;
  }
  if (ss->ss_family == AF_INET6) return !udp_dst_forbidden(ss) && !udp_dst_private(ss)
    && !doh_ipv6_is_blockpage((const uint8_t *)&((const struct sockaddr_in6 *)ss)->sin6_addr);
  return 0;
}

typedef struct { char host[256]; char addr[64]; char first[64]; _Atomic int done; _Atomic int refs; } nd_job;
static void nd_release(nd_job *j) { if (atomic_fetch_sub(&j->refs, 1) == 1) free(j); }

/* The first usable address the system's resolver gives for the job's host
 * that our own resolver did not (IPv4 first), as text; "" when none. */
static void *nd_thread(void *p) {
  nd_job *j = (nd_job *)p;
  struct addrinfo hints, *res = NULL;
  memset(&hints, 0, sizeof(hints));
  hints.ai_family = AF_UNSPEC; hints.ai_socktype = SOCK_STREAM;
  /* Only the families this machine has an address of: on a network without
   * IPv6, its AAAA answers were tried and "got nowhere" (a phone's log). */
  hints.ai_flags = AI_ADDRCONFIG;
  if (g_cfg.ipv4_only) hints.ai_family = AF_INET;
  if (getaddrinfo(j->host, NULL, &hints, &res) == 0 && res) {
    struct sockaddr_storage ours[DOH_MAX_ADDRS * 2]; socklen_t ol[DOH_MAX_ADDRS * 2];
    int no = 0, k = doh_resolve_all(j->host, 443, 0, ours, ol, DOH_MAX_ADDRS);
    if (k > 0) no += k;
    k = doh_resolve_all(j->host, 443, 1, ours + no, ol + no, DOH_MAX_ADDRS);
    if (k > 0) no += k;
    /* One of its answers a known block page: the network's DNS forges this
     * name, and its other answers are the censor's too. Türk Telekom gave
     * roblox.com its block page 195.175.254.2 and, beside it, its own IPv6
     * server (2a01:358:4014:a00::3), which no list had: "opened at the
     * address this network's DNS gives", and every game join failed with an
     * HTTP error from the block page. */
    int forged = 0;
    for (struct addrinfo *ai = res; ai && !forged; ai = ai->ai_next) {
      if (ai->ai_family == AF_INET && (size_t)ai->ai_addrlen >= sizeof(struct sockaddr_in))
        forged = doh_ipv4_is_blockpage(ntohl(((const struct sockaddr_in *)ai->ai_addr)->sin_addr.s_addr));
      else if (ai->ai_family == AF_INET6 && (size_t)ai->ai_addrlen >= sizeof(struct sockaddr_in6))
        forged = doh_ipv6_is_blockpage((const uint8_t *)&((const struct sockaddr_in6 *)ai->ai_addr)->sin6_addr);
    }
    /* AI_ADDRCONFIG left out the A records on a machine without IPv4? Ask
     * for them alone: the forged one is usually there. */
    if (!forged && !g_cfg.ipv4_only) {
      struct addrinfo h4, *r4 = NULL;
      memset(&h4, 0, sizeof(h4)); h4.ai_family = AF_INET; h4.ai_socktype = SOCK_STREAM;
      int had4 = 0;
      for (struct addrinfo *ai = res; ai; ai = ai->ai_next) if (ai->ai_family == AF_INET) had4 = 1;
      if (!had4 && getaddrinfo(j->host, NULL, &h4, &r4) == 0 && r4) {
        for (struct addrinfo *ai = r4; ai && !forged; ai = ai->ai_next)
          if ((size_t)ai->ai_addrlen >= sizeof(struct sockaddr_in))
            forged = doh_ipv4_is_blockpage(ntohl(((const struct sockaddr_in *)ai->ai_addr)->sin_addr.s_addr));
      }
      if (r4) freeaddrinfo(r4);
    }
    for (int pass = 0; pass < 2 && !j->addr[0] && !forged; pass++) {
      for (struct addrinfo *ai = res; ai && !j->addr[0]; ai = ai->ai_next) {
        if ((ai->ai_family == AF_INET) != (pass == 0) || (ai->ai_family != AF_INET && ai->ai_family != AF_INET6)) continue;
        if ((size_t)ai->ai_addrlen > sizeof(struct sockaddr_storage)) continue;
        struct sockaddr_storage ss; memset(&ss, 0, sizeof(ss));
        memcpy(&ss, ai->ai_addr, ai->ai_addrlen);
        if (!nd_usable(&ss)) continue;
        const void *src = ss.ss_family == AF_INET ? (const void *)&((struct sockaddr_in *)&ss)->sin_addr
                                                  : (const void *)&((struct sockaddr_in6 *)&ss)->sin6_addr;
        /* The first usable one, for the log when there is no other. */
        if (!j->first[0] && !inet_ntop(ss.ss_family, src, j->first, sizeof(j->first))) j->first[0] = 0;
        int known = 0;
        for (int i = 0; i < no && !known; i++) known = same_addr(&ours[i], &ss);
        if (known) continue;
        if (!inet_ntop(ss.ss_family, src, j->addr, sizeof(j->addr))) j->addr[0] = 0;
      }
    }
  }
  if (res) freeaddrinfo(res);
  atomic_store(&j->done, 1);
  nd_release(j);
  return NULL;
}

/* The network's DNS's answer for host, within wait_ms. 1: an address our
 * own resolver did not give, in out. 0: none (out: the first usable one it
 * gave, the same as ours, or "" when it gave none). -1: no answer in time,
 * which says nothing about the site (a slow resolver, issue #43). */
static int nd_sys(const char *host, char *out, size_t cap, int wait_ms) {
  out[0] = 0;
  nd_job *j = (nd_job *)calloc(1, sizeof(*j));
  if (!j) return -1;
  snprintf(j->host, sizeof(j->host), "%s", host);
  atomic_store(&j->refs, 2);
  if (thread_spawn(nd_thread, j, 256 * 1024) != 0) { free(j); return -1; }
  uint64_t end = now_ms() + (uint64_t)wait_ms;
  while (!atomic_load(&j->done) && now_ms() < end) sleep_ms(5);
  int r = -1;
  if (atomic_load(&j->done)) {
    r = j->addr[0] ? 1 : 0;
    snprintf(out, cap, "%s", r ? j->addr : j->first);
  }
  nd_release(j);
  return r;
}

/* The network's DNS's answer for host, as nd_sys. Nothing else from it: one
 * of Google's names goes to a front end that answered lately and that it has
 * not tried yet (see "Google's front ends"); with none kept (Shroudly just
 * started), to where the network's DNS sends www.google.com, the front end
 * nearest here, unless the name already failed there. */
static int nd_lookup(const char *host, char *out, size_t cap, int wait_ms) {
  int r = nd_sys(host, out, cap, wait_ms);
  if (r == 1 || !front_name(host)) return r;
  char fa[64];
  if (front_pick(host, out, fa, sizeof(fa))) { snprintf(out, cap, "%s", fa); return 1; }
  uint32_t l[FRONT_KEEP], ip;
  if (front_list(l) > 0) return r;
  char g[64];
  int gr = nd_sys("www.google.com", g, sizeof(g), wait_ms);
  if (gr < 0 || !front_parse(g, &ip) || !front_ip_ok(ip) || strcmp(g, out) == 0) return r;
  char k[256];
  uint32_t bad[FRONT_KEEP + 1];
  ok_key(host, k, sizeof(k));
  mutex_lock(&g_nd_mx);
  int nb = nd_bad_of(k, bad), seen = 0;
  mutex_unlock(&g_nd_mx);
  for (int b = 0; b < nb && !seen; b++) seen = bad[b] == ip;
  if (seen) return r;
  snprintf(out, cap, "%s", g);
  return 1;
}

/* ── plain http:// downloads from a CDN's nearest copy ───────────────────
 * The big CDNs (Akamai, CloudFront, Fastly, Lumen...) answer a name with
 * the servers nearest to whoever asks, and many have copies inside the
 * user's own network that only its DNS gives out: Akamai's servers in a
 * Vietnamese ISP connected in 15 ms where the ones encrypted DNS gave took
 * 48; CloudFront 20 ms against 47. Game launchers, updaters and stores
 * download over plain HTTP from exactly those CDNs (issue #100: Epic Games
 * downloads crawled through Shroudly), and from farther away, often abroad,
 * a download is slower and goes over the links a network throttles first.
 *
 * So a connection to port 80, whose request names its site in plain text
 * anyway (the network's DNS learns nothing it would not see), goes where
 * the network's DNS says when that answer is a CDN's: reached through an
 * alias (a CNAME) ending in a CDN's own domain, a public address, and no
 * answer of it a known block page. A censor's forged answer is the name's
 * own address, not an alias into a CDN. Not with "Only this server"
 * (doh_strict). If that address does not connect, or every technique fails
 * on it, encrypted DNS's addresses are used, and for NEAR_TTL_MS after a
 * failure. The answer is kept for NEAR_TTL_MS. */
#define NEAR_SLOTS   128
#define NEAR_TTL_MS  (10 * 60 * 1000)
#define NEAR_WAIT_MS 400
enum { NEAR_NONE = 0, NEAR_ASKING, NEAR_ADDR, NEAR_NO, NEAR_BAD };
static struct { char host[256]; int state; char addr[64]; uint64_t t; } g_near[NEAR_SLOTS];
static mutex_t g_near_mx;

/* A CDN's own domain, which its aliases end in. */
static int cdn_domain(const char *name) {
  static const char *const cdn[] = {
    "akamai.net", "akamaiedge.net", "akamaized.net", "akamaihd.net", "edgesuite.net", "edgekey.net",
    "akamaitechnologies.com", "cloudfront.net", "fastly.net", "fastlylb.net", "footprint.net",
    "llnwd.net", "llnwi.net", "edgecastcdn.net", "systemcdn.net", "cdn77.org", "azureedge.net",
    "msecnd.net", "cdngc.net", "gcdn.co", "b-cdn.net", "kxcdn.com", "cdnetworks.net", "chinacache.net",
    NULL };
  size_t n = strlen(name);
  while (n > 0 && name[n - 1] == '.') n--;
  for (int i = 0; cdn[i]; i++) {
    size_t l = strlen(cdn[i]);
    if (n < l || (n > l && name[n - l - 1] != '.')) continue;
    size_t k = 0;
    while (k < l && tolower((unsigned char)name[n - l + k]) == cdn[i][k]) k++;
    if (k == l) return 1;
  }
  return 0;
}

/* host's slot (made when make), under g_near_mx; -1 none. */
static int near_slot(const char *host, int make) {
  int oldest = 0;
  for (int i = 0; i < NEAR_SLOTS; i++) {
    if (g_near[i].host[0] && strcmp(g_near[i].host, host) == 0) return i;
    if (g_near[i].t < g_near[oldest].t) oldest = i;
  }
  if (!make) return -1;
  memset(&g_near[oldest], 0, sizeof(g_near[oldest]));
  snprintf(g_near[oldest].host, sizeof(g_near[oldest].host), "%s", host);
  return oldest;
}

static void near_set(const char *host, int st, const char *addr) {
  mutex_lock(&g_near_mx);
  int i = near_slot(host, 1);
  g_near[i].state = st;
  snprintf(g_near[i].addr, sizeof(g_near[i].addr), "%s", addr ? addr : "");
  g_near[i].t = now_ms();
  mutex_unlock(&g_near_mx);
}

/* The network's DNS for one name: its CDN address, or none. */
static void *near_thread(void *p) {
  char *host = (char *)p;
  char addr[64]; addr[0] = 0;
  struct addrinfo hints, *res = NULL;
  memset(&hints, 0, sizeof(hints));
  hints.ai_family = g_cfg.ipv4_only ? AF_INET : AF_UNSPEC; hints.ai_socktype = SOCK_STREAM;
  hints.ai_flags = AI_ADDRCONFIG | AI_CANONNAME;
  if (getaddrinfo(host, NULL, &hints, &res) == 0 && res) {
    const char *canon = res->ai_canonname;
    int alias = canon && canon[0] && cdn_domain(canon);
    /* An alias: the name itself is not a CDN's (whose own name is no alias). */
    if (alias && cdn_domain(host)) {
      size_t a = strlen(canon), b = strlen(host);
      while (a > 0 && canon[a - 1] == '.') a--;
      while (b > 0 && host[b - 1] == '.') b--;
      if (a == b) { size_t k = 0; while (k < a && tolower((unsigned char)canon[k]) == tolower((unsigned char)host[k])) k++; if (k == a) alias = 0; }
    }
    int forged = 0;
    for (struct addrinfo *ai = res; ai && alias && !forged; ai = ai->ai_next) {
      if (ai->ai_family == AF_INET && (size_t)ai->ai_addrlen >= sizeof(struct sockaddr_in))
        forged = doh_ipv4_is_blockpage(ntohl(((const struct sockaddr_in *)ai->ai_addr)->sin_addr.s_addr));
      else if (ai->ai_family == AF_INET6 && (size_t)ai->ai_addrlen >= sizeof(struct sockaddr_in6))
        forged = doh_ipv6_is_blockpage((const uint8_t *)&((const struct sockaddr_in6 *)ai->ai_addr)->sin6_addr);
    }
    /* IPv4 first: the family nearly every such copy has. */
    for (int pass = 0; pass < 2 && alias && !forged && !addr[0]; pass++) {
      for (struct addrinfo *ai = res; ai && !addr[0]; ai = ai->ai_next) {
        if ((ai->ai_family == AF_INET) != (pass == 0) || (ai->ai_family != AF_INET && ai->ai_family != AF_INET6)) continue;
        if ((size_t)ai->ai_addrlen > sizeof(struct sockaddr_storage)) continue;
        struct sockaddr_storage ss; memset(&ss, 0, sizeof(ss));
        memcpy(&ss, ai->ai_addr, ai->ai_addrlen);
        if (!nd_usable(&ss)) continue;
        const void *src = ss.ss_family == AF_INET ? (const void *)&((struct sockaddr_in *)&ss)->sin_addr
                                                  : (const void *)&((struct sockaddr_in6 *)&ss)->sin6_addr;
        if (!inet_ntop(ss.ss_family, src, addr, sizeof(addr))) addr[0] = 0;
        /* A phone tunnel's stand-in address: not a server. */
        if (addr[0] && host_in_fake_net(addr)) addr[0] = 0;
      }
    }
  }
  if (res) freeaddrinfo(res);
  near_set(host, addr[0] ? NEAR_ADDR : NEAR_NO, addr);
  free(host);
  return NULL;
}

/* Where the network's DNS sends a plain http:// connection to host: 1 an
 * address of a CDN's, in out; 0 none (or not known yet: asked meanwhile,
 * waited for up to NEAR_WAIT_MS). */
static int near_lookup(const char *host, char *out, size_t cap) {
  out[0] = 0;
  if (!g_cfg.use_doh || doh_strict() || !host[0] || ip_literal(host) || doh_local_name(host)
      || strlen(host) >= sizeof(g_near[0].host)) return 0;
  int ask = 0;
  mutex_lock(&g_near_mx);
  int i = near_slot(host, 0);
  if (i < 0 || (g_near[i].state != NEAR_ASKING && age_ms(now_ms(), g_near[i].t) >= NEAR_TTL_MS)) {
    i = near_slot(host, 1);
    g_near[i].state = NEAR_ASKING; g_near[i].addr[0] = 0; g_near[i].t = now_ms();
    ask = 1;
  } else if (g_near[i].state == NEAR_ASKING && age_ms(now_ms(), g_near[i].t) >= 10000) {
    g_near[i].t = now_ms();   /* a resolver that never answered: asked again */
    ask = 1;
  }
  mutex_unlock(&g_near_mx);
  if (ask) {
    char *h = strdup(host);
    if (!h || thread_spawn(near_thread, h, 256 * 1024) != 0) { free(h); near_set(host, NEAR_NO, NULL); return 0; }
  }
  uint64_t end = now_ms() + NEAR_WAIT_MS;
  for (;;) {
    int st = NEAR_NONE;
    mutex_lock(&g_near_mx);
    i = near_slot(host, 0);
    if (i >= 0) { st = g_near[i].state; if (st == NEAR_ADDR) snprintf(out, cap, "%s", g_near[i].addr); }
    mutex_unlock(&g_near_mx);
    if (st != NEAR_ASKING) return st == NEAR_ADDR;
    if (now_ms() >= end) return 0;
    sleep_ms(5);
  }
}

/* That address got nowhere: encrypted DNS's for NEAR_TTL_MS. */
static void near_failed(const char *host) { near_set(host, NEAR_BAD, NULL); }

/* ── names on the ad and tracker list (adblock.h) ────────────────────────
 * A connection to a listed name is accepted and then ended inside it, never
 * refused at the proxy step. A browser takes a refusal there for a broken
 * proxy: Chromium falls over to the next entry of the PAC (the plain "SOCKS"
 * one, for which it looks names up through the system's DNS) and avoids this
 * one for five minutes, and on a desktop whose PAC ends in DIRECT it goes
 * around Shroudly altogether. So the proxy step succeeds, and then a TLS
 * client gets a fatal unrecognized_name alert (Chromium shows
 * ERR_SSL_UNRECOGNIZED_NAME_ALERT, not a proxy failure), an HTTP one
 * "403 Forbidden", anything else the end of the connection. Nothing goes to
 * the network for it: no lookup, no connection. buf holds the client's first
 * payload (flen bytes), or flen < 0 when the proxy step is still to be
 * answered and nothing has been read. */
/* A connection refused by name: by the ad and tracker list (counted
 * there), or by the user's own blocks (conns.h, counted in its list). */
static void refuse_named(sock_t client, socks_req *rq, uint8_t *buf, int flen, int ad, const char *name) {
  if (ad) { adblock_count(); conns_ad(name); }
  if (flen < 0) {
    if (socks_reply(client, rq, 1) != 0) return;
    flen = first_payload(client, SOCK_INVALID, rq, buf, RELAY_BUF);
  }
  if (flen <= 0) return;
  if (buf[0] == 0x16) {
    static const uint8_t alert[] = { 0x15, 0x03, 0x01, 0x00, 0x02, 0x02, 0x70 };
    sock_send_all(client, alert, sizeof(alert), 0);
  } else if (http_is_request(buf, (size_t)flen)) {
    send_str(client, "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
  }
}
static void adblock_refuse(sock_t client, socks_req *rq, uint8_t *buf, int flen, const char *name) { refuse_named(client, rq, buf, flen, 1, name); }
static void user_refuse(sock_t client, socks_req *rq, uint8_t *buf, int flen) { refuse_named(client, rq, buf, flen, 0, NULL); }

/* ── the user's own server (--upstream-file) ─────────────────────────────
 * Every connection to a name goes through it: a SOCKS5 server (the name sent
 * as a name, so it looks the name up) or an HTTP proxy (CONNECT). No
 * technique and no lookup of ours on the way there: the server is the way
 * out, often one inside the country whose own connection to the world still
 * works when the country's is cut. Addresses on this computer and the local
 * network keep going straight. */

static const char B64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
static void b64(const uint8_t *in, size_t n, char *out) {
  size_t o = 0;
  for (size_t i = 0; i < n; i += 3) {
    uint32_t v = (uint32_t)in[i] << 16 | (i + 1 < n ? (uint32_t)in[i + 1] << 8 : 0) | (i + 2 < n ? in[i + 2] : 0);
    out[o++] = B64[v >> 18 & 63]; out[o++] = B64[v >> 12 & 63];
    out[o++] = i + 1 < n ? B64[v >> 6 & 63] : '=';
    out[o++] = i + 2 < n ? B64[v & 63] : '=';
  }
  out[o] = 0;
}

/* One line said now and then, not one per connection. `why`: one of the
 * fixed reasons below (nothing to escape). */
/* A server to go through: the user's own (--upstream-file) or the last way
 * out (--fallback-file), each with its own line in the log. */
typedef struct {
  int kind;               /* 1: SOCKS5, 2: HTTP CONNECT */
  const char *host;
  uint16_t port;
  const char *user, *pass;
  int fallback;
} proxy_ref;

static proxy_ref upstream_ref(void) {
  proxy_ref r = { g_cfg.upstream_kind, g_cfg.upstream_host, g_cfg.upstream_port, g_cfg.upstream_user, g_cfg.upstream_pass, 0 };
  return r;
}
static proxy_ref fallback_ref(void) {
  proxy_ref r = { g_cfg.fallback_kind, g_cfg.fallback_host, g_cfg.fallback_port, g_cfg.fallback_user, g_cfg.fallback_pass, 1 };
  return r;
}

/* When the last way out last carried a connection (0: not yet). */
static atomic_uint_fast64_t g_fb_ok_at = 0;
/* Whether the last way out listens on this computer (Tor started and kept
 * running by the app), looked at most once every two seconds. */
static atomic_uint_fast64_t g_fb_seen_at = 0;
static atomic_int g_fb_seen = 0;
static int fallback_listening(void) {
  if (!g_cfg.fallback_kind) return 0;
  uint64_t now = now_ms(), t = atomic_load(&g_fb_seen_at);
  if (t && age_ms(now, t) < 2000) return atomic_load(&g_fb_seen);
  atomic_store(&g_fb_seen_at, now);
  int fam = 0;
  dial_info di;
  sock_t s = dial_proxy(g_cfg.fallback_host, g_cfg.fallback_port, 0, 0, 0, &fam, &di);
  int yes = s != SOCK_INVALID;
  if (yes) sock_close(s);
  atomic_store(&g_fb_seen, yes);
  return yes;
}
/* Worth going to rather than waiting out a silent ladder's late answer
 * (RACE_FB_MS): it carried something lately, or it is there now (issue
 * #77: Tor ready, nothing carried yet, used to mean a 30 s wait). */
static int fallback_alive(void) {
  uint64_t t = atomic_load(&g_fb_ok_at);
  if (t && age_ms(now_ms(), t) < 10 * 60 * 1000) return 1;
  return fallback_listening();
}

/* ,"chosen":1 on what is told of a name the user sends through Tor (TOR, or
 * a program they picked: t_fb_chosen), so that the app does not say nothing
 * else opened it: nothing else was tried. */
static _Thread_local int t_fb_chosen;
static const char *fb_chosen(const char *host) {
  return t_fb_chosen || (host && host[0] && conns_tor(host)) ? ",\"chosen\":1" : "";
}

static void proxy_report(const proxy_ref *x, const char *why, const char *host) {
  static atomic_uint_fast64_t last[2] = { 0, 0 };
  int i = x->fallback ? 1 : 0;
  uint64_t t = now_ms(), prev = atomic_load(&last[i]);
  if (prev && t - prev < 30000) return;
  atomic_store(&last[i], t);
  /* The last way out: the name that needed it too, so the app can say which
   * site asks for it (it asks the user before Tor first starts). */
  if (x->fallback && host && host[0]) {
    char h[256];
    json_host(h, sizeof(h), host);
    engine_printf("{\"type\":\"fallback\",\"ok\":0,\"why\":\"%s\",\"host\":\"%s\"%s}\n", why, h, fb_chosen(host));
  } else {
    engine_printf("{\"type\":\"%s\",\"ok\":0,\"why\":\"%s\"}\n", x->fallback ? "fallback" : "upstream", why);
  }
}

/* Set by proxy_open once the server greeted us (it spoke SOCKS / took the
 * CONNECT), so a failure after that is the server not reaching the site,
 * not a server that is not there (via_fallback, fbmiss_note). */
static _Thread_local int t_proxy_greeted;
/* Set by proxy_open when the server, having greeted us, broke off before
 * its answer and before its time was up: it went away (Tor started again
 * over a new network, or stopped), which says nothing about the site. */
static _Thread_local int t_proxy_gone;
/* Set by proxy_open when the server answered that the site cannot be
 * reached (a SOCKS reply other than success, an HTTP status other than 200). */
static _Thread_local int t_proxy_said;

/* SOCKS5's greeting on s, and the user name and password when the server
 * asks for them. 0: it took us. 1: it spoke SOCKS and turned us away (said
 * through proxy_report). -1: it did not speak SOCKS, or broke off. */
static int socks5_hello(sock_t s, const proxy_ref *x, const char *host) {
  uint8_t b[600];
  int auth = x->user[0] != 0;
  uint8_t hello[4] = { 5, (uint8_t)(auth ? 2 : 1), 0, 2 };
  if (sock_send_all(s, hello, auth ? 4 : 3, 0) != 0 || recv_exact(s, b, 2) != 0 || b[0] != 5) return -1;
  t_proxy_greeted = 1;
  if (b[1] == 2 && auth) {
    size_t ul = strlen(x->user), pl = strlen(x->pass), k = 0;
    b[k++] = 1; b[k++] = (uint8_t)ul; memcpy(b + k, x->user, ul); k += ul;
    b[k++] = (uint8_t)pl; memcpy(b + k, x->pass, pl); k += pl;
    int sent = sock_send_all(s, b, k, 0);
    memset(b, 0, sizeof(b));
    if (sent != 0 || recv_exact(s, b, 2) != 0 || b[1] != 0) { proxy_report(x, "refused the user name or password", host); return 1; }
  } else if (b[1] != 0) {
    proxy_report(x, b[1] == 2 ? "asks for a user name and password" : "refused the connection", host);
    return 1;
  }
  return 0;
}

/* Connected to host:port through server x, or SOCK_INVALID. */
static sock_t proxy_open(const proxy_ref *x, const char *host, uint16_t port) {
  int fam = 0;
  dial_info di;
  sock_t s = dial_proxy(x->host, x->port, g_cfg.prefer_ipv6, 0, 0, &fam, &di);
  if (s == SOCK_INVALID) { proxy_report(x, "does not answer", host); return SOCK_INVALID; }
  /* Tor through bridges takes longer to reach a site than a server of the
   * user's own (Russia: webtunnel or meek, a new circuit): 15 s cut it off,
   * every time, and nothing went through it. */
  int wait_ms = x->fallback ? 45000 : 15000;
  sock_set_timeouts(s, wait_ms);
  uint64_t t0 = now_ms();
  int greeted = 0;
  sock_set_nodelay(s, 1);
  size_t hl = strlen(host);
  if (hl > 255 || !name_clean(host, hl)) { sock_close(s); return SOCK_INVALID; }
  uint8_t b[600];
  if (x->kind == 1) {
    int h = socks5_hello(s, x, host);
    if (h < 0) goto bad;
    greeted = 1;
    if (h > 0) goto quiet;
    size_t k = 0;
    b[k++] = 5; b[k++] = 1; b[k++] = 0;
    struct in_addr a4; struct in6_addr a6;
    if (inet_pton(AF_INET, host, &a4) == 1) { b[k++] = 1; memcpy(b + k, &a4, 4); k += 4; }
    else if (inet_pton(AF_INET6, host, &a6) == 1) { b[k++] = 4; memcpy(b + k, &a6, 16); k += 16; }
    else { b[k++] = 3; b[k++] = (uint8_t)hl; memcpy(b + k, host, hl); k += hl; }
    b[k++] = (uint8_t)(port >> 8); b[k++] = (uint8_t)port;
    if (sock_send_all(s, b, k, 0) != 0 || recv_exact(s, b, 4) != 0 || b[0] != 5) goto bad;
    if (b[1] != 0) { t_proxy_said = 1; sock_close(s); return SOCK_INVALID; }   /* the site, not the server */
    int rest = b[3] == 1 ? 4 : b[3] == 4 ? 16 : -1;
    if (rest < 0 && b[3] == 3) { if (recv_exact(s, b, 1) != 0) goto bad; rest = b[0]; }
    if (rest < 0 || recv_exact(s, b, rest + 2) != 0) goto bad;
  } else {
    /* The name twice (255 each) and a user name and password of 255 bytes
     * each in base64 come to about 1300 bytes. */
    char req[2048];
    int is6 = strchr(host, ':') != NULL;
    int n = snprintf(req, sizeof(req), "CONNECT %s%s%s:%u HTTP/1.1\r\nHost: %s%s%s:%u\r\n",
                     is6 ? "[" : "", host, is6 ? "]" : "", port, is6 ? "[" : "", host, is6 ? "]" : "", port);
    if (x->user[0]) {
      char cred[520], enc[700];
      int cl = snprintf(cred, sizeof(cred), "%s:%s", x->user, x->pass);
      b64((const uint8_t *)cred, (size_t)cl, enc);
      n += snprintf(req + n, sizeof(req) - (size_t)n, "Proxy-Authorization: Basic %s\r\n", enc);
      memset(cred, 0, sizeof(cred));
      memset(enc, 0, sizeof(enc));
    }
    n += snprintf(req + n, sizeof(req) - (size_t)n, "\r\n");
    int sent = sock_send_all(s, (const uint8_t *)req, (size_t)n, 0);
    memset(req, 0, sizeof(req));
    if (sent != 0) goto bad;
    /* The answer's head, a byte at a time: nothing of the site's after it.
     * To its end, however many headers the proxy adds: what was left of them
     * would be read as the site's first bytes. Only its start is kept. */
    size_t got = 0;
    uint32_t tail = 0;
    for (;;) {
      uint8_t ch;
      if (got >= 16384 || recv_exact(s, &ch, 1) != 0) goto bad;
      if (got < sizeof(b) - 1) b[got] = ch;
      got++;
      tail = (tail << 8) | ch;
      if (tail == 0x0d0a0d0au) break;
    }
    b[got < sizeof(b) - 1 ? got : sizeof(b) - 1] = 0;
    int code = 0;
    if (sscanf((const char *)b, "HTTP/1.%*d %d", &code) != 1) goto bad;
    if (code == 407) { proxy_report(x, "asks for a user name and password", host); goto quiet; }
    if (code != 200) { t_proxy_said = 1; sock_close(s); return SOCK_INVALID; }
  }
  sock_set_timeouts(s, 0);
  if (x->fallback) atomic_store(&g_fb_ok_at, now_ms());
  return s;
bad:
  /* It spoke SOCKS, then gave no answer to the site in time (or broke off):
   * slow, not a server of another protocol. Broken off well before its time
   * is up: the server went away (t_proxy_gone). */
  if (greeted && age_ms(now_ms(), t0) + 2000 < (uint64_t)wait_ms) t_proxy_gone = 1;
  proxy_report(x, greeted ? "did not reach the site in time" : "does not speak the protocol chosen", host);
quiet:
  sock_close(s);
  return SOCK_INVALID;
}

/* ── datagrams through the user's own server ──────────────────────────────
 * With a SOCKS5 server of the user's own (or Shroudly's own Shadowsocks,
 * VLESS or Trojan client in front of one, which answers the same way), an
 * association's datagrams go through it too: SOCKS5 UDP ASSOCIATE (RFC 1928
 * section 7) there, and each datagram, already in its format, sent on to the
 * relay it names. Calls and games then leave from the server, as every site
 * does: where a network blocks calls but not messages (WhatsApp in the UAE),
 * calls work once there is a server abroad. A server that turns the command
 * down (many SOCKS5 servers take no UDP; an HTTP one cannot) leaves them
 * going straight, as before, for this run; said once ("upstream_udp"). */
static atomic_int g_up_udp_no = 0;
static atomic_int g_up_udp_told = 0;
#define UP_UDP_RETRY_MS 30000

/* A server that takes the command and then carries nothing (its relay's
 * port closed by a firewall, a local client in front of a server without
 * UDP): not one datagram back after UP_UDP_SILENT_N sent over
 * UP_UDP_SILENT_MS. Datagrams then go as before for this run, said once
 * ("upstream_udp", "why":"silent"). One answer ever and it is not asked. */
#define UP_UDP_SILENT_N 20
#define UP_UDP_SILENT_MS 10000
static atomic_int g_up_udp_heard = 0;
static atomic_int g_up_udp_sent = 0;
static _Atomic uint64_t g_up_udp_first = 0;

static void udp_up_note(int heard) {
  if (atomic_load(&g_up_udp_heard)) return;
  if (heard) { atomic_store(&g_up_udp_heard, 1); return; }
  uint64_t t = now_ms(), zero = 0;
  atomic_compare_exchange_strong(&g_up_udp_first, &zero, t);
  if (atomic_fetch_add(&g_up_udp_sent, 1) + 1 < UP_UDP_SILENT_N) return;
  if (age_ms(t, atomic_load(&g_up_udp_first)) < UP_UDP_SILENT_MS) return;
  if (atomic_exchange(&g_up_udp_no, 1) == 0)
    engine_printf("{\"type\":\"upstream_udp\",\"ok\":0,\"why\":\"silent\"}\n");
}

/* The relays the server named, but for this computer's own (Shroudly's
 * local client): each said once ("upstream_relay", its address), so Advanced
 * mode's UDP gate leaves the engine's own datagrams to it alone. */
#define UP_RELAYS 8
static struct { int v6; uint8_t a[16]; } g_up_relays[UP_RELAYS];
static int g_up_nrelays = 0;
static mutex_t g_up_relay_mx;

static void up_relay_seen(const struct sockaddr_storage *to) {
  int v6 = to->ss_family == AF_INET6;
  const uint8_t *a = v6 ? (const uint8_t *)&((const struct sockaddr_in6 *)to)->sin6_addr
                        : (const uint8_t *)&((const struct sockaddr_in *)to)->sin_addr;
  if (v6 ? (a[0] == 0 && memcmp(a, "\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\1", 16) == 0) : a[0] == 127) return;
  int fresh = 1;
  mutex_lock(&g_up_relay_mx);
  for (int i = 0; i < g_up_nrelays && fresh; i++)
    if (g_up_relays[i].v6 == v6 && memcmp(g_up_relays[i].a, a, v6 ? 16 : 4) == 0) fresh = 0;
  if (fresh) {
    int k = g_up_nrelays < UP_RELAYS ? g_up_nrelays++ : UP_RELAYS - 1;
    g_up_relays[k].v6 = v6;
    memset(g_up_relays[k].a, 0, 16);
    memcpy(g_up_relays[k].a, a, v6 ? 16 : 4);
  }
  mutex_unlock(&g_up_relay_mx);
  if (fresh) {
    char t[64];
    if (inet_ntop(v6 ? AF_INET6 : AF_INET, a, t, sizeof t))
      engine_printf("{\"type\":\"upstream_relay\",\"addr\":\"%s\"}\n", t);
  }
}

static int up_relay_is(const sudp_dst *d) {
  if (d->atyp == 3) return 0;
  int v6 = d->atyp == 4, hit = 0;
  mutex_lock(&g_up_relay_mx);
  for (int i = 0; i < g_up_nrelays && !hit; i++)
    if (g_up_relays[i].v6 == v6 && memcmp(g_up_relays[i].a, d->addr, v6 ? 16 : 4) == 0) hit = 1;
  mutex_unlock(&g_up_relay_mx);
  return hit;
}

/* An association there: its control connection (it lives as long as that
 * does), the relay in *to. SOCK_INVALID when none; *refused when the server
 * answered that it does not take the command. */
static sock_t upstream_udp_open(struct sockaddr_storage *to, socklen_t *tl, int *refused) {
  proxy_ref x = upstream_ref();
  *refused = 0;
  int fam = 0;
  dial_info di;
  sock_t s = dial_proxy(x.host, x.port, g_cfg.prefer_ipv6, 0, 0, &fam, &di);
  if (s == SOCK_INVALID) return SOCK_INVALID;
  sock_set_timeouts(s, 10000);
  sock_set_nodelay(s, 1);
  uint8_t b[300];
  /* Datagrams will come from a socket not bound yet: 0.0.0.0:0, any. */
  static const uint8_t rq[10] = { 5, 3, 0, 1, 0, 0, 0, 0, 0, 0 };
  if (socks5_hello(s, &x, "") != 0) goto bad;
  if (sock_send_all(s, rq, sizeof(rq), 0) != 0 || recv_exact(s, b, 4) != 0 || b[0] != 5) goto bad;
  if (b[1] != 0) { *refused = 1; goto bad; }
  memset(to, 0, sizeof(*to));
  int unspec = 0;
  if (b[3] == 1) {
    if (recv_exact(s, b + 4, 6) != 0) goto bad;
    struct sockaddr_in *a = (struct sockaddr_in *)to;
    a->sin_family = AF_INET;
    memcpy(&a->sin_addr, b + 4, 4);
    a->sin_port = htons((uint16_t)(b[8] << 8 | b[9]));
    unspec = a->sin_addr.s_addr == 0;
    *tl = sizeof(*a);
  } else if (b[3] == 4) {
    if (recv_exact(s, b + 4, 18) != 0) goto bad;
    struct sockaddr_in6 *a = (struct sockaddr_in6 *)to;
    static const uint8_t zero[16] = { 0 };
    a->sin6_family = AF_INET6;
    memcpy(&a->sin6_addr, b + 4, 16);
    a->sin6_port = htons((uint16_t)(b[20] << 8 | b[21]));
    unspec = memcmp(b + 4, zero, 16) == 0;
    *tl = sizeof(*a);
  } else if (b[3] == 3) {
    /* A name: the server's own address, as below, with its port. */
    if (recv_exact(s, b, 1) != 0 || recv_exact(s, b + 1, (size_t)b[0] + 2) != 0) goto bad;
    uint16_t port = (uint16_t)(b[1 + b[0]] << 8 | b[2 + b[0]]);
    to->ss_family = AF_INET;
    ((struct sockaddr_in *)to)->sin_port = htons(port);
    unspec = 1;
  } else goto bad;
  /* No address (most servers say 0.0.0.0): the server's own, as the control
   * connection reached it. */
  if (unspec) {
    struct sockaddr_storage peer; socklen_t pl = sizeof(peer);
    uint16_t port = to->ss_family == AF_INET6 ? ((struct sockaddr_in6 *)to)->sin6_port : ((struct sockaddr_in *)to)->sin_port;
    if (getpeername(s, (struct sockaddr *)&peer, &pl) != 0) goto bad;
    *to = peer; *tl = pl;
    if (to->ss_family == AF_INET6) ((struct sockaddr_in6 *)to)->sin6_port = port;
    else ((struct sockaddr_in *)to)->sin_port = port;
  }
  if ((to->ss_family == AF_INET6 ? ((struct sockaddr_in6 *)to)->sin6_port : ((struct sockaddr_in *)to)->sin_port) == 0) goto bad;
  sock_set_timeouts(s, 0);
  return s;
bad:
  sock_close(s);
  return SOCK_INVALID;
}

static void udp_up_close(udp_assoc *u) {
  sock_close(u->up_ctl); sock_close(u->up_udp);
  u->up_ctl = u->up_udp = SOCK_INVALID;
}

/* Whether this association's datagrams go through the user's own server: an
 * association there already, or one had now (at most every UP_UDP_RETRY_MS
 * after one could not be). */
static int udp_up_ready(udp_assoc *u) {
  if (g_cfg.upstream_kind != 1 || atomic_load(&g_up_udp_no)) return 0;
  if (u->up_udp != SOCK_INVALID) return 1;
  uint64_t t = now_ms();
  if (u->up_t && age_ms(t, u->up_t) < UP_UDP_RETRY_MS) return 0;
  u->up_t = t;
  struct sockaddr_storage to; socklen_t tl = 0; int refused = 0;
  sock_t c = upstream_udp_open(&to, &tl, &refused);
  if (c == SOCK_INVALID) {
    if (refused && atomic_exchange(&g_up_udp_no, 1) == 0)
      engine_printf("{\"type\":\"upstream_udp\",\"ok\":0}\n");
    return 0;
  }
  sock_t d = udp_socket(to.ss_family);
  if (d == SOCK_INVALID || connect(d, (struct sockaddr *)&to, tl) != 0) {
    sock_close(c); sock_close(d);
    return 0;
  }
  u->up_ctl = c; u->up_udp = d;
  up_relay_seen(&to);
  if (atomic_exchange(&g_up_udp_told, 1) == 0) engine_printf("{\"type\":\"upstream_udp\",\"ok\":1}\n");
  return 1;
}

static sock_t upstream_open(const char *host, uint16_t port) {
  proxy_ref x = upstream_ref();
  return proxy_open(&x, host, port);
}

/* A name, or an address that is not on this computer or its network. */
static int upstream_carries(const char *host) {
  struct in_addr a4; struct in6_addr a6;
  if (inet_pton(AF_INET, host, &a4) == 1) {
    uint32_t v = ntohl(a4.s_addr);
    if ((v >> 24) == 127 && g_cfg.raw_local) return 1;   /* tests: their stand-ins are on loopback */
    return !((v >> 24) == 10 || (v >> 24) == 127 || (v >> 16) == 0xC0A8 || (v >> 20) == 0xAC1 || (v >> 16) == 0xA9FE || v == 0);
  }
  if (inet_pton(AF_INET6, host, &a6) == 1) {
    return !(IN6_IS_ADDR_LOOPBACK(&a6) || IN6_IS_ADDR_LINKLOCAL(&a6) || (a6.s6_addr[0] & 0xFE) == 0xFC);
  }
  return !doh_local_name(host);
}

/* Where a connection asked for by someone else (public_only) goes through
 * the user's own server: to an address on the internet, looked up here and
 * handed over as that address. By name, the server would look it up itself,
 * and a name that leads to 127.0.0.1 (127.0.0.1.nip.io) was a way to what
 * runs on the server, or on its network. 0, or -1: nowhere. */
static int public_target(const char *host, uint16_t port, char *at, size_t cap) {
  struct sockaddr_storage ss; socklen_t sl = 0;
  memset(&ss, 0, sizeof(ss));
  struct sockaddr_in *a4 = (struct sockaddr_in *)&ss; struct sockaddr_in6 *a6 = (struct sockaddr_in6 *)&ss;
  if (inet_pton(AF_INET, host, &a4->sin_addr) == 1) ss.ss_family = AF_INET;
  else if (inet_pton(AF_INET6, host, &a6->sin6_addr) == 1) ss.ss_family = AF_INET6;
  else if (udp_resolve(host, port, &ss, &sl) != 0) return -1;
  if (!dst_public(&ss)) return -1;
  return inet_ntop(ss.ss_family, ss.ss_family == AF_INET ? (void *)&a4->sin_addr : (void *)&a6->sin6_addr, at, (socklen_t)cap) ? 0 : -1;
}

/* The same for the last way out: whether it may be given host for this
 * connection. By its name then (a name's address here may be the network's
 * false one, which is why it goes there); Tor itself connects to no private
 * address. */
static int public_may(const socks_req *rq, const char *host) {
  char at[INET6_ADDRSTRLEN];
  return !rq->public_only || public_target(host, rq->port, at, sizeof(at)) == 0;
}

static void via_upstream(sock_t client, socks_req *rq, uint8_t *first) {
  const char *target = rq->host;
  char at[INET6_ADDRSTRLEN];
  conns_route(t_conn, CONN_SERVER);
  proto_info pi;
  int flen = -1;
  memset(&pi, 0, sizeof(pi));
  /* The system's DNS gave a block page: the name meant is in the first
   * payload, and the server looks it up. */
  if (rq->blockpage) {
    if (socks_reply(client, rq, 1) != 0) return;
    flen = first_payload(client, SOCK_INVALID, rq, first, RELAY_BUF);
    if (flen > 0) proto_inspect(first, (size_t)flen, &pi);
    if (pi.host[0]) target = pi.host;
  }
  if (rq->public_only) {
    if (public_target(target, rq->port, at, sizeof(at)) != 0) { if (!rq->blockpage) socks_reply(client, rq, 0); return; }
    target = at;
  }
  sock_t up = upstream_open(target, rq->port);
  if (up == SOCK_INVALID) { if (!rq->blockpage) socks_reply(client, rq, 0); return; }
  if (!rq->blockpage && socks_reply(client, rq, 1) != 0) { sock_close(up); return; }
  if (flen > 0 && sock_send_all(up, first, (size_t)flen, 0) != 0) { sock_close(up); return; }
  if (rq->head && rq->head_len > 0 && sock_send_all(up, (const uint8_t *)rq->head, (size_t)rq->head_len, 0) != 0) { sock_close(up); return; }
  relay(client, up, NULL);
  sock_close(up);
}

/* A name left as it is (ONLY): connected where the network's own DNS says,
 * no technique, nothing changed. */
static void via_plain(sock_t client, socks_req *rq) {
  int fam = 0;
  dial_info di;
  sock_t up = dial(rq->host, rq->port, g_cfg.prefer_ipv6, 0, 0, &fam, &di);
  if (up == SOCK_INVALID) { socks_reply(client, rq, 0); return; }
  if (socks_reply(client, rq, 1) != 0) { sock_close(up); return; }
  if (rq->head && rq->head_len > 0 && sock_send_all(up, (const uint8_t *)rq->head, (size_t)rq->head_len, 0) != 0) { sock_close(up); return; }
  conns_route(t_conn, CONN_DIRECT);
  relay(client, up, NULL);
  sock_close(up);
}

/* ── the search goes on behind the last way out ──────────────────────────
 * A ladder has one connection's time: the untouched request and four or
 * five techniques on a network that drops without a word, the untouched
 * request alone for a name whose site the last way out carries already
 * (as it was until 2.6.75). Before there was a last way out the browser's next
 * tries carried on down the list (rs_put) until a technique opened the site,
 * and from then on it was fast. With one, the first ladder that ran out
 * handed the name to it and nothing looked any further: where the technique
 * that works comes late in the list (Türk Telekom, Turkcell Superonline) the
 * site stayed on Tor, slow, on a network where nothing needs Tor ("it worked
 * in the old version"). And a moment the network was down sent every name
 * in use there for FB_MS.
 *
 * So while the last way out carries a name it took over from a ladder, the
 * rest of the list is tried behind it, off the app's connection: the app's
 * own first payload again (a ClientHello, or a GET: retry_safe), each
 * technique the ladder did not get to on a connection of its own, the
 * answer judged as a ladder judges it and the connection closed. One that
 * gets through is learned and the name goes back to its own way (fb_drop,
 * "direct"). Nothing found: once more after BG_REST_MS and once after that,
 * then only the untouched request and what is known for the name, which is
 * what a network that is itself again answers. A name the last way out took
 * because no address of it could be reached has no payload: for it, only
 * whether it connects now (BG_REST_ADDR_MS: sooner, since that is what a
 * network down for a moment looks like). A name that found its way back
 * takes the other names of its site with it (fb_drop_site): what opened it
 * is theirs to try (ladder_start), before the last way out again. Never for a name the user sends there (conns_tor)
 * or one the network cuts after it opens (cuts_many): those are not waiting
 * for a technique. At most BG_MAX at a time; a name that finds no room is
 * simply not searched this time. */
#define BG_MAX      6
#define BG_WAIT_MS  2500
#define BG_DIAL_MS  6000
static const int BG_REST_MS[] = { 0, 45 * 1000, 4 * 60 * 1000 };
static const int BG_REST_ADDR_MS[] = { 10 * 1000, 35 * 1000, 4 * 60 * 1000 };   /* no payload: only whether it connects */
/* No address of a name answers and the last way out is not running: it is
 * asked for (started, or the user asked: "Open ... through Tor?") only if
 * the name is still out of reach this long after. A network that went away
 * for a moment makes every name unreachable for a few seconds; on Türk
 * Telekom the question came ten seconds after the Wi-Fi was back, the user
 * said yes, and from then on Tor was started in every session. */
#define BG_ASK_MS 10000
typedef struct {
  int ask;              /* not on the last way out yet: whether it is to be asked for (bg_ask) */
  char fbkey[256];      /* the name the last way out keeps */
  char key[256];        /* the name techniques are learned for */
  char dial_host[256];
  uint16_t port;
  int doh;
  unsigned gen;         /* the engine run it belongs to */
  uint8_t *first;       /* the app's first payload; NULL: only whether it connects */
  int flen;
  uint32_t tried;       /* techniques the ladder itself tried */
  int from;             /* the first it did not get to */
  int pub;              /* asked for by someone else: held to t_public here too */
  int slot;
} bg_job;
static struct { char host[256]; } g_bg[BG_MAX];
static mutex_t g_bg_mx;

static int bg_alive(const bg_job *j) {
  return atomic_load(&g_running) && atomic_load(&g_generation) == j->gen && (j->ask || fb_is(j->fbkey));
}

/* One attempt: 1 answered (or, with no payload, connected), 0 not, -1 no
 * address of it reachable now. */
static int bg_try(const bg_job *j, const proto_info *pi, int c, int *fam) {
  dial_info di;
  sock_t s = dial(j->dial_host, j->port, g_cfg.prefer_ipv6, j->doh, BG_DIAL_MS, fam, &di);
  if (s == SOCK_INVALID) return -1;
  if (!j->first) { sock_close(s); return 1; }
  int ok = 0, rlen = 0;
  uint8_t *work = (uint8_t *)malloc(RELAY_BUF), *rbuf = (uint8_t *)malloc(RELAY_BUF);
  if (work && rbuf) {
    memcpy(work, j->first, (size_t)j->flen);
    if (attempt_send(s, *fam, work, RELAY_BUF, j->flen, pi, c) == 0 && sock_wait_readable(s, BG_WAIT_MS) == 1)
      ok = read_reply(s, pi, rbuf, RELAY_BUF, &rlen, !doh_local_name(j->key) && !ip_literal(j->key)) == ATT_OK;
  }
  free(work); free(rbuf);
  sock_close(s);
  return ok;
}

static void *bg_thread(void *arg) {
  bg_job *j = (bg_job *)arg;
  t_public = j->pub;
  proto_info pi;
  memset(&pi, 0, sizeof(pi));
  if (j->first) proto_inspect(j->first, (size_t)j->flen, &pi);
  int np = strategy_preset_count(), found = 0, made = 0;
  if (j->ask) {
    /* Still no address of it answering a while later: now the last way out
     * is asked for (which starts it, or asks the user). Answering again, it
     * was the network, and nothing is said. */
    for (uint64_t until = now_ms() + BG_ASK_MS; now_ms() < until && bg_alive(j); ) sleep_ms(250);
    int fam = 0;
    if (bg_alive(j) && bg_try(j, &pi, ATT_PLAIN, &fam) != 1 && bg_alive(j) && !fallback_alive()) {
      proxy_ref x = fallback_ref();
      proxy_report(&x, "does not answer", j->fbkey);
    }
    found = 1;   /* nothing more to do for it */
  }
  for (int round = 0; round < 3 && !found; round++) {
    /* In short sleeps: the engine may stop, or the name leave the last way out. */
    for (uint64_t until = now_ms() + (uint64_t)(j->first ? BG_REST_MS[round] : BG_REST_ADDR_MS[round]); now_ms() < until && bg_alive(j); ) sleep_ms(250);
    if (!bg_alive(j)) break;
    int cand[ATT_MAX], n = 0;
    if (!j->first) {
      cand[n++] = ATT_PLAIN;
    } else if (round == 0) {
      unsigned avoid = pi.kind == PROTO_TLS ? (av_get(j->key) | TRAIT_HTTP) : 0;
      for (int k = 0; k < np && n < ATT_MAX; k++) {
        int i = (j->from + k) % np;
        if (i < 32 && ((j->tried >> i) & 1u)) continue;
        if (preset_fits(i, avoid)) cand[n++] = i;
      }
    } else {
      int from, learned, inherited, stale, site_from;
      ladder_start(j->key, 0, &from, &learned, &inherited, &stale, &site_from);
      cand[n++] = ATT_PLAIN;
      if (learned >= 0 && learned < np) cand[n++] = learned;
    }
    for (int a = 0; a < n && !found && bg_alive(j); a++) {
      int fam = 0;
      int r = bg_try(j, &pi, cand[a], &fam);
      if (r < 0) break;                      /* not reachable now: this round is over */
      made++;
      if (r != 1) continue;
      found = 1;
      int c = cand[a];
      if (j->first && c >= 0) {
        hs_put(j->key, c);
        report("bypass", j->key, strategy_preset(c)->name, made, fam, NULL);
      }
      rs_drop(j->key);
      cool_drop(j->key);
      fb_drop(j->fbkey);
      if (j->first) fb_drop_site(j->fbkey);
      char h[256];
      json_host(h, sizeof(h), j->fbkey);
      engine_printf("{\"type\":\"direct\",\"host\":\"%s\",\"strategy\":\"%s\"}\n",
                    h, j->first && c >= 0 ? strategy_preset(c)->name : "");
    }
  }
  mutex_lock(&g_bg_mx);
  g_bg[j->slot].host[0] = 0;
  mutex_unlock(&g_bg_mx);
  free(j->first);
  free(j);
  return NULL;
}

/* Start the search for a name the last way out has just taken over. first:
 * the app's first payload (copied), or NULL with flen 0. ask: instead, a
 * name no address of answers while the last way out is not running (see
 * BG_ASK_MS). */
static void bg_start(const char *fbkey, const char *key, const char *dial_host, uint16_t port, int doh,
                     const uint8_t *first, int flen, uint32_t tried, int from, int ask) {
  if (!fbkey[0] || strlen(fbkey) >= sizeof(g_bg[0].host) || (!ask && (conns_tor(fbkey) || cuts_many(fbkey)))) return;
  if (first && flen > 0) {
    proto_info pi;
    proto_inspect(first, (size_t)flen, &pi);
    if (pi.kind == PROTO_UNKNOWN || !retry_safe(&pi, first, flen)) return;
  }
  bg_job *j = (bg_job *)calloc(1, sizeof(*j));
  if (!j) return;
  if (first && flen > 0) {
    j->first = (uint8_t *)malloc((size_t)flen);
    if (!j->first) { free(j); return; }
    memcpy(j->first, first, (size_t)flen);
    j->flen = flen;
  }
  snprintf(j->fbkey, sizeof(j->fbkey), "%s", fbkey);
  snprintf(j->key, sizeof(j->key), "%s", key && key[0] ? key : fbkey);
  snprintf(j->dial_host, sizeof(j->dial_host), "%s", dial_host);
  j->port = port; j->doh = doh; j->tried = tried; j->from = from < 0 ? 0 : from; j->ask = ask; j->pub = t_public;
  j->gen = atomic_load(&g_generation);
  j->slot = -1;
  mutex_lock(&g_bg_mx);
  for (int i = 0; i < BG_MAX; i++) if (g_bg[i].host[0] && strcmp(g_bg[i].host, fbkey) == 0) { j->slot = -2; break; }
  for (int i = 0; i < BG_MAX && j->slot == -1; i++) if (!g_bg[i].host[0]) { j->slot = i; snprintf(g_bg[i].host, sizeof(g_bg[i].host), "%s", fbkey); }
  mutex_unlock(&g_bg_mx);
  if (j->slot >= 0 && thread_spawn(bg_thread, j, 256 * 1024) == 0) return;
  if (j->slot >= 0) { mutex_lock(&g_bg_mx); g_bg[j->slot].host[0] = 0; mutex_unlock(&g_bg_mx); }
  /* No room to look again later: said now, as it always was. */
  if (ask && j->slot == -1 && !fallback_alive()) { proxy_ref x = fallback_ref(); proxy_report(&x, "does not answer", fbkey); }
  free(j->first);
  free(j);
}

static void bg_search(const char *fbkey, const char *key, const char *dial_host, uint16_t port, int doh,
                      const uint8_t *first, int flen, uint32_t tried, int from) {
  bg_start(fbkey, key, dial_host, port, doh, first, flen, tried, from, 0);
}

/* ── the last way out (--fallback-file) ──────────────────────────────────
 * Only where it may be used: set, the user's own server not (that one
 * carries everything already), and a destination off this computer and its
 * network. */
/* Public DNS resolvers, by name and by address (the ones Shroudly's own
 * encrypted DNS goes to through the engine, and the well-known ones apps and
 * browsers use). Never the last way out's: a resolver that cannot be reached
 * has others beside it, and lookups through Tor would make every site slow.
 * It was asked for all the same: "Open cloudflare-dns.com through Tor?" on
 * Türk Telekom the moment the phone changed network, and Tor started for
 * 194.242.2.2 in Iran, both of them Shroudly's own lookups. A name matches
 * itself and the names under it. */
static const char *const DNS_RESOLVERS[] = {
  "cloudflare-dns.com", "one.one.one.one", "dns.google", "dns.quad9.net", "adguard-dns.com", "dns.adguard.com",
  "doh.opendns.com", "dns.opendns.com", "doh.sb", "dns.sb", "dns.mullvad.net", "dns.nextdns.io",
  "1.1.1.1", "1.0.0.1", "162.159.36.1", "162.159.46.1", "104.16.248.249", "104.16.249.249",
  "8.8.8.8", "8.8.4.4", "9.9.9.9", "149.112.112.112", "94.140.14.140", "94.140.14.141", "94.140.14.14", "94.140.15.15",
  "208.67.222.222", "208.67.220.220", "185.222.222.222", "45.11.45.11", "194.242.2.2",
  "2606:4700:4700::1111", "2606:4700:4700::1001", "2001:4860:4860::8888", "2001:4860:4860::8844",
  "2620:fe::fe", "2a10:50c0::1:ff", "2620:119:35::35",
};
/* Equal, ASCII letters in either case (strcasecmp is not in every C library
 * the engine is built with: Windows on ARM has none). */
static int same_ci(const char *a, const char *b) {
  for (; *a && *b; a++, b++) if (tolower((unsigned char)*a) != tolower((unsigned char)*b)) return 0;
  return *a == *b;
}
static int dns_resolver(const char *h) {
  size_t hl = strlen(h);
  for (size_t i = 0; i < sizeof(DNS_RESOLVERS) / sizeof(DNS_RESOLVERS[0]); i++) {
    const char *r = DNS_RESOLVERS[i];
    size_t rl = strlen(r);
    if (hl == rl && same_ci(h, r)) return 1;
    if (hl > rl && h[hl - rl - 1] == '.' && !strchr(r, ':') && !isdigit((unsigned char)r[rl - 1]) && same_ci(h + hl - rl, r)) return 1;
  }
  return 0;
}

static int fallback_ok(const char *host) {
  return g_cfg.fallback_kind && !g_cfg.upstream_kind && host[0] && upstream_carries(host) && !dns_resolver(host);
}

/* ── names the last way out does not reach ───────────────────────────────
 * Tor running, but not reaching a name (it took the request, then no answer
 * from the site within its 45 s, or said the site is out of reach): a name
 * the network keeps cutting, or the user sends through Tor, waited those
 * 45 s on every connection before going the usual way, and an app gave up
 * first (India, Airtel: Roblox Studio stuck at "Setting up server", its
 * realtime-signalr.roblox.com sent to a Tor that never reached it, 16
 * connections, not a byte). After FBMISS_N such misses within FBMISS_WIN_MS
 * the name goes the usual way at once for FBMISS_REST_MS; one carried
 * clears it. */
#define FBMISS_SLOTS   64
#define FBMISS_N       2
#define FBMISS_WIN_MS  (10 * 60 * 1000)
#define FBMISS_REST_MS (10 * 60 * 1000)
static struct { char host[256]; int n; uint64_t t, rest_until; } g_fbmiss[FBMISS_SLOTS];
static mutex_t g_fbmiss_mx;

static void fbmiss_note(const char *h) {
  if (!h || !h[0] || strlen(h) >= sizeof(g_fbmiss[0].host)) return;
  int told = 0;
  mutex_lock(&g_fbmiss_mx);
  uint64_t now = now_ms();
  int slot = 0, had = 0;
  for (int i = 0; i < FBMISS_SLOTS; i++) {
    if (g_fbmiss[i].host[0] && strcmp(g_fbmiss[i].host, h) == 0) { slot = i; had = 1; break; }
    if (g_fbmiss[i].t < g_fbmiss[slot].t) slot = i;
  }
  if (!had || age_ms(now, g_fbmiss[slot].t) >= FBMISS_WIN_MS) {
    snprintf(g_fbmiss[slot].host, sizeof(g_fbmiss[slot].host), "%s", h);
    g_fbmiss[slot].n = 0; g_fbmiss[slot].rest_until = 0;
  }
  g_fbmiss[slot].n++;
  g_fbmiss[slot].t = now;
  if (g_fbmiss[slot].n >= FBMISS_N && now >= g_fbmiss[slot].rest_until) {
    g_fbmiss[slot].rest_until = now + FBMISS_REST_MS;
    told = 1;
  }
  mutex_unlock(&g_fbmiss_mx);
  if (told) {
    char hh[256];
    json_host(hh, sizeof(hh), h);
    engine_printf("{\"type\":\"fallback_skip\",\"host\":\"%s\",\"min\":%d}\n", hh, FBMISS_REST_MS / 60000);
  }
}

static int fbmiss_skip(const char *h) {
  int yes = 0;
  mutex_lock(&g_fbmiss_mx);
  uint64_t now = now_ms();
  for (int i = 0; i < FBMISS_SLOTS; i++)
    if (g_fbmiss[i].host[0] && strcmp(g_fbmiss[i].host, h) == 0) { yes = now < g_fbmiss[i].rest_until; break; }
  mutex_unlock(&g_fbmiss_mx);
  return yes;
}

static void fbmiss_forget(void) {
  mutex_lock(&g_fbmiss_mx);
  memset(g_fbmiss, 0, sizeof(g_fbmiss));
  mutex_unlock(&g_fbmiss_mx);
}

static void fbmiss_clear(const char *h) {
  mutex_lock(&g_fbmiss_mx);
  for (int i = 0; i < FBMISS_SLOTS; i++)
    if (g_fbmiss[i].host[0] && strcmp(g_fbmiss[i].host, h) == 0) { g_fbmiss[i].host[0] = 0; g_fbmiss[i].n = 0; g_fbmiss[i].rest_until = 0; break; }
  mutex_unlock(&g_fbmiss_mx);
}

/* A destination of an app's own protocol (not TLS or HTTP) that every
 * technique failed on: its next connections go to the last way out, where
 * one is set, for as long as a name the network keeps cutting does
 * (cuts_many, CUTS_WIN_MS: then the techniques are tried again), and one
 * not running is asked for. Until 2.6.85 such a destination was only left
 * alone for a while: Telegram in Jordan (its own protocol, straight to its
 * addresses, which open and then carry nothing) never reached a Tor that
 * was ready beside it. */
static void raw_to_fallback(const char *k) {
  if (!k || !k[0] || !fallback_ok(k)) return;
  cuts_note(k, CUTS_TO_FB);
  if (!fallback_alive()) { proxy_ref x = fallback_ref(); proxy_report(&x, "no technique got through", k); }
}

/* A name it carried, said once while it keeps carrying it (fb_put). */
static void fallback_tell(const char *host) {
  char h[256];
  json_host(h, sizeof(h), host);
  engine_printf("{\"type\":\"fallback\",\"ok\":1,\"host\":\"%s\"%s}\n", h, fb_chosen(host));
}

/* A name it carries already: straight through it, as via_upstream does.
 * 0: carried (or the client gone); -1: it would not carry it, nothing has
 * been said to the client, and the usual way is still open. A name it had
 * not been carrying is said (fallback_tell). again: NULL, or the name to
 * connect to when looking whether it is reachable again. */
static int via_fallback_for(sock_t client, socks_req *rq, const char *again, int app) {
  /* The last way out has not reached this name lately: the usual way at
   * once, instead of waiting out its 45 s again (fbmiss). */
  if (fbmiss_skip(rq->host) || !public_may(rq, rq->host)) return -1;
  proxy_ref x = fallback_ref();
  t_proxy_greeted = 0; t_proxy_gone = 0; t_proxy_said = 0;
  uint64_t asked_at = now_ms();
  sock_t up = proxy_open(&x, rq->host, rq->port);
  if (up == SOCK_INVALID) {
    /* A miss is the last way out not reaching this name: it said so, or it
     * gave no answer in its time while it was carrying other names. Not a
     * Tor that went away under the request (started again over a new
     * network), nor one still starting (nothing carried yet, or not since
     * it went away): every name waiting on it then was sent the usual way
     * for 10 minutes, and when Tor was ready a moment later nothing went
     * to it (China: TikTok, "even with Tor connected"). */
    uint64_t ok_at = atomic_load(&g_fb_ok_at);
    int proven = ok_at && age_ms(asked_at, ok_at) < 10 * 60 * 1000;
    if (t_proxy_gone) atomic_store(&g_fb_ok_at, 0);
    else if (t_proxy_greeted && (t_proxy_said || proven)) fbmiss_note(rq->host);
    fb_drop(rq->host);
    return -1;
  }
  fbmiss_clear(rq->host);
  if (socks_reply(client, rq, 1) != 0) { sock_close(up); return 0; }
  if (rq->head && rq->head_len > 0 && sock_send_all(up, (const uint8_t *)rq->head, (size_t)rq->head_len, 0) != 0) { sock_close(up); return 0; }
  /* A program's own choice says nothing about the name: every other program
   * goes on reaching it the usual way. */
  if (!app && fb_put(rq->host)) fallback_tell(rq->host);
  /* Taken because no address of it could be reached: looked at again later
   * (bg_search), since a network that was down for a moment looks the same. */
  if (again) bg_search(rq->host, rq->host, again, rq->port, g_cfg.use_doh, NULL, 0, 0, 0);
  atomic_fetch_add(&g_stats.fallback, 1);
  conns_route(t_conn, CONN_TOR);
  relay(client, up, NULL);
  sock_close(up);
  return 0;
}

static int via_fallback(sock_t client, socks_req *rq, const char *again) {
  return via_fallback_for(client, rq, again, 0);
}

/* A program the user sends through Tor (appof.h), whatever it asks for: 0
 * when the last way out carried it. Not ready, that is said (proxy_report),
 * and the usual way goes on meanwhile, as for a name. */
static int app_via_tor(sock_t client, socks_req *rq) {
  if (!appof_tor_any() || !g_cfg.fallback_kind || g_cfg.upstream_kind || !rq->host[0] || !upstream_carries(rq->host)) return -1;
  if (!appof_tor(&t_from)) return -1;
  t_fb_chosen = 1;
  int r = via_fallback_for(client, rq, NULL, 1);
  t_fb_chosen = 0;
  return r;
}

/* ── plain http:// requests on one server connection ─────────────────────
 * A plain http:// request used to go out with "Connection: close": the
 * server ended the connection after every answer, and the next request,
 * even for the same site, waited for a new one (its DNS answer, TCP
 * handshake, slow start, and the techniques' first exchange). Programs that
 * download in many small pieces over plain HTTP spend most of their time
 * there: a game launcher took ten times as long (issue #100); ten requests
 * of 1 MB took half as long again as without the engine, with not one
 * connection reused.
 *
 * Now a request without a body keeps its server connection: the engine reads
 * each answer to its end (Content-Length, chunks, or nothing at all for HEAD,
 * 204 and 304) and hands the client's next request for the same site to the
 * same connection, with the technique the first one went out with. A request
 * it cannot follow like that (one with a body, one for another site) is left
 * unread, and the client's connection starts over with it (handle), the old
 * server connection closed: a browser that keeps one connection to its proxy
 * for every plain site it visits goes on like that for hours. Up to 2.7.20
 * each such change opened a connection of the engine to itself, inside the
 * one before, all kept open to the end. That way (http_ka_handoff) is left
 * for what was read already: the server closing as a request went out. */
#define KA_IDLE_MS   120000   /* the client's next request, at most this long */
#define KA_HEAD_MS   3000     /* ... and the rest of its head, once it began */
#define KA_REPLY_MS  300000   /* a server that says nothing for this long is gone */

/* watch: the other side, which leaving ends the wait (a download the user
 * cancelled, while the server is still thinking). */
typedef struct { sock_t s; uint8_t *b; int len, off, cap; sock_t watch; } kbuf;

/* More bytes into k (moved to its start first); 1 got some, 0 the other
 * side closed, -1 error or nothing in ms. */
static int kb_fill(kbuf *k, int ms) {
  if (k->off > 0) {
    memmove(k->b, k->b + k->off, (size_t)(k->len - k->off));
    k->len -= k->off; k->off = 0;
  }
  if (k->len >= k->cap) return -1;
  for (;;) {
    int slice = ms < 1000 ? ms : 1000;
    int w = sock_wait_readable(k->s, slice);
    if (w < 0) return -1;
    if (w == 1) break;
    ms -= slice;
    if (ms <= 0) return -1;
    if (k->watch != SOCK_INVALID && sock_wait_readable(k->watch, 0) == 1) {
      char c;
      if (recv(k->watch, &c, 1, MSG_PEEK) <= 0) return -1;
    }
  }
  int n = recv(k->s, (char *)k->b + k->len, k->cap - k->len, 0);
  if (n < 0) return -1;
  if (n == 0) return 0;
  k->len += n;
  return 1;
}

/* The head at k's start, to its blank line: its length, or 0 for not yet. */
static int kb_head_len(const kbuf *k) {
  const uint8_t *p = k->b + k->off;
  int n = k->len - k->off;
  for (int i = 3; i < n; i++)
    if (p[i] == '\n' && p[i - 1] == '\r' && p[i - 2] == '\n' && p[i - 3] == '\r') return i + 1;
  return 0;
}

static int ka_send_down(sock_t client, const uint8_t *b, int n) {
  if (n <= 0) return 0;
  if (sock_send_all(client, b, (size_t)n, 0) != 0) return -1;
  atomic_fetch_add(&g_stats.bytes_down, (uint64_t)n);
  conns_bytes(t_conn, 0, (uint64_t)n);
  return 0;
}

/* n bytes of S on to the client: 0 done, -1 not. */
static int ka_copy(kbuf *S, sock_t client, uint64_t n) {
  while (n > 0) {
    if (S->off == S->len && kb_fill(S, KA_REPLY_MS) != 1) return -1;
    int have = S->len - S->off;
    int m = (uint64_t)have < n ? have : (int)n;
    if (ka_send_down(client, S->b + S->off, m) != 0) return -1;
    S->off += m; n -= (uint64_t)m;
  }
  return 0;
}

/* One line of S (to its CRLF) on to the client, and into line: 0, or -1. */
static int ka_line(kbuf *S, sock_t client, char *line, int cap) {
  for (;;) {
    const uint8_t *p = S->b + S->off;
    int n = S->len - S->off;
    for (int i = 1; i < n; i++) if (p[i] == '\n' && p[i - 1] == '\r') {
      int l = i + 1 < cap ? i + 1 : cap - 1;
      memcpy(line, p, (size_t)l); line[l] = 0;
      if (ka_send_down(client, p, i + 1) != 0) return -1;
      S->off += i + 1;
      return 0;
    }
    if (n >= 4096 || kb_fill(S, KA_REPLY_MS) != 1) return -1;
  }
}

/* A header's value in a head (any case), from after its colon to the end of
 * its line, or NULL. */
static const char *ka_header(const char *h, int n, const char *name, const char **ve) {
  if (n <= 0) return NULL;
  size_t nl = strlen(name);
  const char *end = h + n;
  for (const char *line = memchr(h, '\n', (size_t)n); line && line < end; line = memchr(line, '\n', (size_t)(end - line))) {
    line++;
    const char *le = line;
    while (le < end && *le != '\r' && *le != '\n') le++;
    if ((size_t)(le - line) > nl && line[nl] == ':' && hdr_is(line, nl, name)) {
      *ve = le;
      return line + nl + 1;
    }
  }
  return NULL;
}

/* The server's answer to one request, on to the client: 0 it ended and the
 * connection goes on, 1 it ended and the connection with it (or ends with the
 * connection: copied till then), 2 the connection is now something else
 * (101), -1 broken, -2 the server closed before a byte of it. */
static int ka_reply(kbuf *S, sock_t client, int head_req) {
  int first = 1;
  for (;;) {
    int hl;
    while ((hl = kb_head_len(S)) == 0) {
      int r = kb_fill(S, KA_REPLY_MS);
      if (r != 1) return (r == 0 && first && S->len == S->off) ? -2 : -1;
    }
    first = 0;
    const char *h = (const char *)S->b + S->off;
    if (hl < 12 || memcmp(h, "HTTP/1.", 7) != 0) return -1;
    int code = http_code((const uint8_t *)h);
    int keep = h[7] == '1';
    const char *ve, *v;
    if ((v = ka_header(h, hl, "connection", &ve))) {
      if (hdr_has(v, ve, "close")) keep = 0;
      else if (hdr_has(v, ve, "keep-alive")) keep = 1;
    }
    int chunked = 0, has_len = 0, other_te = 0;
    uint64_t clen = 0;
    /* Each of them counts: "gzip" on one line and "chunked" on the next is
     * chunked, and two lengths that differ are none (the answer then goes on
     * to the end of the connection, and the client judges it). */
    const char *hend = h + hl;
    for (const char *at = h; (v = ka_header(at, (int)(hend - at), "transfer-encoding", &ve)); at = ve) {
      if (hdr_has(v, ve, "chunked")) chunked = 1; else other_te = 1;
    }
    int bad_len = 0;
    for (const char *at = h; !chunked && (v = ka_header(at, (int)(hend - at), "content-length", &ve)); at = ve) {
      while (v < ve) {
        while (v < ve && (*v == ' ' || *v == '\t')) v++;
        if (v >= ve || *v < '0' || *v > '9') { bad_len = 1; break; }
        uint64_t one = 0;
        while (v < ve && *v >= '0' && *v <= '9') {
          if (one > (UINT64_MAX >> 8)) return -1;   /* no such length */
          one = one * 10 + (uint64_t)(*v - '0'); v++;
        }
        while (v < ve && (*v == ' ' || *v == '\t')) v++;
        if ((v < ve && *v != ',') || (has_len && one != clen)) { bad_len = 1; break; }
        has_len = 1; clen = one;
        if (v < ve) v++;
      }
    }
    if (bad_len) has_len = 0;
    if (ka_send_down(client, S->b + S->off, hl) != 0) return -1;
    S->off += hl;
    if (code == 101) return 2;
    if (code >= 100 && code < 200) continue;   /* 100 Continue, 103: the answer follows */
    if (head_req || code == 204 || code == 304) return keep ? 0 : 1;
    if (chunked) {
      char line[256];
      for (;;) {
        if (ka_line(S, client, line, sizeof(line)) != 0) return -1;
        /* Hexadecimal digits and nothing else before the end of the line or
         * an extension: strtoull would take a sign and "0x", too. */
        uint64_t sz = 0; int k = 0;
        for (; isxdigit((unsigned char)line[k]); k++) {
          if (sz > (UINT64_MAX >> 12)) return -1;
          int d = line[k] <= '9' ? line[k] - '0' : (line[k] | 32) - 'a' + 10;
          sz = sz * 16 + (uint64_t)d;
        }
        if (!k || (line[k] != '\r' && line[k] != ';' && line[k] != ' ' && line[k] != '\t')) return -1;
        if (sz == 0) break;
        if (ka_copy(S, client, (uint64_t)sz + 2) != 0) return -1;
      }
      /* Trailers, to the blank line. */
      for (;;) {
        if (ka_line(S, client, line, sizeof(line)) != 0) return -1;
        if (line[0] == '\r' && line[1] == '\n') break;
      }
      return keep ? 0 : 1;
    }
    if (has_len && !other_te) {
      if (ka_copy(S, client, clen) != 0) return -1;
      return keep ? 0 : 1;
    }
    /* To the end of the connection. */
    for (;;) {
      if (S->off < S->len && ka_send_down(client, S->b + S->off, S->len - S->off) != 0) return -1;
      S->off = S->len = 0;
      int r = kb_fill(S, KA_REPLY_MS);
      if (r != 1) return 1;
    }
  }
}

/* The client's next request, looked at but left where it is: its head's
 * length, 0 when the client left or sent nothing, -1 when no whole head came
 * (some systems show only the first piece of what is there): b then holds the
 * *got bytes there were. */
static int ka_peek_head(sock_t c, uint8_t *b, int cap, int *got) {
  *got = 0;
  if (sock_wait_readable(c, KA_IDLE_MS) != 1) return 0;
  uint64_t t0 = now_ms();
  for (;;) {
    int n = recv(c, (char *)b, cap, MSG_PEEK);
    if (n <= 0) return 0;
    *got = n;
    kbuf k = { c, b, n, 0, cap, SOCK_INVALID };
    int hl = kb_head_len(&k);
    if (hl) return hl;
    if (n >= cap || age_ms(now_ms(), t0) > KA_HEAD_MS) return -1;
    sleep_ms(10);
  }
}

/* A request this connection cannot carry, its bytes read already: the engine
 * takes it as a new connection of its own, through its own port, and this one
 * only passes the bytes on from here. */
static void http_ka_handoff(sock_t client, const uint8_t *a, int an, const uint8_t *b, int bn) {
  struct sockaddr_in sa;
  memset(&sa, 0, sizeof(sa));
  uint64_t at = atomic_load(&g_listen_at);
  if (!at) return;
  sa.sin_family = AF_INET; sa.sin_port = htons((uint16_t)at); sa.sin_addr.s_addr = (uint32_t)(at >> 16);
  if (sa.sin_addr.s_addr == htonl(INADDR_ANY)) sa.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  sock_t lb = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (lb == SOCK_INVALID) return;
  /* Whose it is goes with it: the connection is ours from here on. */
  uint8_t note[APP_NOTE_LEN];
  int nn = appof_note_put(note, &t_from);
  if (sock_connect_timeout(lb, (struct sockaddr *)&sa, (int)sizeof(sa), 3000) == 0 &&
      (nn == 0 || sock_send_all(lb, note, (size_t)nn, 0) == 0) && sock_send_all(lb, a, (size_t)an, 0) == 0 && (bn <= 0 || sock_send_all(lb, b, (size_t)bn, 0) == 0))
    relay(client, lb, NULL);
  sock_close(lb);
}

/* After the first answer (whose start, rlen bytes, is in rbuf): the client's
 * next requests on the same connection (see "plain http:// requests on one
 * server connection"). first is the request that went out, for whether it
 * was a HEAD. 1: the client's next request waits unread, for a connection of
 * its own; 0: this one is over. */
static int http_keepalive(sock_t client, sock_t up, int fam, int cand, const uint8_t *first, int flen,
                          uint8_t *rbuf, int rlen, const char *host, uint16_t port) {
  kbuf S = { up, (uint8_t *)malloc(RELAY_BUF), 0, 0, RELAY_BUF, client };
  uint8_t *C = (uint8_t *)malloc(HTTP_HEAD_MAX + 1);
  char *out = (char *)malloc(HTTP_HEAD_MAX + 512);
  int next = 0;
  if (!S.b || !C || !out) goto end;
  if (rlen > 0) { memcpy(S.b, rbuf, (size_t)rlen); S.len = rlen; }
  int head_req = flen >= 5 && memcmp(first, "HEAD ", 5) == 0;
  conns_sockets(t_conn, client, up);
  for (;;) {
    int r = ka_reply(&S, client, head_req);
    if (r == 2) {
      /* Something else from here on (a WebSocket): both ways as they are. */
      if (S.off < S.len && ka_send_down(client, S.b + S.off, S.len - S.off) != 0) break;
      relay(client, up, NULL);
      break;
    }
    if (r != 0) break;
    /* The client's next request. */
    int got = 0, hl = ka_peek_head(client, C, HTTP_HEAD_MAX, &got);
    if (hl == 0) goto end;
    if (hl < 0) {
      if (recv_exact(client, C, got) == 0) http_ka_handoff(client, C, got, NULL, 0);
      goto end;
    }
    const char *raw = (const char *)C;
    char h2[sizeof(((socks_req *)0)->host)];
    uint16_t p2 = 0;
    int ka2 = 0;
    int len = http_forward_head(raw, hl, out, HTTP_HEAD_MAX + 512, h2, sizeof(h2), &p2, &ka2);
    int same = len > 0 && ka2 && p2 == port && strlen(h2) == strlen(host);
    for (size_t i = 0; same && host[i]; i++) if (tolower((unsigned char)h2[i]) != tolower((unsigned char)host[i])) same = 0;
    if (same) {
      /* "Connection: close" off again: this connection goes on. */
      static const char cl[] = "Connection: close\r\n\r\n";
      if (len >= (int)sizeof(cl) - 1 && memcmp(out + len - (sizeof(cl) - 1), cl, sizeof(cl) - 1) == 0) {
        len -= (int)sizeof(cl) - 1;
        memcpy(out + len, "\r\n", 2); len += 2;
      }
      proto_info pi;
      proto_inspect((const uint8_t *)out, (size_t)len, &pi);
      /* Looked at before it goes: a technique may rewrite it in place. */
      int is_head = len >= 5 && memcmp(out, "HEAD ", 5) == 0;
      if (attempt_send(up, fam, (uint8_t *)out, HTTP_HEAD_MAX + 512, len, &pi, cand) == 0) {
        conns_bytes(t_conn, (uint64_t)len, 0);
        head_req = is_head;
        /* Taken in now, so that the client leaving is seen while the server
         * thinks; kept in C until the answer starts. */
        if (recv_exact(client, C, hl) != 0) goto end;
        /* The answer's first bytes, or the server gone: then the request
         * goes the other way, as nothing of it was answered. */
        if (S.off == S.len) {
          int fr = kb_fill(&S, KA_REPLY_MS);
          if (fr != 1) {
            if (fr == 0) { conns_sockets(t_conn, client, SOCK_INVALID); http_ka_handoff(client, C, hl, NULL, 0); }
            goto end;
          }
        }
        continue;
      }
    }
    /* Another site, a body, or not sent: a connection of its own from here. */
    next = 1;
    goto end;
  }
end:
  conns_sockets(t_conn, client, SOCK_INVALID);
  free(S.b); free(C); free(out);
  return next;
}

/* One request's way (a tunnel's whole life, or a plain http:// proxy
 * connection as long as it stays with one site). 1: the client's connection
 * goes on with another request, unread; 0: it is closed. */
static int handle_one(sock_t client) {
  atomic_fetch_add(&g_stats.conns_total, 1);
  atomic_fetch_add(&g_stats.conns_active, 1);

  socks_req rq;
  uint8_t *first = NULL, *work = NULL, *rbuf = NULL;
  sock_t up = SOCK_INVALID;
  int fam = 0, flen = -1, rlen = 0;
  /* What every attempt dials, and whether through our own resolver. */
  char dial_host[256];
  int dial_doh = g_cfg.use_doh;
  int nd = 0;   /* connected where the network's own DNS says (see netdns) */
  int kin = 0;  /* ... at another server of the name's site (see "a site's other servers") */
  int cdn_near = 0; /* ... to a CDN's copy it gives (see "a CDN's nearest copy"); not "near": a macro on Windows */
  dial_info di;
  int next = 0;
  uint64_t waiting = 0;   /* the first payload went out and is still unanswered */

  sock_set_timeouts(client, 30000);
  sock_set_nodelay(client, 1);

  t_public = 0;
  if (socks_accept(client, &rq) != 0) goto done;
  if (rq.public_only && rq.cmd != 0x01) goto done;   /* only connections are shared */
  t_public = rq.public_only;
  /* A client's next request on its connection (http_keepalive) is still the
   * same program's. */
  if (rq.from.set) t_from = rq.from;
  else if (!t_from.set && !rq.public_only && !rq.gate) client_flow(client, &t_from);
  if (rq.cmd == 0x03) { udp_associate(client, &rq); goto done; }
  /* Listed by name from here on (conns.h). */
  t_conn = conns_begin(rq.host);
  conns_from(t_conn, client, &t_from);
  /* A stand-in address that outlived its mapping: the name the app means is
   * in what it sends first (standin_name), and it goes on by that name. */
  if (host_in_fake_net(rq.host) && !standin_name(client, &rq)) goto done;
  if (rq.answered) conns_name(t_conn, rq.host);
  snprintf(dial_host, sizeof(dial_host), "%s", rq.host);

  first = (uint8_t *)malloc(RELAY_BUF);
  work  = (uint8_t *)malloc(RELAY_BUF);
  rbuf  = (uint8_t *)malloc(RELAY_BUF);
  if (!first || !work || !rbuf) { socks_reply(client, &rq, 0); goto done; }

  /* A name on the ad and tracker list: not looked up, not connected to. */
  if (!ip_literal(rq.host) && adblock_blocked(rq.host)) { adblock_refuse(client, &rq, first, -1, rq.host); goto done; }
  /* A name the user blocked in the Connections list. */
  if (!ip_literal(rq.host) && conns_blocked(rq.host)) { user_refuse(client, &rq, first, -1); goto done; }

  /* A program the user sends through Tor, all of it. */
  if (!rq.blockpage && app_via_tor(client, &rq) == 0) goto done;

  /* Only listed names are worked on, and this is not one: out as it is. */
  if (!rq.blockpage && conns_only_skip(rq.host)) { via_plain(client, &rq); goto done; }

  /* The user's own server carries it (see via_upstream). */
  if (g_cfg.upstream_kind && upstream_carries(rq.host)) { via_upstream(client, &rq, first); goto done; }

  /* A name the user sends through Tor (the Connections list): the last way
   * out first, for a site that turns the user's country away itself. Not
   * running yet, that is said with the name (proxy_report), which starts it
   * or asks the user, and the usual way goes on meanwhile. */
  if (!rq.blockpage && fallback_ok(rq.host) && conns_tor(rq.host) && via_fallback(client, &rq, NULL) == 0) goto done;

  /* The last way out carries this name already (see fb_put). */
  if (!rq.blockpage && fallback_ok(rq.host) && fb_is(rq.host) && via_fallback(client, &rq, NULL) == 0) goto done;
  /* The network keeps cutting it once open (cuts_many): the last way out
   * first; not running, it is said and the techniques go on. */
  if (!rq.blockpage && fallback_ok(rq.host) && cuts_many(rq.host) && via_fallback(client, &rq, NULL) == 0) goto done;

  if (rq.blockpage) {
    /* The client looked the name up itself and the system's DNS answered with
     * a known block page, so connecting where it asks only shows the block
     * page. The name it meant is in its first payload (the TLS server name, or
     * the HTTP Host), so accept now, read that, and look the name up with our
     * own resolver — always ours, since the system's is the one that lied. */
    if (socks_reply(client, &rq, 1) != 0) goto done;
    flen = first_payload(client, SOCK_INVALID, &rq, first, RELAY_BUF);
    proto_info pi0;
    memset(&pi0, 0, sizeof(pi0));
    if (flen > 0) proto_inspect(first, (size_t)flen, &pi0);
    if (pi0.host[0] && adblock_blocked(pi0.host)) { adblock_refuse(client, &rq, first, flen, pi0.host); goto done; }
    if (pi0.host[0]) conns_name(t_conn, pi0.host);
    if (pi0.host[0] && conns_blocked(pi0.host)) { user_refuse(client, &rq, first, flen); goto done; }
    if (pi0.host[0] && strlen(pi0.host) < sizeof(rq.host)) {
      /* By the name it meant, with what it sent already. */
      socks_req tr = rq;
      snprintf(tr.host, sizeof(tr.host), "%s", pi0.host);
      tr.answered = 1; tr.head = (char *)first; tr.head_len = flen;
      if (app_via_tor(client, &tr) == 0) goto done;
    }
    if (pi0.host[0] && !doh_local_name(pi0.host)) {
      up = dial(pi0.host, rq.port, g_cfg.prefer_ipv6, 1, 0, &fam, &di);
      if (up != SOCK_INVALID) { snprintf(dial_host, sizeof(dial_host), "%s", pi0.host); dial_doh = 1; }
      else report_unreachable(pi0.host, rq.port, &di);   /* the site meant, not the block page */
    }
    /* No name, or it does not resolve: go where the client asked, which is
     * exactly what would have happened without us. */
    if (up == SOCK_INVALID) up = dial(rq.host, rq.port, g_cfg.prefer_ipv6, g_cfg.use_doh, 0, &fam, &di);
    if (up == SOCK_INVALID) goto done;
  } else {
    /* A site whose addresses from our own resolver got nowhere lately: where
     * the network's own DNS says, when that is another public address (see
     * "the network's own DNS"). */
    if (dial_doh && !ip_literal(rq.host) && !doh_strict() && !doh_local_name(rq.host)) {
      int st = nd_state(rq.host);
      if (st == ND_TRY || st == ND_GOOD) {
        char alt[64];
        int r = nd_lookup(rq.host, alt, sizeof(alt), NETDNS_WAIT_MS);
        if (r == 1) up = dial(alt, rq.port, g_cfg.prefer_ipv6, 0, 0, &fam, &di);
        if (up != SOCK_INVALID) {
          nd = 1; dial_doh = 0;
          snprintf(dial_host, sizeof(dial_host), "%s", alt);
          if (st == ND_TRY) nd_tell(rq.host, alt, "try");
        } else if (r >= 0) {
          /* No other address, or it does not answer either: our own again.
           * (No answer in time: nothing learned, asked again next time.) */
          if (r == 1) nd_bad(rq.host, alt); else nd_put(rq.host, ND_BAD);
          if (st == ND_TRY && alt[0]) nd_tell(rq.host, alt, r == 1 ? "bad" : "same");
        }
      }
    }
    if (!nd && dial_doh && rq.port == 80) {
      char alt[64];
      if (near_lookup(rq.host, alt, sizeof(alt))) {
        dial_info di2;
        memset(&di2, 0, sizeof(di2));
        up = dial(alt, rq.port, g_cfg.prefer_ipv6, 0, 0, &fam, &di2);
        if (up != SOCK_INVALID) {
          cdn_near = 1; nd = 1; dial_doh = 0; di = di2;
          snprintf(dial_host, sizeof(dial_host), "%s", alt);
        } else near_failed(rq.host);
      }
    }
    /* A name whose own servers got nowhere, that another of its site's got
     * through at lately: there (see "a site's other servers"). */
    if (!nd && dial_doh && kin_usable(rq.host, rq.port)) {
      char alt[64];
      if (kin_get(rq.host, alt, sizeof(alt))) {
        dial_info di2;
        memset(&di2, 0, sizeof(di2));
        up = dial(alt, rq.port, g_cfg.prefer_ipv6, 0, 0, &fam, &di2);
        if (up != SOCK_INVALID) {
          kin = 1; dial_doh = 0; di = di2;
          snprintf(dial_host, sizeof(dial_host), "%s", alt);
        } else kin_mark(rq.host, alt, 0);
      }
    }
    if (!nd && !kin) up = dial(rq.host, rq.port, g_cfg.prefer_ipv6, dial_doh, 0, &fam, &di);
    /* A name our resolver has no address for, which only this computer's DNS
     * knows (an intranet, a VPN's split DNS, a hosts file): where the system
     * says (see osdns_follow). A public name never gets here, so the
     * network's DNS is not shown it. */
    if (up == SOCK_INVALID && dial_doh && di.resolved == 0 && osdns_follow(rq.host)) {
      dial_doh = 0;
      snprintf(dial_host, sizeof(dial_host), "%s", rq.host);
      up = dial(rq.host, rq.port, g_cfg.prefer_ipv6, 0, 0, &fam, &di);
    }
    /* Addresses, and none of them answered: the network's DNS may know
     * others (see "the network's own DNS"). Tried on this very connection,
     * so the page loads now rather than at the user's next try (issue #40). */
    if (up == SOCK_INVALID && dial_doh && di.resolved > 0 && nd_failed(rq.host)) {
      char alt[64];
      dial_info di2;
      memset(&di2, 0, sizeof(di2));
      int r = nd_lookup(rq.host, alt, sizeof(alt), NETDNS_FALLBACK_WAIT_MS);
      if (r == 1) up = dial(alt, rq.port, g_cfg.prefer_ipv6, 0, 0, &fam, &di2);
      if (up != SOCK_INVALID) {
        nd = 1; dial_doh = 0; di = di2;
        snprintf(dial_host, sizeof(dial_host), "%s", alt);
        nd_tell(rq.host, alt, "try");
      } else if (r >= 0) {
        if (r == 1) nd_bad(rq.host, alt); else nd_put(rq.host, ND_BAD);
        if (alt[0]) nd_tell(rq.host, alt, r == 1 ? "bad" : "same");
      }
      /* No answer in time: still ND_TRY, so the next connection asks again. */
    }
    /* Every address of its own got nowhere, nor the network DNS's: another
     * server of its site, in the same network as its own, that answered
     * lately (see "a site's other servers"). Not when time ran out first:
     * that says nothing about the addresses. */
      if (up == SOCK_INVALID && dial_doh && di.resolved > 0 && !di.cut && di.first4 && kin_usable(rq.host, rq.port)) {
      char alt[64];
      if (kin_pick(rq.host, di.first4, alt, sizeof(alt))) {
        dial_info di2;
        memset(&di2, 0, sizeof(di2));
        up = dial(alt, rq.port, g_cfg.prefer_ipv6, 0, 0, &fam, &di2);
        if (up != SOCK_INVALID) {
          kin = 1; dial_doh = 0; di = di2;
          snprintf(dial_host, sizeof(dial_host), "%s", alt);
          kin_tell(rq.host, alt, "try");
        } else {
          kin_mark(rq.host, alt, 0);
          kin_tell(rq.host, alt, "bad");
        }
      }
    }
    /* No address of it reachable at all (a site blocked by its addresses):
     * the last way out, where there is one. Not for a name encrypted DNS
     * says does not exist: Tor cannot reach it either, and would only be
     * started for nothing. */
    if (up == SOCK_INVALID && !rq.blockpage && fallback_ok(rq.host) && !(di.resolved == 0 && doh_no_such_name(rq.host)) && public_may(&rq, rq.host)) {
      if (fallback_alive()) { if (via_fallback(client, &rq, rq.host) == 0) goto done; }
      /* Not running: asked for only if the name stays out of reach (BG_ASK_MS). */
      else bg_start(rq.host, rq.host, rq.host, rq.port, g_cfg.use_doh, NULL, 0, 0, 0, 1);
    }
    if (up == SOCK_INVALID) {
      /* Told while the app is still connected to us (see RAW_HOLD_MS); not
       * where nobody could look (--auth-file: the tunnel on Android). */
      if (report_raw_unreachable(rq.host, rq.port, &di, peer_port(client)) && !g_cfg.auth_user[0]) sleep_ms(RAW_HOLD_MS);
      socks_reply(client, &rq, 0); report_unreachable(rq.host, rq.port, &di); goto done;
    }
    {
      /* The network reaches this address (see raw_seen_near). */
      struct sockaddr_storage pa; socklen_t pl = sizeof(pa);
      if (getpeername(up, (struct sockaddr *)&pa, &pl) == 0 && !udp_dst_forbidden(&pa) && !udp_dst_private(&pa))
        raw_seen_put(&pa);
    }
    if (socks_reply(client, &rq, 1) != 0) goto done;
    flen = first_payload(client, up, &rq, first, RELAY_BUF);
    /* Kept open (see "plain http:// requests on one server connection"):
     * "Connection: close" off the head again. */
    if (rq.ver == 2 && rq.ka) {
      static const char cl[] = "Connection: close\r\n\r\n";
      if (flen >= (int)sizeof(cl) - 1 && memcmp(first + flen - (sizeof(cl) - 1), cl, sizeof(cl) - 1) == 0) {
        flen -= (int)sizeof(cl) - 1;
        memcpy(first + flen, "\r\n", 2); flen += 2;
      } else rq.ka = 0;
    }
  }

  int watch_tls = 0;
  char cut_key[256]; cut_key[0] = 0;
  /* A stream that is neither TLS nor HTTP: the technique it went out with
   * (raw_cand), and when, for raw_result once its fate is known. */
  int raw_cand = 0, raw_inh = 0, raw_done = 1;
  int used_cand = ATT_PLAIN;   /* the technique the relayed connection went out with */
  int used_presumed = 0;       /* ... presumed from other sites (net_best), learned for nothing */
  uint64_t raw_at = 0;
  int told = 0;      /* the connection's fate is already in the log */
  int gave_up = 0;   /* the ladder ended with nothing answered: blocked, or unreachable */
  int race_head = race_head_ms(di.rtt_ms);
  uint32_t tried = 0;   /* techniques this connection's ladder tried, for bg_search */
  int tried_last = -1;
  int tried_all = 0;    /* ... and it tried every one it had */
  int site_short = 0;   /* a name whose site the last way out carries: the list quickly (fb_site_is) */
  int no_address = 0;   /* its addresses stopped taking connections in the middle of the ladder */
  int hand_over = 0;    /* the ladder gave up in a way that makes the name the last way out's */

  if (flen > 0) {
    proto_info pi;
    proto_inspect(first, (size_t)flen, &pi);
    /* Asked for by address (the app looked the name up itself): the name it
     * means is in the payload, and a listed one ends here. */
    if (ip_literal(rq.host) && pi.host[0] && adblock_blocked(pi.host)) {
      adblock_refuse(client, &rq, first, flen, pi.host);
      goto done;
    }
    if (ip_literal(rq.host) && pi.host[0] && conns_blocked(pi.host)) {
      user_refuse(client, &rq, first, flen);
      goto done;
    }
    if (pi.kind == PROTO_TLS)  atomic_fetch_add(&g_stats.tls_seen, 1);
    if (pi.kind == PROTO_HTTP) atomic_fetch_add(&g_stats.http_seen, 1);

    const char *key = pi.host[0] ? pi.host : rq.host;
    /* By name (the tunnel's stand-in address) or by an address the app got
     * elsewhere (see dns_way): only on a device's tunnel. */
    if (g_cfg.fake_net_n && pi.host[0] && pi.kind == PROTO_TLS) dns_way(ip_literal(rq.host), pi.host);
    conns_name(t_conn, key);
    watch_note(key);
    watch_tls = pi.kind == PROTO_TLS;
    strncpy(cut_key, key, sizeof(cut_key) - 1); cut_key[sizeof(cut_key) - 1] = 0;

    int ladder = g_cfg.auto_probe && pi.kind != PROTO_UNKNOWN &&
                 retry_safe(&pi, first, flen);
    if (!ladder) {
      /* One attempt, as asked (the configured strategy, or untouched), and
       * the relay takes it from there. A stream that is not TLS or HTTP goes
       * out with what its destination's search is on (see raw_pick). */
      /* Never on this computer or its network (see "streams that are not
       * TLS or HTTP"); --raw-local lets the tests use loopback. */
      int raw = g_cfg.auto_probe && pi.kind == PROTO_UNKNOWN &&
                (g_cfg.raw_local || (!raw_local_dest(key) && !sock_peer_local(up)));
      int hold_ok = !g_cfg.auth_user[0];
      int c = raw ? raw_pick(key, &raw_inh) : g_cfg.auto_probe ? ATT_PLAIN : -1;   /* -1 = configured */
      uint64_t at = now_ms();
      memcpy(work, first, (size_t)flen);   /* strategies may rewrite in place */
      int sr = attempt_send(up, fam, work, RELAY_BUF, flen, &pi, c);
      if (sr == 0 && c == -1 && pi.kind != PROTO_UNKNOWN) used_cand = c;   /* the connection's next requests go the same way */
      if (sr != 0) {
        report("send_failed", key, "", 1, fam, NULL); told = 1;
        if (raw && sr == ATT_REFUSED &&
            raw_result(key, rq.port, c, raw_inh, 0, RAW_FAIL_REFUSED, fam, peer_port(client)) && hold_ok)
          sleep_ms(RAW_HOLD_MS);
      } else {
        /* The answer, or the client: one that sends more, or leaves, before
         * the server says anything is the relay's from here — its next bytes
         * are not held back, and one that left early is no evidence. */
        int w = sock_wait_either(client, up, VERIFY_PLAIN_MS);
        if (w > 0 && (w & 2)) {
          int rr = read_reply(up, &pi, rbuf, RELAY_BUF, &rlen, 0);
          if (rr == ATT_OK) atomic_fetch_add(&g_stats.probe_success, 1);
          if (raw && raw_result(key, rq.port, c, raw_inh, rr == ATT_OK, RAW_FAIL_REFUSED, fam, peer_port(client)) && hold_ok)
            sleep_ms(RAW_HOLD_MS);
        } else if (raw) {
          /* Not answered yet: the relay finds out. */
          raw_cand = c; raw_at = at; raw_done = 0;
        }
      }
      if (rlen == 0 && !told) waiting = at;
    } else {
      /* Build the ladder. */
      int cand[ATT_MAX]; int ncand = 0;
      int np = strategy_preset_count();
      int from = -1, learned = -1, inherited = 0, stale = 0, site_from = 0;
      ladder_start(key, watch_tls ? 1 : 2, &from, &learned, &inherited, &stale, &site_from);
      if (learned >= np) learned = -1;
      /* Kinds of technique this name's server turned out not to take (see
       * hs_on_refused): left out of the ladder altogether. */
      unsigned avoid = watch_tls ? (av_get(key) | TRAIT_HTTP) : 0;
      if (learned >= 0 && !preset_fits(learned, avoid)) learned = -1;
      int resumed = from >= 0 && from < np;
      ladder_st st;
      memset(&st, 0, sizeof(st));
      st.key = key; st.pi = &pi; st.tls = watch_tls;
      st.learned = learned; st.inherited = inherited;
      /* A name that rests (COOL_MS, or EX_MS after its whole list failed)
       * keeps to two connections. Not one that rests with no whole pass on
       * record where there is a last way out: that pass is what the last way
       * out waits for (hand_over), so it is made now. */
      st.L.max = (ex_recent(key) || (cool_is(key) && !fallback_ok(rq.host))) ? LEG_COOL_MAX : LEG_OPEN;
      /* Nothing known for the name or its site, and nothing of a silent
       * search to carry on: the technique that opened other sites on this
       * network, if one did, is raced against the untouched request (see
       * net_best), unless it is of a kind this name's server cannot take. */
      int presume = -1;
      if (watch_tls && !resumed && learned < 0) {
        presume = net_best();
        if (presume >= np || (presume >= 0 && !preset_fits(presume, avoid))) presume = -1;
      }
      if (resumed || (learned >= 0 && stale && watch_tls) || presume >= 0) {
        /* A race: the untouched request goes first and has a moment to itself
         * (race_head), then the technique goes out beside it on a connection
         * of its own, and the first to answer is used. Whatever it is the
         * ladder goes on — where a silent search left off, or a technique
         * learned long ago — it is only a place to start, not evidence, and
         * the race is what turns it into evidence or lets it go: if the
         * untouched request answers, nothing is learned and that is dropped;
         * if the technique answers while it is still unanswered, it is
         * learned (again). On a network that drops silently this costs the
         * head start at most; on one that refuses, a round trip. */
        st.race = 1;
        cand[ncand++] = ATT_PLAIN;
        if (resumed) {
          for (int k = 0; k < np && ncand < ATT_MAX; k++) {
            int i = (from + k) % np;
            if (preset_fits(i, avoid)) cand[ncand++] = i;
          }
        } else {
          int lead = learned >= 0 ? learned : presume;
          cand[ncand++] = lead;
          for (int i = 0; i < np && ncand < ATT_MAX; i++)
            if (i != lead && preset_fits(i, avoid)) cand[ncand++] = i;
        }
        st.presumed = !resumed && learned < 0 && presume >= 0;
        /* The last connection was dropped from start to end: the techniques
         * get the shorter wait from the start (not known for another name). */
        st.silent = resumed && !site_from;
      } else {
        st.opened_learned = learned >= 0;
        if (learned >= 0) cand[ncand++] = learned;           /* known to work */
        else              cand[ncand++] = ATT_PLAIN;         /* untouched first */
        for (int i = 0; i < np && ncand < ATT_MAX; i++) {
          if (i == learned || !preset_fits(i, avoid)) continue;
          cand[ncand++] = i;
        }
        /* If a strategy was learned, still allow an untouched attempt last: the
         * block may have been lifted, or the host may have changed. */
        if (learned >= 0 && ncand < ATT_MAX) cand[ncand++] = ATT_PLAIN;
      }

      /* Another name of a site the last way out carries: the whole list,
       * quickly (see fb_site_is). */
      site_short = watch_tls && fallback_ok(rq.host) && fb_site_is(key) && fallback_alive();
      uint64_t ladder_t0 = now_ms();
      st.t0 = ladder_t0;
      uint64_t deadline = ladder_t0 + ATT_BUDGET_MS;
      int burst = 0, in_batch = 0;   /* the rest of the list at once (BURST_BATCH) */
      int follows = 0;               /* ... by another connection to the name: this one waited for it */
      int last_preset = -1;     /* the last technique that actually went out */
      int local_fails = 0;      /* attempts our own send failed for a reason of ours */
      int win = -1, rep_fam = fam;
      unsigned hs_seen = atomic_load(&g_hs_gen);
      for (int a = 0; a < ncand && win < 0; a++) {
        /* Another name of the site, or of its service (SITE_FAMILY), found
         * what opens it while this ladder was on its way down the list: a
         * browser opens www., static. and cdn. at once, a video player
         * several of googlevideo.com's names, and each went through the
         * whole search on its own, paying its silences and batches, though
         * the answer was already there for the next connection. It is what
         * this ladder tries next, unless it has tried it already; the rest
         * of the list follows as it was. Only for a ladder that had nothing
         * learned to start from, and only after something was learned since
         * it looked (g_hs_gen). */
        if (a > 0 && watch_tls && learned < 0 && atomic_load(&g_hs_gen) != hs_seen) {
          hs_seen = atomic_load(&g_hs_gen);
          int s2 = hs_get(key, NULL);
          if (s2 >= 0 && s2 < np && s2 < 32 && !((tried >> s2) & 1u) && preset_fits(s2, avoid))
            for (int j = a + 1; j < ncand; j++)
              if (cand[j] == s2) { memmove(&cand[a + 1], &cand[a], (size_t)(j - a) * sizeof(int)); cand[a] = s2; break; }
        }
        int c = cand[a];
        int head = st.race && a == 0;
        int wait_ms = c == ATT_PLAIN ? (head ? race_head : VERIFY_PLAIN_MS)
                    : (st.silent && !st.saw_refusal) ? VERIFY_SILENT_MS : VERIFY_DESYNC_MS;
        if (site_short && a == 0 && !head && c == ATT_PLAIN) wait_ms = race_head;
        int hurry = 0;
        /* A record split handed down from another name of the site: many
         * servers acknowledge one and never answer (every Microsoft sign-in,
         * Xbox, Outlook), and a site's names are often not all on the same
         * servers: packagespc.xboxlive.com takes it, xsts.auth.xboxlive.com
         * does not (issue #183). So here it has only a moment to itself, not
         * VERIFY_DESYNC_MS, before the next technique goes out beside it; the
         * first to answer is used, and a name it does open is not kept
         * waiting by this. */
        if (a == 0 && st.opened_learned && inherited && watch_tls && c >= 0 &&
            (preset_traits(strategy_preset(c)) & TRAIT_TLSREC) && wait_ms > race_head)
          { wait_ms = race_head; hurry = 1; }
        /* In a batch: only its last attempt waits, for all of them. */
        int mid = 0;
        if (burst) {
          mid = ++in_batch < (site_short ? BURST_SITE : BURST_BATCH) && a + 1 < ncand;
          if (mid) wait_ms = BURST_GAP_MS; else { in_batch = 0; wait_ms = VERIFY_SILENT_MS; }
        }
        leg cur = { SOCK_INVALID, fam, 0, 0, c, a, 0 };
        if (a == 0) {
          cur.s = up; up = SOCK_INVALID;   /* owned by the ladder from here on */
        } else {
          /* Anything the client sent meanwhile belongs in the replay. */
          /* (A plain request without a body is whole: what follows it is the
           * next one, for http_keepalive, not a part of this.) */
          while (!(rq.ver == 2 && rq.ka) && flen < RELAY_BUF && sock_wait_readable(client, 0) == 1) {
            int n = recv(client, (char *)first + flen, RELAY_BUF - flen, 0);
            if (n <= 0) break;
            flen += n;
          }
          /* The re-dial may spend what is left of the budget except the least
           * an attempt needs to be answered in. */
          uint64_t t = now_ms();
          int left = t < deadline ? (int)(deadline - t) : 0;
          int spent = left <= ATT_MIN_WAIT_MS;
          if (!spent) {
            /* Room for one more connection, in this ladder's set and among
             * all ladders' (waited for if need be). */
            legs_make_room(&st.L);
            int room = wait_room(&st, deadline, rbuf, RELAY_BUF, &rlen, &win);
            if (room == 2) break;                     /* one already open answered */
            t = now_ms();
            left = t < deadline ? (int)(deadline - t) : 0;
            spent = !room || left <= ATT_MIN_WAIT_MS;
            if (room && spent) room_give();
          }
          if (!spent) {
            cur.room = 1;
            cur.s = dial(dial_host, rq.port, g_cfg.prefer_ipv6, dial_doh, left - ATT_MIN_WAIT_MS,
                         &cur.fam, &di);
            if (cur.s == SOCK_INVALID) { room_give(); cur.room = 0; }
            if (cur.s == SOCK_INVALID && !di.cut) {
              /* Refused at every address, or silent there for a full try. */
              report_unreachable(dial_host, rq.port, &di);
              told = 1; gave_up = 1; no_address = 1;
              break;
            }
            t = now_ms();
            left = t < deadline ? (int)(deadline - t) : 0;
            if (cur.s != SOCK_INVALID && left < ATT_MIN_WAIT_MS) {
              sock_close(cur.s); cur.s = SOCK_INVALID;
              room_give(); cur.room = 0;
            }
            spent = cur.s == SOCK_INVALID;
          }
          if (spent) {
            /* The budget ran out before this attempt could be made. The host
             * took a connection earlier in this same ladder, so it is not
             * unreachable: the ladder is simply over, the site is blocked, and
             * the attempt that never went out is not counted. */
            report_gave_up(&st, local_fails, rep_fam);
            told = 1; gave_up = 1;
            break;
          }
          /* The budget bounds the whole ladder, so the last wait gets what is left. */
          if (wait_ms > left) wait_ms = left;
        }
        rep_fam = cur.fam;
        memcpy(work, first, (size_t)flen);   /* strategies may rewrite in place */
        cur.sent = flen; cur.at = now_ms();
        if (c >= 0) { last_preset = c; tried_last = c; if (c < 32) tried |= 1u << c; }
        int r = attempt_send(cur.s, cur.fam, work, RELAY_BUF, flen, &pi, c);
        st.made++;
        if (r != 0) {
          /* A send that failed is one more failed attempt, never the end of
           * the ladder. Reset in the middle of going out is the network
           * refusing, like a reset in reply; any other failure is ours and
           * says nothing about the network either way. */
          if (r == ATT_REFUSED) note_refused(&st, &cur, 0);
          else local_fails++;
          sock_close(cur.s);
          if (cur.room) room_give();
        } else {
          legs_add(&st.L, cur);
          int quick = UNHEARD_MS + 3 * di.rtt_ms;
          if (quick > UNHEARD_MAX_MS) quick = UNHEARD_MAX_MS;
          int pk = -1;   /* the untouched request's connection, still open */
          for (int i = 0; i < st.L.n; i++) if (st.L.l[i].cand == ATT_PLAIN) { pk = i; break; }
          if (st.presumed && a == 1 && pk >= 0) {
            /* A technique presumed from other sites (st.presumed) went out
             * race_head after the untouched request. The rest of the list
             * waits for the untouched request as long as a fresh ladder
             * would have before its first technique: until it has been out
             * `quick`, when whether it arrived is asked (legs_unheard), and
             * if it did, until VERIFY_PLAIN_MS. Whatever the presumed
             * technique meets meanwhile, refused or unanswered, so a server
             * that is only slow, and turns the technique down, still opens
             * untouched as it did, with nothing reported; and a presumption
             * that does not fit this name costs no more time than a fresh
             * ladder before the rest of the list goes out. */
            uint64_t p0 = st.L.l[pk].at;
            r = await_until(&st, p0 + (uint64_t)quick, rbuf, RELAY_BUF, &rlen, &win);
            if (r == ATT_SILENT) {
              if (legs_unheard(&st.L)) st.silent++;
              else {
                uint64_t end = p0 + VERIFY_PLAIN_MS, least = now_ms() + ATT_MIN_WAIT_MS;
                r = await_until(&st, end > least ? end : least, rbuf, RELAY_BUF, &rlen, &win);
              }
            }
          } else if (a == 0 && !head && wait_ms > quick) {
            r = await_legs(&st, quick, rbuf, RELAY_BUF, &rlen, &win);
            if (r == ATT_SILENT) {
              if (legs_unheard(&st.L)) { st.silent++; if (!watch_tls) st.dropped = 1; }
              else r = await_legs(&st, wait_ms - quick, rbuf, RELAY_BUF, &rlen, &win);
            }
          } else {
            r = await_legs(&st, wait_ms, rbuf, RELAY_BUF, &rlen, &win);
          }
          /* A batch's wait is for all of its connections: one of them being
           * refused (a server that will not take that technique) does not
           * end it for the others. */
          if (burst && !mid) {
            uint64_t end = cur.at + (uint64_t)wait_ms;
            while (r == ATT_REFUSED && st.L.n > 0 && now_ms() < end)
              r = await_legs(&st, (int)(end - now_ms()), rbuf, RELAY_BUF, &rlen, &win);
          }
          if (r == ATT_OK) break;
          if (r == ATT_SILENT && mid) continue;   /* the batch's wait is its last attempt's */
          if (r == ATT_SILENT && !head) {
            if (a == 0 && st.opened_learned && watch_tls) { st.first_failed = 1; st.hurried = hurry; }
            if (hurry) one_record_first(cand + a + 1, ncand - a - 1);
            if (site_short && a == 0) st.silent++;   /* its site is known to be dropped: one silence is enough */
            if (++st.silent >= 2 && !st.saw_refusal && !watch_tls && !st.dropped) {
              /* Twice now the far end simply said nothing to a plain HTTP
               * request, and nothing has ever been refused. That is a slow
               * server far more often than a censored one, and a slow one is
               * not sent the request again and again: wait on what is open.
               * Unless the request never arrived (legs_unheard): then it is
               * the network dropping it without a word, as Türk Telekom does
               * to an http:// site it blocks, and the ladder goes on as a TLS
               * one does (Turkcell Superonline drops those the same way).
               * Until 2.6.75 it always stopped here: such a site never
               * opened, by a technique or by the last way out, and nothing
               * was said about it. */
              if (!legs_unheard(&st.L)) break;
              st.dropped = 1;
            }
          }
          /* The raced untouched request of a name whose site the last way
           * out carries: that silence is enough too. */
          if (r == ATT_SILENT && head && site_short && st.silent < 2) st.silent = 2;
          /* A network that drops without a word: the rest of the list at
           * once (BURST_BATCH). Not for a name that rests (COOL_MS). */
          if (r == ATT_SILENT && !burst && !follows && st.silent >= 2 && (watch_tls || st.dropped || st.saw_refusal)
              && st.L.max > LEG_COOL_MAX && a + 1 < ncand && a + 2 < ATT_MAX) {
            if (!burst_take(key)) {
              /* Another connection is going through the list for this
               * name: wait for what it finds, listening to what is open
               * here meanwhile. A technique it learned is what this one
               * tries next, and all it tries; if it found none, this one
               * is over too (and the name the last way out's: ex_recent). */
              follows = 1;
              uint64_t until = now_ms() + 12000;
              if (until > ladder_t0 + ATT_BUDGET_ALL_MS) until = ladder_t0 + ATT_BUDGET_ALL_MS;
              if (until > deadline) deadline = until + VERIFY_SILENT_MS + ATT_MIN_LEFT_MS;
              r = ATT_SILENT;
              while (now_ms() < until && burst_on(key) && !ex_recent(key)) {
                r = await_legs(&st, 300, rbuf, RELAY_BUF, &rlen, &win);
                if (r == ATT_OK) break;
              }
              if (r == ATT_OK) break;
              int f2, l2, i2, s2, sf2;
              ladder_start(key, 0, &f2, &l2, &i2, &s2, &sf2);
              if (l2 >= 0 && l2 < np && !(l2 < 32 && ((tried >> l2) & 1u))) {
                /* Twice, if need be: one attempt lost on the way is not
                 * the end of a connection that has nothing else to try. */
                cand[a + 1] = l2; cand[a + 2] = l2; ncand = a + 3;
                continue;
              }
              report_gave_up(&st, local_fails, rep_fam);
              told = 1; gave_up = 1;
              break;
            }
            burst = 1;
            st.L.max = LEG_MAX;
            int rest = ncand - (a + 1);
            int per = site_short ? BURST_SITE : BURST_BATCH;
            uint64_t need = (uint64_t)((rest + per - 1) / per) * VERIFY_SILENT_MS
                          + (uint64_t)rest * (uint64_t)(BURST_GAP_MS + 2 * di.rtt_ms + 20) + ATT_MIN_LEFT_MS + 500;
            uint64_t t = now_ms();
            if (t + need > deadline) deadline = t + need;
            if (deadline > ladder_t0 + ATT_BUDGET_ALL_MS) deadline = ladder_t0 + ATT_BUDGET_ALL_MS;
          }
        }
        if (!head || r != ATT_SILENT) atomic_fetch_add(&g_stats.probe_fail, 1);
        if (a + 1 >= ncand || now_ms() + ATT_MIN_LEFT_MS > deadline) {
          /* Nothing got through. This line is what a support log needs: the
           * host, how many techniques were tried, which address family was
           * used, and whether the network refused them or dropped them. */
          report_gave_up(&st, local_fails, rep_fam);
          told = 1; gave_up = 1;
          /* The whole list, and not one answered: only now is it the last
           * way out's (see BURST_BATCH). */
          if (a + 1 >= ncand && !follows) { tried_all = 1; ex_put(key); }
          break;
        }
      }

      /* Where this host's next ladder starts (see ladder_start). TLS, and
       * plain HTTP the network dropped: the other ladders stop at the second
       * silence instead of walking the list. One that met a refusal walks it
       * quickly enough, and starts from the top. */
      if (win < 0 && (watch_tls || st.dropped)) {
        if (gave_up && st.silent > 0 && last_preset >= 0 && (!st.saw_refusal || !tried_all))
          rs_put(key, (last_preset + 1) % np, !watch_tls);
        else if (gave_up) rs_drop(key);
        /* The site's next name carries on after the last technique tried here
         * (see ladder_start), refused or dropped alike: the point is to reach
         * the techniques this ladder had no time for. */
        char site[256];
        if (gave_up && last_preset >= 0 && site_key(key, site, sizeof(site))) rs_put(site, (last_preset + 1) % np, !watch_tls);
      }
      /* The last way out's only when the whole list was tried: by this ladder,
       * or by one before it not long ago (a name that rests does not walk it
       * again); or when its addresses stopped answering. */
      hand_over = gave_up && (tried_all || no_address || ex_recent(key));
      /* Nothing answered: for a while, its next ladders keep fewer connections
       * open (see COOL_MS). One that answers late, in the race below, ends
       * that again. */
      if (win < 0 && gave_up) cool_put(key);

      int pick = win;   /* the connection to relay */
      if (win < 0 && st.L.n > 0) {
        const char *fbt = (ip_literal(rq.host) && cut_key[0]) ? cut_key : rq.host;
        uint64_t race_ms = gave_up && hand_over && fallback_ok(rq.host) && fallback_ok(fbt) && fallback_alive() ? RACE_FB_MS : RACE_MAX_MS;
        int rr = race_legs(&st, client, rbuf, RELAY_BUF, &rlen, &win, first, &flen, race_ms);
        if (rr == 1) pick = win;
        else if (rr == 2) pick = 0;   /* the oldest: on a fresh ladder, the untouched request */
      }
      if (win >= 0) {
        int learnt = ladder_won(&st, &st.L.l[win]);
        used_presumed = st.presumed && !learnt && st.L.l[win].cand >= 0;
      }
      if (burst) burst_give(key);
      /* The network's own DNS (see there): its address got through, or did
       * not; or every technique failed at our own resolver's addresses. */
      if (watch_tls && nd) {
        if (win >= 0) { if (nd_state(rq.host) != ND_GOOD) nd_tell(rq.host, dial_host, "ok"); nd_put(rq.host, ND_GOOD); }
        else if (gave_up) {
          /* Found no better: left alone for a while. One that worked before
           * (a node of a CDN gone, say) starts over instead. */
          int was = nd_state(rq.host);
          if (was == ND_GOOD) nd_put(rq.host, ND_NONE); else nd_bad(rq.host, dial_host);
          if (was != ND_GOOD) nd_tell(rq.host, dial_host, "bad");
        }
      } else if (watch_tls && gave_up && win < 0 && dial_doh) {
        nd_failed(rq.host);
      }
      /* Another server of its site (see there): it got through, or not. */
      if (watch_tls && kin) {
        if (win >= 0) {
          char was[64];
          if (!kin_get(rq.host, was, sizeof(was)) || strcmp(was, dial_host) != 0) kin_tell(rq.host, dial_host, "ok");
          kin_mark(rq.host, dial_host, 1);
        } else if (gave_up) {
          kin_mark(rq.host, dial_host, 0);
          kin_tell(rq.host, dial_host, "bad");
        }
      }
      leg cur = { SOCK_INVALID, fam, 0, 0, ATT_PLAIN, 0, 0 };
      if (pick >= 0) { cur = legs_take(&st.L, pick); used_cand = cur.cand; }
      legs_close(&st.L);
      /* A connection that went out before the client sent more has not been
       * given those bytes yet. */
      if (cur.s != SOCK_INVALID && flen > cur.sent) {
        if (sock_send_all(cur.s, first + cur.sent, (size_t)(flen - cur.sent), 0) == 0)
          atomic_fetch_add(&g_stats.bytes_up, (uint64_t)(flen - cur.sent));
      }
      up = cur.s; fam = cur.fam;
      /* Still unanswered, and nothing has been said about it yet: let the relay
       * report it if it stays that way. */
      if (rlen == 0 && !told) waiting = cur.at;
    }
  }

  /* Every technique tried and nothing answered (hand_over): the same request
   * through the last way out, where there is one; the name then goes
   * straight there for a while (see fb_put). The connection kept in case the
   * site answers late is let go: the last way out is the better bet by now.
   * A ladder that only ran out of time is not that: its connections are
   * listened to as before there was a last way out, and the name's next
   * ladder carries on down the list. */
  if (gave_up && hand_over && rlen == 0 && flen > 0) {
    const char *target = (ip_literal(rq.host) && cut_key[0]) ? cut_key : rq.host;
    if (fallback_ok(rq.host) && fallback_ok(target) && public_may(&rq, target)) {
      proxy_ref x = fallback_ref();
      sock_t fb = proxy_open(&x, target, rq.port);
      if (fb != SOCK_INVALID && sock_send_all(fb, first, (size_t)flen, 0) == 0) {
        if (up != SOCK_INVALID) sock_close(up);
        up = fb; fam = 0;
        if (fb_put(target)) fallback_tell(target);
        /* The rest of the list, behind it. */
        bg_search(target, cut_key[0] ? cut_key : target, dial_host, rq.port, dial_doh, first, flen, tried,
                  tried_last >= 0 ? (tried_last + 1) % strategy_preset_count() : 0);
        atomic_fetch_add(&g_stats.fallback, 1);
        conns_route(t_conn, CONN_TOR);
        used_cand = ATT_PLAIN;
        /* Not this engine's techniques at work: nothing to learn from it. */
        cut_key[0] = 0; watch_tls = 0; raw_done = 1; waiting = 0; gave_up = 0;
        atomic_fetch_add(&g_stats.bytes_up, (uint64_t)flen);
      } else if (fb != SOCK_INVALID) {
        sock_close(fb);
      }
    }
  }

  /* The CDN's copy the network's DNS gave got nowhere: not again for a while. */
  if (cdn_near && (up == SOCK_INVALID || gave_up)) near_failed(rq.host);
  if (up == SOCK_INVALID) goto done;
  /* How it went out, for the Connections list (Tor is said where it is used).
   * A technique fixed with --strategy goes to every site alike: that says
   * nothing about this one, and the app counts "technique" as a site opened. */
  if (used_cand >= 0) conns_route(t_conn, CONN_TECHNIQUE);
  if (rq.ver == 2 && rq.ka && !(watch_tls && cut_key[0]) && raw_done) {
    next = http_keepalive(client, up, fam, used_cand, first, flen, rbuf, rlen, rq.host, rq.port);
    goto done;
  }
  if (rlen > 0) {
    if (sock_send_all(client, rbuf, (size_t)rlen, 0) != 0) goto done;
    atomic_fetch_add(&g_stats.bytes_down, (uint64_t)rlen);
  }
  {
    cut_watch cw;
    memset(&cw, 0, sizeof(cw));
    cw.host = (watch_tls && cut_key[0]) ? cut_key : NULL;
    cw.fam = fam;
    cw.down = (uint64_t)rlen;
    cw.waiting = waiting;
    cw.gave_up = gave_up;
    cw.cand = used_cand;
    if (rlen > 0) tls_follow(&cw.tt, rbuf, rlen);
    relay(client, up, &cw);
    /* Only a technique that changes what the server is given can be the
     * cause: a ClientHello in records (TLSREC) or a decoy (FAKE). One that
     * only cuts the TCP stream hands the server the very same bytes, so the
     * certificate is the site's own whatever the app did next; taking such an
     * app's alert for a refusal (the Roblox app, closing connections it no
     * longer wants) threw away a technique that worked, one after another,
     * and with it parts of the game. */
    if (cw.host && used_cand >= 0 && used_cand < strategy_preset_count()
        && preset_traits(strategy_preset(used_cand)) && client_refused(&cw)) {
      int next = hs_on_refused(cw.host, used_cand, used_presumed);
      char h[256];
      json_host(h, sizeof(h), cw.host);
      /* avoid: the kinds now left out for it, for the app to keep and give
       * back after a restart (AVOID), where this table starts empty. */
      engine_printf("{\"type\":\"refused\",\"host\":\"%s\",\"strategy\":\"%s\",\"next\":\"%s\",\"avoid\":%u}\n",
                    h, strategy_preset(used_cand)->name, next >= 0 ? strategy_preset(next)->name : "", av_get(cw.host));
    }
    if (!raw_done) {
      /* Any answer at all: it got through. Nothing, and the server ended it:
       * refused. Nothing, and the app gave up after a while: unanswered. An
       * app that left sooner than that says nothing either way. */
      if (cw.down > 0)
        raw_result(cut_key, rq.port, raw_cand, raw_inh, 1, 0, fam, 0);
      else if (cw.ended == 1) {
        /* The app is still connected: held a moment if this was told. */
        if (raw_result(cut_key, rq.port, raw_cand, raw_inh, 0, RAW_FAIL_REFUSED, fam, peer_port(client)) &&
            !g_cfg.auth_user[0])
          sleep_ms(RAW_HOLD_MS);
      } else if (cw.ended == 2 && age_ms(now_ms(), raw_at) >= RAW_SILENT_MS)
        raw_result(cut_key, rq.port, raw_cand, raw_inh, 0, RAW_FAIL_SILENT, fam, 0);
    }
  }

done:
  conns_end(t_conn);
  t_conn = -1;
  if (up != SOCK_INVALID) sock_close(up);
  free(first); free(work); free(rbuf); free(rq.head);
  atomic_fetch_sub(&g_stats.conns_active, 1);
  if (next && g_running) return 1;
  sock_close_graceful(client);
  return 0;
}

static void handle(sock_t client) {
  while (handle_one(client)) {}
}

/* The connection's socket travels as the thread's argument itself: nothing
 * to allocate, nothing to free. */
static void *conn_thread(void *p) {
  sock_t c = (sock_t)(uintptr_t)p;
  handle(c);
  return NULL;
}

/* What one accept loop serves: its listening socket, and the start it
 * belongs to (g_generation). */
typedef struct { sock_t l; unsigned gen; } accept_arg;

static int accept_current(unsigned gen) {
  return atomic_load(&g_running) && atomic_load(&g_generation) == gen;
}

static void *accept_loop(void *p) {
  accept_arg a = *(accept_arg *)p;
  free(p);
  while (accept_current(a.gen)) {
    struct sockaddr_storage ca; socklen_t cl = sizeof(ca);
    sock_t c = accept(a.l, (struct sockaddr *)&ca, &cl);
    if (c == SOCK_INVALID) {
      if (!accept_current(a.gen)) break;
      sleep_ms(5);
      continue;
    }
    /* Stopped while it waited: the connection is for no engine. */
    if (!accept_current(a.gen)) { sock_close(c); break; }
    /* Cap concurrency so a flood of localhost connections cannot exhaust
     * threads/memory. conns_active is decremented when each handler returns. */
    if (atomic_load(&g_stats.conns_active) >= MAX_CONNS) {
      sock_close(c);
      continue;
    }
    if (thread_spawn(conn_thread, (void *)(uintptr_t)c, 256 * 1024) != 0) sock_close(c);
  }
#if defined(__linux__)
  /* engine_stop only shut it down (see there): the loop closes it. */
  sock_close(a.l);
#endif
  return NULL;
}

/* The tables' locks and the output's, made once per process: a start after a
 * stop in the same process (embedded) must not make a lock anew while a
 * connection of the earlier engine may hold it. */
static void engine_init_once(void) {
  static int done = 0;
  if (done) return;
  done = 1;
  mutex_init(&g_hs_mx);
  mutex_init(&g_unreach_mx);
  mutex_init(&g_ok_mx);
  mutex_init(&g_win_mx);
  mutex_init(&g_fambad_mx);
  mutex_init(&g_up_relay_mx);
  mutex_init(&g_cool_mx);
  mutex_init(&g_fb_mx);
  mutex_init(&g_cuts_mx);
  mutex_init(&g_fbmiss_mx);
  mutex_init(&g_bg_mx);
  conns_init();
  mutex_init(&g_seen_mx);
  mutex_init(&g_raw_mx);
  mutex_init(&g_osdns_mx);
  mutex_init(&g_nd_mx);
  mutex_init(&g_front_mx);
  mutex_init(&g_kin_mx);
  mutex_init(&g_near_mx);
  strategy_raw_count();   /* the raw list built before any thread reads it */
  mutex_init(&g_out_mx);
  g_out_mx_ready = 1;
}

/* ── DNS that goes around the device's tunnel (--fake-net) ───────────────
 * On a phone or tablet the tunnel answers apps' lookups with stand-in
 * addresses, and their connections come here by name. Connections that keep
 * coming by a real address, carrying a site's name, while none at all come
 * by name, mean something else answers the apps' lookups: a DNS profile
 * (AdGuard, NextDNS, 1.1.1.1, a school's or employer's), or Android's
 * Private DNS. Shroudly still reads the name in each connection, but the
 * apps get that other service's answers, a block page's address among them.
 * Said once a run ({"type":"dns_around"}); the app tells the user where to
 * turn it off. */
#define DNS_AROUND_MIN   12
#define DNS_AROUND_AFTER (20 * 1000)
static atomic_int g_dns_named, g_dns_around, g_dns_said;
static _Atomic uint64_t g_dns_first;

static void dns_way(int by_address, const char *name) {
  uint64_t now = now_ms();
  uint64_t zero = 0;
  atomic_compare_exchange_strong(&g_dns_first, &zero, now);
  if (!by_address) { atomic_fetch_add(&g_dns_named, 1); return; }
  int n = atomic_fetch_add(&g_dns_around, 1) + 1;
  if (n < DNS_AROUND_MIN || atomic_load(&g_dns_named) > 0) return;
  if (now - atomic_load(&g_dns_first) < DNS_AROUND_AFTER) return;
  int expected = 0;
  if (!atomic_compare_exchange_strong(&g_dns_said, &expected, 1)) return;
  char h[256];
  json_host(h, sizeof(h), name);
  engine_printf("{\"type\":\"dns_around\",\"n\":%d,\"host\":\"%s\"}\n", n, h);
}

static void dns_way_forget(void) {
  atomic_store(&g_dns_named, 0); atomic_store(&g_dns_around, 0);
  atomic_store(&g_dns_said, 0); atomic_store(&g_dns_first, 0);
}

/* The names the last way out carried, forgotten (FALLBACK-FORGET): the app
 * says so when something better than Tor is there now (Advanced mode came
 * on), so their next connections walk the ladder again before Tor. Tor is
 * the last of all ways, never the habit of a name. */
void engine_fallback_forget(void) {
  mutex_lock(&g_fb_mx);
  memset(g_fb, 0, sizeof(g_fb));
  mutex_unlock(&g_fb_mx);
  cuts_forget();
  fbmiss_forget();
  ex_forget();
}

/* UNTOR: the name and every name under it leave the last way out's list
 * too, so their next connections take the usual way at once. */
void engine_fallback_drop(const char *name) {
  char n[256];
  size_t nl = 0;
  while (name && *name == ' ') name++;
  for (; name && name[nl] && nl + 1 < sizeof(n); nl++) n[nl] = (char)tolower((unsigned char)name[nl]);
  n[nl] = 0;
  if (!nl) return;
  mutex_lock(&g_fb_mx);
  for (int i = 0; i < FB_SLOTS; i++) {
    /* A range (UNTOR address/bits): the addresses in it it carried. */
    if (strchr(n, '/')) { if (g_fb[i].host[0] && conns_in_range(n, g_fb[i].host)) memset(&g_fb[i], 0, sizeof(g_fb[i])); continue; }
    size_t hl = strlen(g_fb[i].host);
    if (hl < nl || strcmp(g_fb[i].host + hl - nl, n) != 0) continue;
    if (hl == nl || g_fb[i].host[hl - nl - 1] == '.') memset(&g_fb[i], 0, sizeof(g_fb[i]));
  }
  mutex_unlock(&g_fb_mx);
}

/* Everything an engine has learned about hosts and resolvers: a start is a
 * fresh engine, as a new process was (the app sends back what it keeps
 * itself, see LEARN). In a process that has just started it is all empty
 * already. */
static void engine_forget(void) {
  mutex_lock(&g_hs_mx);
  memset(g_hs, 0, sizeof(g_hs));
  memset(g_rs, 0, sizeof(g_rs));
  memset(g_net, 0, sizeof(g_net));
  memset(g_av, 0, sizeof(g_av));
  mutex_unlock(&g_hs_mx);
  mutex_lock(&g_ok_mx);
  memset(g_ok, 0, sizeof(g_ok));
  mutex_unlock(&g_ok_mx);
  mutex_lock(&g_cool_mx);
  memset(g_cool, 0, sizeof(g_cool));
  memset(g_ex, 0, sizeof(g_ex));
  memset(g_burst, 0, sizeof(g_burst));
  mutex_unlock(&g_cool_mx);
  mutex_lock(&g_fb_mx);
  memset(g_fb, 0, sizeof(g_fb));
  mutex_unlock(&g_fb_mx);
  cuts_forget();
  fbmiss_forget();
  dns_way_forget();
  /* The list by name and the user's blocks: the app gives its blocks again
   * after every start. */
  conns_forget();
  conns_block_clear();
  appof_forget();
  atomic_store(&g_fb_ok_at, 0);
  mutex_lock(&g_win_mx);
  memset(g_win, 0, sizeof(g_win));
  mutex_unlock(&g_win_mx);
  mutex_lock(&g_fambad_mx);
  memset(g_fambad, 0, sizeof(g_fambad));
  mutex_unlock(&g_fambad_mx);
  mutex_lock(&g_unreach_mx);
  memset(g_unreach, 0, sizeof(g_unreach));
  mutex_unlock(&g_unreach_mx);
  mutex_lock(&g_seen_mx);
  memset(g_seen, 0, sizeof(g_seen));
  mutex_unlock(&g_seen_mx);
  mutex_lock(&g_raw_mx);
  memset(g_raw, 0, sizeof(g_raw));
  memset(g_raw_unreach, 0, sizeof(g_raw_unreach));
  g_raw_unreach_win = 0; g_raw_unreach_n = 0; g_raw_good = -1;
  memset(g_raw_seen, 0, sizeof(g_raw_seen)); g_raw_seen_at = 0;
  mutex_unlock(&g_raw_mx);
  mutex_lock(&g_osdns_mx);
  memset(g_osdns, 0, sizeof(g_osdns));
  g_osdns_slow_until = 0;
  mutex_unlock(&g_osdns_mx);
  mutex_lock(&g_nd_mx);
  memset(g_nd, 0, sizeof(g_nd));
  mutex_unlock(&g_nd_mx);
  mutex_lock(&g_near_mx);
  memset(g_near, 0, sizeof(g_near));
  mutex_unlock(&g_near_mx);
  /* What was learned of the user's own server's UDP: another server, or the
   * same one after its firewall was opened, is asked anew. */
  atomic_store(&g_up_udp_no, 0);
  atomic_store(&g_up_udp_told, 0);
  atomic_store(&g_up_udp_heard, 0);
  atomic_store(&g_up_udp_sent, 0);
  atomic_store(&g_up_udp_first, 0);
  mutex_lock(&g_up_relay_mx);
  memset(g_up_relays, 0, sizeof(g_up_relays));
  g_up_nrelays = 0;
  mutex_unlock(&g_up_relay_mx);
  mutex_lock(&g_front_mx);
  memset(g_front, 0, sizeof(g_front));
  mutex_unlock(&g_front_mx);
  mutex_lock(&g_kin_mx);
  memset(g_kin, 0, sizeof(g_kin));
  memset(g_kinr, 0, sizeof(g_kinr));
  mutex_unlock(&g_kin_mx);
  doh_portal(0, NULL); /* an earlier run's sign-in page (the app says so again) */
  doh_clear_cache();   /* the answers, and which resolvers were found dead */
}

int engine_start(const engine_config *cfg) {
  engine_init_once();
  /* Each copy stays linked from the last (g_cfg_kept), so none is ever
   * unreachable, for a leak checker as much as for the connections. */
  cfg_copy *own = (cfg_copy *)malloc(sizeof(*own));
  if (!own) return -1;
  own->cfg = *cfg;
  own->prev = g_cfg_kept;
  g_cfg_kept = own;
  atomic_store(&g_cfg_ptr, &own->cfg);
  /* The counters start over. conns_active is what is open right now: in a
   * process that has run an engine before (embedded), connections of that
   * one may still be finishing, and they count themselves out when they do. */
  atomic_store(&g_stats.conns_total, 0);
  atomic_store(&g_stats.bytes_up, 0);
  atomic_store(&g_stats.bytes_down, 0);
  atomic_store(&g_stats.desync_applied, 0);
  atomic_store(&g_stats.tls_seen, 0);
  atomic_store(&g_stats.http_seen, 0);
  atomic_store(&g_stats.probe_success, 0);
  atomic_store(&g_stats.probe_fail, 0);
  atomic_store(&g_stats.fallback, 0);
  atomic_store(&g_stats.udp_in, 0);
  doh_init(cfg->doh_host, cfg->doh_ip);
  engine_forget();

  struct sockaddr_in addr;
  memset(&addr, 0, sizeof(addr));
  addr.sin_family = AF_INET;
  addr.sin_port = htons((uint16_t)cfg->listen_port);
  if (inet_pton(AF_INET, cfg->listen_addr[0] ? cfg->listen_addr : "127.0.0.1",
                &addr.sin_addr) != 1) {
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  }

  sock_t l = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (l == SOCK_INVALID) return -1;
  int yes = 1;
#ifdef _WIN32
  /* SO_REUSEADDR does not mean on Windows what it means elsewhere: it lets a
   * second process bind the same address and port and take over the
   * connections, which for a proxy the whole system is pointed at would hand
   * every request to whoever asked second. SO_EXCLUSIVEADDRUSE is the option
   * that reserves the port. */
  setsockopt(l, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, (const char *)&yes, sizeof(yes));
#else
  setsockopt(l, SOL_SOCKET, SO_REUSEADDR, (const char *)&yes, sizeof(yes));
#endif
  if (bind(l, (struct sockaddr *)&addr, sizeof(addr)) != 0) {
    sock_close(l); return -2;
  }
  if (listen(l, 128) != 0) {
    sock_close(l); return -3;
  }
  accept_arg *aa = (accept_arg *)malloc(sizeof(*aa));
  if (!aa) { sock_close(l); return -1; }
  aa->l = l;
  aa->gen = atomic_fetch_add(&g_generation, 1) + 1;

  struct sockaddr_in on; socklen_t onl = sizeof(on);   /* (the port asked for may be 0: any) */
  memset(&on, 0, sizeof(on));
  if (getsockname(l, (struct sockaddr *)&on, &onl) != 0) on.sin_port = 0;
  atomic_store(&g_listen_at, on.sin_port && on.sin_family == AF_INET ? ((uint64_t)on.sin_addr.s_addr << 16) | ntohs(on.sin_port) : 0);
  atomic_store(&g_listener, l);
  atomic_store(&g_running, 1);
  /* With --auto the ladder decides, not --strategy; say how many techniques it
   * has here so the app can describe what is actually running. */
  /* pid: which process the engine is (a supervisor that did not start it
   * through a handle it keeps can tell it by that). */
#ifdef _WIN32
  long pid = (long)GetCurrentProcessId();
#else
  long pid = (long)getpid();
#endif
  engine_printf("{\"type\":\"ready\",\"port\":%d,\"techniques\":%d,\"pid\":%ld}\n", cfg->listen_port,
                usable_presets(), pid);
  if (thread_spawn(accept_loop, aa, 256 * 1024) != 0) {
    free(aa);
    atomic_store(&g_running, 0);
    atomic_store(&g_listener, SOCK_INVALID);
    sock_close(l);
    return -1;
  }
  return 0;
}

void engine_stop(void) {
  atomic_store(&g_running, 0);
  /* Taken once: a signal's stop and the end of the run can come together. */
  sock_t l = atomic_exchange(&g_listener, SOCK_INVALID);
  if (l != SOCK_INVALID) {
#if defined(__linux__)
    /* On Linux close() does not wake an accept() blocked on the socket in
     * another thread; shutdown() does, and stops new connections the same.
     * The accept loop then closes it, so the descriptor is never closed under
     * the loop and handed to something else in the process meanwhile (an
     * engine run inside another program, see engine_main). */
    shutdown(l, SHUT_RDWR);
#else
    sock_close(l);
#endif
  }
}

/* Called by the probe subsystem to record a working strategy for a host. */
void engine_learn(const char *host, int preset) { hs_put(host, preset); }

/* What an earlier run learned (the app keeps it across restarts): a host, the
 * technique by name, and how long ago it was learned. It is stored as that
 * old, so one learned more than HS_VERIFY_MS ago is checked against the
 * untouched request before it is relied on again, and one that no longer
 * works is replaced by the ladder like any other. 0, or -1 for a name that
 * is not a host, a technique this build does not have, or one that cannot
 * do anything here. */
/* AVOID <host> <kinds> <seconds ago>: what an earlier run found this name's
 * server cannot take (hs_on_refused), kept by the app across restarts; the
 * same TTL from when it was found. 0, or -1 for a bad or stale line. */
int engine_avoid(const char *host, unsigned mask, uint64_t age) {
  size_t n = strlen(host);
  if (n == 0 || n > 253 || ip_literal(host)) return -1;
  for (size_t i = 0; i < n; i++) {
    char c = host[i];
    if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '-')) return -1;
  }
  mask &= (TRAIT_TLSREC | TRAIT_FAKE);
  if (!mask || age >= AV_TTL_MS) return -1;
  uint64_t now = now_ms();
  mutex_lock(&g_hs_mx);
  av_add(host, mask);
  for (int i = 0; i < AV_SIZE; i++)
    if (g_av[i].used && strcmp(g_av[i].host, host) == 0) { g_av[i].t = now > age ? now - age : 0; break; }
  mutex_unlock(&g_hs_mx);
  return 0;
}

int engine_restore(const char *host, const char *technique, uint64_t age) {
  size_t n = strlen(host);
  if (n == 0 || n > 253) return -1;
  /* A raw technique (a stream that is not TLS or HTTP), learned for an
   * address or a name alike. */
  if (strncmp(technique, "raw-", 4) == 0) {
    for (size_t i = 0; i < n; i++) {
      char c = host[i];
      if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '-' || c == ':')) return -1;
    }
    return raw_restore(host, technique, age);
  }
  if (ip_literal(host)) return -1;
  for (size_t i = 0; i < n; i++) {
    char c = host[i];
    if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '-')) return -1;
  }
  int p = -1, np = strategy_preset_count();
  for (int i = 0; i < np; i++) if (strcmp(strategy_preset(i)->name, technique) == 0) { p = i; break; }
  if (p < 0 || !preset_usable(strategy_preset(p))) return -1;
  /* Of a kind this name's server cannot take (AVOID, given first): not
   * restored, so its first connection does not meet the same refusal. */
  if (preset_traits(strategy_preset(p)) & av_get(host)) return -1;
  hs_put(host, p);
  uint64_t now = now_ms(), t = now > age ? now - age : 0;
  char site[256];
  mutex_lock(&g_hs_mx);
  int i = hs_find(host);
  if (i >= 0) g_hs[i].t = g_hs[i].proved = g_hs[i].told = t;
  if (site_key(host, site, sizeof(site)) && (i = hs_find(site)) >= 0) g_hs[i].t = g_hs[i].proved = g_hs[i].told = t;
  mutex_unlock(&g_hs_mx);
  return 0;
}
