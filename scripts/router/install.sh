#!/bin/sh
# Shroudly on a router: set up once, and every device on the network (phones,
# TVs, consoles, PCs, guests) gets past the network's blocks, with nothing
# installed on them. The same Advanced mode engine as the desktop app
# (core/src/raw_linux.c, "On a router"), built for the router's processor
# (scripts/build-router.js).
#
#   wget -O- https://github.com/umutxyp/Shroudly/releases/latest/download/shroudly-router-install.sh | sh
#   curl -fsSL https://github.com/umutxyp/Shroudly/releases/latest/download/shroudly-router-install.sh | sh
#
# Works on:
#   - OpenWrt 19.07 and later (GL.iNet, and TP-Link, Xiaomi, Netgear, Linksys,
#     ASUS… routers running OpenWrt), firewall4 (nft) or firewall3 (iptables);
#   - Keenetic with Entware (and the "Netfilter subsystem kernel modules"
#     component);
#   - ASUS with Asuswrt-Merlin and Entware;
#   - a Raspberry Pi or any Linux machine that is the network's gateway
#     (systemd, iptables or nft).
# A modem the internet provider locked (its own firmware, no way to run a
# program on it) cannot run it, nor anything else: put a small router or a
# Raspberry Pi behind it instead (README, "On a router").
#
# Options:  --remove     take everything out again
#           --status     what runs and what it has done
#           --tlsrec     also split the TLS record (networks that put the
#                        stream back together first; costs speed)
#           --no-tlsrec  never split it (the self-test will not turn it on)
#           --no-dns     leave the router's DNS as it is
set -u

REPO="umutxyp/Shroudly"
BASE="${SHROUDLY_BASE:-https://github.com/$REPO/releases/latest/download}"
# The same files from Shroudly's own host, where github.com is blocked.
MIRROR="https://shroudly.codeshare.me/dl"
WORKDIR=""
# Sites blocked somewhere (Türkiye, Russia, Iran, …): the self-test tries
# them before and after, and reports on those this network blocks.
TEST_SITES="discord.com www.roblox.com x.com www.instagram.com rutracker.org www.wattpad.com"

say()  { printf '%s\n' "$*"; }
step() { printf '\n== %s\n' "$*"; }
die()  { printf '\nShroudly: %s\n' "$*" >&2; rm -rf "$WORKDIR"; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

[ "$(id -u 2>/dev/null || echo 0)" = 0 ] || die "run this as root (on a router you usually are; elsewhere: sudo sh)."

# ── where we are ────────────────────────────────────────────────────────────
KIND=linux
if [ -f /etc/openwrt_release ]; then KIND=openwrt
elif have ndmc || [ -d /opt/etc/ndm ]; then KIND=keenetic
elif have nvram && nvram get buildinfo 2>/dev/null | grep -qi merlin; then KIND=merlin
elif have nvram && [ -d /jffs ]; then KIND=asus
fi
case "$KIND" in
  openwrt) BIN=/usr/sbin/shroudly-router; CONF=/etc/shroudly-router.conf ;;
  keenetic|merlin|asus) BIN=/opt/sbin/shroudly-router; CONF=/opt/etc/shroudly-router.conf ;;
  *) BIN=/usr/local/sbin/shroudly-router; CONF=/etc/shroudly-router.conf ;;
esac
STATE="$CONF.state"
RUN="$BIN-run"   # reads $CONF, then becomes the engine (every kind of service starts this)

# ── options ─────────────────────────────────────────────────────────────────
ACTION=install; TLSREC=auto; DNS=1
for a in "$@"; do
  case "$a" in
    --remove|remove) ACTION=remove ;;
    --status|status) ACTION=status ;;
    --tlsrec) TLSREC=1 ;;
    --no-tlsrec) TLSREC=0 ;;
    --no-dns) DNS=0 ;;
    -h|--help) sed -n '2,32p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown option: $a" ;;
  esac
done

