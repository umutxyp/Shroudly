#ifndef SHROUDLY_ADVPOLKIT_H
#define SHROUDLY_ADVPOLKIT_H

#include <stddef.h>

/*
 * Advanced mode started with the administrator permission given once
 * (Linux), as advtask.h does it on Windows.
 *
 * Every start of the Advanced engine was a password window (pkexec): at
 * every start of the computer when Advanced mode comes on with Shroudly, and
 * again whenever the engine had ended. Now the password is asked once. The
 * engine started through it with --polkit-install USER also
 *   - copies itself to /var/lib/shroudly-advanced/shroudly-core-adv, which
 *     only root can write (an AppImage's engine runs from a folder of the
 *     user's: whatever is there must never be what runs as root unasked);
 *   - writes a polkit rule that lets USER (and no other), at the computer
 *     and in the session in front, run exactly that copy with the one
 *     argument --polkit-task, without a password
 *     (/etc/polkit-1/rules.d/49-shroudly-advanced-UID.rules); an older
 *     polkit (0.105: Ubuntu 22.04, Linux Mint 21, Debian 11) reads no rules
 *     but .pkla files, and gets one with its own action for the copy;
 *   - says how it went in /var/lib/shroudly-advanced/install-UID.log.
 * From then on the app writes a request and runs
 *   pkexec /var/lib/shroudly-advanced/shroudly-core-adv --polkit-task
 * with no password. The app asks again, once, only when the engine has
 * changed (an update) or the copy is gone.
 *
 * Run by pkexec, the copy takes nothing else from its command line (any
 * other arguments: refused, whatever a rule let through). It reads the
 * request the app left in the user's own folder,
 *   /run/user/UID/shroudly-advanced/request
 * (UID: pkexec's PKEXEC_UID, never the request's), and accepts only what
 * advtask_parse lets through. Where it writes is not the request's to say:
 * its status goes to /run/shroudly-advanced/UID/ID.log, in a folder the user
 * can read and not write. The files the app controls it by (stop, standby,
 * escalate: supervise.h) are in the user's folder, named by the id; the
 * engine only looks at them and reads them.
 *
 * A request that says "uninstall" removes the rule and, when no other user
 * kept the permission, the copy. Removing the package removes it all
 * (scripts/linux/after-remove.tpl).
 */

#define ADVPOLKIT_DIR "/var/lib/shroudly-advanced"
#define ADVPOLKIT_BIN ADVPOLKIT_DIR "/shroudly-core-adv"
#define ADVPOLKIT_RUN "/run/shroudly-advanced"
#define ADVPOLKIT_ACTION "me.codeshare.shroudly.advanced-kept"

/* A user name that may go into the rule: letters, digits, '_', '.', '-',
 * not starting with '-' or '.', at most 32. Pure. */
int advpolkit_user_ok(const char *name);

/* The polkit rule (JavaScript) and the .pkla text for USER and UID: their
 * length, or -1 when USER is not one advpolkit_user_ok takes or cap is too
 * small. Pure: tested on every system. */
int advpolkit_rules_text(char *out, size_t cap, const char *user);
int advpolkit_pkla_text(char *out, size_t cap, const char *user);

#if defined(__linux__) && defined(SHROUDLY_RAW)
/* First in main(). -1: go on with *argc and *argv (--polkit-install taken
 * out of them, its work done; --polkit-task turned into the request's
 * arguments). Otherwise the exit code. */
int advpolkit_main(int *argc, char ***argv);
#endif

#endif
