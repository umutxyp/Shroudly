/*
 * advpolkit.c — Advanced mode started with the permission given once
 * (Linux). See advpolkit.h.
 */
#if defined(__linux__) && defined(SHROUDLY_RAW)
  #ifndef _GNU_SOURCE
  #define _GNU_SOURCE
  #endif
  #include <dirent.h>
  #include <errno.h>
  #include <fcntl.h>
  #include <pwd.h>
  #include <stdio.h>
  #include <stdlib.h>
  #include <sys/stat.h>
  #include <sys/types.h>
  #include <unistd.h>
  #include "advtask.h"
#endif

#include "advpolkit.h"

#include <stdio.h>
#include <string.h>

/* ── the texts (every system) ───────────────────────────────────────────── */

int advpolkit_user_ok(const char *name) {
  if (!name) return 0;
  size_t n = strlen(name);
  if (n < 1 || n > 32) return 0;
  if (name[0] == '-' || name[0] == '.') return 0;
  for (size_t i = 0; i < n; i++) {
    char c = name[i];
    if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '.' || c == '-')) return 0;
  }
  return 1;
}

int advpolkit_rules_text(char *out, size_t cap, const char *user) {
  if (!out || !advpolkit_user_ok(user)) return -1;
  int n = snprintf(out, cap,
    "/* Shroudly: Advanced mode turns on without a password for %s, who allowed\n"
    " * it once (core/src/advpolkit.h in Shroudly's source). Only Shroudly's own\n"
    " * copy, which only root can change, and only to read the request %s's\n"
    " * Shroudly left. Removed with Shroudly. */\n"
    "polkit.addRule(function (action, subject) {\n"
    "  if ((action.id == \"org.freedesktop.policykit.exec\" || action.id == \"" ADVPOLKIT_ACTION "\") &&\n"
    "      subject.user == \"%s\" && subject.local && subject.active &&\n"
    "      action.lookup(\"program\") == \"" ADVPOLKIT_BIN "\" &&\n"
    "      action.lookup(\"command_line\") == \"" ADVPOLKIT_BIN " --polkit-task\") {\n"
    "    return polkit.Result.YES;\n"
    "  }\n"
    "});\n", user, user, user);
  return (n < 0 || (size_t)n >= cap) ? -1 : n;
}

int advpolkit_pkla_text(char *out, size_t cap, const char *user) {
  if (!out || !advpolkit_user_ok(user)) return -1;
  int n = snprintf(out, cap,
    "# Shroudly: Advanced mode turns on without a password for %s, who allowed\n"
    "# it once. Only Shroudly's own copy (" ADVPOLKIT_BIN "),\n"
    "# which takes nothing but the request %s's Shroudly left. Removed with Shroudly.\n"
    "[Shroudly Advanced mode for %s]\n"
    "Identity=unix-user:%s\n"
    "Action=" ADVPOLKIT_ACTION "\n"
    "ResultAny=no\n"
    "ResultInactive=no\n"
    "ResultActive=yes\n", user, user, user, user);
  return (n < 0 || (size_t)n >= cap) ? -1 : n;
}

/* ── Linux: the copy, the rule, and a start by it ───────────────────────── */
#if defined(__linux__) && defined(SHROUDLY_RAW)

static const char ACTION_TEXT[] =
  "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
  "<!DOCTYPE policyconfig PUBLIC \"-//freedesktop//DTD PolicyKit Policy Configuration 1.0//EN\"\n"
  " \"http://www.freedesktop.org/standards/PolicyKit/1/policyconfig.dtd\">\n"
  "<!-- Shroudly's Advanced mode, kept permission (core/src/advpolkit.h). Removed with Shroudly. -->\n"
  "<policyconfig>\n"
  "  <vendor>Shroudly</vendor>\n"
  "  <vendor_url>https://github.com/umutxyp/Shroudly</vendor_url>\n"
  "  <icon_name>shroudly</icon_name>\n"
  "  <action id=\"" ADVPOLKIT_ACTION "\">\n"
  "    <description>Turn on Shroudly's Advanced mode</description>\n"
  "    <message>Shroudly needs administrator permission to turn on Advanced mode.</message>\n"
  "    <defaults>\n"
  "      <allow_any>auth_admin</allow_any>\n"
  "      <allow_inactive>auth_admin</allow_inactive>\n"
  "      <allow_active>auth_admin</allow_active>\n"
  "    </defaults>\n"
  "    <annotate key=\"org.freedesktop.policykit.exec.path\">" ADVPOLKIT_BIN "</annotate>\n"
  "  </action>\n"
  "</policyconfig>\n";