# ── the service ─────────────────────────────────────────────────────────────
svc() {   # svc start|stop|restart
  case "$KIND" in
    openwrt) /etc/init.d/shroudly-router "$1" >/dev/null 2>&1 ;;
    keenetic|merlin|asus) [ -x /opt/etc/init.d/S99shroudly-router ] && /opt/etc/init.d/S99shroudly-router "$1" >/dev/null 2>&1 ;;
    *) if have systemctl; then systemctl "$1" shroudly-router >/dev/null 2>&1
       elif [ "$1" = stop ] || [ "$1" = restart ]; then stop_all; [ "$1" = restart ] && start_bg
       else start_bg; fi ;;
  esac
}
start_bg() { ( "$RUN" </dev/null >/dev/null 2>&1 & ) ; }
# The engine's process ids (BusyBox has no pgrep on some routers).
engine_pids() {
  if have pgrep; then pgrep -f "$BIN --advanced"; return; fi
  { ps w 2>/dev/null || ps -eo pid,args 2>/dev/null; } | grep "$BIN --advanced" | grep -v grep | awk '{print $1}'
}
running() { [ -n "$(engine_pids)" ]; }
stop_all() { for p in $(engine_pids); do kill "$p" 2>/dev/null; done; i=0; while [ $i -lt 10 ] && running; do sleep 1; i=$((i + 1)); done; }

# ── remove ──────────────────────────────────────────────────────────────────
if [ "$ACTION" = remove ]; then
  step "Taking Shroudly off this router"
  svc stop
  stop_all
  case "$KIND" in
    openwrt)
      /etc/init.d/shroudly-router disable 2>/dev/null
      rm -f /etc/init.d/shroudly-router /etc/shroudly-router.fw
      if uci -q get firewall.shroudly_router >/dev/null; then uci -q delete firewall.shroudly_router; uci commit firewall; fi
      if [ -f "$STATE" ] && grep -q '^offload=' "$STATE"; then
        o=$(sed -n 's/^offload=//p' "$STATE"); h=$(sed -n 's/^offload_hw=//p' "$STATE")
        uci set firewall.@defaults[0].flow_offloading="${o:-0}"; uci set firewall.@defaults[0].flow_offloading_hw="${h:-0}"
        uci commit firewall; /etc/init.d/firewall restart >/dev/null 2>&1
        say "flow offloading set back as it was"
      fi
      if [ -f "$STATE" ] && grep -q '^glhwnat=1' "$STATE"; then
        uci set glconfig.general.hwnat=1; uci commit glconfig; say "GL.iNet hardware NAT back on"
      fi
      if [ -f "$STATE" ] && grep -q '^dns=installed' "$STATE"; then
        /etc/init.d/https-dns-proxy stop >/dev/null 2>&1
        if have apk; then apk del https-dns-proxy luci-app-https-dns-proxy >/dev/null 2>&1; else opkg remove luci-app-https-dns-proxy https-dns-proxy >/dev/null 2>&1; fi
        /etc/init.d/dnsmasq restart >/dev/null 2>&1
        say "encrypted DNS (https-dns-proxy) removed, the router's DNS as before"
      fi ;;
    keenetic|merlin|asus)
      if [ -f "$STATE" ] && grep -q '^ppe=1' "$STATE"; then
        ndmc -c 'ppe software' >/dev/null 2>&1; ndmc -c 'ppe hardware' >/dev/null 2>&1
        ndmc -c 'system configuration save' >/dev/null 2>&1; say "NAT acceleration (PPE) back on"
      fi
      [ -f "$STATE" ] && grep -q '^fc=1' "$STATE" && have fc && fc enable >/dev/null 2>&1 && say "Broadcom flow cache back on"
      [ -f "$STATE" ] && grep -q '^runner=1' "$STATE" && have runner && runner enable >/dev/null 2>&1 && say "Broadcom runner back on"
      rm -f /opt/etc/init.d/S99shroudly-router /opt/etc/ndm/netfilter.d/90-shroudly-router.sh
      [ -f /jffs/scripts/firewall-start ] && sed -i '/shroudly-router/d' /jffs/scripts/firewall-start ;;
    *)
      if have systemctl; then systemctl disable --now shroudly-router >/dev/null 2>&1; rm -f /etc/systemd/system/shroudly-router.service; systemctl daemon-reload; fi ;;
  esac
  rm -f "$BIN" "$RUN" "$CONF" "$STATE"
  say "Done: Shroudly is off this router, and its rules are gone."
  exit 0
