/* rawown.c — whether a connection is the app's own engine's (rawown.h). */
#include "rawown.h"

#include <ctype.h>
#include <string.h>

int rawown_engine_name(const char *base) {
  static const char want[] = "shroudly-core";
  if (!base) return 0;
  for (size_t i = 0; i < sizeof(want) - 1; i++)
    if (tolower((unsigned char)base[i]) != want[i]) return 0;   /* a shorter name ends at its 0 */
  return 1;
}

#if defined(_WIN32)

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <windows.h>
#include <iphlpapi.h>
#include <stdlib.h>

#define OWN_PIDS   32
#define OWN_TTL_MS 60000

typedef struct { DWORD pid; int own; uint64_t t; int used; } pid_ent;
static pid_ent g_pids[OWN_PIDS];
static int g_pid_next;

static int image_is_engine(DWORD pid) {
  if (pid == GetCurrentProcessId()) return 1;
  HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!h) return 0;
  char path[1024];
  DWORD n = (DWORD)sizeof(path);
  int own = 0;
  if (QueryFullProcessImageNameA(h, 0, path, &n) && n > 0 && n < sizeof(path)) {
    path[n] = 0;
    const char *b = path + n;
    while (b > path && b[-1] != '\\' && b[-1] != '/') b--;
    own = rawown_engine_name(b);
  }
  CloseHandle(h);
  return own;
}

static int pid_is_engine(DWORD pid, uint64_t now_ms) {
  for (int i = 0; i < OWN_PIDS; i++)
    if (g_pids[i].used && g_pids[i].pid == pid && now_ms - g_pids[i].t <= OWN_TTL_MS) return g_pids[i].own;
  int own = image_is_engine(pid);
  pid_ent *e = &g_pids[g_pid_next];
  g_pid_next = (g_pid_next + 1) % OWN_PIDS;
  e->pid = pid; e->own = own; e->t = now_ms; e->used = 1;
  return own;
}

int rawown_engine4(const uint8_t *ip, const uint8_t *tcp, uint64_t now_ms) {
  static MIB_TCPTABLE_OWNER_PID *t;   /* kept between calls: the packet thread's alone */
  static DWORD cap;
  if (!ip || !tcp) return 0;
  DWORD la, ra; u_short lp, rp;      /* all in network order, as the table keeps them */
  memcpy(&la, ip + 12, 4); memcpy(&ra, ip + 16, 4);
  memcpy(&lp, tcp, 2);     memcpy(&rp, tcp + 2, 2);
  for (int tries = 0; ; tries++) {
    if (!t) {
      if (cap < 64 * 1024) cap = 64 * 1024;
      t = (MIB_TCPTABLE_OWNER_PID *)malloc(cap);
      if (!t) { cap = 0; return 0; }
    }
    DWORD size = cap;
    DWORD rc = GetExtendedTcpTable(t, &size, FALSE, AF_INET, TCP_TABLE_OWNER_PID_CONNECTIONS, 0);
    if (rc == NO_ERROR) break;
    if (rc != ERROR_INSUFFICIENT_BUFFER || tries >= 3) return 0;
    free(t); t = NULL;
    cap = size + 16 * 1024;           /* it grew meanwhile: room to spare */
  }
  for (DWORD i = 0; i < t->dwNumEntries; i++) {
    const MIB_TCPROW_OWNER_PID *r = &t->table[i];
    if (r->dwLocalAddr == la && (u_short)r->dwLocalPort == lp &&
        r->dwRemoteAddr == ra && (u_short)r->dwRemotePort == rp)
      return pid_is_engine(r->dwOwningPid, now_ms);
  }
  return 0;
}

#else

int rawown_engine4(const uint8_t *ip, const uint8_t *tcp, uint64_t now_ms) {
  (void)ip; (void)tcp; (void)now_ms;
  return 0;
}

#endif
