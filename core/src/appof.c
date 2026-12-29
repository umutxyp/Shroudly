/* appof.c: see appof.h. */
#include "platform.h"
#include "engine.h"
#include "appof.h"

#include <ctype.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* The system is asked only where the engine is a program of its own: inside
 * an app (Android, Apple) the app says who (appof_set_lookup), or nobody
 * does. */
#if !defined(SHROUDLY_NO_MAIN)
#define APPOF_SYSTEM 1
#endif

static mutex_t g_mx;
static atomic_int g_ready, g_npick;
static atomic_uint g_gen;
static char g_pick[APPOF_MAX][APPOF_KEY];
static _Atomic(appof_lookup) g_lookup;
static atomic_long g_self;

/* The programs seen, for the list: never shorter while it runs, the one
 * longest not seen making room. */
typedef struct { char key[APPOF_KEY], name[APPOF_KEY]; uint64_t last; int open; } seen_app;
static seen_app g_seen[APPOF_MAX];

static void ready(void) {
  int no = 0;
  if (atomic_compare_exchange_strong(&g_ready, &no, 1)) { mutex_init(&g_mx); atomic_store(&g_ready, 2); }
  while (atomic_load(&g_ready) != 2) sleep_ms(1);
}

int appof_note(const uint8_t *b, app_flow *f) {
  memset(f, 0, sizeof(*f));
  if ((b[0] != 6 && b[0] != 17) || (b[1] != 4 && b[1] != 6)) return -1;
  f->proto = b[0]; f->fam = b[1];
  f->sport = (uint16_t)((b[2] << 8) | b[3]);
  f->dport = (uint16_t)((b[4] << 8) | b[5]);
  memcpy(f->src, b + 6, 16);
  memcpy(f->dst, b + 22, 16);
  f->set = f->sport != 0;
  return 0;
}

int appof_note_put(uint8_t *b, const app_flow *f) {
  if (!f->set) return 0;
  b[0] = APP_NOTE_0; b[1] = APP_NOTE_1; b[2] = f->proto; b[3] = f->fam;
  b[4] = (uint8_t)(f->sport >> 8); b[5] = (uint8_t)f->sport;
  b[6] = (uint8_t)(f->dport >> 8); b[7] = (uint8_t)f->dport;
  memcpy(b + 8, f->src, 16);
  memcpy(b + 24, f->dst, 16);
  return APP_NOTE_LEN;
}

/* A key as it is kept: no control characters, ASCII letters small. */
static int key_of(char *out, const char *in) {
  size_t n = 0;
  while (in && *in == ' ') in++;
  for (; in && in[n]; n++) {
    unsigned char c = (unsigned char)in[n];
    if (n + 1 >= APPOF_KEY || c < 0x20 || c == 0x7f) return -1;
    out[n] = c < 0x80 ? (char)tolower(c) : (char)c;
  }
  while (n > 0 && out[n - 1] == ' ') n--;
  out[n] = 0;
  return n ? 0 : -1;
}

static int picked(const char *key) {   /* under the lock */
  int n = atomic_load(&g_npick);
  for (int i = 0; i < n; i++) if (!strcmp(g_pick[i], key)) return i;
  return -1;
}

int appof_tor_add(const char *key) {
  char k[APPOF_KEY];
  if (key_of(k, key) != 0) return -1;
  ready();
  int r = 0;
  mutex_lock(&g_mx);
  int n = atomic_load(&g_npick);
  if (picked(k) < 0) {
    if (n < APPOF_MAX) { memcpy(g_pick[n], k, sizeof(k)); atomic_store(&g_npick, n + 1); r = 1; }
    else r = -1;
  }
  atomic_fetch_add(&g_gen, 1);
  mutex_unlock(&g_mx);
  return r;
}

int appof_tor_del(const char *key) {
  char k[APPOF_KEY];
  if (key_of(k, key) != 0) return 0;
  ready();
  mutex_lock(&g_mx);
  int i = picked(k), n = atomic_load(&g_npick);
  if (i >= 0) {
    if (i != n - 1) memcpy(g_pick[i], g_pick[n - 1], APPOF_KEY);
    atomic_store(&g_npick, n - 1);
  }
  atomic_fetch_add(&g_gen, 1);
  mutex_unlock(&g_mx);
  return i >= 0;
}

