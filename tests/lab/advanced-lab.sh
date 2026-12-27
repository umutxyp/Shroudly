#!/usr/bin/env bash
# The Advanced mode engine on a real packet path (Linux, root): this machine is
# the client, a router namespace in the middle holds a filter, a server
# namespace behind it answers. The filter is iptables' string match, which
# looks at one packet at a time, the way many DPI boxes do: any packet that
# carries the blocked name is dropped.
#
#   client (root ns) 10.77.1.1 ── 10.77.1.2 router (filter) 198.51.100.1 ── 198.51.100.2 server
#                                                          10.77.3.1    ── 10.77.3.2    the same
#
# The server answers on two addresses behind the same filter: 198.51.100.2 (a
# documentation range, which the engine treats as the internet) and 10.77.3.2
# (a private range, a machine on the local network, which the engine must
# leave alone).
#
# What is checked, each against the engine actually running with NFQUEUE:
#   - without the engine the blocked name never loads and others do (the
#     filter works);
#   - with the default cut, the blocked name loads over TLS and plain HTTP, in
#     full, and the others still do;
#   - the same with the cut sent last part first (disorder);
#   - with the cut switched off, the decoy alone does not get past this
#     filter (so it is the cut that does it);
#   - on the private address the engine changes nothing: the filtered name
#     stays stopped there while the engine runs, and the raw_stats line it
#     writes at stop counts those packets as skipped;
#   - a server that answers a ClientHello carrying a decoy with a TLS alert
#     (198.51.100.3, the way a nearby server does when the decoy reaches it)
#     gets no decoy on the next ClientHello, while another server still does:
#     the router counts the low-TTL decoys per address. Needs the engine's
#     inbound alert rule (the u32 match, or nft's payload match); skipped,
#     and said so, without it;
#   - UDP, against a voice server (198.51.100.4, UDP only): Discord's IP
#     discovery request and a STUN Binding request each get their decoys, and
#     the server sees the decoys arrive before the real request; a call's own
#     datagrams (RTP) and QUIC short headers all arrive, with no decoy; a QUIC
#     Initial is dropped; nothing is sent ahead of a request to the private
#     address; and, where the kernel has the u32 match, the engine is never
#     even handed the call's datagrams (its raw_stats udp_seen counts only the
#     requests). Without u32 that last check is skipped, and said so;
#   - DNS (the DNS gate, core/src/dnsgate.h): the network's DNS (198.51.100.5)
#     forges every answer; the app's encrypted-DNS forwarder stands in on
#     127.0.0.1 and knows one name. With the gate, a program asking the
#     network's DNS itself gets the forwarder's address for that name, and
#     the network's own answer for a name the forwarder does not know;
#     without it, the forged one;
#   - a network that lets only allowed names through (core/test/allow_dpi.c):
#     the scrambled decoy is stopped like the real name, a decoy carrying an
#     allowed name (--decoy-name) gets the real one through;
#   - the UDP gate (core/src/udpgate.h): the network drops datagrams to a
#     call service (198.51.100.4, one port); the user's own server
#     (198.51.100.6, SOCKS5 with UDP, past the filter) is reached through the
#     app's engine. With F.udpgate written, a program's datagram there is
#     answered, as if from the service itself; in standby it is not, back
#     from standby it is again; the file read before the packet loop runs
#     still turns the gate on; with the file removed, the gate is off again;
#     with the server's address not left out, the engine's own datagrams to
#     it are taken by the gate and dropped, never carried round again (the
#     app's engine names the relay: upstream_relay);
#   - a plain web server (198.51.100.2, port 80) behind a box that lets a
#     request through only when its first packet holds the whole Host line
#     (a cache that cannot put parts together): without the engine it loads,
#     and with it too, the request going out milder each time it is not
#     answered; and one that answers "400" to a decoyed request (198.51.100.3)
#     gets no decoy the next time (issue #183);
#   - a connection tlsrec grew, with packets lost both ways (the router drops
#     some at random), the client finishing first and the server answering
#     after that: every byte arrives, both ways (tests/lab/lab-half.js);
#   - when the engine stops, none of its firewall rules are left.
#
#   sudo env "PATH=$PATH" bash tests/lab/advanced-lab.sh <shroudly-core-adv>
set -uo pipefail

ENGINE="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"
SRV_PID=""; SRV2_PID=""; SRV3_PID=""; UDP_PID=""; UDP2_PID=""; ENG_PID=""; DNS_PID=""; FWD_PID=""; DPI_PID=""
ECHO_PID=""; OWN_PID=""; MAIN_PID=""; PX_PID=""; HALF_PID=""; REC_PID=""
FAILS=0
PUB=198.51.100.2   # the server as seen on the internet
PRIV=10.77.3.2     # the same server on a private (local network) address
ALERT=198.51.100.3 # a server that answers every ClientHello with a TLS alert
VOICE=198.51.100.4 # a voice / STUN server, UDP only: no TCP goes there, so the
                   # decoys keep the fixed TTL and reach it, in the order sent
NETDNS=198.51.100.5 # the network's DNS, which forges every answer
OWN=198.51.100.6   # the user's own server (SOCKS5 with UDP), past the filter
HALF=198.51.100.7  # a server that answers once the client has finished
ONEREC=198.51.100.8 # a server that does not take a ClientHello in two records
ECHO_PORT=50010    # a call service's port on $VOICE the network drops datagrams to
MAIN_PORT=11990    # the app's own engine (the proxy), which knows the server
FORGED=198.51.100.66
FWD_PORT=5399      # the app's encrypted-DNS forwarder standing in
AT=$PUB            # where loads() connects

ok()   { echo "  ok  $*"; }
bad()  { echo "FAIL  $*"; FAILS=$((FAILS + 1)); }

cleanup() {
  [ -n "$ENG_PID" ] && { touch "$WORK/status.log.stop"; sleep 1; kill "$ENG_PID" 2>/dev/null; }
  [ -n "$SRV_PID" ] && kill "$SRV_PID" 2>/dev/null
  [ -n "$SRV2_PID" ] && kill "$SRV2_PID" 2>/dev/null
  [ -n "$SRV3_PID" ] && kill "$SRV3_PID" 2>/dev/null
  [ -n "$UDP_PID" ] && kill "$UDP_PID" 2>/dev/null
  [ -n "$UDP2_PID" ] && kill "$UDP2_PID" 2>/dev/null
  [ -n "$DNS_PID" ] && kill "$DNS_PID" 2>/dev/null
  [ -n "$FWD_PID" ] && kill "$FWD_PID" 2>/dev/null
  [ -n "$DPI_PID" ] && kill "$DPI_PID" 2>/dev/null
  [ -n "$ECHO_PID" ] && kill "$ECHO_PID" 2>/dev/null
  [ -n "$OWN_PID" ] && kill "$OWN_PID" 2>/dev/null
  [ -n "$MAIN_PID" ] && kill "$MAIN_PID" 2>/dev/null
  [ -n "$PX_PID" ] && kill "$PX_PID" 2>/dev/null
  [ -n "$HALF_PID" ] && kill "$HALF_PID" 2>/dev/null
  [ -n "$REC_PID" ] && kill "$REC_PID" 2>/dev/null
  ip netns del shlab-r 2>/dev/null; ip netns del shlab-s 2>/dev/null; ip link del shlab-c 2>/dev/null
  rm -rf "$WORK"
}
trap cleanup EXIT