fi

# ── status ──────────────────────────────────────────────────────────────────
if [ "$ACTION" = status ]; then
  if running; then say "Shroudly is running on this router ($BIN)."; else say "Shroudly is not running on this router."; fi
  [ -f "$CONF" ] && say "settings: $(tr '\n' ' ' < "$CONF")"
  if have nft && nft list table ip shroudly >/dev/null 2>&1; then say "rules: nft table ip shroudly"
  elif have iptables && iptables -t mangle -S 2>/dev/null | grep -q NFQUEUE; then say "rules: iptables (mangle)"
  else say "rules: none in place"; fi
  exit 0
fi

# ── install ─────────────────────────────────────────────────────────────────
# A folder nobody else on the router made or can write to (mktemp, or a plain
# mkdir, which refuses one that is there): what is checked is what is run.
WORKDIR=$(umask 077; mktemp -d /tmp/shroudly-router.XXXXXX 2>/dev/null || { d="/tmp/shroudly-router.$$.$(date +%s)"; mkdir "$d" 2>/dev/null && echo "$d"; })
[ -n "$WORKDIR" ] && [ -d "$WORKDIR" ] || die "cannot write to /tmp"
trap 'rm -rf "$WORKDIR"' EXIT INT TERM

fetch() {   # fetch <url> <file>
  if have curl; then curl -fsSL --retry 2 --max-time 120 -o "$2" "$1" && return 0; fi
  if have wget; then wget -q -T 60 -O "$2" "$1" && return 0; fi
  if have uclient-fetch; then uclient-fetch -q -T 60 -O "$2" "$1" && return 0; fi
  return 1
}

step "Shroudly for routers ($KIND, $(uname -m))"

# Which build runs on this processor. Each candidate is tried for real
# (--help): a wrong one simply does not start, and the next is taken.
candidates() {
  case "$(uname -m)" in
    x86_64|amd64) echo x86_64 ;;
    i386|i486|i586|i686) echo i386 ;;
    aarch64|arm64) echo "aarch64 armv7" ;;
    armv8l|armv7*) echo "armv7 armv6" ;;
    armv6*) echo armv6 ;;
    mips64el|mipsel) echo mipsel ;;
    mips64|mips) echo "mips mipsel" ;;
    *) echo "" ;;
  esac
}
ARCHES=$(candidates)
[ -n "$ARCHES" ] || die "this processor ($(uname -m)) has no Shroudly build. Routers with MIPS, ARM (v6 and later) or x86 processors are supported; ARMv5 and older are not."

if ! fetch "$BASE/shroudly-router.sha256" "$WORKDIR/sums"; then
  if [ -n "${SHROUDLY_BASE:-}" ] || ! fetch "$MIRROR/shroudly-router.sha256" "$WORKDIR/sums"; then
    die "could not download from GitHub ($BASE) or from $MIRROR. Is the router online? (Its own clock must be right for HTTPS: check it.)"
  fi
  BASE=$MIRROR
  say "github.com did not answer: downloading from $MIRROR"
fi
ARCH=""
for a in $ARCHES; do
  fetch "$BASE/shroudly-router-$a.gz" "$WORKDIR/e.gz" || die "could not download shroudly-router-$a.gz"
  (gunzip -c "$WORKDIR/e.gz" 2>/dev/null || gzip -dc "$WORKDIR/e.gz") > "$WORKDIR/engine" || die "could not unpack the engine"
  if have sha256sum; then
    want=$(sed -n "s/^\([0-9a-f]\{64\}\)  shroudly-router-$a\$/\1/p" "$WORKDIR/sums")
    got=$(sha256sum "$WORKDIR/engine" | cut -d' ' -f1)
    [ -n "$want" ] && [ "$want" = "$got" ] || die "the download of shroudly-router-$a did not match its checksum: not installed. Try again."
  fi
  chmod 755 "$WORKDIR/engine"
  if "$WORKDIR/engine" --help >/dev/null 2>&1; then ARCH=$a; break; fi
done
[ -n "$ARCH" ] || die "none of the builds ($ARCHES) starts on this processor."
say "engine for $ARCH: runs here"

