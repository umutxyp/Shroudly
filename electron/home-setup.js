'use strict';

/*
 * What each system wants done once before the devices at home can reach this
 * computer (home-devices.js): asked for when the user turns that on, in one
 * permission window, and not again while it stands.
 *
 *   Windows  its firewall stops what comes in, and a window of its own
 *            ("allow access?") would come up at every new port: one rule for
 *            Shroudly's program, those ports, and this network's devices
 *            only. A rule that blocks the program (that window answered with
 *            "Cancel" once) wins over any that lets it in, so it is turned
 *            off. The rule is for a program that listens only while this is
 *            on: it stays.
 *   Linux    ports under 1024 are root's: 53 and up are made everybody's
 *            (net.ipv4.ip_unprivileged_port_start), and the ports are opened
 *            in firewalld (Fedora) or ufw where one of them is on. Written
 *            in one file, CONF, which says what was done; turned off, or
 *            with the package removed, all of it is taken back.
 *   macOS    nothing: a program may listen there without more.
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { envFor } = require('./win-powershell');

const PORTS = [['udp', 53], ['tcp', 53], ['tcp', 80], ['tcp', 443]];
const RULE = 'Shroudly: consoles and TVs';
const CONF = '/etc/sysctl.d/90-shroudly-home-devices.conf';
const START = '/proc/sys/net/ipv4/ip_unprivileged_port_start';
const ASK_MS = 180000;

const encode = (script) => Buffer.from(script, 'utf16le').toString('base64');
const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
const powershell = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const PS = (script) => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encode(script)];

function realRun(cmd, args, timeout = 20000) {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 1024 * 1024, env: envFor(cmd) }, (err, stdout, stderr) =>
        resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, timedOut: !!(err && err.killed), stdout: String(stdout || ''), stderr: String(stderr || '') }));
    } catch (e) { resolve({ code: -1, timedOut: false, stdout: '', stderr: e.message }); }
  });
}

/* ── Windows ─────────────────────────────────────────────────────────── */

/* Says 1 when both rules are there for this program and nothing blocks it.
 * Reading the firewall needs no administrator. */
function windowsLook(exe) {
  return [
    '$ErrorActionPreference = \'Stop\'',
    `$p = ${psQuote(exe)}`,
    '$fw = New-Object -ComObject HNetCfg.FwPolicy2',
    '$in = 0; $no = 0',
    'foreach ($r in $fw.Rules) {',
    '  if ($r.Direction -ne 1 -or -not $r.Enabled -or $r.ApplicationName -ne $p) { continue }',
    `  if ($r.Action -eq 0) { $no++ } elseif ($r.Name -like ${psQuote(`${RULE}*`)}) { $in++ }`,
    '}',
    'if ($in -ge 2 -and $no -eq 0) { \'1\' } else { \'0\' }',
  ].join('\n');
}

/* As administrator: the program's blocking rules off, ours made afresh. */
function windowsAllow(exe) {
  const add = (proto, number) => [
    '$n = New-Object -ComObject HNetCfg.FWRule',
    `$n.Name = ${psQuote(`${RULE} (${proto.toUpperCase()})`)}`,
    '$n.ApplicationName = $p',
    `$n.Protocol = ${number}`,
    `$n.LocalPorts = '${PORTS.filter(([x]) => x === proto).map(([, port]) => port).join(',')}'`,
    '$n.RemoteAddresses = \'LocalSubnet\'',
    '$n.Direction = 1; $n.Action = 1; $n.Profiles = 2147483647; $n.Enabled = $true',
    '$fw.Rules.Add($n)',
  ];
  return [
    '$ErrorActionPreference = \'Stop\'',
    `$p = ${psQuote(exe)}`,
    '$fw = New-Object -ComObject HNetCfg.FwPolicy2',
    'foreach ($r in @($fw.Rules)) {',
    '  if ($r.Direction -eq 1 -and $r.Action -eq 0 -and $r.Enabled -and $r.ApplicationName -eq $p) { $r.Enabled = $false }',
    '}',
    `foreach ($n in @(${['UDP', 'TCP'].map((x) => psQuote(`${RULE} (${x})`)).join(', ')})) { try { $fw.Rules.Remove($n) } catch {} }`,
    ...add('udp', 17),
    ...add('tcp', 6),
  ].join('\n');
}

/* One permission window for that script, waited for: 0 done, 2 declined
 * (ERROR_CANCELLED, 1223), anything else failed. */
function windowsAsk(inner) {
  const args = `-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand ${encode(inner)}`;
  return [
    `try { $x = Start-Process -FilePath ${psQuote(powershell())} -ArgumentList ${psQuote(args)} -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ErrorAction Stop; if ($x.ExitCode) { exit 3 }; exit 0 }`,
    'catch { $e = $_.Exception; while ($e) { if ($e.NativeErrorCode -eq 1223) { exit 2 }; $e = $e.InnerException }; exit 1 }',
  ].join('\n');
}