#define ACTION_FILE "/usr/share/polkit-1/actions/" ADVPOLKIT_ACTION ".policy"
#define RULES_DIR "/etc/polkit-1/rules.d"
#define PKLA_BASE "/etc/polkit-1/localauthority"
#define PKLA_DIR PKLA_BASE "/50-local.d"

static int is_dir(const char *p) {
  struct stat st;
  return lstat(p, &st) == 0 && S_ISDIR(st.st_mode);
}

/* A folder of root's that no one else can write: made when it is not there. */
static int root_dir(const char *p, mode_t mode) {
  if (mkdir(p, mode) != 0 && errno != EEXIST) return -1;
  struct stat st;
  if (lstat(p, &st) != 0 || !S_ISDIR(st.st_mode) || st.st_uid != 0) return -1;
  if (st.st_mode & 022) { if (chmod(p, st.st_mode & ~(mode_t)022) != 0) return -1; }
  return 0;
}

/* polkit's own folder for rules: made when it is not there, and taken as it
 * is when root or polkit's user owns it (Debian gives rules.d to polkitd,
 * mode 700) and no one else can write it. Its rights are never changed. */
static int polkit_dir(const char *p) {
  if (mkdir(p, 0755) != 0 && errno != EEXIST) return -1;
  struct stat st;
  if (lstat(p, &st) != 0 || !S_ISDIR(st.st_mode) || (st.st_mode & 022)) return -1;
  if (st.st_uid == 0) return 0;
  struct passwd *pw = getpwuid(st.st_uid);
  return pw && (strcmp(pw->pw_name, "polkitd") == 0 || strcmp(pw->pw_name, "polkit") == 0) ? 0 : -1;
}

static int write_all(int fd, const void *buf, size_t len) {
  const char *p = buf;
  while (len > 0) {
    ssize_t w = write(fd, p, len);
    if (w < 0) { if (errno == EINTR) continue; return -1; }
    p += w;
    len -= (size_t)w;
  }
  return 0;
}

/* path written whole or not at all: a new file next to it, then renamed. */
static int write_file(const char *path, const void *data, size_t len, mode_t mode) {
  char tmp[512];
  if (snprintf(tmp, sizeof(tmp), "%s.shroudly-new", path) >= (int)sizeof(tmp)) return -1;
  unlink(tmp);
  int fd = open(tmp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, mode);
  if (fd < 0) return -1;
  int ok = write_all(fd, data, len) == 0 && fchmod(fd, mode) == 0 && fsync(fd) == 0;
  if (close(fd) != 0) ok = 0;
  if (!ok || rename(tmp, path) != 0) { unlink(tmp); return -1; }
  return 0;
}

/* This program's own file, copied byte for byte. */
static int copy_self(const char *to) {
  int in = open("/proc/self/exe", O_RDONLY | O_CLOEXEC);
  if (in < 0) return -1;
  char tmp[512];
  snprintf(tmp, sizeof(tmp), "%s.shroudly-new", to);
  unlink(tmp);
  int out = open(tmp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0700);
  if (out < 0) { close(in); return -1; }
  char buf[65536];
  int ok = 1;
  for (;;) {
    ssize_t r = read(in, buf, sizeof(buf));
    if (r < 0) { if (errno == EINTR) continue; ok = 0; break; }
    if (r == 0) break;
    if (write_all(out, buf, (size_t)r) != 0) { ok = 0; break; }
  }
  close(in);
  if (ok && (fchmod(out, 0755) != 0 || fsync(out) != 0)) ok = 0;
  if (close(out) != 0) ok = 0;
  if (!ok || rename(tmp, to) != 0) { unlink(tmp); return -1; }
  return 0;
}