# ── the network ─────────────────────────────────────────────────────────────
ip netns add shlab-r
ip netns add shlab-s
ip link add shlab-c type veth peer name shlab-r0
ip link set shlab-r0 netns shlab-r
ip -n shlab-r link add shlab-r1 type veth peer name shlab-s0
ip -n shlab-r link set shlab-s0 netns shlab-s
ip addr add 10.77.1.1/24 dev shlab-c && ip link set shlab-c up
ip -n shlab-r addr add 10.77.1.2/24 dev shlab-r0 && ip -n shlab-r link set shlab-r0 up
ip -n shlab-r addr add 198.51.100.1/24 dev shlab-r1
ip -n shlab-r addr add 10.77.3.1/24 dev shlab-r1 && ip -n shlab-r link set shlab-r1 up
ip -n shlab-r link set lo up
ip -n shlab-s addr add $PUB/24 dev shlab-s0
ip -n shlab-s addr add $PRIV/24 dev shlab-s0 && ip -n shlab-s link set shlab-s0 up
ip -n shlab-s addr add $ALERT/24 dev shlab-s0
ip -n shlab-s addr add $VOICE/24 dev shlab-s0
ip -n shlab-s addr add $NETDNS/24 dev shlab-s0
ip -n shlab-s addr add $OWN/24 dev shlab-s0
ip -n shlab-s addr add $HALF/24 dev shlab-s0
ip -n shlab-s addr add $ONEREC/24 dev shlab-s0
ip -n shlab-s link set lo up
ip -n shlab-s route add default via 198.51.100.1
ip route add 198.51.100.0/24 via 10.77.1.2
ip route add 10.77.3.0/24 via 10.77.1.2
ip netns exec shlab-r sysctl -qw net.ipv4.ip_forward=1
# The filter: one packet at a time, the name anywhere in it.
for port in 443 80; do
  ip netns exec shlab-r iptables -A FORWARD -p tcp --dport $port -m string --algo bm --string "blocked.lab" -j DROP
done

ip netns exec shlab-s node "$HERE/lab-server.js" $PUB > "$WORK/server.log" 2>&1 &
SRV_PID=$!
ip netns exec shlab-s node "$HERE/lab-server.js" $PRIV > "$WORK/server2.log" 2>&1 &
SRV2_PID=$!
ip netns exec shlab-s node "$HERE/lab-server.js" $ALERT alert > "$WORK/server3.log" 2>&1 &
SRV3_PID=$!
ip netns exec shlab-s node "$HERE/lab-udp.js" serve $VOICE 443 3478 50003 > "$WORK/udp.log" 2>&1 &
UDP_PID=$!
ip netns exec shlab-s node "$HERE/lab-udp.js" serve $PRIV 50003 > "$WORK/udp2.log" 2>&1 &
UDP2_PID=$!
for _ in $(seq 50); do grep -q "lab server" "$WORK/server.log" 2>/dev/null && grep -q "lab server" "$WORK/server2.log" 2>/dev/null && grep -q "lab server" "$WORK/server3.log" 2>/dev/null \
  && grep -q "lab udp" "$WORK/udp.log" 2>/dev/null && grep -q "lab udp" "$WORK/udp2.log" 2>/dev/null && break; sleep 0.1; done
# The router counts the decoys going to each public address: a decoy's TTL is
# set to run out about here, a real segment's is not. They die at the router
# (TTL), but PREROUTING sees them first.
DECOY_COUNT=1
for a in $ALERT $PUB; do
  ip netns exec shlab-r iptables -t mangle -A PREROUTING -d $a -p tcp --dport 443 -m ttl --ttl-lt 16 || DECOY_COUNT=0
done
# The same for UDP decoys (a real datagram leaves with TTL 64, a decoy with 4).
for a in $VOICE $PRIV; do
  ip netns exec shlab-r iptables -t mangle -A PREROUTING -d $a -p udp -m ttl --ttl-lt 16 || DECOY_COUNT=0
done
# Decoys seen so far going to address $1, or "" when the router cannot count.
decoys_to() {
  [ "$DECOY_COUNT" = 1 ] || return 0
  ip netns exec shlab-r iptables-save -c -t mangle 2>/dev/null | grep -F -- "-d $1/32 " | grep -F -- "--ttl-lt" \
    | sed -n 's/^\[\([0-9][0-9]*\):.*/\1/p' | head -1
}

loads()  { node "$HERE/lab-client.js" "$AT" "$1" "${2:-tls}" "${3:-8000}"; }
expect_load() { local out; out=$(loads "$@"); if [ $? -eq 0 ]; then ok "$LABEL: $out"; else bad "$LABEL: $out"; fi; }
expect_fail() { local out; out=$(loads "$@"); if [ $? -ne 0 ]; then ok "$LABEL: $out"; else bad "$LABEL: $out"; fi; }

start_engine() {
  rm -f "$WORK/status.log" "$WORK/status.log.stop" "$WORK/status.log.standby"
  "$ENGINE" --advanced --fake-ttl 4 --status-file "$WORK/status.log" --parent-pid $$ \
    --drop-rst 1 --autottl 1 --seqovl 0 --split "$1" --desync-mode fake --queue 200 "${@:2}" &
  ENG_PID=$!
  for _ in $(seq 100); do grep -q '"raw_ready"' "$WORK/status.log" 2>/dev/null && break; sleep 0.1; done
  if grep -q '"raw_ready"' "$WORK/status.log" 2>/dev/null; then
    ok "engine up (split $1): $(grep -m1 '"raw_ready"' "$WORK/status.log")"
  else
    bad "engine did not come up (split $1): $(tail -5 "$WORK/status.log" 2>/dev/null)"
  fi
}
stop_engine() {
  touch "$WORK/status.log.stop"
  for _ in $(seq 50); do kill -0 "$ENG_PID" 2>/dev/null || break; sleep 0.1; done
  kill "$ENG_PID" 2>/dev/null; wait "$ENG_PID" 2>/dev/null; ENG_PID=""
}
# The counter $1 of the raw_stats line the engine wrote at stop, or "" when
# there is none.
stat_of() {
  grep '"type":"raw_stats"' "$WORK/status.log" 2>/dev/null | tail -1 | sed -n "s/.*\"$1\":\([0-9][0-9]*\).*/\1/p"
}

# ── 1. the filter, no engine ────────────────────────────────────────────────
LABEL="no engine, an unfiltered name loads";            expect_load www.allowed.lab tls
LABEL="no engine, the filtered name is stopped (TLS)";  expect_fail www.blocked.lab tls 5000
LABEL="no engine, the filtered name is stopped (HTTP)"; expect_fail www.blocked.lab http 5000
LABEL="no engine, the shortest request is stopped (HTTP)"; expect_fail blocked.lab http-short 5000
AT=$PRIV
LABEL="no engine, private address: an unfiltered name loads";   expect_load www.allowed.lab tls
LABEL="no engine, private address: the filtered name is stopped"; expect_fail www.blocked.lab tls 5000
AT=$PUB