void appof_tor_clear(void) {
  ready();
  mutex_lock(&g_mx);
  atomic_store(&g_npick, 0);
  atomic_fetch_add(&g_gen, 1);
  mutex_unlock(&g_mx);
}

int appof_tor_any(void) { return atomic_load(&g_npick) > 0; }
unsigned appof_gen(void) { return atomic_load(&g_gen); }
void appof_set_lookup(appof_lookup fn) { atomic_store(&g_lookup, fn); }
void appof_self(long pid) { atomic_store(&g_self, pid); }

void appof_forget(void) {
  ready();
  mutex_lock(&g_mx);
  atomic_store(&g_npick, 0);
  atomic_fetch_add(&g_gen, 1);
  memset(g_seen, 0, sizeof(g_seen));
  mutex_unlock(&g_mx);
}

#if defined(APPOF_SYSTEM)

static const char *base_of(const char *path) {
  const char *b = path;
  for (const char *p = path; *p; p++) if (*p == '/' || *p == '\\') b = p + 1;
  return b;
}

/* ── the system's own answer ─────────────────────────────────────────────
 * find_pids: the process at the other end of each connection (0: not found),
 * all in one look. program_of: that process's key and name; -1 for one that
 * is not to be listed. */
#if defined(_WIN32)

#include <iphlpapi.h>
#include <tlhelp32.h>

static void *tcp_rows(ULONG family) {
  DWORD size = 64 * 1024;
  for (int i = 0; i < 4; i++) {
    void *t = malloc(size);
    if (!t) return NULL;
    DWORD rc = GetExtendedTcpTable(t, &size, FALSE, family, TCP_TABLE_OWNER_PID_CONNECTIONS, 0);
    if (rc == NO_ERROR) return t;
    free(t);
    if (rc != ERROR_INSUFFICIENT_BUFFER) return NULL;
    size += 16 * 1024;
  }
  return NULL;
}

static void find_pids(const app_flow *f, int n, long *pid) {
  int left = 0;
  for (int i = 0; i < n; i++) { pid[i] = 0; if (f[i].set) left++; }
  /* A program whose socket takes both families is in the IPv6 table. */
  for (int v6 = 0; v6 < 2 && left > 0; v6++) {
    void *t = tcp_rows(v6 ? AF_INET6 : AF_INET);
    if (!t) continue;
    DWORD rows = v6 ? ((MIB_TCP6TABLE_OWNER_PID *)t)->dwNumEntries : ((MIB_TCPTABLE_OWNER_PID *)t)->dwNumEntries;
    for (DWORD r = 0; r < rows && left > 0; r++) {
      DWORD lp, rp, owner;
      if (v6) {
        MIB_TCP6ROW_OWNER_PID *x = &((MIB_TCP6TABLE_OWNER_PID *)t)->table[r];
        lp = x->dwLocalPort; rp = x->dwRemotePort; owner = x->dwOwningPid;
      } else {
        MIB_TCPROW_OWNER_PID *x = &((MIB_TCPTABLE_OWNER_PID *)t)->table[r];
        if ((ntohl(x->dwRemoteAddr) >> 24) != 127) continue;
        lp = x->dwLocalPort; rp = x->dwRemotePort; owner = x->dwOwningPid;
      }
      uint16_t l = ntohs((u_short)lp), rr = ntohs((u_short)rp);
      for (int i = 0; i < n; i++)
        if (!pid[i] && f[i].set && f[i].sport == l && f[i].dport == rr && owner) { pid[i] = (long)owner; left--; }
    }
    free(t);
  }
}

static int image_of(DWORD pid, WCHAR *path, DWORD cap) {
  HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!h) return -1;
  DWORD n = cap;
  int ok = QueryFullProcessImageNameW(h, 0, path, &n) && n > 0 && n < cap;
  CloseHandle(h);
  if (!ok) return -1;
  path[n] = 0;
  return 0;
}

