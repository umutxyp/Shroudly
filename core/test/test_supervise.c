/* The watchdog of the elevated engine (src/supervise.c) and what the
 * unprivileged user can leave under its control files' names: a pipe there
 * held it at open() for good, and no stop request, no end of the app and no
 * removal of the network rules came after that (issue #183). POSIX only. */
#include "../src/platform.h"
#include "../src/supervise.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <signal.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/wait.h>

static _Atomic int paused, resumed, gate, lines;
static char base[512];
static void on_pause(void) { paused++; }
static void on_resume(void) { resumed++; }
static int on_gate(const char *t, int n) { (void)n; if (t) gate++; return 1; }
static int on_lines(const char *t, int n) { (void)t; lines++; return n; }
/* What the watchdog did, told as its exit status is always 0. */
static void on_end(void) {
  char p[600]; snprintf(p, sizeof p, "%s.result", base);
  FILE *f = fopen(p, "w");
  if (f) { fprintf(f, "%d %d %d %d", paused, resumed, gate, lines); fclose(f); }
}
static const char *name(const char *ext) { static char p[600]; snprintf(p, sizeof p, "%s.%s", base, ext); return p; }
static void put(const char *ext, const char *text) { FILE *f = fopen(name(ext), "w"); if (f) { fputs(text, f); fclose(f); } }

static void child(void) {
  static const char *const ctl[] = { "udpgate", "escalate", "standby" };
  sup_set_escalate(on_lines); sup_set_udpgate(on_gate); sup_set_standby(on_pause, on_resume);
  sup_set_control(base, 0);
  for (int i = 0; i < 3; i++) if (mkfifo(name(ctl[i]), 0600) != 0) _exit(9);
  sup_start(NULL, 0, on_end);
  sleep_ms(700);                       /* two looks at the pipes */
  for (int i = 0; i < 3; i++) remove(name(ctl[i]));
  put("udpgate", "1080 user pass"); put("escalate", "1.2.3.4\n"); put("standby", "");
  sleep_ms(700);
  remove(name("standby"));
  sleep_ms(700);
  put("stop", "");
  sleep_ms(8000);
  _exit(8);                            /* the watchdog ends the process long before */
}

int main(void) {
  char dir[] = "/tmp/shroudly-sup-XXXXXX";
  if (!mkdtemp(dir)) { perror("mkdtemp"); return 1; }
  snprintf(base, sizeof base, "%s/F", dir);
  pid_t pid = fork();
  if (pid == 0) child();
  int st = 0, done = 0;
  for (int i = 0; i < 60 && !done; i++) { sleep_ms(100); done = waitpid(pid, &st, WNOHANG) == pid; }
  if (!done) { kill(pid, SIGKILL); waitpid(pid, &st, 0); }
  int a = 0, b = 0, c = 0, d = 0;
  FILE *f = fopen(name("result"), "r");
  int read4 = f && fscanf(f, "%d %d %d %d", &a, &b, &c, &d) == 4;
  if (f) fclose(f);
  static const char *const left[] = { "udpgate", "escalate", "standby", "stop", "result" };
  for (int i = 0; i < 5; i++) remove(name(left[i]));
  remove(dir);
  if (!done || !WIFEXITED(st) || WEXITSTATUS(st) != 0 || !read4) { printf("supervise: FAILED, the watchdog stayed at a pipe (exit %d)\n", st); return 1; }
  if (a != 1 || b != 1 || c != 1 || d != 1) { printf("supervise: FAILED, standby %d resumed %d gate %d lines %d, 1 of each wanted\n", a, b, c, d); return 1; }
  printf("supervise: pipes under the control files' names hold nothing up; the files after them, and the stop, are heard: OK\n");
  return 0;
}