# ── 2. the default: decoy, then the real first segment cut ─────────────────
start_engine on
LABEL="cut: the filtered name loads in full (TLS)";  expect_load www.blocked.lab tls
LABEL="cut: the filtered name loads in full (HTTP)"; expect_load www.blocked.lab http
LABEL="cut: a bare name loads (TLS)";                expect_load blocked.lab tls
LABEL="cut: the shortest request loads too (HTTP)";  expect_load blocked.lab http-short
LABEL="cut: an unfiltered name still loads";         expect_load www.allowed.lab tls
# The same filter in front of a machine on the local network: the engine
# leaves that traffic alone, so the filtered name stays stopped there.
AT=$PRIV
LABEL="cut, private address: the filtered name is left alone (TLS)";  expect_fail www.blocked.lab tls 5000
LABEL="cut, private address: the filtered name is left alone (HTTP)"; expect_fail www.blocked.lab http 5000
LABEL="cut, private address: an unfiltered name loads";              expect_load www.allowed.lab tls
AT=$PUB
# Standby (2.6.87): the rules removed, the engine kept running as root; the
# filtered name is stopped again, and back from standby it loads, with no
# new start (no password asked).
touch "$WORK/status.log.standby"
for _ in $(seq 50); do grep -q '"raw_paused"' "$WORK/status.log" 2>/dev/null && break; sleep 0.1; done
if grep -q '"raw_paused"' "$WORK/status.log" && kill -0 "$ENG_PID" 2>/dev/null; then ok "standby: the rules are gone, the engine still runs"; else bad "standby: no raw_paused ($(tail -2 "$WORK/status.log"))"; fi
LABEL="standby: the filtered name is stopped again"; expect_fail www.blocked.lab tls 5000
LABEL="standby: an unfiltered name loads";           expect_load www.allowed.lab tls
rm -f "$WORK/status.log.standby"
for _ in $(seq 50); do grep -q '"raw_resumed"' "$WORK/status.log" 2>/dev/null && break; sleep 0.1; done
if grep -q '"raw_resumed"' "$WORK/status.log" && kill -0 "$ENG_PID" 2>/dev/null; then ok "back from standby, the same process: $(grep -m1 '"raw_resumed"' "$WORK/status.log")"; else bad "not back from standby ($(tail -2 "$WORK/status.log"))"; fi
LABEL="back from standby: the filtered name loads in full (TLS)"; expect_load www.blocked.lab tls
stop_engine
skipped=$(stat_of skipped); desynced=$(stat_of desynced)
if [ -z "$skipped" ]; then
  bad "no raw_stats line at stop: $(tail -3 "$WORK/status.log" 2>/dev/null)"
else
  ok "at stop: $(grep '"type":"raw_stats"' "$WORK/status.log" | tail -1)"
  if [ "$skipped" -gt 0 ]; then ok "the private address was skipped ($skipped)"; else bad "skipped is $skipped after the private address"; fi
  if [ "${desynced:-0}" -gt 0 ]; then ok "the public address was desynced ($desynced)"; else bad "desynced is ${desynced:-none} after the public address"; fi
fi

# ── 3. the cut sent last part first ─────────────────────────────────────────
start_engine disorder
LABEL="disorder: the filtered name loads in full (TLS)";  expect_load www.blocked.lab tls
LABEL="disorder: the filtered name loads in full (HTTP)"; expect_load www.blocked.lab http
LABEL="disorder: an unfiltered name still loads";         expect_load www.allowed.lab tls
stop_engine

# ── 4. no cut: the decoy alone does not get past this filter ───────────────
start_engine off
LABEL="no cut: the filtered name is still stopped"; expect_fail www.blocked.lab tls 5000
LABEL="no cut: an unfiltered name loads";            expect_load www.allowed.lab tls
stop_engine

# ── 5. a server the decoy upsets gets no decoy next time ───────────────────
start_engine on
watch=$(grep -m1 '"raw_ready"' "$WORK/status.log" 2>/dev/null | sed -n 's/.*"alert_watch":\([01]\).*/\1/p')
if [ "$watch" != 1 ]; then
  ok "alert fallback: skipped, the inbound alert rule is not available here (alert_watch=${watch:-none})"
  stop_engine
elif [ -z "$(decoys_to $ALERT)" ]; then
  ok "alert fallback: skipped, the router cannot count decoys (no ttl match)"
  stop_engine
else
  AT=$ALERT
  a0=$(decoys_to $ALERT)
  LABEL="alert server: the first ClientHello is refused"; expect_fail www.allowed.lab tls 3000
  a1=$(decoys_to $ALERT)
  if [ "$a1" -gt "$a0" ]; then ok "the first ClientHello carried a decoy ($a0 -> $a1)"; else bad "no decoy on the first ClientHello ($a0 -> $a1)"; fi
  LABEL="alert server: the next ClientHello is refused too"; expect_fail www.allowed.lab tls 3000
  a2=$(decoys_to $ALERT)
  if [ "$a2" -eq "$a1" ]; then ok "the next ClientHello to that server carried no decoy ($a1 -> $a2)"; else bad "the next ClientHello still carried a decoy ($a1 -> $a2)"; fi
  AT=$PUB
  p0=$(decoys_to $PUB)
  LABEL="alert fallback: the filtered name still loads elsewhere"; expect_load www.blocked.lab tls
  p1=$(decoys_to $PUB)
  if [ "$p1" -gt "$p0" ]; then ok "another server still gets its decoy ($p0 -> $p1)"; else bad "another server got no decoy ($p0 -> $p1)"; fi
  stop_engine
  hurt=$(stat_of decoy_hurt); nodecoy=$(stat_of nodecoy)
  ok "at stop: $(grep '"type":"raw_stats"' "$WORK/status.log" | tail -1)"
  if [ "${hurt:-0}" -ge 1 ]; then ok "decoy_hurt is $hurt"; else bad "decoy_hurt is ${hurt:-none}"; fi
  if [ "${nodecoy:-0}" -ge 1 ]; then ok "nodecoy is $nodecoy"; else bad "nodecoy is ${nodecoy:-none}"; fi
fi

# ── 6. UDP: decoys ahead of a call's first datagrams, the call left alone ───
udp_send() { node "$HERE/lab-udp.js" send "$@" > /dev/null; sleep 0.5; }
# What the voice server saw on port $1, in order: R for the real request
# (its first four bytes are $2), d for anything else (a decoy).
order_on() { awk -v p="$1" -v r="$2" '$1 == p { printf "%s", ($3 == r ? "R" : "d") }' "$WORK/udp.log"; }
# Datagrams the voice server saw on port $1, $2 bytes long, whose first byte
# is $3 (the length keeps a decoy that happens to start the same apart).
count_on() { awk -v p="$1" -v l="$2" -v b="$3" '$1 == p && $2 == l && substr($3, 1, 2) == b { n++ } END { print n + 0 }' "$WORK/udp.log"; }
start_engine on
match=$(grep -m1 '"raw_ready"' "$WORK/status.log" 2>/dev/null | sed -n 's/.*"udp_match":\([01]\).*/\1/p')
ok "UDP payload tests in the kernel: udp_match=${match:-none}"