static DWORD parent_of(DWORD pid) {
  DWORD up = 0;
  HANDLE s = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (s == INVALID_HANDLE_VALUE) return 0;
  PROCESSENTRY32W e;
  e.dwSize = sizeof(e);
  for (BOOL ok = Process32FirstW(s, &e); ok; ok = Process32NextW(s, &e))
    if (e.th32ProcessID == pid) { up = e.th32ParentProcessID; break; }
  CloseHandle(s);
  return up;
}

/* What the file says it is ("Google Chrome"), as Task Manager shows it. */
static void described(const WCHAR *path, char *name, size_t cap) {
  typedef DWORD (WINAPI *size_fn)(LPCWSTR, LPDWORD);
  typedef BOOL (WINAPI *info_fn)(LPCWSTR, DWORD, DWORD, LPVOID);
  typedef BOOL (WINAPI *query_fn)(LPCVOID, LPCWSTR, LPVOID *, PUINT);
  static size_fn sizef; static info_fn infof; static query_fn queryf;
  static int looked = 0;   /* the control loop's thread alone gets here */
  if (!looked) {
    looked = 1;
    WCHAR dll[MAX_PATH + 16];
    UINT n = GetSystemDirectoryW(dll, MAX_PATH);
    HMODULE m = n > 0 && n < MAX_PATH ? (wcscat(dll, L"\\version.dll"), LoadLibraryW(dll)) : NULL;
    if (m) {
      sizef = (size_fn)(void *)GetProcAddress(m, "GetFileVersionInfoSizeW");
      infof = (info_fn)(void *)GetProcAddress(m, "GetFileVersionInfoW");
      queryf = (query_fn)(void *)GetProcAddress(m, "VerQueryValueW");
    }
  }
  if (!sizef || !infof || !queryf) return;
  DWORD zero = 0, size = sizef(path, &zero);
  if (!size || size > 1024 * 1024) return;
  void *b = malloc(size);
  if (!b) return;
  struct { WORD lang, page; } *tr = NULL;
  UINT tl = 0;
  if (infof(path, 0, size, b) && queryf(b, L"\\VarFileInfo\\Translation", (LPVOID *)&tr, &tl) && tr && tl >= sizeof(*tr)) {
    WCHAR key[80];
    _snwprintf(key, 80, L"\\StringFileInfo\\%04x%04x\\FileDescription", tr->lang, tr->page);
    key[79] = 0;
    WCHAR *d = NULL;
    UINT dl = 0;
    if (queryf(b, key, (LPVOID *)&d, &dl) && d && dl > 1 && dl < 100) {
      char u[APPOF_KEY * 2];
      int n = WideCharToMultiByte(CP_UTF8, 0, d, -1, u, (int)sizeof(u), NULL, NULL);
      if (n > 1 && (size_t)n <= cap && u[0] != ' ') memcpy(name, u, (size_t)n);
    }
  }
  free(b);
}

static int program_of(long pid, char *key, char *name, int full) {
  WCHAR path[1024];
  char u[1024 * 3];
  DWORD p = (DWORD)pid;
  for (int up = 0; ; up++) {
    if (image_of(p, path, 1024) != 0) return -1;
    if (WideCharToMultiByte(CP_UTF8, 0, path, -1, u, (int)sizeof(u), NULL, NULL) <= 0) return -1;
    if (key_of(key, base_of(u)) != 0) return -1;
    /* A window built on Edge's engine: the program it belongs to started it. */
    if (up >= 4 || strcmp(key, "msedgewebview2.exe") != 0) break;
    DWORD q = parent_of(p);
    if (!q || q == p) break;
    p = q;
  }
  /* Windows' own services share one: not a program to pick. */
  if (!strcmp(key, "svchost.exe")) return -1;
  snprintf(name, APPOF_KEY, "%s", base_of(u));
  size_t n = strlen(name);
  if (n > 4 && !strcmp(key + strlen(key) - 4, ".exe")) name[n - 4] = 0;
  if (full) described(path, name, APPOF_KEY);
  return 0;
}

#elif defined(__APPLE__)

#include <dlfcn.h>
#include <libproc.h>
#include <sys/proc_info.h>

/* The processes a connection was last found in, looked at first: a browser
 * opens hundreds one after another, and a look at every process of the user
 * takes tens of milliseconds. */
#define HOT 8
static long g_hot[HOT];