# ── what the kernel needs: the packet queue, conntrack's matches ────────────
FW=none
if have nft && { [ "$KIND" = openwrt ] && have fw4 || ! have iptables; }; then FW=nft
elif have iptables; then FW=iptables
elif have nft; then FW=nft
fi

pkg_install() {   # pkg_install <packages…>: OpenWrt and Entware
  if have apk; then apk update >/dev/null 2>&1; apk add "$@" >/dev/null 2>&1
  elif have opkg; then opkg update >/dev/null 2>&1; opkg install "$@" >/dev/null 2>&1
  else return 1; fi
}

step "Kernel support"
case "$KIND" in
  openwrt)
    if [ "$FW" = nft ]; then
      pkg_install kmod-nft-queue || say "could not install kmod-nft-queue (no package lists? the self-test below will tell)"
    else
      pkg_install iptables-mod-nfqueue kmod-ipt-nfqueue iptables-mod-conntrack-extra kmod-ipt-conntrack-extra iptables-mod-u32 \
        || say "could not install the iptables queue packages (the self-test below will tell)"
      FW=iptables
    fi ;;
  keenetic)
    have iptables || pkg_install iptables || die "Entware's iptables could not be installed (opkg install iptables)."
    FW=iptables
    if ! modprobe xt_NFQUEUE 2>/dev/null && ! lsmod 2>/dev/null | grep -q NFQUEUE && ! [ -e "/lib/modules/$(uname -r)/xt_NFQUEUE.ko" ]; then
      die "this Keenetic lacks the packet queue. In its web panel: General system settings → Component options → turn on \"Kernel modules for Netfilter subsystem\" (and \"IPv6\" if offered), update, then run this again."
    fi ;;
  merlin|asus)
    have iptables || die "iptables is missing on this firmware."
    FW=iptables ;;
  *)
    [ "$FW" != none ] || die "neither iptables nor nft is installed (apt install iptables, or nftables)." ;;
esac
for m in nfnetlink_queue xt_NFQUEUE nft_queue xt_connbytes xt_connmark nf_conntrack; do modprobe "$m" >/dev/null 2>&1; done
say "rules through $FW"

# ── the engine, tried by hand once before it is set up for good ─────────────
mkdir -p "$(dirname "$BIN")" "$(dirname "$CONF")"
svc stop 2>/dev/null; stop_all
if ! { cp "$WORKDIR/engine" "$BIN.new" && chmod 755 "$BIN.new" && mv "$BIN.new" "$BIN"; }; then
  die "could not write $BIN (is the storage full? $(df -h "$(dirname "$BIN")" 2>/dev/null | tail -1))"
fi
cat > "$RUN" <<EOF
#!/bin/sh
# Shroudly for routers: the engine with this router's settings ($CONF).
T=\$(sed -n 's/^TLSREC=//p' $CONF 2>/dev/null | head -1)
set -- --advanced --router --fake-ttl 4 --drop-rst 1 --autottl 1 --seqovl 0 --split on --desync-mode fake --queue 200 "\$@"
[ "\$T" = 1 ] && set -- "\$@" --tlsrec 1
exec $BIN "\$@"
EOF
chmod 755 "$RUN"
[ -f "$CONF" ] || printf 'TLSREC=0\n' > "$CONF"
[ "$TLSREC" = 1 ] && sed -i 's/^TLSREC=.*/TLSREC=1/' "$CONF"
[ "$TLSREC" = 0 ] && sed -i 's/^TLSREC=.*/TLSREC=0/' "$CONF"