static int is_kept_copy(void) {
  char self[512];
  ssize_t n = readlink("/proc/self/exe", self, sizeof(self) - 1);
  if (n <= 0) return 0;
  self[n] = 0;
  return strcmp(self, ADVPOLKIT_BIN) == 0;
}

/* PKEXEC_UID: the user pkexec ran this for. -1 when there is none. */
static long pkexec_uid(void) {
  const char *s = getenv("PKEXEC_UID");
  if (!s || !*s || strlen(s) > 10) return -1;
  for (const char *p = s; *p; p++) if (*p < '0' || *p > '9') return -1;
  return atol(s);
}

static void install_log(long uid, int ok, const char *why, int rules, int pkla, int action) {
  char path[256], line[256];
  snprintf(path, sizeof(path), ADVPOLKIT_DIR "/install-%ld.log", uid);
  int n = snprintf(line, sizeof(line),
    "{\"type\":\"polkit_install\",\"ok\":%d,\"why\":\"%s\",\"rules\":%d,\"pkla\":%d,\"action\":%d}\n",
    ok, why, rules, pkla, action);
  if (n > 0) write_file(path, line, (size_t)n, 0644);
}

/* --polkit-install USER, in an engine pkexec started with the password. */
static void install(const char *user, long uid) {
  if (!advpolkit_user_ok(user)) return;
  /* The name the app gave is the user's who gave the password. */
  struct passwd *pw = getpwnam(user);
  if (pw && (long)pw->pw_uid != uid) return;
  if (root_dir(ADVPOLKIT_DIR, 0755) != 0) return;
  if (copy_self(ADVPOLKIT_BIN) != 0) { install_log(uid, 0, "copy", 0, 0, 0); return; }
  int action = 0, rules = 0, pkla = 0;
  if (is_dir("/usr/share/polkit-1/actions") && write_file(ACTION_FILE, ACTION_TEXT, sizeof(ACTION_TEXT) - 1, 0644) == 0) action = 1;
  char text[2048], path[256];
  int n;
  if (is_dir("/etc/polkit-1") && polkit_dir(RULES_DIR) == 0 && (n = advpolkit_rules_text(text, sizeof(text), user)) > 0) {
    snprintf(path, sizeof(path), RULES_DIR "/49-shroudly-advanced-%ld.rules", uid);
    rules = write_file(path, text, (size_t)n, 0644) == 0;
  }
  /* polkit 0.105 has the localauthority folder; it needs the action too. */
  if (action && is_dir(PKLA_BASE) && polkit_dir(PKLA_DIR) == 0 && (n = advpolkit_pkla_text(text, sizeof(text), user)) > 0) {
    snprintf(path, sizeof(path), PKLA_DIR "/shroudly-advanced-%ld.pkla", uid);
    pkla = write_file(path, text, (size_t)n, 0644) == 0;
  }
  install_log(uid, rules || pkla, rules || pkla ? "" : "rule", rules, pkla, action);
}

/* "uninstall": this user's rule; the copy too when no one else kept it. */
static int uninstall(long uid) {
  char path[256];
  snprintf(path, sizeof(path), RULES_DIR "/49-shroudly-advanced-%ld.rules", uid);
  unlink(path);
  snprintf(path, sizeof(path), PKLA_DIR "/shroudly-advanced-%ld.pkla", uid);
  unlink(path);
  snprintf(path, sizeof(path), ADVPOLKIT_DIR "/install-%ld.log", uid);
  unlink(path);
  int others = 0;
  DIR *d = opendir(ADVPOLKIT_DIR);
  if (d) {
    struct dirent *e;
    while ((e = readdir(d))) if (!strncmp(e->d_name, "install-", 8)) others = 1;
    closedir(d);
  }
  if (!others) {
    unlink(ACTION_FILE);
    unlink(ADVPOLKIT_BIN);
    rmdir(ADVPOLKIT_DIR);
  }
  return 0;
}

