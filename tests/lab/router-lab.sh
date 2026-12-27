#!/usr/bin/env bash
# The Advanced mode engine on a router (--router, 2.7.3): a device on the
# router's network runs nothing; the engine on the router helps it. A censor
# past the router filters, a server behind the censor answers.
#
#   device 192.168.77.2 ── 192.168.77.1 router (engine, NAT) 203.0.113.2 ── 203.0.113.1 censor 198.51.100.1 ── 198.51.100.2 server
#          fd77::2      ── fd77::1                         2001:db8:9::2 ── 2001:db8:9::1 (answers on 443 itself)
#
# The router masquerades the device out of its WAN side, as a home router
# does. The censor is iptables' string match (one packet at a time), then a
# small reassembling one (core/test/reasm_dpi.c) that only the TLS record
# split (tlsrec) gets past.
#
# What is checked:
#   - without the engine the device cannot open the filtered name, others it can;
#   - with the engine on the router (iptables rules, then nft's), the device
#     opens the filtered name over TLS and plain HTTP, in full, through the NAT;
#   - only the start of each connection was handed to the engine (tcp_seen),
#     not the whole answers;
#   - the device's IPv6 web traffic is refused at once (so it takes IPv4);
#   - with tlsrec past the reassembling censor: the name opens, another name
#     opens too (the shifted sequence numbers are right through the NAT and
#     conntrack), grown connections are queued by their mark;
#   - at stop no rule is left and conntrack's settings are as they were.
#
#   sudo env "PATH=$PATH" bash tests/lab/router-lab.sh <shroudly-core-adv>
set -uo pipefail

ENGINE="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"
SRV_PID=""; ENG_PID=""; DPI_PID=""; V6_PID=""
FAILS=0
PUB=198.51.100.2
V6SRV=2001:db8:9::1
ok()   { echo "  ok  $*"; }
bad()  { echo "FAIL  $*"; FAILS=$((FAILS + 1)); }

cleanup() {
  [ -n "$ENG_PID" ] && { touch "$WORK/status.log.stop"; sleep 1; kill "$ENG_PID" 2>/dev/null; }
  for p in "$SRV_PID" "$DPI_PID" "$V6_PID"; do [ -n "$p" ] && kill "$p" 2>/dev/null; done
  for n in shrt-c shrt-r shrt-x shrt-s; do ip netns del $n 2>/dev/null; done
  rm -rf "$WORK"
}
trap cleanup EXIT

# ── the network ─────────────────────────────────────────────────────────────
for n in shrt-c shrt-r shrt-x shrt-s; do ip netns add $n; ip -n $n link set lo up; done
ip link add shrt-c0 netns shrt-c type veth peer name shrt-r0 netns shrt-r
ip link add shrt-r1 netns shrt-r type veth peer name shrt-x0 netns shrt-x
ip link add shrt-x1 netns shrt-x type veth peer name shrt-s0 netns shrt-s
ip -n shrt-c addr add 192.168.77.2/24 dev shrt-c0
ip -n shrt-c addr add fd77::2/64 dev shrt-c0 nodad
ip -n shrt-c link set shrt-c0 up
ip -n shrt-c route add default via 192.168.77.1
ip -n shrt-c -6 route add default via fd77::1
ip -n shrt-r addr add 192.168.77.1/24 dev shrt-r0
ip -n shrt-r addr add fd77::1/64 dev shrt-r0 nodad
ip -n shrt-r addr add 203.0.113.2/24 dev shrt-r1
ip -n shrt-r addr add 2001:db8:9::2/64 dev shrt-r1 nodad
ip -n shrt-r link set shrt-r0 up; ip -n shrt-r link set shrt-r1 up
ip -n shrt-r route add default via 203.0.113.1
ip -n shrt-r -6 route add default via $V6SRV
ip -n shrt-x addr add 203.0.113.1/24 dev shrt-x0
ip -n shrt-x addr add $V6SRV/64 dev shrt-x0 nodad
ip -n shrt-x addr add 198.51.100.1/24 dev shrt-x1
ip -n shrt-x link set shrt-x0 up; ip -n shrt-x link set shrt-x1 up
ip -n shrt-x -6 route add fd77::/64 via 2001:db8:9::2
ip -n shrt-s addr add $PUB/24 dev shrt-s0
ip -n shrt-s link set shrt-s0 up
ip -n shrt-s route add default via 198.51.100.1
for n in shrt-r shrt-x; do
  ip netns exec $n sysctl -qw net.ipv4.ip_forward=1
  ip netns exec $n sysctl -qw net.ipv6.conf.all.forwarding=1