try_engine() {   # 0 when the engine came up with its rules; its first line in $WORKDIR/ready
  rm -f "$WORKDIR/st" "$WORKDIR/st.stop"
  "$RUN" --status-file "$WORKDIR/st" </dev/null >/dev/null 2>&1 &
  pid=$!
  i=0; while [ $i -lt 50 ] && ! grep -q '"raw_ready"\|"error"' "$WORKDIR/st" 2>/dev/null && kill -0 $pid 2>/dev/null; do sleep 1; i=$((i + 1)); done
  grep '"raw_ready"\|"error"' "$WORKDIR/st" 2>/dev/null | head -1 > "$WORKDIR/ready"
  touch "$WORKDIR/st.stop"; i=0; while [ $i -lt 10 ] && kill -0 $pid 2>/dev/null; do sleep 1; i=$((i + 1)); done
  kill $pid 2>/dev/null
  grep -q '"raw_ready"' "$WORKDIR/ready"
}
step "Starting the engine once"
try_engine || die "the engine did not start on this router: $(cat "$WORKDIR/ready" 2>/dev/null; tail -3 "$WORKDIR/st" 2>/dev/null)
If it names NFQUEUE or the queue: the kernel lacks the packet queue (see the list of routers above)."
say "it starts: $(cat "$WORKDIR/ready")"
grep -q '"limited":1' "$WORKDIR/ready" || say "note: this kernel cannot count a connection's packets, so all web traffic passes through the engine (slower on a busy line)"

# ── hardware fast paths bypass the firewall: off ────────────────────────────
step "Fast paths"
case "$KIND" in
  openwrt)
    o=$(uci -q get firewall.@defaults[0].flow_offloading); h=$(uci -q get firewall.@defaults[0].flow_offloading_hw)
    if [ "${o:-0}" = 1 ] || [ "${h:-0}" = 1 ]; then
      grep -q '^offload=' "$STATE" 2>/dev/null || printf 'offload=%s\noffload_hw=%s\n' "${o:-0}" "${h:-0}" >> "$STATE"
      uci set firewall.@defaults[0].flow_offloading=0; uci set firewall.@defaults[0].flow_offloading_hw=0
      uci commit firewall; /etc/init.d/firewall restart >/dev/null 2>&1
      say "flow offloading turned off: with it, a connection's packets skip the firewall, and the engine never sees them"
    else say "no flow offloading: good"; fi
    # GL.iNet's own hardware NAT switch
    if uci -q get glconfig.general.hwnat >/dev/null 2>&1 && [ "$(uci -q get glconfig.general.hwnat)" = 1 ]; then
      grep -q '^glhwnat=' "$STATE" 2>/dev/null || printf 'glhwnat=1\n' >> "$STATE"
      uci set glconfig.general.hwnat=0; uci commit glconfig; say "GL.iNet hardware NAT turned off"
    fi ;;
  keenetic)
    grep -q '^ppe=' "$STATE" 2>/dev/null || printf 'ppe=1\n' >> "$STATE"
    ndmc -c 'no ppe software' >/dev/null 2>&1; ndmc -c 'no ppe hardware' >/dev/null 2>&1
    ndmc -c 'system configuration save' >/dev/null 2>&1
    say "hardware and software NAT acceleration (PPE) turned off: with them, packets skip the firewall" ;;
  merlin|asus)
    if have fc && fc disable >/dev/null 2>&1; then say "Broadcom flow cache off"; grep -q '^fc=' "$STATE" 2>/dev/null || printf 'fc=1\n' >> "$STATE"; fi
    if have runner && runner disable >/dev/null 2>&1; then say "Broadcom runner off"; grep -q '^runner=' "$STATE" 2>/dev/null || printf 'runner=1\n' >> "$STATE"; fi
    say "Also turn off \"NAT Acceleration\" in the web panel (LAN → Switch Control), or some connections will skip the engine." ;;
  *)
    if [ "$(cat /proc/sys/net/ipv4/ip_forward 2>/dev/null)" != 1 ]; then
      say "This machine does not forward traffic, so it is not your network's gateway yet: Shroudly protects this machine only."
      say "To protect every device, make it their gateway (README, \"On a router\": a Raspberry Pi behind a locked modem)."
    else say "forwarding on: devices using this machine as their gateway are protected"; fi ;;
esac