static int in_pid(pid_t p, const app_flow *f, int n, long *pid) {
  int size = proc_pidinfo(p, PROC_PIDLISTFDS, 0, NULL, 0);
  if (size <= 0) return 0;
  size += 32 * (int)sizeof(struct proc_fdinfo);
  struct proc_fdinfo *fd = (struct proc_fdinfo *)malloc((size_t)size);
  if (!fd) return 0;
  int got = proc_pidinfo(p, PROC_PIDLISTFDS, 0, fd, size), found = 0;
  for (int k = 0; k < got / (int)sizeof(*fd); k++) {
    if (fd[k].proc_fdtype != PROX_FDTYPE_SOCKET) continue;
    struct socket_fdinfo si;
    if (proc_pidfdinfo(p, fd[k].proc_fd, PROC_PIDFDSOCKETINFO, &si, sizeof(si)) != (int)sizeof(si)) continue;
    if (si.psi.soi_kind != SOCKINFO_TCP) continue;
    const struct in_sockinfo *in = &si.psi.soi_proto.pri_tcp.tcpsi_ini;
    uint16_t l = ntohs((uint16_t)in->insi_lport), r = ntohs((uint16_t)in->insi_fport);
    for (int i = 0; i < n; i++)
      if (!pid[i] && f[i].set && f[i].sport == l && f[i].dport == r) { pid[i] = p; found++; }
  }
  free(fd);
  return found;
}

static void find_pids(const app_flow *f, int n, long *pid) {
  int left = 0;
  for (int i = 0; i < n; i++) { pid[i] = 0; if (f[i].set) left++; }
  if (!left) return;
  long hot[HOT];
  mutex_lock(&g_mx);
  memcpy(hot, g_hot, sizeof(hot));
  mutex_unlock(&g_mx);
  for (int i = 0; i < HOT && left > 0; i++) if (hot[i]) left -= in_pid((pid_t)hot[i], f, n, pid);
  if (left <= 0) return;
  int size = proc_listpids(PROC_UID_ONLY, (uint32_t)getuid(), NULL, 0);
  if (size <= 0) return;
  size += 64 * (int)sizeof(pid_t);
  pid_t *all = (pid_t *)malloc((size_t)size);
  if (!all) return;
  int got = proc_listpids(PROC_UID_ONLY, (uint32_t)getuid(), all, size);
  pid_t me = getpid();
  for (int k = got / (int)sizeof(pid_t) - 1; k >= 0 && left > 0; k--) {
    if (all[k] <= 0 || all[k] == me) continue;
    int was = 0;
    for (int i = 0; i < HOT; i++) if (hot[i] == all[k]) was = 1;
    if (was) continue;
    int m = in_pid(all[k], f, n, pid);
    if (!m) continue;
    left -= m;
    mutex_lock(&g_mx);
    memmove(g_hot + 1, g_hot, sizeof(g_hot) - sizeof(g_hot[0]));
    g_hot[0] = all[k];
    mutex_unlock(&g_mx);
  }
  free(all);
}

static int program_of(long pid, char *key, char *name, int full) {
  (void)full;
  char path[PROC_PIDPATHINFO_MAXSIZE];
  if (proc_pidpath((int)pid, path, sizeof(path)) <= 0) return -1;
  /* Safari, Mail and every window built on WebKit connect from a process of
   * WebKit's own; the system knows for whom. */
  if (strstr(path, "/com.apple.WebKit.")) {
    static int (*whose)(pid_t);
    static atomic_int looked;
    if (!atomic_load(&looked)) {
      *(void **)&whose = dlsym(RTLD_DEFAULT, "responsibility_get_pid_responsible_for_pid");
      atomic_store(&looked, 1);
    }
    int p = whose ? whose((pid_t)pid) : -1;
    if (p > 0 && p != (int)pid) {
      if (p == (int)atomic_load(&g_self) || proc_pidpath(p, path, sizeof(path)) <= 0) return -1;
    }
  }
  /* The application it is part of: Google Chrome's helpers are Chrome. */
  char *app = strstr(path, ".app/");
  if (app) *app = 0;
  if (key_of(key, base_of(path)) != 0) return -1;
  snprintf(name, APPOF_KEY, "%s", base_of(path));
  return 0;
}