v0=$(decoys_to $VOICE)
udp_send $VOICE 50003 discovery
v1=$(decoys_to $VOICE)
o=$(order_on 50003 00010046)
if [[ "$o" =~ ^d+R$ ]]; then ok "IP discovery: $(( ${#o} - 1 )) decoys reached the server before the real request ($o)"; else bad "IP discovery: the server saw '$o' (d: decoy, R: the request)"; fi
if [ -z "$v0" ] || [ $((v1 - v0)) -ge 6 ]; then ok "IP discovery: the router counted ${v0:+$((v1 - v0)) }low-TTL datagrams"; else bad "IP discovery: the router counted $((v1 - v0)) low-TTL datagrams"; fi

udp_send $VOICE 3478 stun
o=$(order_on 3478 00010000)
if [[ "$o" =~ ^d+R$ ]]; then ok "STUN Binding request: $(( ${#o} - 1 )) decoys before the real request ($o)"; else bad "STUN Binding request: the server saw '$o'"; fi

v2=$(decoys_to $VOICE)
udp_send $VOICE 50003 rtp 40
v3=$(decoys_to $VOICE)
n=$(count_on 50003 172 80)
if [ "$n" -eq 40 ]; then ok "a call's own datagrams: all 40 arrived"; else bad "a call's own datagrams: $n of 40 arrived"; fi
if [ "$v3" = "$v2" ]; then ok "and none of them got a decoy"; else bad "they got decoys ($v2 -> $v3)"; fi

qa=$(node "$HERE/lab-udp.js" send $VOICE 443 quic-initial); sleep 0.5
if [[ "$qa" == *"answered vn"* ]]; then ok "the QUIC Initial is answered with a Version Negotiation: the program takes TCP at once"; else bad "the QUIC Initial got no Version Negotiation back ($qa)"; fi
udp_send $VOICE 443 quic-short 10
if [ "$(count_on 443 1200 c3)" -eq 0 ]; then ok "a QUIC Initial is dropped (the browser takes TCP)"; else bad "a QUIC Initial reached the server"; fi
n=$(count_on 443 60 41)
if [ "$n" -eq 10 ]; then ok "QUIC short headers all arrive"; else bad "QUIC short headers: $n of 10 arrived"; fi

p0=$(decoys_to $PRIV)
udp_send $PRIV 50003 discovery
p1=$(decoys_to $PRIV)
if grep -q '^50003 74 00010046' "$WORK/udp2.log" && [ "$p1" = "$p0" ]; then ok "private address: the request arrives, nothing sent ahead of it"; else bad "private address: decoys $p0 -> $p1, $(cat "$WORK/udp2.log" | tail -3)"; fi
stop_engine
ok "at stop: $(grep '"type":"raw_stats"' "$WORK/status.log" | tail -1)"
ud=$(stat_of udp_decoys); us=$(stat_of udp_seen); qd=$(stat_of quic_dropped)
if [ "${ud:-0}" -ge 12 ]; then ok "udp_decoys is $ud"; else bad "udp_decoys is ${ud:-none}"; fi
if [ "${qd:-0}" -ge 1 ]; then ok "quic_dropped is $qd"; else bad "quic_dropped is ${qd:-none}"; fi
if [ "$match" = 1 ]; then
  # Handed over: the discovery requests, the STUN request and the QUIC
  # Initial; not the 40 RTP datagrams nor the 10 short headers.
  if [ "${us:-99}" -lt 10 ]; then ok "the engine was handed only the requests ($us datagrams), never the call"; else bad "the engine was handed ${us:-none} datagrams: the call went through the queue"; fi
else
  ok "udp_seen is ${us:-none}: skipped, the kernel has no u32 match here, so the ports alone are queued"
fi

# ── 7. DNS: other programs' questions answered from encrypted DNS ───────────
ip netns exec shlab-s node "$HERE/lab-dns.js" serve $NETDNS $FORGED > "$WORK/dns.log" 2>&1 &
DNS_PID=$!
node "$HERE/lab-dns.js" forwarder $FWD_PORT gate.lab=93.184.216.34 > "$WORK/fwd.log" 2>&1 &
FWD_PID=$!
for _ in $(seq 50); do [ "$(cat "$WORK/dns.log" "$WORK/fwd.log" 2>/dev/null | grep -c ready)" -ge 2 ] && break; sleep 0.1; done
ask() { node "$HERE/lab-dns.js" ask "$@"; }
a=$(ask $NETDNS gate.lab)
if [ "$a" = "$FORGED" ]; then ok "no engine: the network's DNS forges the answer ($a)"; else bad "no engine: the network's DNS said '$a'"; fi
start_engine on --dns-gate $FWD_PORT
if grep -m1 '"raw_ready"' "$WORK/status.log" | grep -q '"dns_gate":1'; then ok "the DNS gate is on"; else bad "the DNS gate is not on: $(grep -m1 '"raw_ready"' "$WORK/status.log")"; fi
if ! command -v resolvectl >/dev/null 2>&1 && ! command -v nscd >/dev/null 2>&1; then ok "no DNS cache service here to empty"
elif grep -m1 '"raw_ready"' "$WORK/status.log" | grep -q '"dns_flushed":1'; then ok "the system's DNS cache was emptied as the gate came on"
else bad "the system's DNS cache was not emptied: $(grep -m1 '"raw_ready"' "$WORK/status.log")"; fi
a=$(ask $NETDNS gate.lab)
if [ "$a" = "93.184.216.34" ]; then ok "a program asking the network's DNS itself gets encrypted DNS's answer ($a)"; else bad "a program asking the network's DNS got '$a'"; fi
a=$(ask $NETDNS other.lab)
if [ "$a" = "$FORGED" ]; then ok "a name encrypted DNS does not know: the question goes on to the network's DNS ($a)"; else bad "a name encrypted DNS does not know: '$a'"; fi
stop_engine
da=$(stat_of dns_answered); dp=$(stat_of dns_passed)
if [ "${da:-0}" -ge 1 ] && [ "${dp:-0}" -ge 1 ]; then ok "dns_answered $da, dns_passed $dp"; else bad "dns_answered ${da:-none}, dns_passed ${dp:-none}"; fi
a=$(ask $NETDNS gate.lab)
if [ "$a" = "$FORGED" ]; then ok "after stop: the network's DNS answers again ($a)"; else bad "after stop: '$a'"; fi

# ── 9. a DPI that reassembles TCP, then reads each TLS record (issue #48) ─────
# The string filter above reads one packet at a time, so a TCP cut gets past it.
# Türkiye's Superonline (and others) put the stream back together first, then
# match the name inside a single TLS record: the cut does not fool them, but
# splitting the record itself (tlsrec) does. A small reassembling censor in the
# router proves it.
CORE="$(cd "$HERE/../../core" && pwd)"
if ! cc -O2 -o "$WORK/reasm_dpi" "$CORE/test/reasm_dpi.c" "$CORE/src/nfq.c" 2>"$WORK/dpi_build.log"; then
  bad "reassembling DPI: could not build ($(tail -1 "$WORK/dpi_build.log"))"
