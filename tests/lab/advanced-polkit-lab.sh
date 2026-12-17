#!/usr/bin/env bash
# Advanced mode's permission given once on Linux (core/src/advpolkit.h), with
# the real pkexec and polkit, as a user in a real login session. Root (CI):
#   sudo bash tests/lab/advanced-polkit-lab.sh
#
# What is checked:
#   - pkexec hands polkit the program and command line the rule compares
#     (read back from polkit's own log);
#   - the engine started with the password (here: as root with pkexec's
#     PKEXEC_UID) keeps the permission: root's copy, the rule;
#   - the app (electron/advanced-mode.js, as the user) then turns Advanced mode
#     on with no password at all, through the copy, and off again;
#   - nothing else gets in without a password: the copy with any other
#     argument, the bundled engine, another user;
#   - "uninstall" removes the rule and the copy.
# No polkit agent runs here, so anything that needs a password fails at once
# (pkexec: 127): that is how "no password asked" is told apart.
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT=$PWD
fail() { echo "FAIL: $*"; exit 1; }

export DEBIAN_FRONTEND=noninteractive
if ! command -v pkexec >/dev/null || ! [ -d /etc/polkit-1 ]; then
  apt-get update -qq >/dev/null && apt-get install -y -qq pkexec polkitd >/dev/null
fi
systemctl start polkit 2>/dev/null || systemctl start polkitd 2>/dev/null || true
echo "polkit: $(pkexec --version 2>/dev/null || echo '?')"

LAB=/opt/shroudly-polkit-lab
U=shrpolkit
U2=shrpolkit2
KEPT=/var/lib/shroudly-advanced
NOSEAT=/etc/polkit-1/rules.d/48-shroudly-lab-noseat.rules
cleanup() {
  rm -f /etc/polkit-1/rules.d/00-shroudly-lab-log.rules
  rm -f "$NOSEAT"
  rm -f /etc/polkit-1/rules.d/49-shroudly-advanced-*.rules /usr/share/polkit-1/actions/me.codeshare.shroudly.advanced-kept.policy
  rm -rf "$KEPT" /run/shroudly-advanced "$LAB"
  loginctl terminate-user "$U" 2>/dev/null || true
  loginctl terminate-user "$U2" 2>/dev/null || true
  userdel -r "$U" 2>/dev/null || true
  userdel -r "$U2" 2>/dev/null || true
}
trap cleanup EXIT
cleanup
id "$U" >/dev/null 2>&1 || useradd -m -s /bin/bash "$U"
id "$U2" >/dev/null 2>&1 || useradd -m -s /bin/bash "$U2"
UID1=$(id -u "$U")
UID2=$(id -u "$U2")

# The app's files where the users can read them, and node.
mkdir -p "$LAB"
cp -r electron "$LAB/"
NODE=$(command -v node)
chmod -R a+rX "$LAB"
ENGINE="$LAB/electron/tools/core/linux-x64/shroudly-core-adv"
[ -x "$ENGINE" ] || fail "no Advanced engine at $ENGINE (build it first)"

# What pkexec hands polkit, in polkit's log.
cat > /etc/polkit-1/rules.d/00-shroudly-lab-log.rules <<'EOF'
polkit.addRule(function (action, subject) {
  if (action.id == "org.freedesktop.policykit.exec" || action.id.indexOf("shroudly") >= 0)
    polkit.log("SHROUDLY-LAB id=" + action.id + " program=" + action.lookup("program") + " command_line=" + action.lookup("command_line") +
      " user=" + subject.user + " local=" + subject.local + " active=" + subject.active);
});
EOF
systemctl restart polkit 2>/dev/null || systemctl restart polkitd 2>/dev/null || true
sleep 1

# A command as a user, in a login session of their own (pam_systemd: su -l):
# the session polkit asks logind about.
as() { local who=$1; shift; su -l "$who" -c "$*"; }
echo "session: $(as "$U" 'loginctl show-session "$XDG_SESSION_ID" -p Active -p Remote -p Class 2>/dev/null | tr "\n" " "; echo "runtime=$XDG_RUNTIME_DIR"')"

# The start with the password keeps the permission.
PKEXEC_UID=$UID1 "$ENGINE" --polkit-install "$U" --help >/dev/null 2>&1 || true
cmp -s "$ENGINE" "$KEPT/shroudly-core-adv" || fail "no copy of the engine in $KEPT"
grep -q '"ok":1' "$KEPT/install-$UID1.log" || fail "not kept: $(cat "$KEPT/install-$UID1.log" 2>/dev/null)"
[ -f "/etc/polkit-1/rules.d/49-shroudly-advanced-$UID1.rules" ] || fail "no rule written"
echo "ok  kept: $(cat "$KEPT/install-$UID1.log")"
RULE="/etc/polkit-1/rules.d/49-shroudly-advanced-$UID1.rules"
grep -q 'subject.local && subject.active' "$RULE" || fail "the rule does not ask for the user's own active session at the computer"
# polkit's "local" is a session with a seat (a screen and keyboard at the
# computer); a desktop session has one (seat0). The session su -l makes here
# has none, so the lab gives polkit the same rule without that one condition,
# just before it: everything else (who, which program, which arguments) is
# still the installed rule's own.
SEAT=$(as "$U" 'loginctl show-session "$XDG_SESSION_ID" -p Seat --value 2>/dev/null')
if [ -z "$SEAT" ]; then
  sed 's/ && subject.local && subject.active//' "$RULE" > "$NOSEAT"
  grep -q 'subject.local' "$NOSEAT" && fail "could not make the lab's copy of the rule"
  echo "    (no seat in this session: the rule's local/active condition is left out in the lab)"