#elif defined(__linux__)

#include <dirent.h>

/* The inode of the client's socket: the row of the tables whose own port is
 * its and whose far port is ours. */
static void inodes(const char *file, const app_flow *f, int n, unsigned long *ino) {
  FILE *t = fopen(file, "r");
  if (!t) return;
  char line[512];
  if (fgets(line, sizeof(line), t)) while (fgets(line, sizeof(line), t)) {
    char la[40], ra[40];
    unsigned lp, rp;
    unsigned long node;
    if (sscanf(line, " %*d: %39[0-9A-Fa-f]:%x %39[0-9A-Fa-f]:%x %*x %*x:%*x %*x:%*x %*x %*u %*d %lu", la, &lp, ra, &rp, &node) != 5) continue;
    for (int i = 0; i < n; i++)
      if (!ino[i] && node && f[i].set && f[i].sport == lp && f[i].dport == rp) ino[i] = node;
  }
  fclose(t);
}

#define HOT 8
static long g_hot[HOT];

static int in_pid(long p, const unsigned long *ino, int n, long *pid) {
  char dir[64];
  snprintf(dir, sizeof(dir), "/proc/%ld/fd", p);
  DIR *d = opendir(dir);
  if (!d) return 0;
  int found = 0;
  struct dirent *e;
  while ((e = readdir(d))) {
    if (e->d_name[0] < '0' || e->d_name[0] > '9') continue;
    char to[64];
    ssize_t k = readlinkat(dirfd(d), e->d_name, to, sizeof(to) - 1);
    if (k <= 0) continue;
    to[k] = 0;
    unsigned long node;
    if (sscanf(to, "socket:[%lu]", &node) != 1) continue;
    for (int i = 0; i < n; i++) if (!pid[i] && ino[i] == node) { pid[i] = p; found++; }
  }
  closedir(d);
  return found;
}

static void find_pids(const app_flow *f, int n, long *pid) {
  for (int i = 0; i < n; i++) pid[i] = 0;
  unsigned long *ino = (unsigned long *)calloc((size_t)n + 1, sizeof(*ino));
  if (!ino) return;
  inodes("/proc/net/tcp", f, n, ino);
  int left = 0, miss = 0;
  for (int i = 0; i < n; i++) if (f[i].set && !ino[i]) miss++;
  if (miss) inodes("/proc/net/tcp6", f, n, ino);
  for (int i = 0; i < n; i++) if (ino[i]) left++;
  long hot[HOT];
  mutex_lock(&g_mx);
  memcpy(hot, g_hot, sizeof(hot));
  mutex_unlock(&g_mx);
  for (int i = 0; i < HOT && left > 0; i++) if (hot[i]) left -= in_pid(hot[i], ino, n, pid);
  DIR *d = left > 0 ? opendir("/proc") : NULL;
  if (d) {
    struct dirent *e;
    long me = (long)getpid();
    while (left > 0 && (e = readdir(d))) {
      long p = strtol(e->d_name, NULL, 10);
      if (p <= 0 || p == me) continue;
      int m = in_pid(p, ino, n, pid);
      if (!m) continue;
      left -= m;
      mutex_lock(&g_mx);
      memmove(g_hot + 1, g_hot, sizeof(g_hot) - sizeof(g_hot[0]));
      g_hot[0] = p;
      mutex_unlock(&g_mx);
    }
    closedir(d);
  }
  free(ino);
}

static long parent_of(long pid) {
  char at[64], line[512];
  long up = 0;
  snprintf(at, sizeof(at), "/proc/%ld/stat", pid);
  FILE *f = fopen(at, "r");
  if (!f) return 0;
  /* Past the program's name, which may hold anything. */
  char *p = fgets(line, sizeof(line), f) ? strrchr(line, ')') : NULL;
  if (!p || sscanf(p + 1, " %*c %ld", &up) != 1) up = 0;
  fclose(f);
  return up;
}