else
  # Only the reassembler filters now: drop the per-packet string rules.
  for port in 443 80; do ip netns exec shlab-r iptables -D FORWARD -p tcp --dport $port -m string --algo bm --string "blocked.lab" -j DROP 2>/dev/null; done
  ip netns exec shlab-r iptables -A FORWARD -p tcp --dport 443 -j NFQUEUE --queue-num 201 --queue-bypass
  ip netns exec shlab-r "$WORK/reasm_dpi" 201 blocked.lab > "$WORK/dpi.log" 2>&1 &
  DPI_PID=$!
  for _ in $(seq 50); do grep -q "reasm_dpi ready" "$WORK/dpi.log" 2>/dev/null && break; sleep 0.1; done
  if ! grep -q "reasm_dpi ready" "$WORK/dpi.log" 2>/dev/null; then
    bad "reassembling DPI: did not start ($(tail -2 "$WORK/dpi.log" 2>/dev/null))"
  else
    ok "reassembling DPI up: $(grep -m1 ready "$WORK/dpi.log")"
    AT=$PUB
    # No engine: it blocks the name (and lets another through).
    LABEL="reasm DPI, no engine: the name is stopped"; expect_fail www.blocked.lab tls 5000
    LABEL="reasm DPI, no engine: another name loads";   expect_load www.allowed.lab tls
    # The TCP cut does not fool a reassembler.
    start_engine on
    LABEL="reasm DPI, TCP cut: the name is still stopped (the reassembler wins)"; expect_fail www.blocked.lab tls 6000
    stop_engine
    # Splitting the TLS record does: the name is never whole inside one record.
    start_engine on --tlsrec 2
    if grep -m1 '"raw_ready"' "$WORK/status.log" | grep -q '"tlsrec":2'; then ok "tlsrec is on"; else bad "tlsrec did not turn on: $(grep -m1 '"raw_ready"' "$WORK/status.log")"; fi
    LABEL="reasm DPI, tlsrec: the name loads in full";  expect_load www.blocked.lab tls
    # allowed.lab should load (the reassembler never blocks it); if it does not,
    # the sequence translation is wrong, so capture the router's view of the wire.
    TCAP=""
    if command -v tcpdump >/dev/null 2>&1; then
      # Bounded by a timeout so it never waits for packets that a broken
      # connection will not send (an earlier -c count hung the whole job).
      ip netns exec shlab-r timeout 11 tcpdump -i shlab-r1 -n -S "tcp and host $PUB and port 443" > "$WORK/tcap.txt" 2>/dev/null &
      TCAP=$!; sleep 0.4
    fi
    out=$(loads www.allowed.lab tls); rc=$?
    if [ $rc -eq 0 ]; then ok "reasm DPI, tlsrec: another name still loads: $out"; else bad "reasm DPI, tlsrec: another name still loads: $out"; fi
    [ -n "$TCAP" ] && { kill "$TCAP" 2>/dev/null; wait "$TCAP" 2>/dev/null; if [ $rc -ne 0 ]; then echo "--- allowed.lab, router -> server view ---"; sed -n '1,40p' "$WORK/tcap.txt" | sed 's/^/    /'; fi; }
    stop_engine
    ok "at stop: $(grep '"type":"raw_stats"' "$WORK/status.log" | tail -1)"
    grown=$(stat_of grown)
    if [ "${grown:-0}" -ge 1 ]; then ok "tlsrec was applied (grown $grown)"; else bad "tlsrec was never applied (grown ${grown:-none})"; fi
    [ -s "$WORK/dpi.log" ] && echo "    (reasm_dpi said: $(grep -m1 'blocked, name' "$WORK/dpi.log" 2>/dev/null))"

    # Beside the app's own engine. With tlsrec on by default (2.6.29), the
    # engine's own connections, already shaped by its technique, broke: nearly
    # every site through Shroudly failed. The engine relaying as it is (none:
    # here the packet layer splits it) and each technique it has that touches
    # the record or the cut, through the engine while tlsrec is on: another
    # name always loads, and with a record split inside the filtered words the
    # name does too (one after the name's first letter leaves "blocked.lab"
    # whole in one record, which this censor stops, Advanced mode or not).
    start_engine on --tlsrec 2
    PX_PORT=11991
    rm -f "$WORK/px.in"; mkfifo "$WORK/px.in"
    for strat in 'none' 'split(sni)' 'tlsrec(sni_mid)' 'split(1),tlsrec(sni+1)' 'disorder(sni+1),tlsrec(sni+1)' 'tlsrec(sni_end-1)' 'oob(sni+1),tlsrec(sni+1)' 'split(1),split(sni_mid),tlsrec(sni+1)'; do
      "$ENGINE" --listen 127.0.0.1 --port $PX_PORT --strategy "$strat" < "$WORK/px.in" > "$WORK/px.log" 2>&1 &
      PX_PID=$!
      exec 8> "$WORK/px.in"
      for _ in $(seq 50); do grep -q '"ready"' "$WORK/px.log" 2>/dev/null && break; sleep 0.1; done
      out=$(node "$HERE/socks-client.js" $PX_PORT www.allowed.lab 10000 $PUB); rc=$?
      if [ $rc -eq 0 ]; then ok "tlsrec beside the engine ($strat): another name loads through it: $out"; else bad "tlsrec beside the engine ($strat): another name through it: $out"; fi
      case "$strat" in 'tlsrec(sni_mid)'|'tlsrec(sni_end-1)'|none)
        out=$(node "$HERE/socks-client.js" $PX_PORT www.blocked.lab 10000 $PUB); rc=$?
        if [ $rc -eq 0 ]; then ok "tlsrec beside the engine ($strat): the name loads through it: $out"; else bad "tlsrec beside the engine ($strat): the name through it: $out"; fi ;;
      esac
      exec 8>&-
      kill "$PX_PID" 2>/dev/null; wait "$PX_PID" 2>/dev/null; PX_PID=""
    done
    LABEL="tlsrec beside the engine: a direct program's name still loads"; expect_load www.blocked.lab tls
    stop_engine
    ok "beside the engine, at stop: $(grep '"type":"raw_stats"' "$WORK/status.log" | tail -1)"

    # Only where it is needed (--tlsrec 1, what the app uses; rawscope.h).
    # Many servers do not take two records (#183): a name nobody blocks keeps
    # its one record and opens at once. One this network stops goes in two
    # from its second connection on. One of the services networks block starts
    # in two, and goes back to one if its server will not have it.
    ip netns exec shlab-s node "$HERE/lab-records.js" $ONEREC > "$WORK/rec.log" 2>&1 &
    REC_PID=$!
    for _ in $(seq 50); do grep -q "lab records" "$WORK/rec.log" 2>/dev/null && break; sleep 0.1; done
    start_engine on --tlsrec 1
    AT=$ONEREC
    for how in stall alert close reset; do
      LABEL="only where needed: a server that would $how two records opens the first time"; expect_load $how.signin.lab tls 3000
    done
    AT=$PUB
    LABEL="only where needed: another name loads";                             expect_load www.allowed.lab tls
    LABEL="only where needed: a blocked name's first connection is stopped";   expect_fail www.blocked.lab tls 4000
    LABEL="only where needed: its next one opens";                             expect_load www.blocked.lab tls
    LABEL="only where needed: and the one after";                              expect_load www.blocked.lab tls
    AT=$ONEREC
    LABEL="only where needed: a service networks block, two records taken";    expect_load api.discord.com tls
    for how in stall close reset; do
      LABEL="only where needed: such a service, its server would $how: the first is lost"; expect_fail $how.discord.com tls 4000
      LABEL="only where needed: such a service, its server would $how: then it opens";      expect_load $how.discord.com tls 3000
    done
    AT=$PUB
    stop_engine
    ok "only where needed, at stop: $(grep '"type":"raw_stats"' "$WORK/status.log" | tail -1)"
    if grep -q 'hello [a-z]*.signin.lab records 2' "$WORK/rec.log"; then bad "a name nobody blocks went in two records: $(grep signin "$WORK/rec.log" | tr '\n' ',')"; else ok "no name that nobody blocks went in two records"; fi
    if grep -q 'hello api.discord.com records 2' "$WORK/rec.log"; then ok "a service networks block went in two from the first time"; else bad "api.discord.com went whole: $(grep discord "$WORK/rec.log" | tr '\n' ',')"; fi
    needed=$(stat_of rec_needed); refused=$(stat_of rec_refused)
    if [ "${needed:-0}" -ge 1 ] && [ "${refused:-0}" -ge 3 ]; then ok "rec_needed $needed, rec_refused $refused"; else bad "rec_needed ${needed:-none}, rec_refused ${refused:-none}"; fi
    kill "$REC_PID" 2>/dev/null; wait "$REC_PID" 2>/dev/null; REC_PID=""
  fi
  kill "$DPI_PID" 2>/dev/null; wait "$DPI_PID" 2>/dev/null; DPI_PID=""
  ip netns exec shlab-r iptables -D FORWARD -p tcp --dport 443 -j NFQUEUE --queue-num 201 --queue-bypass 2>/dev/null