done
# A home router: the device leaves masqueraded as the router's WAN address.
ip netns exec shrt-r iptables -t nat -A POSTROUTING -o shrt-r1 -j MASQUERADE
# The censor: one packet at a time, the name anywhere in it.
for port in 443 80; do
  ip netns exec shrt-x iptables -A FORWARD -p tcp --dport $port -m string --algo bm --string "blocked.lab" -j DROP
done

ip netns exec shrt-s node "$HERE/lab-server.js" $PUB > "$WORK/server.log" 2>&1 &
SRV_PID=$!
# An IPv6 web server the device could reach (the censor's own address).
ip netns exec shrt-x node -e "require('net').createServer((s)=>{s.on('error',()=>{});s.end('hi')}).listen(443,'$V6SRV',()=>console.log('v6 up'))" > "$WORK/v6.log" 2>&1 &
V6_PID=$!
for _ in $(seq 50); do grep -q "lab server" "$WORK/server.log" 2>/dev/null && grep -q "v6 up" "$WORK/v6.log" 2>/dev/null && break; sleep 0.1; done

# A request from the device: lab-client.js run inside its namespace.
loads() { ip netns exec shrt-c node "$HERE/lab-client.js" "$PUB" "$1" "${2:-tls}" "${3:-8000}"; }
expect_load() { local out; if out=$(loads "$@"); then ok "$LABEL: $out"; else bad "$LABEL: $out"; fi; }
expect_fail() { local out; if out=$(loads "$@"); then bad "$LABEL: $out"; else ok "$LABEL: $out"; fi; }
# The device's IPv6 connection to 443: "open", "refused" or "timeout".
v6_try() {
  ip netns exec shrt-c node -e "
    const s = require('net').connect({ host: '$V6SRV', port: 443 });
    const t = setTimeout(() => { console.log('timeout'); process.exit(0); }, 4000);
    s.on('connect', () => { console.log('open'); process.exit(0); });
    s.on('error', (e) => { console.log(e.code === 'ECONNREFUSED' || e.code === 'ECONNRESET' ? 'refused' : e.code); process.exit(0); });"
}
liberal() { ip netns exec shrt-r cat /proc/sys/net/netfilter/nf_conntrack_tcp_be_liberal 2>/dev/null; }

start_engine() {
  rm -f "$WORK/status.log" "$WORK/status.log.stop"
  ip netns exec shrt-r env SHROUDLY_RULES="${RULES:-}" "$ENGINE" --advanced --router --fake-ttl 4 --status-file "$WORK/status.log" --parent-pid $$ \
    --drop-rst 1 --autottl 1 --seqovl 0 --split on --desync-mode fake --queue 200 "$@" &
  ENG_PID=$!
  for _ in $(seq 100); do grep -q '"raw_ready"' "$WORK/status.log" 2>/dev/null && break; sleep 0.1; done
  if grep -q '"raw_ready"' "$WORK/status.log" 2>/dev/null; then
    ok "engine up on the router: $(grep -m1 '"raw_ready"' "$WORK/status.log")"
  else
    bad "engine did not come up on the router: $(tail -5 "$WORK/status.log" 2>/dev/null)"
  fi
}
stop_engine() {
  touch "$WORK/status.log.stop"
  for _ in $(seq 50); do kill -0 "$ENG_PID" 2>/dev/null || break; sleep 0.1; done
  kill "$ENG_PID" 2>/dev/null; wait "$ENG_PID" 2>/dev/null; ENG_PID=""
}
ready_has() { grep -m1 '"raw_ready"' "$WORK/status.log" 2>/dev/null | grep -q "$1"; }
stat_of() {
  grep '"type":"raw_stats"' "$WORK/status.log" 2>/dev/null | tail -1 | sed -n "s/.*\"$1\":\([0-9][0-9]*\).*/\1/p"
}
# Nothing of the engine's left on the router.
rules_gone() {
  local left
  left=$( { ip netns exec shrt-r iptables-save 2>/dev/null; ip netns exec shrt-r ip6tables-save 2>/dev/null; } | grep -E 'NFQUEUE|REJECT|CONNMARK|connbytes' )
  left="$left$(ip netns exec shrt-r nft list tables 2>/dev/null | grep shroudly)"
  if [ -z "$left" ]; then ok "$1: no rule left on the router"; else bad "$1: rules left: $left"; fi
}