/* A folder of the user's: a real one (no link), theirs. */
static int user_dir(const char *p, long uid) {
  struct stat st;
  return lstat(p, &st) == 0 && S_ISDIR(st.st_mode) && (long)st.st_uid == uid;
}

/* The status files of earlier starts: gone, as a new one is made. */
static void clear_run(const char *dir) {
  DIR *d = opendir(dir);
  if (!d) return;
  int fd = dirfd(d);
  struct dirent *e;
  while ((e = readdir(d))) {
    if (e->d_name[0] == '.') continue;
    unlinkat(fd, e->d_name, 0);
  }
  closedir(d);
}

static char g_text[ADVTASK_REQ_MAX + 1];
static char *g_argv[ADVTASK_MAX_ARGS + 8];
static char g_status[256], g_ctl[256];

/* --polkit-task: the request's arguments, and where the engine writes. */
static int task(int *argc, char ***argv, long uid) {
  if (uid <= 0) return 2;
  char base[128], udir[160], req[192];
  snprintf(base, sizeof(base), "/run/user/%ld", uid);
  snprintf(udir, sizeof(udir), "%s/shroudly-advanced", base);
  snprintf(req, sizeof(req), "%s/request", udir);
  if (!user_dir(base, uid) || !user_dir(udir, uid)) { fprintf(stderr, "no request folder\n"); return 2; }
  int fd = open(req, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK);
  if (fd < 0) { fprintf(stderr, "no request\n"); return 2; }
  struct stat st;
  if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || (long)st.st_uid != uid || st.st_size < 1 || st.st_size > ADVTASK_REQ_MAX) {
    close(fd);
    fprintf(stderr, "request refused\n");
    return 2;
  }
  size_t got = 0;
  while (got < (size_t)st.st_size) {
    ssize_t r = read(fd, g_text + got, (size_t)st.st_size - got);
    if (r < 0) { if (errno == EINTR) continue; break; }
    if (r == 0) break;
    got += (size_t)r;
  }
  close(fd);
  char id[ADVTASK_ID_LEN + 1];
  int un = 0;
  int n = advtask_parse(g_text, got, id, g_argv + 1, ADVTASK_MAX_ARGS, &un);
  if (n < 0) { fprintf(stderr, "request refused\n"); return 2; }
  if (un) return uninstall(uid);
  char run[64];
  snprintf(run, sizeof(run), ADVPOLKIT_RUN "/%ld", uid);
  if (root_dir(ADVPOLKIT_RUN, 0755) != 0 || root_dir(run, 0755) != 0) { fprintf(stderr, "no status folder\n"); return 2; }
  clear_run(run);
  snprintf(g_status, sizeof(g_status), "%s/%s.log", run, id);
  snprintf(g_ctl, sizeof(g_ctl), "%s/%s", udir, id);
  int k = 0;
  g_argv[k++] = (*argv)[0];
  k += n;
  g_argv[k++] = "--status-file";
  g_argv[k++] = g_status;
  g_argv[k++] = "--control-base";
  g_argv[k++] = g_ctl;
  g_argv[k++] = "--from-task";
  g_argv[k] = NULL;
  *argc = k;
  *argv = g_argv;
  return -1;
}

int advpolkit_main(int *argc, char ***argv) {
  long uid = pkexec_uid();
  /* The copy, run by pkexec (a rule may let that through without a
   * password): only ever for the request. */
  if (uid >= 0 && is_kept_copy()) {
    if (*argc == 2 && !strcmp((*argv)[1], "--polkit-task")) return task(argc, argv, uid);
    fprintf(stderr, "this copy of the Advanced engine runs only for Shroudly's request\n");
    return 2;
  }
  for (int i = 1; i < *argc; i++) {
    if (strcmp((*argv)[i], "--polkit-install") != 0) continue;
    const char *user = i + 1 < *argc ? (*argv)[i + 1] : NULL;
    int drop = user ? 2 : 1;
    for (int j = i; j + drop <= *argc; j++) (*argv)[j] = (*argv)[j + drop];
    *argc -= drop;
    if (user && uid > 0 && geteuid() == 0) install(user, uid);
    break;
  }
  return -1;
}

#endif