# ── DNS: a network that forges answers is answered over HTTPS instead ───────
step "DNS"
if [ "$DNS" = 0 ]; then say "left as it is (--no-dns)"
else
  case "$KIND" in
    openwrt)
      if [ -x /etc/init.d/https-dns-proxy ]; then say "https-dns-proxy is already set up: kept"
      elif pkg_install https-dns-proxy && { pkg_install luci-app-https-dns-proxy || true; } && [ -x /etc/init.d/https-dns-proxy ]; then
        /etc/init.d/https-dns-proxy enable >/dev/null 2>&1; /etc/init.d/https-dns-proxy start >/dev/null 2>&1
        grep -q '^dns=' "$STATE" 2>/dev/null || printf 'dns=installed\n' >> "$STATE"
        say "encrypted DNS on (https-dns-proxy: Cloudflare and Google over HTTPS); every device asks the router as before"
      else say "could not install https-dns-proxy: the network's DNS stays (sites it hides may not open)"; fi ;;
    keenetic) say "Turn on DNS over HTTPS in the web panel: Network rules → Internet safety → DNS configuration → add https://cloudflare-dns.com/dns-query" ;;
    merlin|asus) say "Turn on DNS over TLS in the web panel: WAN → Internet Connection → DNS Privacy Protocol: DNS-over-TLS (DoT), preset servers: Cloudflare" ;;
    *) say "If your network forges DNS answers, turn on encrypted DNS here (systemd-resolved: DNSOverTLS=yes; or point devices at the Shroudly app's encrypted DNS)." ;;
  esac
fi

# ── set up for good ─────────────────────────────────────────────────────────
step "Starting at every boot"
case "$KIND" in
  openwrt)
    cat > /etc/init.d/shroudly-router <<EOF
#!/bin/sh /etc/rc.common
# Shroudly for routers (shroudly-router-install.sh)
START=99
STOP=10
USE_PROCD=1
start_service() {
  procd_open_instance
  procd_set_param command $RUN
  procd_set_param respawn 3600 5 0
  procd_close_instance
}
EOF
    chmod 755 /etc/init.d/shroudly-router
    # firewall3 clears every rule when it restarts: the engine puts its own back.
    if [ "$FW" = iptables ]; then
      printf '#!/bin/sh\niptables -t mangle -S 2>/dev/null | grep -q NFQUEUE || /etc/init.d/shroudly-router restart\n' > /etc/shroudly-router.fw
      chmod 755 /etc/shroudly-router.fw
      uci -q get firewall.shroudly_router >/dev/null || {
        uci set firewall.shroudly_router=include; uci set firewall.shroudly_router.path=/etc/shroudly-router.fw
        uci set firewall.shroudly_router.reload=1; uci commit firewall; }
    fi
    /etc/init.d/shroudly-router enable; /etc/init.d/shroudly-router start ;;
  keenetic|merlin|asus)
    mkdir -p /opt/etc/init.d
    cat > /opt/etc/init.d/S99shroudly-router <<EOF
#!/bin/sh
# Shroudly for routers (shroudly-router-install.sh)
pids() { ps w 2>/dev/null | grep "$BIN --advanced" | grep -v grep | awk '{print \$1}'; }
case "\$1" in
  start) [ -n "\$(pids)" ] || ( $RUN </dev/null >/dev/null 2>&1 & ) ;;
  stop) for p in \$(pids); do kill "\$p"; done; sleep 2 ;;
  restart) "\$0" stop; "\$0" start ;;
  status) [ -n "\$(pids)" ] && echo running || echo stopped ;;
esac
EOF
    chmod 755 /opt/etc/init.d/S99shroudly-router
    if [ "$KIND" = keenetic ]; then
      # Keenetic rebuilds its firewall now and then: put the engine's rules back.
      mkdir -p /opt/etc/ndm/netfilter.d
      cat > /opt/etc/ndm/netfilter.d/90-shroudly-router.sh <<'EOF'