fi

# ── 10. a network that lets only allowed names through (a whitelist) ───────
# During a shutdown that keeps a few allowed sites, the first request of each
# connection decides it: an allowed name lets the connection go, any other
# stops it. A scrambled decoy is stopped like the real name; a decoy carrying
# an allowed name (--decoy-name, which the app fills with the country's own
# sites) lets the real ClientHello behind it through. The censor sits in the
# router's PREROUTING, where the decoy (TTL running out at the router) is
# still seen, and parses with the engine's own proto.c.
CORE="$(cd "$HERE/../../core" && pwd)"
if ! cc -O2 -o "$WORK/allow_dpi" "$CORE/test/allow_dpi.c" "$CORE/src/nfq.c" "$CORE/src/proto.c" 2>"$WORK/allow_build.log"; then
  bad "whitelist DPI: could not build ($(tail -1 "$WORK/allow_build.log"))"
else
  for port in 443 80; do ip netns exec shlab-r iptables -D FORWARD -p tcp --dport $port -m string --algo bm --string "blocked.lab" -j DROP 2>/dev/null; done
  ip netns exec shlab-r iptables -t mangle -I PREROUTING 1 -d $PUB -p tcp --dport 443 -j NFQUEUE --queue-num 202 --queue-bypass
  ip netns exec shlab-r "$WORK/allow_dpi" 202 allowed.lab > "$WORK/allow.log" 2>&1 &
  DPI_PID=$!
  for _ in $(seq 50); do grep -q "allow_dpi ready" "$WORK/allow.log" 2>/dev/null && break; sleep 0.1; done
  if ! grep -q "allow_dpi ready" "$WORK/allow.log" 2>/dev/null; then
    bad "whitelist DPI: did not start ($(tail -2 "$WORK/allow.log" 2>/dev/null))"
  else
    ok "whitelist DPI up: $(grep -m1 ready "$WORK/allow.log")"
    AT=$PUB
    LABEL="whitelist, no engine: an allowed name loads";      expect_load www.allowed.lab tls
    LABEL="whitelist, no engine: any other name is stopped";  expect_fail www.blocked.lab tls 5000
    # The usual decoy carries a scrambled name: not on the list either.
    start_engine on
    LABEL="whitelist, scrambled decoy: still stopped";        expect_fail www.blocked.lab tls 6000
    stop_engine
    # A decoy that carries an allowed name.
    start_engine on --decoy-name www.allowed.lab
    if grep -m1 '"raw_ready"' "$WORK/status.log" | grep -q '"decoy_names":1'; then ok "one decoy name taken"; else bad "decoy name not taken: $(grep -m1 '"raw_ready"' "$WORK/status.log")"; fi
    LABEL="whitelist, decoy with an allowed name: the name loads in full"; expect_load www.blocked.lab tls
    LABEL="whitelist, decoy with an allowed name: an allowed name still loads"; expect_load www.allowed.lab tls
    stop_engine
    named=$(stat_of decoy_named)
    if [ "${named:-0}" -ge 1 ]; then ok "decoys carried the allowed name ($named)"; else bad "no decoy carried the name (decoy_named ${named:-none})"; fi
    echo "    (allow_dpi said: $(grep -c 'allowed (first' "$WORK/allow.log") allowed, $(grep -c 'stopped (first' "$WORK/allow.log") stopped; last: $(grep 'first request' "$WORK/allow.log" | tail -1))"
  fi
  kill "$DPI_PID" 2>/dev/null; wait "$DPI_PID" 2>/dev/null; DPI_PID=""
  ip netns exec shlab-r iptables -t mangle -D PREROUTING -d $PUB -p tcp --dport 443 -j NFQUEUE --queue-num 202 --queue-bypass 2>/dev/null
fi

# ── 11. the UDP gate: other programs' datagrams through the user's own server ─
ip netns exec shlab-s node "$HERE/lab-udp.js" echo $VOICE $ECHO_PORT > "$WORK/echo.log" 2>&1 &
ECHO_PID=$!
ip netns exec shlab-s node "$HERE/lab-socks-udp.js" $OWN 1080 > "$WORK/own.log" 2>&1 &
OWN_PID=$!
ip netns exec shlab-r iptables -A FORWARD -d $VOICE -p udp --dport $ECHO_PORT -j DROP
for _ in $(seq 50); do grep -q "lab udp echo" "$WORK/echo.log" 2>/dev/null && grep -q "lab socks" "$WORK/own.log" 2>/dev/null && break; sleep 0.1; done
ask_voice() { node "$HERE/lab-udp.js" ask $VOICE $ECHO_PORT stun; }
a=$(ask_voice)
if [ "$a" = "no answer" ]; then ok "UDP gate: without it, the network drops datagrams to the call service"; else bad "UDP gate: the filter let a datagram through ($a)"; fi
GATE_PW="lab$RANDOM$RANDOM"
printf 'socks5://%s:1080\n' $OWN > "$WORK/up.txt"
printf 'gate:%s\n' "$GATE_PW" > "$WORK/gate.txt"
mkfifo "$WORK/main.in"
"$ENGINE" --listen 127.0.0.1 --port $MAIN_PORT --upstream-file "$WORK/up.txt" --gate-auth-file "$WORK/gate.txt" < "$WORK/main.in" > "$WORK/main.log" 2>&1 &
MAIN_PID=$!
exec 7> "$WORK/main.in"
for _ in $(seq 50); do grep -q '"ready"' "$WORK/main.log" 2>/dev/null && break; sleep 0.1; done
if grep -q '"ready"' "$WORK/main.log"; then ok "UDP gate: the app's engine is up with the server and the gate's password"; else bad "UDP gate: the app's engine did not start ($(tail -3 "$WORK/main.log"))"; fi
gate_file() {
  printf 'port=%s\nuser=gate\npass=%s\nexclude=%s\n' $MAIN_PORT "$GATE_PW" "${1-$OWN}" > "$WORK/udpgate.tmp"
  mv "$WORK/udpgate.tmp" "$WORK/status.log.udpgate"
}
wait_line() { for _ in $(seq 50); do grep -q "$1" "$WORK/status.log" 2>/dev/null && return 0; sleep 0.1; done; return 1; }

