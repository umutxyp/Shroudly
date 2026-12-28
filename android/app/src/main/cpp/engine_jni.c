/*
 * The engine inside the app's own process (EngineNative.kt).
 *
 * Until 2.6.1 the engine was a program of its own, started with
 * ProcessBuilder. Android counts such a program as a "phantom process" of
 * the app: Android 12 and later end it when the phone has more than a few
 * dozen of them or when it uses CPU in the background, and phone makers'
 * battery managers (Xiaomi's above all) end or freeze it on their own. The
 * VPN stayed up while the engine was gone or frozen, so every app's
 * connections went nowhere. Run here, on a thread of the app's process, it
 * lives exactly as long as the VPN service does.
 *
 * EngineNative.run() is the shroudly-core program's whole run (engine_main in
 * core/src/main.c, built with SHROUDLY_NO_MAIN): the same options, the same
 * commands read from one pipe and the same JSON lines written to another, as
 * the desktop app has with the program's stdin and stdout. It returns when
 * the engine stops: on STOP, or when the command pipe is closed. Nothing in
 * it ends the process or touches the app's signal handlers.
 */
#include <jni.h>

#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#include "appof.h"
#include "engine.h"

/* One run at a time in a process: the engine keeps its state in globals. */
static atomic_int g_busy;

#define BUSY (-100)
#define NO_MEMORY (-101)

static void free_argv(char **argv, int n) {
  if (!argv) return;
  for (int i = 0; i < n; i++) free(argv[i]);
  free(argv);
}

/* run(args, commandFd, eventFd): both descriptors are the native side's from
 * here on, and closed when the run ends (or at once, when it cannot start). */
JNIEXPORT jint JNICALL
Java_me_codeshare_shroudly_EngineNative_run(JNIEnv *env, jclass cls, jobjectArray jargs,
                                            jint cmd_fd, jint event_fd) {
  (void)cls;
  int expected = 0;
  if (!atomic_compare_exchange_strong(&g_busy, &expected, 1)) {
    close(cmd_fd);
    close(event_fd);
    return BUSY;
  }

  int n = jargs ? (*env)->GetArrayLength(env, jargs) : 0;
  int argc = n + 1;
  char **argv = (char **)calloc((size_t)argc + 1, sizeof(char *));
  int ok = argv != NULL;
  if (ok) ok = (argv[0] = strdup("shroudly-core")) != NULL;
  for (int i = 0; ok && i < n; i++) {
    jstring s = (jstring)(*env)->GetObjectArrayElement(env, jargs, i);
    const char *c = s ? (*env)->GetStringUTFChars(env, s, NULL) : NULL;
    argv[i + 1] = c ? strdup(c) : NULL;
    if (c) (*env)->ReleaseStringUTFChars(env, s, c);
    if (s) (*env)->DeleteLocalRef(env, s);
    ok = argv[i + 1] != NULL;
  }

  FILE *in = ok ? fdopen(cmd_fd, "r") : NULL;
  FILE *out = in ? fdopen(event_fd, "w") : NULL;
  if (!in || !out) {
    if (in) fclose(in); else close(cmd_fd);
    close(event_fd);
    free_argv(argv, argc);
    atomic_store(&g_busy, 0);
    return NO_MEMORY;
  }

  int rc = engine_main(argc, argv, in, out, 1);

  /* Connections of this run may still be finishing on their own threads;
   * what they would report goes nowhere from now on, not into a closed
   * stream. Closing the event pipe is what tells the app the run is over. */
  engine_output_off();
  fclose(out);
  fclose(in);
  free_argv(argv, argc);
  atomic_store(&g_busy, 0);
  return rc;
}

/* udpIn(): datagrams apps sent through the tunnel that reached the engine's
 * UDP relay, this run (HevWatch: hev is working while this moves, even when
 * nothing comes back to the apps). */
JNIEXPORT jlong JNICALL
Java_me_codeshare_shroudly_EngineNative_udpIn(JNIEnv *env, jclass cls) {
  (void)env;
  (void)cls;
  return (jlong)atomic_load(&engine_get_stats()->udp_in);
}

/* connsIn(): connections the engine was asked for, this run (HevWatch: hev
 * hands apps' TCP connections on while this moves). */
JNIEXPORT jlong JNICALL
Java_me_codeshare_shroudly_EngineNative_connsIn(JNIEnv *env, jclass cls) {
  (void)env;
  (void)cls;
  return (jlong)atomic_load(&engine_get_stats()->conns_total);
}

/* ── whose connection it is (AppOwners.kt) ───────────────────────────────
 * The engine asks on its own threads; Android answers through a call only
 * Java can make, so one Java thread takes the questions one by one
 * (ownerAsked), and answers each (ownerIs). Nobody there to answer, or no
 * answer in OWNER_WAIT_MS: not known, the connection goes the usual way. */