static int program_of(long pid, char *key, char *name, int full) {
  (void)full;
  char at[64], path[1024];
  ssize_t k = 0;
  for (int up = 0; up < 2; up++) {
    snprintf(at, sizeof(at), "/proc/%ld/exe", pid);
    k = readlink(at, path, sizeof(path) - 1);
    if (k <= 0) return -1;
    path[k] = 0;
    /* A window built on WebKitGTK connects from a process of WebKit's own:
     * the program it belongs to started it. */
    if (up || !strstr(path, "/WebKitNetworkProcess")) break;
    long q = parent_of(pid);
    if (q <= 1) break;
    if (q == atomic_load(&g_self)) return -1;
    pid = q;
  }
  /* Its file was replaced by an update while it runs. */
  static const char gone[] = " (deleted)";
  if ((size_t)k > sizeof(gone) && !strcmp(path + k - (sizeof(gone) - 1), gone)) path[k - (ssize_t)(sizeof(gone) - 1)] = 0;
  char *b = (char *)base_of(path);
  /* A Windows program under Wine: Wine's loader is what runs, the program is
   * its first argument. */
  if (!strncmp(b, "wine", 4)) {
    snprintf(at, sizeof(at), "/proc/%ld/cmdline", pid);
    FILE *c = fopen(at, "r");
    if (c) {
      char arg[1024];
      size_t g = fread(arg, 1, sizeof(arg) - 1, c);
      fclose(c);
      arg[g] = 0;
      if (arg[0]) { memcpy(path, arg, g + 1); b = (char *)base_of(path); }
    }
  }
  if (key_of(key, b) != 0) return -1;
  snprintf(name, APPOF_KEY, "%.*s", APPOF_KEY - 1, b);
  return 0;
}

#else

static void find_pids(const app_flow *f, int n, long *pid) { (void)f; for (int i = 0; i < n; i++) pid[i] = 0; }
static int program_of(long pid, char *key, char *name, int full) { (void)pid; (void)key; (void)name; (void)full; return -1; }

#endif

/* The same with Shroudly's own programs left out. */
static int program(long pid, char *key, char *name, int full) {
  if (pid <= 0 || pid == atomic_load(&g_self)) return -1;
  if (program_of(pid, key, name, full) != 0) return -1;
  return strncmp(key, "shroudly", 8) == 0 ? -1 : 0;
}

#endif /* APPOF_SYSTEM */

/* The keys of n connections, "" where nobody is known: one look at the
 * system for all of them. */
static void keys_of(const app_flow *f, int n, char (*key)[APPOF_KEY]) {
  appof_lookup ask = atomic_load(&g_lookup);
  for (int i = 0; i < n; i++) key[i][0] = 0;
  if (ask) {
    for (int i = 0; i < n; i++) if (f[i].set && ask(&f[i], key[i], APPOF_KEY) != 0) key[i][0] = 0;
    return;
  }
#if defined(APPOF_SYSTEM)
  long *pid = (long *)calloc((size_t)n + 1, sizeof(*pid));
  if (!pid) return;
  find_pids(f, n, pid);
  for (int i = 0; i < n; i++) {
    char name[APPOF_KEY];
    int same = -1;
    for (int j = 0; j < i && same < 0; j++) if (pid[i] && pid[j] == pid[i]) same = j;
    if (same >= 0) memcpy(key[i], key[same], APPOF_KEY);
    else if (program(pid[i], key[i], name, 0) != 0) key[i][0] = 0;
  }
  free(pid);
#endif
}

int appof_tor(const app_flow *f) {
  if (!f->set || !appof_tor_any()) return 0;
  char key[1][APPOF_KEY];
  keys_of(f, 1, key);
  if (!key[0][0]) return 0;
  mutex_lock(&g_mx);
  int yes = picked(key[0]) >= 0;
  mutex_unlock(&g_mx);
  return yes;
}

void appof_whose(const app_flow *f, int n, const char *key, uint8_t *mine) {
  char k[APPOF_KEY];
  memset(mine, 0, (size_t)n);
  if (n <= 0 || key_of(k, key) != 0) return;
  ready();
  char (*keys)[APPOF_KEY] = (char (*)[APPOF_KEY])malloc((size_t)n * APPOF_KEY);
  if (!keys) return;
  keys_of(f, n, keys);
  for (int i = 0; i < n; i++) mine[i] = strcmp(keys[i], k) == 0;
  free(keys);
}

