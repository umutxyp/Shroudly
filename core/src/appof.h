/*
 * Which program a connection came from, for "Apps always through Tor": the
 * user picks a program of this computer, or an app of this phone, and all of
 * it goes through the last way out, whatever names it asks for. (The apps in
 * electron/tor-apps.js are picked by their names instead, on every system.)
 *
 * On a computer a program reaches the engine over loopback, through the
 * system proxy, and the system knows whose socket the other end is: the TCP
 * table on Windows, /proc on Linux, libproc on macOS. A program is known by
 * its file's own name (chrome.exe, firefox; on macOS the application it is
 * part of), which an update does not change.
 *
 * On a phone every connection comes from the tunnel, so the tunnel says
 * first whose it was, in a note before the SOCKS greeting (hev_note.c), and
 * the app asks Android for the owner (appof_set_lookup): the key is then the
 * app's user id. The desktop's proxy for programs that take one from their
 * environment (electron/app-proxy.js) writes the same note for the program
 * behind it:
 *
 *   06 'S'  protocol (6 TCP, 17 UDP)  family (4, 6)
 *   its own port, the port it connected to  (big endian)
 *   its own address, the address it connected to  (16 bytes each)
 *
 * Nothing is looked up while no program is picked and nobody asks for the
 * list (APPS). Anything on this computer could write a note about another
 * program: all it gets is its own connection sent through Tor.
 *
 *   APP-TOR <key>, APP-UNTOR <key>, APP-TOR-CLEAR   the programs picked; its
 *       open connections end, so the next ones go the way it now goes
 *   APP-SELF <pid>  Shroudly's own process: never listed, never picked
 *   APPS  -> {"type":"app","key":K,"name":N,"open":n,"tor":0|1} for each
 *            program seen, then {"type":"apps_end","n":N}
 */
#ifndef SHROUDLY_APPOF_H
#define SHROUDLY_APPOF_H

#include <stddef.h>
#include <stdint.h>

#define APP_NOTE_0   0x06
#define APP_NOTE_1   0x53   /* 'S' */
#define APP_NOTE_LEN 40     /* with the two above */
#define APPOF_KEY    200
#define APPOF_MAX    64

typedef struct {
  uint8_t  set;     /* 0: not known */
  uint8_t  proto;   /* 6, 17 */
  uint8_t  fam;     /* 4, 6 */
  uint16_t sport, dport;
  uint8_t  src[16], dst[16];
} app_flow;

/* The note after its first two bytes (APP_NOTE_LEN - 2 of them): 0, or -1
 * when it is not one. */
int  appof_note(const uint8_t *b, app_flow *f);
/* The whole note for f into b (APP_NOTE_LEN bytes): its length, or 0 when
 * there is nothing to say. */
int  appof_note_put(uint8_t *b, const app_flow *f);

/* The programs picked. add: 1 new, 0 there already, -1 not a key or no room;
 * del: 1 it was there. */
int  appof_tor_add(const char *key);
int  appof_tor_del(const char *key);
void appof_tor_clear(void);
int  appof_tor_any(void);
/* Moves with every change: what was found before it is asked again. */
unsigned appof_gen(void);
/* 1 if f is a connection of a program picked. */
int  appof_tor(const app_flow *f);

/* Which of n connections (f) are the program key's: mine[i] 1 or 0. */
void appof_whose(const app_flow *f, int n, const char *key, uint8_t *mine);
/* The list (APPS): n open connections, app[i] what appof_seen gave for one
 * before (0: not looked at yet, -1: nobody's), written back. */
void appof_emit(const app_flow *f, int *app, int n);

/* A phone's own way to the owner: writes the key, 0; or -1. */
typedef int (*appof_lookup)(const app_flow *f, char *key, size_t cap);
void appof_set_lookup(appof_lookup fn);
void appof_self(long pid);
/* A new run: nothing picked, nothing seen. */
void appof_forget(void);

#endif