#define OWNERS 32
#define OWNER_WAIT_MS 1500
enum { FREE = 0, ASKED, TAKEN, SAID, LEFT };
static struct { int state, uid; app_flow f; } g_owner[OWNERS];
static pthread_mutex_t g_owner_mx = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t g_owner_new = PTHREAD_COND_INITIALIZER, g_owner_said;
static pthread_once_t g_owner_once = PTHREAD_ONCE_INIT;
static int g_owner_open;   /* somebody answers */

static int owner_of(const app_flow *f, char *key, size_t cap) {
  int uid = -1;
  pthread_mutex_lock(&g_owner_mx);
  int k = -1;
  for (int i = 0; g_owner_open && k < 0 && i < OWNERS; i++) if (g_owner[i].state == FREE) k = i;
  if (k >= 0) {
    g_owner[k].f = *f; g_owner[k].uid = -1; g_owner[k].state = ASKED;
    pthread_cond_signal(&g_owner_new);
    struct timespec end;
    clock_gettime(CLOCK_MONOTONIC, &end);
    end.tv_nsec += (OWNER_WAIT_MS % 1000) * 1000000L; end.tv_sec += OWNER_WAIT_MS / 1000;
    if (end.tv_nsec >= 1000000000L) { end.tv_nsec -= 1000000000L; end.tv_sec++; }
    while (g_owner[k].state != SAID && g_owner_open)
      if (pthread_cond_timedwait(&g_owner_said, &g_owner_mx, &end) != 0) break;
    if (g_owner[k].state == SAID) uid = g_owner[k].uid;
    /* One the thread has in hand is freed by its answer. */
    g_owner[k].state = g_owner[k].state == TAKEN ? LEFT : FREE;
  }
  pthread_mutex_unlock(&g_owner_mx);
  if (uid < 0) return -1;
  snprintf(key, cap, "%d", uid);
  return 0;
}

static void owner_init(void) {
  pthread_condattr_t a;
  pthread_condattr_init(&a);
  pthread_condattr_setclock(&a, CLOCK_MONOTONIC);
  pthread_cond_init(&g_owner_said, &a);
  pthread_condattr_destroy(&a);
}

/* ownersOpen(on): questions are taken from now on, or no longer (ownerAsked
 * then returns -1, and whoever waits goes on without an answer). */
JNIEXPORT void JNICALL
Java_me_codeshare_shroudly_EngineNative_ownersOpen(JNIEnv *env, jclass cls, jboolean on) {
  (void)env;
  (void)cls;
  pthread_once(&g_owner_once, owner_init);
  pthread_mutex_lock(&g_owner_mx);
  g_owner_open = on;
  pthread_cond_broadcast(&g_owner_new);
  pthread_cond_broadcast(&g_owner_said);
  pthread_mutex_unlock(&g_owner_mx);
  appof_set_lookup(on ? owner_of : NULL);
}

/* ownerAsked(note): waits for the next question, written into note as the
 * tunnel's note (appof.h); its number, or -1 once they are closed. */
JNIEXPORT jint JNICALL
Java_me_codeshare_shroudly_EngineNative_ownerAsked(JNIEnv *env, jclass cls, jbyteArray note) {
  (void)cls;
  uint8_t b[APP_NOTE_LEN];
  int k = -1;
  pthread_mutex_lock(&g_owner_mx);
  while (g_owner_open && k < 0) {
    for (int i = 0; k < 0 && i < OWNERS; i++) if (g_owner[i].state == ASKED) k = i;
    if (k < 0) pthread_cond_wait(&g_owner_new, &g_owner_mx);
  }
  if (k >= 0) { g_owner[k].state = TAKEN; appof_note_put(b, &g_owner[k].f); }
  pthread_mutex_unlock(&g_owner_mx);
  if (k >= 0) (*env)->SetByteArrayRegion(env, note, 0, APP_NOTE_LEN, (const jbyte *)b);
  return k;
}

JNIEXPORT void JNICALL
Java_me_codeshare_shroudly_EngineNative_ownerIs(JNIEnv *env, jclass cls, jint k, jint uid) {
  (void)env;
  (void)cls;
  if (k < 0 || k >= OWNERS) return;
  pthread_mutex_lock(&g_owner_mx);
  if (g_owner[k].state == TAKEN) {
    g_owner[k].uid = uid; g_owner[k].state = SAID;
    pthread_cond_broadcast(&g_owner_said);
  } else if (g_owner[k].state == LEFT) g_owner[k].state = FREE;
  pthread_mutex_unlock(&g_owner_mx);
}