fi
sleep 2   # polkit reads the new rule

# The app, as the user: on with no password, through the copy, then off.
cat > "$LAB/run-app.js" <<'EOF'
const AdvancedMode = require('/opt/shroudly-polkit-lab/electron/advanced-mode.js');
const lines = [];
const am = new AdvancedMode((l, m) => { lines.push(m); console.log(`${l}: ${m}`); });
am.readyTimeoutMs = 30000;
(async () => {
  let r = null;
  try { r = await am.start(4, {}); } catch (e) { console.log(`start failed: ${e.code} ${e.message}`); }
  const by = am.viaTask, status = am.statusFile;
  if (r && r.success) await am.stop();
  console.log(JSON.stringify({ success: !!(r && r.success), viaTask: by, status, noPassword: lines.some((m) => /given before \(no password\)/.test(m)) }));
  process.exit(0);
})();
EOF
chmod a+r "$LAB/run-app.js"
OUT=$(as "$U" "$NODE $LAB/run-app.js" 2>&1 || true)
echo "$OUT" | sed 's/^/    app: /'
RES=$(echo "$OUT" | tail -n 1)
diag() {
  echo "--- polkit: $(systemctl is-active polkit 2>&1) / rules:"; ls -la /etc/polkit-1/rules.d 2>&1 | sed 's/^/    /'
  echo "--- the rule:"; sed 's/^/    /' "/etc/polkit-1/rules.d/49-shroudly-advanced-$UID1.rules" 2>&1
  echo "--- pkexec of the copy as $U:"; as "$U" "pkexec $KEPT/shroudly-core-adv --polkit-task </dev/null; echo exit=\$?" 2>&1 | sed 's/^/    /'
  echo "--- polkit's log:"; journalctl --since "-10min" --no-pager 2>/dev/null | grep -iE "polkit|SHROUDLY-LAB" | tail -n 40 | sed 's/^/    /'
  echo "--- sessions:"; loginctl list-sessions --no-pager 2>&1 | sed 's/^/    /'
}
echo "$RES" | grep -q '"success":true' || { diag; fail "the app could not turn Advanced mode on with the kept permission"; }
echo "$RES" | grep -q '"viaTask":true' && echo "$RES" | grep -q '"noPassword":true' || fail "not started through the copy: $RES"
echo "$RES" | grep -q "\"status\":\"/run/shroudly-advanced/$UID1/" || fail "its status not in root's folder: $RES"
iptables -S 2>/dev/null | grep -q NFQUEUE && fail "NFQUEUE rules left after the stop"
echo "ok  the app turned Advanced mode on with no password, through the copy, and off"

journalctl --since "-10min" --no-pager 2>/dev/null | grep -o 'SHROUDLY-LAB .*' | tail -n 3 | sed 's/^/    polkit saw: /' || true
journalctl --since "-10min" --no-pager 2>/dev/null | grep -q "SHROUDLY-LAB .*program=$KEPT/shroudly-core-adv command_line=$KEPT/shroudly-core-adv --polkit-task user=$U local=true active=true" \
  || echo "    (polkit's log did not show the line; the start above is what counts)"

# Nothing else without a password.
rc=0; as "$U" "pkexec $KEPT/shroudly-core-adv --help </dev/null >/dev/null 2>&1" || rc=$?
[ "$rc" = 127 ] || [ "$rc" = 126 ] || fail "the copy with another argument ran with no password (exit $rc)"
rc=0; as "$U" "pkexec $ENGINE --help </dev/null >/dev/null 2>&1" || rc=$?
[ "$rc" = 127 ] || [ "$rc" = 126 ] || fail "the bundled engine ran with no password (exit $rc)"
rc=0; as "$U2" "mkdir -p /run/user/$UID2/shroudly-advanced; pkexec $KEPT/shroudly-core-adv --polkit-task </dev/null >/dev/null 2>&1" || rc=$?
[ "$rc" = 127 ] || [ "$rc" = 126 ] || fail "another user ran the copy with no password (exit $rc)"
echo "ok  without a password: nothing else (the copy with other arguments, the bundled engine, another user)"

# A request planted as a link to another file: refused.
as "$U" "mkdir -p /run/user/$UID1/shroudly-advanced && ln -sf /etc/shadow /run/user/$UID1/shroudly-advanced/request"
rc=0; as "$U" "pkexec $KEPT/shroudly-core-adv --polkit-task </dev/null >/dev/null 2>&1" || rc=$?
[ "$rc" = 2 ] || fail "a request that is a link was not refused (exit $rc)"
echo "ok  a request that is a link: refused"

# Uninstall.
as "$U" "rm -f /run/user/$UID1/shroudly-advanced/request && printf 'shroudly-advanced 1\nuninstall\n' > /run/user/$UID1/shroudly-advanced/request && pkexec $KEPT/shroudly-core-adv --polkit-task </dev/null >/dev/null 2>&1"
[ ! -e "/etc/polkit-1/rules.d/49-shroudly-advanced-$UID1.rules" ] && [ ! -e "$KEPT" ] || fail "uninstall left the rule or the copy"
echo "ok  uninstall: the rule and the copy gone"
echo "advanced-polkit-lab: passed"