start_engine on
gate_file
if wait_line '"type":"udpgate","on":1'; then ok "UDP gate: on ($(grep -m1 '"type":"udpgate"' "$WORK/status.log"))"; else bad "UDP gate: not on ($(grep '"type":"udpgate"' "$WORK/status.log" | tail -1))"; fi
a=$(ask_voice)
if [[ "$a" == "answered "*" from $VOICE:$ECHO_PORT echoed" ]]; then ok "UDP gate: the datagram went through the server, the answer came back as from the service ($a)"; else bad "UDP gate: '$a'"; fi
if grep -q "^out $VOICE:$ECHO_PORT " "$WORK/own.log"; then ok "UDP gate: the server relayed it ($(grep -c "^out $VOICE:$ECHO_PORT " "$WORK/own.log") datagram(s))"; else bad "UDP gate: the server saw nothing ($(tail -2 "$WORK/own.log"))"; fi
touch "$WORK/status.log.standby"
wait_line '"raw_paused"'
a=$(ask_voice)
if [ "$a" = "no answer" ]; then ok "UDP gate, standby: the datagrams go as without the engine (dropped)"; else bad "UDP gate, standby: '$a'"; fi
rm -f "$WORK/status.log.standby"
if wait_line '"raw_resumed".*"udpgate":1'; then ok "UDP gate: back from standby, on again"; else bad "UDP gate: not on after standby ($(grep '"raw_resumed"' "$WORK/status.log" | tail -1))"; fi
a=$(ask_voice)
if [[ "$a" == "answered "*" echoed" ]]; then ok "UDP gate, back from standby: answered again"; else bad "UDP gate, back from standby: '$a'"; fi
stop_engine
gs=$(grep '"type":"udpgate_stats"' "$WORK/status.log" | tail -1)
gc=$(echo "$gs" | sed -n 's/.*"carried":\([0-9]*\).*/\1/p'); gr=$(echo "$gs" | sed -n 's/.*"replies":\([0-9]*\).*/\1/p')
if [ "${gc:-0}" -ge 2 ] && [ "${gr:-0}" -ge 2 ]; then ok "UDP gate at stop: $gs"; else bad "UDP gate at stop: '${gs:-no udpgate_stats line}'"; fi
if [ ! -e "$WORK/status.log.udpgate" ]; then ok "UDP gate: its control file is removed at stop"; else bad "UDP gate: the control file is left"; fi

# The file there before the engine starts (the app's usual order), then gone.
gate_file
start_engine on
if wait_line '"type":"udpgate","on":1'; then ok "UDP gate: a file there at start turns it on"; else bad "UDP gate: a file there at start did not ($(grep '"type":"udpgate"' "$WORK/status.log" | tail -1))"; fi
a=$(ask_voice)
if [[ "$a" == "answered "*" echoed" ]]; then ok "UDP gate, on from the start: answered"; else bad "UDP gate, on from the start: '$a'"; fi
rm -f "$WORK/status.log.udpgate"
if wait_line '"type":"udpgate","on":0,"asked":0'; then ok "UDP gate: the file removed, off"; else bad "UDP gate: still on after the file went ($(grep '"type":"udpgate"' "$WORK/status.log" | tail -1))"; fi
a=$(ask_voice)
if [ "$a" = "no answer" ]; then ok "UDP gate off: the datagrams go as without it again"; else bad "UDP gate off: '$a'"; fi
printf 'port=%s\nuser=gate\nfile=/etc/shadow\n' $MAIN_PORT > "$WORK/status.log.udpgate"
if wait_line '"type":"udpgate","on":0,"asked":1,"bad":1'; then ok "UDP gate: a file that is not its four lines is refused"; else bad "UDP gate: a bad file was not refused"; fi
if grep -q "\"type\":\"upstream_relay\",\"addr\":\"$OWN\"" "$WORK/main.log"; then ok "UDP gate: the app's engine named the server's relay ($OWN)"; else bad "UDP gate: no upstream_relay line ($(grep upstream "$WORK/main.log" | tail -2))"; fi
# The server's address not left out: what the app's engine sends there is
# taken by the gate too; it must be dropped, never carried round again.
o0=$(grep -c '^out ' "$WORK/own.log")
n_on=$(grep -c '"type":"udpgate","on":1' "$WORK/status.log")
gate_file ""
for _ in $(seq 50); do [ "$(grep -c '"type":"udpgate","on":1' "$WORK/status.log")" -gt "$n_on" ] && break; sleep 0.1; done
node "$HERE/lab-udp.js" ask $VOICE $ECHO_PORT stun > /dev/null
sleep 2
o1=$(grep -c '^out ' "$WORK/own.log")
if [ $((o1 - o0)) -le 2 ]; then ok "UDP gate, server not left out: nothing goes round (the server saw $((o1 - o0)) more)"; else bad "UDP gate, server not left out: the server saw $((o1 - o0)) more datagrams (going round)"; fi
stop_engine
gs=$(grep '"type":"udpgate_stats"' "$WORK/status.log" | tail -1)
gc=$(echo "$gs" | sed -n 's/.*"carried":\([0-9]*\).*/\1/p')
if [ "${gc:-0}" -le 20 ]; then ok "UDP gate, server not left out: the gate carried ${gc:-0} (no storm)"; else bad "UDP gate, server not left out: the gate carried $gc (going round)"; fi
exec 7>&-
kill "$MAIN_PID" 2>/dev/null; wait "$MAIN_PID" 2>/dev/null; MAIN_PID=""
kill "$OWN_PID" "$ECHO_PID" 2>/dev/null; OWN_PID=""; ECHO_PID=""

# ── 12. plain web servers the usual way does not suit (issue #183) ──────────
# The whole Host line in one packet, or the packet goes nowhere: what a cache
# that cannot put parts together comes to.
WEB=(-p tcp -d $PUB --dport 80 -m length --length 61: -m string --algo bm ! --string "Host: www.cdn.lab" -j DROP)
if ip netns exec shlab-r iptables -A FORWARD "${WEB[@]}"; then
  AT=$PUB
  LABEL="whole requests only, no engine: the name loads"; expect_load www.cdn.lab http
  start_engine on
  LABEL="whole requests only: the name loads with the engine too"; expect_load www.cdn.lab http
  LABEL="whole requests only: and again";                          expect_load www.cdn.lab http
  stop_engine
  milder=$(stat_of http_milder)
  if [ "${milder:-0}" -ge 2 ]; then ok "the request went out milder each time (http_milder $milder)"; else bad "http_milder is ${milder:-none}"; fi
  ip netns exec shlab-r iptables -D FORWARD "${WEB[@]}"