#!/bin/sh
# Shroudly for routers: Keenetic rebuilt its firewall; the engine's rules back.
[ "$type" = "iptables" ] && [ "$table" = "mangle" ] || exit 0
iptables -t mangle -S 2>/dev/null | grep -q NFQUEUE || /opt/etc/init.d/S99shroudly-router restart
EOF
      chmod 755 /opt/etc/ndm/netfilter.d/90-shroudly-router.sh
    else
      touch /jffs/scripts/firewall-start; chmod 755 /jffs/scripts/firewall-start
      # (sed puts no line before the first of an empty file.)
      if [ ! -s /jffs/scripts/firewall-start ]; then echo '#!/bin/sh' > /jffs/scripts/firewall-start
      elif ! head -1 /jffs/scripts/firewall-start | grep -q '^#!'; then sed -i '1i #!/bin/sh' /jffs/scripts/firewall-start; fi
      grep -q shroudly-router /jffs/scripts/firewall-start || \
        printf 'iptables -t mangle -S 2>/dev/null | grep -q NFQUEUE || /opt/etc/init.d/S99shroudly-router restart # shroudly-router\n' >> /jffs/scripts/firewall-start
      [ "$(nvram get jffs2_scripts 2>/dev/null)" = 1 ] || { nvram set jffs2_scripts=1; nvram commit; }
    fi
    /opt/etc/init.d/S99shroudly-router start ;;
  *)
    if have systemctl; then
      cat > /etc/systemd/system/shroudly-router.service <<EOF
[Unit]
Description=Shroudly for routers: every device on this network past the blocks
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=$RUN
Restart=on-failure
RestartSec=5
StandardOutput=null

[Install]
WantedBy=multi-user.target
EOF
      systemctl daemon-reload; systemctl enable --now shroudly-router >/dev/null 2>&1
    else
      start_bg
      say "No service manager found: started for now. To start it at every boot, add this line to /etc/rc.local:"
      say "  $RUN >/dev/null 2>&1 &"
    fi ;;
esac
sleep 3
running || die "the engine did not keep running as a service. Run it by hand to see why: $RUN"
say "running"

# ── self-test ───────────────────────────────────────────────────────────────
opens() {   # opens <name>: 0 when https://<name>/ answers within 10 s
  if have curl; then curl -s -o /dev/null --max-time 10 "https://$1/" && return 0; return 1; fi
  if have wget; then wget -q -T 10 -O /dev/null "https://$1/" >/dev/null 2>&1; return $?; fi
  if have uclient-fetch; then uclient-fetch -q -T 10 -O /dev/null "https://$1/" >/dev/null 2>&1; return $?; fi
  return 2
}
step "Self-test (from the router itself)"
if ! opens www.cloudflare.com && ! opens www.google.com; then
  say "the router cannot open even an ordinary site over HTTPS here (no curl/wget with HTTPS, or offline): self-test skipped."
  say "Check from a phone on this Wi-Fi instead: a site that did not open before should open now."
else
  svc stop; sleep 2
  BLOCKED=""
  for s in $TEST_SITES; do opens "$s" || BLOCKED="$BLOCKED $s"; done
  svc start; sleep 4
  if [ -z "$BLOCKED" ]; then
    say "This network blocks none of the test sites ($TEST_SITES). Shroudly is set up and acts on any it does block."
  else
    say "Blocked here without Shroudly:$BLOCKED"
    FAILED=""
    for s in $BLOCKED; do if opens "$s"; then say "  opens now: $s"; else FAILED="$FAILED $s"; fi; done
    if [ -n "$FAILED" ] && [ "$TLSREC" = auto ]; then
      # A network that puts the stream back together first: the TLS record split.
      sed -i 's/^TLSREC=.*/TLSREC=1/' "$CONF"; svc restart; sleep 4
      F2=""
      for s in $FAILED; do if opens "$s"; then say "  opens now (with the TLS record split): $s"; else F2="$F2 $s"; fi; done
      if [ "$F2" = "$FAILED" ]; then sed -i 's/^TLSREC=.*/TLSREC=0/' "$CONF"; svc restart; else say "  the TLS record split stays on: this network needs it"; fi
      FAILED=$F2
    fi
    if [ -n "$FAILED" ]; then
      say "Still not opening:$FAILED"
      say "  The network may block these by address, or forge their DNS (see DNS above). The Shroudly app on a device has more ways out (its own server, Tor)."
    fi
  fi
fi

step "Done"
say "Every device on this router's network is now helped by Shroudly, with nothing to install on it."
say "IPv6 web traffic of the devices is sent to IPv4 while it runs (the engine changes IPv4)."
say "Status:  sh shroudly-router-install.sh --status     Remove:  sh shroudly-router-install.sh --remove"
say "(or download the script again: $BASE/shroudly-router-install.sh)"