LIB0=$(liberal)

# ── 1. no engine ────────────────────────────────────────────────────────────
LABEL="no engine: an unfiltered name loads through the router"; expect_load www.allowed.lab tls
LABEL="no engine: the filtered name is stopped (TLS)";          expect_fail www.blocked.lab tls 5000
LABEL="no engine: the filtered name is stopped (HTTP)";         expect_fail www.blocked.lab http 5000
r=$(v6_try); if [ "$r" = open ]; then ok "no engine: the device reaches the IPv6 web server"; else bad "no engine: IPv6 web server: $r"; fi

# ── 2. the engine on the router: iptables, then nft ─────────────────────────
for RULES in "" nft; do
  name=${RULES:-iptables}
  if [ "$name" = nft ] && ! command -v nft >/dev/null 2>&1; then ok "nft: not installed here, skipped"; continue; fi
  start_engine
  if ready_has '"router":1'; then ok "$name: router mode on"; else bad "$name: router mode not on"; fi
  if ready_has "\"rules\":\"$name\""; then ok "$name: rules made with $name"; else bad "$name: not $name's rules"; fi
  if ready_has '"limited":1'; then ok "$name: only the start of a connection is queued"; else bad "$name: everything is queued (limited 0)"; fi
  LABEL="$name: the device opens the filtered name in full (TLS)";  expect_load www.blocked.lab tls
  LABEL="$name: the device opens the filtered name in full (HTTP)"; expect_load www.blocked.lab http
  LABEL="$name: a bare filtered name (TLS)";                         expect_load blocked.lab tls
  LABEL="$name: an unfiltered name still loads";                     expect_load www.allowed.lab tls
  LABEL="$name: an unfiltered name again";                           expect_load www.allowed.lab tls
  if ready_has '"v6_refused":1'; then
    r=$(v6_try); if [ "$r" = refused ]; then ok "$name: the device's IPv6 web traffic is refused at once"; else bad "$name: IPv6 web traffic: $r (want refused)"; fi
  else
    bad "$name: the device's IPv6 web traffic is not refused"
  fi
  stop_engine
  seen=$(stat_of tcp_seen); desynced=$(stat_of desynced)
  ok "$name at stop: $(grep '"type":"raw_stats"' "$WORK/status.log" | tail -1)"
  if [ "${desynced:-0}" -ge 4 ]; then ok "$name: the device's first requests were desynced ($desynced)"; else bad "$name: desynced ${desynced:-none}"; fi
  # Five answers of 256 KB (about 180 segments each, and the device's
  # acknowledgements): handed over whole, that is well over 1000.
  if [ -n "$seen" ] && [ "$seen" -lt 250 ]; then ok "$name: the engine was handed $seen TCP segments, not the answers"; else bad "$name: the engine was handed ${seen:-?} TCP segments"; fi
  rules_gone "$name"
  r=$(v6_try); if [ "$r" = open ]; then ok "$name: after stop the IPv6 web server is reached again"; else bad "$name: after stop, IPv6: $r"; fi
done
RULES=""