#if defined(APPOF_SYSTEM)
/* A program's place in the list, made if missing; -1 when every place is
 * held by a program seen since "since" (one with an open connection: its
 * number is kept with that connection, conns.c). Under the lock. */
static int seen_at(const char *key, const char *name, uint64_t since) {
  int old = 0;
  for (int i = 0; i < APPOF_MAX; i++) {
    if (g_seen[i].key[0] && !strcmp(g_seen[i].key, key)) { old = i; goto have; }
    if (g_seen[i].last < g_seen[old].last) old = i;
  }
  if (g_seen[old].key[0] && g_seen[old].last >= since) return -1;
  memset(&g_seen[old], 0, sizeof(g_seen[old]));
  snprintf(g_seen[old].key, APPOF_KEY, "%s", key);
  snprintf(g_seen[old].name, APPOF_KEY, "%s", name[0] ? name : key);
have:
  g_seen[old].last = now_ms();
  return old;
}

/* Fit for a JSON text: the bytes of UTF-8 as they are. */
static void quoted(const char *in, char *out, size_t cap) {
  size_t o = 0;
  for (; *in && o + 3 < cap; in++) {
    if ((unsigned char)*in < 0x20) continue;
    if (*in == '"' || *in == '\\') out[o++] = '\\';
    out[o++] = *in;
  }
  out[o] = 0;
}
#endif

void appof_emit(const app_flow *f, int *app, int n) {
  int count = 0;
#if defined(APPOF_SYSTEM)
  ready();
  /* Only what was not looked at before: the list is asked for every few
   * seconds while it is on the screen. */
  int todo = 0;
  int *at = (int *)malloc(((size_t)n + 1) * sizeof(int));
  app_flow *g = (app_flow *)malloc(((size_t)n + 1) * sizeof(app_flow));
  long *pid = (long *)calloc((size_t)n + 1, sizeof(long));
  uint64_t since = now_ms();
  if (at && g && pid) {
    /* Those with an open connection first: none of them gives up its place. */
    mutex_lock(&g_mx);
    for (int i = 0; i < n; i++) if (app[i] > 0) g_seen[app[i] - 1].last = since;
    mutex_unlock(&g_mx);
    for (int i = 0; i < n; i++) if (app[i] == 0) { if (f[i].set) { at[todo] = i; g[todo++] = f[i]; } else app[i] = -1; }
    if (todo) find_pids(g, todo, pid);
    for (int k = 0; k < todo; k++) {
      int same = -1;
      for (int j = 0; j < k && same < 0; j++) if (pid[k] && pid[j] == pid[k]) same = j;
      if (same >= 0) { app[at[k]] = app[at[same]]; continue; }
      char key[APPOF_KEY], name[APPOF_KEY];
      if (program(pid[k], key, name, 1) != 0) { app[at[k]] = -1; continue; }
      mutex_lock(&g_mx);
      int s = seen_at(key, name, since);
      app[at[k]] = s < 0 ? -1 : s + 1;
      mutex_unlock(&g_mx);
    }
  }
  free(at); free(g); free(pid);
  mutex_lock(&g_mx);
  for (int i = 0; i < APPOF_MAX; i++) g_seen[i].open = 0;
  for (int i = 0; i < n; i++) if (app[i] > 0) { g_seen[app[i] - 1].open++; g_seen[app[i] - 1].last = now_ms(); }
  for (int i = 0; i < APPOF_MAX; i++) {
    if (!g_seen[i].key[0]) continue;
    char k[APPOF_KEY * 2], nm[APPOF_KEY * 2];
    quoted(g_seen[i].key, k, sizeof(k));
    quoted(g_seen[i].name, nm, sizeof(nm));
    engine_printf("{\"type\":\"app\",\"key\":\"%s\",\"name\":\"%s\",\"open\":%d,\"tor\":%d}\n", k, nm, g_seen[i].open, picked(g_seen[i].key) >= 0);
    count++;
  }
  mutex_unlock(&g_mx);
#else
  (void)f; (void)app; (void)n;
#endif
  engine_printf("{\"type\":\"apps_end\",\"n\":%d}\n", count);
}