else
  ok "whole requests only: skipped, the router has no such match here"
fi
# "400" to a request that carried a decoy.
if ip netns exec shlab-r iptables -t mangle -A PREROUTING -d $ALERT -p tcp --dport 80 -m ttl --ttl-lt 16; then
  web_decoys() { ip netns exec shlab-r iptables-save -c -t mangle | grep -F -- "-d $ALERT/32 " | grep -F -- "--dport 80 " | sed -n 's/^\[\([0-9][0-9]*\):.*/\1/p' | head -1; }
  start_engine on
  AT=$ALERT
  w0=$(web_decoys)
  LABEL="400 server: the first request is refused"; expect_fail www.allowed.lab http 3000
  w1=$(web_decoys)
  if [ "$w1" -gt "$w0" ]; then ok "the first request carried a decoy ($w0 -> $w1)"; else bad "no decoy on the first request ($w0 -> $w1)"; fi
  LABEL="400 server: the next one too"; expect_fail www.allowed.lab http 3000
  w2=$(web_decoys)
  if [ "$w2" -eq "$w1" ]; then ok "the next request to that server carried no decoy ($w1 -> $w2)"; else bad "the next request still carried a decoy ($w1 -> $w2)"; fi
  AT=$PUB
  LABEL="400 server: another one loads as before"; expect_load www.allowed.lab http
  stop_engine
  hurt=$(stat_of decoy_hurt)
  if [ "${hurt:-0}" -ge 1 ]; then ok "decoy_hurt is $hurt"; else bad "decoy_hurt is ${hurt:-none}"; fi
else
  ok "400 server: skipped, the router cannot count decoys (no ttl match)"
fi

# ── 13. a grown connection, packets lost, closed one side at a time (#183) ──
ip netns exec shlab-s node "$HERE/lab-half.js" serve $HALF > "$WORK/half.log" 2>&1 &
HALF_PID=$!
for _ in $(seq 50); do grep -q "lab half" "$WORK/half.log" 2>/dev/null && break; sleep 0.1; done
LOSSY=0
if ip netns exec shlab-r iptables -A FORWARD -p tcp -d $HALF -m length --length 200: -m statistic --mode random --probability 0.02 -j DROP \
  && ip netns exec shlab-r iptables -A FORWARD -p tcp -s $HALF -m length --length 200: -m statistic --mode random --probability 0.02 -j DROP; then LOSSY=1; fi
half() { node "$HERE/lab-half.js" ask $HALF www.allowed.lab 40000; }
if out=$(half); then ok "no engine, 2% lost: $out"; else bad "no engine, 2% lost: $out"; fi
start_engine on --tlsrec 2
for i in 1 2 3; do
  if out=$(half); then ok "tlsrec, packets lost (lossy $LOSSY), run $i: $out"; else bad "tlsrec, packets lost (lossy $LOSSY), run $i: $out"; fi
done
stop_engine
ok "at stop: $(grep '"type":"raw_stats"' "$WORK/status.log" | tail -1)"
two=$(grep -c 'right, records 2' "$WORK/half.log")
if [ "$two" -ge 3 ]; then ok "those connections had grown (the ClientHello came in two records, $two times)"; else bad "only $two of them had grown: $(tail -4 "$WORK/half.log")"; fi
kill "$HALF_PID" 2>/dev/null; HALF_PID=""

# ── 14. standby asked for before it began, and a stop while it begins (#183) ─
rules_left() { (iptables -t mangle -S 2>/dev/null; nft list ruleset 2>/dev/null) | grep -c -E 'NFQUEUE|queue num|shroudly'; }
AT=$PUB
# The plain filter again (parts 9 and 10 took it out for their own).
for port in 443 80; do ip netns exec shlab-r iptables -A FORWARD -p tcp --dport $port -m string --algo bm --string "blocked.lab" -j DROP; done
rm -f "$WORK/status.log" "$WORK/status.log.stop"; touch "$WORK/status.log.standby"
"$ENGINE" --advanced --fake-ttl 4 --status-file "$WORK/status.log" --parent-pid $$ --split on --desync-mode fake --queue 200 &
ENG_PID=$!
for _ in $(seq 50); do grep -q '"raw_paused"' "$WORK/status.log" 2>/dev/null && break; sleep 0.1; done
if grep -q '"raw_ready"' "$WORK/status.log" && grep -q '"raw_paused"' "$WORK/status.log" && [ "$(rules_left)" -eq 0 ]; then ok "begun on standby: no rule is in"; else bad "begun on standby: $(rules_left) rules, $(tail -2 "$WORK/status.log" 2>/dev/null)"; fi
LABEL="begun on standby: the filtered name is stopped"; expect_fail www.blocked.lab tls 5000
rm -f "$WORK/status.log.standby"
for _ in $(seq 50); do grep -q '"raw_resumed"' "$WORK/status.log" 2>/dev/null && break; sleep 0.1; done
LABEL="begun on standby, then let on: the filtered name loads"; expect_load www.blocked.lab tls
# On and off as fast as it is asked for: whatever comes last holds.
for d in 0.05 0.3 0.26 0.6 0.1 0.4; do touch "$WORK/status.log.standby"; sleep $d; rm -f "$WORK/status.log.standby"; sleep $d; done
sleep 2
LABEL="after quick standbys: the filtered name loads"; expect_load www.blocked.lab tls
stop_engine
# The watchdog looks four times a second from the first moment on, and the
# rules take about as long to go in: a stop at any point of that leaves none.
odd=0
for i in $(seq 0 24); do
  rm -f "$WORK/status.log" "$WORK/status.log.stop"
  "$ENGINE" --advanced --fake-ttl 4 --status-file "$WORK/status.log" --parent-pid $$ --drop-rst 1 --autottl 1 --split on --desync-mode fake --queue 200 &
  ENG_PID=$!
  sleep "$(awk -v i="$i" 'BEGIN { printf "%.2f", i * 0.02 }')"
  if [ $((i % 2)) -eq 0 ]; then touch "$WORK/status.log.stop"; else kill -TERM "$ENG_PID"; fi
  for _ in $(seq 100); do kill -0 "$ENG_PID" 2>/dev/null || break; sleep 0.1; done
  if kill -0 "$ENG_PID" 2>/dev/null; then odd=$((odd + 1)); echo "  ..  still there after a stop at $i"; kill -9 "$ENG_PID"; fi
  wait "$ENG_PID" 2>/dev/null; ENG_PID=""
  n=$(rules_left)
  if [ "$n" -ne 0 ]; then odd=$((odd + 1)); echo "  ..  $n rules left after a stop at $i"; iptables -t mangle -F; nft delete table ip shroudly 2>/dev/null; fi
done
if [ "$odd" -eq 0 ]; then ok "stopped at 25 moments of its start: gone each time, and no rule left"; else bad "$odd of 25 early stops went wrong"; fi

# ── 8. nothing left behind ──────────────────────────────────────────────────
left=$(rules_left)
if [ "$left" -eq 0 ]; then ok "after stopping, no firewall rule of the engine is left"; else bad "$left firewall rules left after stopping"; fi

if [ "$FAILS" -eq 0 ]; then echo "advanced-lab: all passed"; exit 0; fi
echo "advanced-lab: $FAILS failed"; exit 1