# ── 3. tlsrec past a reassembling censor ────────────────────────────────────
CORE="$(cd "$HERE/../../core" && pwd)"
if ! cc -O2 -o "$WORK/reasm_dpi" "$CORE/test/reasm_dpi.c" "$CORE/src/nfq.c" 2>"$WORK/dpi_build.log"; then
  bad "reassembling censor: could not build ($(tail -1 "$WORK/dpi_build.log"))"
else
  for port in 443 80; do ip netns exec shrt-x iptables -D FORWARD -p tcp --dport $port -m string --algo bm --string "blocked.lab" -j DROP 2>/dev/null; done
  ip netns exec shrt-x iptables -A FORWARD -p tcp --dport 443 -j NFQUEUE --queue-num 201 --queue-bypass
  ip netns exec shrt-x "$WORK/reasm_dpi" 201 blocked.lab > "$WORK/dpi.log" 2>&1 &
  DPI_PID=$!
  for _ in $(seq 50); do grep -q "reasm_dpi ready" "$WORK/dpi.log" 2>/dev/null && break; sleep 0.1; done
  if ! grep -q "reasm_dpi ready" "$WORK/dpi.log" 2>/dev/null; then
    bad "reassembling censor: did not start ($(tail -2 "$WORK/dpi.log" 2>/dev/null))"
  else
    LABEL="reasm, no engine: the name is stopped"; expect_fail www.blocked.lab tls 5000
    for RULES in "" nft; do
      name=${RULES:-iptables}
      if [ "$name" = nft ] && ! command -v nft >/dev/null 2>&1; then continue; fi
      start_engine --tlsrec 2
      if ready_has '"grow_mark":1'; then ok "$name, tlsrec: grown connections queued by their mark"; else bad "$name, tlsrec: no grow mark ($(grep -m1 '"raw_ready"' "$WORK/status.log"))"; fi
      if [ "$(liberal)" = 1 ]; then ok "$name, tlsrec: conntrack's window check liberal while it runs"; else bad "$name, tlsrec: conntrack liberal is $(liberal)"; fi
      LABEL="$name, tlsrec: the device opens the name in full past the reassembler"; expect_load www.blocked.lab tls 10000
      LABEL="$name, tlsrec: another name loads in full (sequence shifted right)";   expect_load www.allowed.lab tls 10000
      LABEL="$name, tlsrec: plain HTTP still loads";                                expect_load www.allowed.lab http
      stop_engine
      ok "$name, tlsrec at stop: $(grep '"type":"raw_stats"' "$WORK/status.log" | tail -1)"
      grown=$(stat_of grown)
      if [ "${grown:-0}" -ge 2 ]; then ok "$name, tlsrec: the device's ClientHellos were split (grown $grown)"; else bad "$name, tlsrec: grown ${grown:-none}"; fi
      if [ "$(liberal)" = "$LIB0" ]; then ok "$name, tlsrec: conntrack's setting back as it was ($LIB0)"; else bad "$name, tlsrec: conntrack liberal left at $(liberal), was $LIB0"; fi
      rules_gone "$name, tlsrec"
      # As the app and the installer use it: in two only for a name that needs it.
      start_engine --tlsrec 1
      LABEL="$name, only where needed: another name loads";                           expect_load www.allowed.lab tls 10000
      LABEL="$name, only where needed: a blocked name's first connection is stopped"; expect_fail www.blocked.lab tls 4000
      LABEL="$name, only where needed: its next one opens";                           expect_load www.blocked.lab tls 10000
      stop_engine
      ok "$name, only where needed, at stop: $(grep '"type":"raw_stats"' "$WORK/status.log" | tail -1)"
      needed=$(stat_of rec_needed); grown=$(stat_of grown)
      if [ "${needed:-0}" -ge 1 ] && [ "${grown:-0}" -ge 1 ]; then ok "$name: rec_needed $needed, grown $grown"; else bad "$name: rec_needed ${needed:-none}, grown ${grown:-none}"; fi
    done
    RULES=""
  fi
fi

echo
if [ "$FAILS" -eq 0 ]; then echo "ROUTER LAB PASSED"; else echo "ROUTER LAB: $FAILS FAILED"; fi
[ "$FAILS" -eq 0 ]