async function windows({ run, exe, log, ask }) {
  const look = async () => { const r = await run(powershell(), PS(windowsLook(exe))); return r.code === 0 ? r.stdout.trim() === '1' : null; };
  if (await look()) return 'ok';
  if (!ask) return 'needed';
  const r = await run(powershell(), PS(windowsAsk(windowsAllow(exe))), ASK_MS);
  if (r.code === 2 || r.timedOut) return 'declined';
  if (r.code !== 0) {
    // Another program's firewall is in charge, or a policy: the devices may
    // well get through, and the window shows whether one did.
    log('warning', `Consoles and TVs: Windows' firewall could not be told to let them in (${r.code}); if no device connects, allow Shroudly in the firewall`);
  }
  return 'ok';
}

/* ── Linux ───────────────────────────────────────────────────────────── */

const names = PORTS.map(([proto, port]) => `${port}/${proto}`).join(' ');
const LINUX_ALLOW = [
  'set -e', 'umask 022', `c=${CONF}`, `s=${START}`,
  'was=$(cat $s)',
  // Done before (the file is there): what it says of before stands.
  'if [ -f $c ]; then w=$(sed -n "s/^# was //p" $c); [ -n "$w" ] && was=$w; fi',
  'f=$(sed -n "s/^# \\(firewalld\\|ufw\\) /&/p" $c 2>/dev/null || true)',
  '{ echo "# Shroudly: consoles and TVs. Turning that off in Shroudly removes this file."; echo "# was $was"; echo "net.ipv4.ip_unprivileged_port_start = 53"; [ -z "$f" ] || echo "$f"; } > $c.new',
  'mv $c.new $c',
  'sysctl -q -w net.ipv4.ip_unprivileged_port_start=53',
  `for p in ${names}; do`,
  '  if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd -q --state 2>/dev/null; then',
  '    firewall-cmd -q --query-port=$p || { firewall-cmd -q --permanent --add-port=$p; firewall-cmd -q --add-port=$p; echo "# firewalld $p" >> $c; }',
  '  fi',
  '  if command -v ufw >/dev/null 2>&1 && grep -q "^ENABLED=yes" /etc/ufw/ufw.conf 2>/dev/null && ! grep -q "^# ufw $p" $c; then',
  '    ufw allow $p comment Shroudly >/dev/null; echo "# ufw $p" >> $c',
  '  fi',
  'done',
].join('\n');
const LINUX_UNDO = [
  `c=${CONF}`, '[ -f $c ] || exit 0',
  'for p in $(sed -n "s/^# firewalld //p" $c); do firewall-cmd -q --permanent --remove-port=$p; firewall-cmd -q --remove-port=$p; done 2>/dev/null',
  'for p in $(sed -n "s/^# ufw //p" $c); do ufw delete allow $p >/dev/null 2>&1; done',
  'was=$(sed -n "s/^# was \\([0-9][0-9]*\\)$/\\1/p" $c)', 'rm -f $c',
  'sysctl -q -w net.ipv4.ip_unprivileged_port_start=${was:-1024}', 'exit 0',
].join('\n');

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

async function asRoot(script, run, root) {
  const r = root ? await run('/bin/sh', ['-c', script]) : await run('pkexec', ['/bin/sh', '-c', script], ASK_MS);
  // 126: the password window was closed; 127: not allowed, or no polkit.
  if (r.code === 0) return 'ok';
  return !root && (r.code === 126 || r.timedOut) ? 'declined' : 'failed';
}

async function linux({ run, log, readFile = read, root, ask }) {
  const low = Number(readFile(START)) || 0;
  const done = !!readFile(CONF);
  if (done && low <= 53) return 'ok';
  const wall = async () => (await run('firewall-cmd', ['-q', '--state'])).code === 0 || /^ENABLED=yes/m.test(readFile('/etc/ufw/ufw.conf'));
  // Root, or a system that lets everybody: only a firewall can be in the way.
  if ((root || low <= 53) && !(await wall())) return 'ok';
  if (!root && !ask) return 'needed';
  const r = await asRoot(LINUX_ALLOW, run, root);
  if (r === 'ok') log('info', 'Consoles and TVs: this system was set to let Shroudly answer them (taken back when this is turned off)');
  return r;
}

/* ── both ways ───────────────────────────────────────────────────────── */

const amRoot = () => typeof process.getuid === 'function' && process.getuid() === 0;

/* 'ok', 'declined' (the permission window), 'failed', or 'needed': a
 * permission window would have to come up, and ask is not set. */
async function prepare({ ask = true, platform = process.platform, run = realRun, exe = process.execPath, log = () => {}, readFile, root = amRoot() } = {}) {
  if (platform === 'win32') return windows({ run, exe, log, ask });
  if (platform === 'linux') return linux({ run, log, readFile, root, ask });
  return 'ok';
}

/* Turned off by the user: what Linux was told is taken back. */
async function undo({ platform = process.platform, run = realRun, readFile = read, root = amRoot() } = {}) {
  if (platform !== 'linux' || !readFile(CONF)) return 'ok';
  return asRoot(LINUX_UNDO, run, root);
}

module.exports = { prepare, undo, windowsLook, windowsAllow, windowsAsk, LINUX_ALLOW, LINUX_UNDO, CONF, RULE, PORTS };
