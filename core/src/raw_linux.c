/*
 * raw_linux.c — ADVANCED (packet-layer) desync backend for Linux.
 *
 * This is the optional mode that can defeat *stateful* DPI (Iran/China) which
 * reassembles the TCP stream and so is immune to userspace split/disorder, plus
 * the inbound protections that Turkish networks need.
 *
 * Mechanism (same family as zapret's nfqws):
 *   - An iptables (or, failing that, nftables) rule queues outbound IPv4
 *     80/443 packets into NFQUEUE. Our own fakes carry SHROUDLY_FWMARK and are
 *     excluded, so an injected segment is never queued (and faked) again.
 *   - For each queued ClientHello we, by configuration:
 *       * send a FAKE decoy segment (scrambled SNI) with a LOW TTL and BAD
 *         checksum so it reaches the DPI but dies before the server;
 *       * optionally sequence-overlap the real first segment (split-seqovl);
 *       * optionally send it as fakedsplit / fakeddisorder;
 *     and then let the real packet through (default) or replace it.
 *   - Separate INPUT-side rules queue inbound 80/443 RSTs (to drop the forged
 *     ones that tear a blocked connection down) and SYN-ACKs (to measure the
 *     hop distance for the decoy's TTL). Everything not an exact match is
 *     re-injected / accepted unchanged.
 *   - Of outbound UDP only what the loop acts on is queued, tested in the
 *     kernel with the u32 match (nft: a raw payload expression; see udpdpi.h,
 *     "Kernel pre-filters"): a QUIC long header to port 443, and Discord's IP
 *     discovery request or a STUN Binding request on the voice ports. A
 *     call's own datagrams stay in the kernel, so the queue can add no delay
 *     or loss to them. Without u32, the ports alone are queued, as before.
 *   - Other programs' DNS questions (UDP port 53, not to loopback) go to the
 *     DNS gate when the app gives it its forwarder (--dns-gate, dnsgate.h):
 *     a program that ignores the proxy then gets encrypted DNS's answer, not
 *     the network's forged one. The gate's answer is sent to the program
 *     through the raw socket (marked, so never queued), and a question it
 *     does not answer is sent on the same way, unchanged. IPv4, as the rest
 *     of this backend.
 *   - Traffic to a local, private or special address is never changed, and a
 *     reset is only dropped from a server this engine recently desynced
 *     (rawscope.h).
 *   - A server the decoy itself reaches and upsets gets no more decoys for a
 *     while, only the cut (rawscope.h, "no decoy"). The signs: a TLS alert
 *     from the client right after a decoyed ClientHello (seen on the outbound
 *     rule), or a plaintext TLS alert from the server, queued by one more
 *     narrow INPUT rule (from port 443, payload starting 15 03). That rule is
 *     best effort: iptables needs the u32 match, nft a payload expression;
 *     without it only the client's side is watched.
 *   - A server the usual way does not open (its decoyed ClientHello is queued
 *     again, the kernel resending it unanswered) gets the stronger way for a
 *     while: more decoys, kept from the server by the TCP timestamp, and a
 *     ClientHello for an allowed name in front of the real one (rawscope.h,
 *     "escalate"; tcpdpi.h, tcpdpi_build_strong4). No new rule: the
 *     outbound one already queues every resent segment.
 *
 * Requires root / CAP_NET_ADMIN + CAP_NET_RAW, and is Linux-only. Compiled only
 * when SHROUDLY_RAW is defined; the queue is spoken over netlink (nfq.c), so
 * no library is linked or needed on the user's system.
 *
 * The backend installs the rules itself once the queue is bound, and removes
 * them in raw_linux_teardown(), which runs on every stop path (see
 * supervise.c). Every rule uses queue-bypass, so even a crashed backend never
 * blocks traffic.
 */
#ifdef SHROUDLY_RAW
#ifdef __linux__

#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include <stdio.h>
#include <stdlib.h>
#include <stdbool.h>
#include <string.h>
#include <errno.h>
#include <unistd.h>
#include <time.h>
#include <pthread.h>
#include <arpa/inet.h>
#include <netinet/in.h>
#include <netinet/ip.h>
#include <netinet/tcp.h>
#include <netinet/udp.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <fcntl.h>
#include <linux/netfilter.h>   /* NF_ACCEPT, NF_DROP */

#include "nfq.h"                /* the queue, over netlink: no library needed */

#include "proto.h"
#include "udpdpi.h"
#include "platform.h"
#include "raw_linux.h"
#include "raw_desync.h"
#include "tcpdpi.h"
#include "rawscope.h"
#include "dnsgate.h"
#include "udpgate.h"

static int g_raw_fd = -1;
static int g_raw_grow_fd = -1;    /* the same, its packets also marked SHROUDLY_GROWN */
static raw_config g_cfg;
static volatile int g_run = 0;
static int g_nfq = -1;            /* the queue's netlink socket (nfq.h) */
static int g_queue_num = 200;
static int g_quic_block = 1;      /* drop QUIC Initial -> browsers fall to TCP */
static int g_udp_fake = 1;        /* decoys ahead of Discord voice datagrams */
static int g_fake_repeats = 6;    /* decoy datagrams per voice flow */
static udp_flow_table g_flows;    /* first-N-per-flow bookkeeping */
static char g_udp_ports[128] = "";/* iptables multiport dports, "" if no UDP rule */
static char g_udp_nft[160] = "";  /* nft set contents for the same ports */
static int g_udp_match = 0;       /* 1: the UDP rules test payloads (udpdpi.h) */
static enum { RULE_NONE, RULE_IPTABLES, RULE_NFT } g_rule = RULE_NONE;
static uint16_t g_ipid = 0x1000; /* rolling IP id for our crafted segments */
static int g_alert_watch = 0;     /* 1: the inbound TLS alert rule is in place */
/* Written by the watchdog's thread, read for every packet. */
static _Atomic int g_gate = 0;    /* 1: DNS questions go to the gate (dnsgate.h) */
static _Atomic int g_ugate = 0;   /* 1: other datagrams go to the UDP gate (udpgate.h) */
static int g_ugate_rule = 0;      /* 1: its rule is in place */
static int g_ugate_want = 0;      /* 1: F.udpgate asks for it (kept over a standby) */
static udpgate_conf g_ugate_conf;

/* The rules put in, taken out for a standby and at the end, one at a time: the
 * watchdog runs before the rules are in, and a stop that came while they were
 * going in took out what was there and left the rest behind for good. */
static pthread_mutex_t g_life = PTHREAD_MUTEX_INITIALIZER;
static int g_over = 0;            /* a stop came: no rule goes in any more */
static int g_standby = 0, g_resumes = 0;
/* 1 when it is this thread's now; 0 when it did not come free in time (a
 * firewall tool that hangs must not hold up a stop). */
static int life_lock(void) {
  struct timespec t;
  clock_gettime(CLOCK_REALTIME, &t);
  t.tv_sec += 10;
  return pthread_mutex_timedlock(&g_life, &t) == 0;
}
static void life_unlock(int had) { if (had) pthread_mutex_unlock(&g_life); }

/* A signal for this process (Ctrl+C, a stop) must not leave a rule half made. */
static int wait_child(pid_t pid) {
  int st;
  while (waitpid(pid, &st, 0) < 0) if (errno != EINTR) return -1;
  return WIFEXITED(st) ? WEXITSTATUS(st) : -1;
}
static ssize_t read_on(int fd, void *b, size_t n) {
  ssize_t r;
  do r = read(fd, b, n); while (r < 0 && errno == EINTR);
  return r;
}


/* Run a firewall tool quietly. Returns its exit status, or -1. */
static int run_quiet(char *const argv[]) {
  pid_t pid = fork();
  if (pid < 0) return -1;
  if (pid == 0) {
    int dn = open("/dev/null", O_WRONLY);
    if (dn >= 0) { dup2(dn, 1); dup2(dn, 2); }
    execvp(argv[0], argv);
    _exit(127);
  }
  return wait_child(pid);
}

/* Build the UDP destination-port list for the enabled features (empty if none):
 * QUIC adds 443; Discord voice adds the STUN ports and the media range. */
static void build_udp_ports(void) {
  char ipt[128] = "", nftp[160] = "";
  if (g_quic_block) { snprintf(ipt, sizeof(ipt), "443"); snprintf(nftp, sizeof(nftp), "443"); }
  if (g_udp_fake) {
    const char *i2 = UDP_PORTS_IPT;
    const char *n2 = UDP_PORTS_NFT;
    if (ipt[0]) { char t[128]; snprintf(t, sizeof(t), "%s,%s", ipt, i2); snprintf(ipt, sizeof(ipt), "%s", t); }
    else snprintf(ipt, sizeof(ipt), "%s", i2);
    if (nftp[0]) { char t[160]; snprintf(t, sizeof(t), "%s, %s", nftp, n2); snprintf(nftp, sizeof(nftp), "%s", t); }
    else snprintf(nftp, sizeof(nftp), "%s", n2);
  }
  snprintf(g_udp_ports, sizeof(g_udp_ports), "%s", ipt);
  snprintf(g_udp_nft, sizeof(g_udp_nft), "%s", nftp);
}

/* ── What is queued ──────────────────────────────────────────────────────
 * Up to 2.7.2 every outbound segment to 80 and 443 was queued (a download's
 * acknowledgements included) and, with tlsrec, every inbound segment from
 * 443 too: each went through this process and back, which on a router's
 * small processor is the whole line's speed. Only the start of a connection
 * is changed, so only that is queued now:
 *   - to 443, the first SHROUDLY_FIRST_PACKETS packets of each connection
 *     (conntrack's count: the handshake, the ClientHello and its resends,
 *     which the escalation watches for);
 *   - to 80, segments longer than a bare acknowledgement: every request
 *     names its site;
 *   - with tlsrec, every packet, both ways, of a connection whose ClientHello
 *     record grew: its sequence numbers are shifted for as long as it lasts.
 *     The two records sent in place of the ClientHello carry SHROUDLY_GROWN,
 *     a rule copies that to the connection's conntrack mark, and the
 *     connection's later packets are queued by that mark; every other
 *     connection's stay in the kernel.
 * Where the kernel lacks a match (connbytes / ct packets, connmark / ct
 * mark, length), that part is queued as before.
 *
 * ── On a router (--router) ─────────────────────────────────────────────
 * The same rules are put on the FORWARD hook too, so every device on the
 * router's network is helped without running anything. Their packets are
 * seen there with the device's own address both ways (before the router's
 * NAT going out, after it coming back), so the tables keyed by address
 * agree. The decoys and cut segments are sent with the device's address and
 * leave through the router's NAT as the device's own do: they belong to the
 * same conntrack entry. While tlsrec runs, conntrack's TCP window check is
 * made liberal (nf_conntrack_tcp_be_liberal), as a grown connection's
 * acknowledgements are five bytes ahead of what conntrack saw, and a router
 * drops "invalid" packets on its forward path. The devices' IPv6 web
 * traffic, which this IPv4 engine cannot change, is refused at once (a TCP
 * reset, an ICMP error for QUIC), so they open the same sites over IPv4
 * straight away. */
#define SYS_ACCT    "/proc/sys/net/netfilter/nf_conntrack_acct"
#define SYS_LIBERAL "/proc/sys/net/netfilter/nf_conntrack_tcp_be_liberal"
static int g_acct_was = -1, g_liberal_was = -1;
static int g_limited = 0;      /* 1: only the start of a 443 connection is queued */
static int g_grow_mark = 0;    /* 1: grown connections are queued by their conntrack mark */
static int g_v6_refused = 0;   /* 1: --router refuses the devices' IPv6 web traffic */
static int g_grow_mark_off = 0;  /* 1: the grown records' socket could not be made */
static char g_fwm[32], g_grm[32];

static int sysctl_read(const char *path) {
  FILE *f = fopen(path, "r");
  if (!f) return -1;
  int v = -1;
  if (fscanf(f, "%d", &v) != 1) v = -1;
  fclose(f);
  return v;
}

static int sysctl_write(const char *path, int v) {
  FILE *f = fopen(path, "w");
  if (!f) return -1;
  int ok = fprintf(f, "%d\n", v) > 0;
  if (fclose(f) != 0) ok = 0;
  return ok ? 0 : -1;
}

/* path set to v, its old value kept in *was for restore_sysctls. 0 when it
 * is v now. conntrack's settings exist only once conntrack is loaded. */
static int sysctl_set(const char *path, int v, int *was) {
  int cur = sysctl_read(path);
  if (cur < 0) {
    char *mp[] = { "modprobe", "nf_conntrack", NULL };
    run_quiet(mp);
    cur = sysctl_read(path);
  }
  if (cur < 0) return -1;
  if (cur == v) return 0;
  if (sysctl_write(path, v) != 0 || sysctl_read(path) != v) return -1;
  if (*was < 0) *was = cur;
  return 0;
}

static void restore_sysctls(void) {
  if (g_acct_was >= 0) { sysctl_write(SYS_ACCT, g_acct_was); g_acct_was = -1; }
  if (g_liberal_was >= 0) { sysctl_write(SYS_LIBERAL, g_liberal_was); g_liberal_was = -1; }
}

/* iptables -w -t mangle <op> <chain> <mid...> [-j NFQUEUE ...]. */
static int ipt(const char *op, const char *chain, const char *const *mid, int queue) {
  char q[16];
  snprintf(q, sizeof(q), "%d", g_queue_num);
  char *argv[64];
  int n = 0;
  argv[n++] = "iptables"; argv[n++] = "-w"; argv[n++] = "-t"; argv[n++] = "mangle";
  argv[n++] = (char *)op; argv[n++] = (char *)chain;
  for (int i = 0; mid[i] && n < 56; i++) argv[n++] = (char *)mid[i];
  if (queue) { argv[n++] = "-j"; argv[n++] = "NFQUEUE"; argv[n++] = "--queue-num"; argv[n++] = q; argv[n++] = "--queue-bypass"; }
  argv[n] = NULL;
  return run_quiet(argv);
}

/* The TCP rules, by kind. The outbound ones and the inbound ones are put on
 * OUTPUT and INPUT, and with --router on FORWARD too (which sees both
 * directions: a device's packets go to port 80/443, the answers come from
 * it). IR_OALL and IR_I443_ALL are the rules of 2.7.2 and before, used
 * where the kernel lacks a match (and removed if an earlier run left them).
 * IR_O80_OLD, of 2.7.3 to 2.7.20, is only ever removed: a request shorter than
 * a hundred bytes ("GET / HTTP/1.1" and a short name) went by it unseen. */
enum { IR_O443_FIRST = 0, IR_O80_REQ, IR_O443_GROWN, IR_O80_OLD, IR_OALL,
       IR_I_RST, IR_I_SYNACK, IR_I_ALERT, IR_I_400, IR_I443_GROWN, IR_I443_ALL, IR_GROW_MARK, IR_N };
#define IR_OUT_FIRST IR_O443_FIRST
#define IR_OUT_LAST  IR_OALL
#define IR_IN_FIRST  IR_I_RST
#define IR_IN_LAST   IR_I443_ALL

static int ipt_rule(const char *op, int id, const char *chain) {
  char cb[16];
  snprintf(cb, sizeof(cb), "1:%d", SHROUDLY_FIRST_PACKETS);
  switch (id) {
    case IR_O443_FIRST: {
      const char *m[] = { "-p", "tcp", "--dport", "443", "-m", "connbytes", "--connbytes", cb,
        "--connbytes-dir", "original", "--connbytes-mode", "packets", "-m", "mark", "!", "--mark", g_fwm, NULL };
      return ipt(op, chain, m, 1); }
    case IR_O80_REQ:
    case IR_O80_OLD: {
      const char *m[] = { "-p", "tcp", "--dport", "80", "-m", "length", "--length", id == IR_O80_REQ ? "61:65535" : "101:65535",
        "-m", "mark", "!", "--mark", g_fwm, NULL };
      return ipt(op, chain, m, 1); }
    case IR_O443_GROWN: {
      const char *m[] = { "-p", "tcp", "--dport", "443", "-m", "connmark", "--mark", g_grm,
        "-m", "mark", "!", "--mark", g_fwm, NULL };
      return ipt(op, chain, m, 1); }
    case IR_OALL: {
      const char *m[] = { "-p", "tcp", "-m", "multiport", "--dports", "80,443", "-m", "mark", "!", "--mark", g_fwm, NULL };
      return ipt(op, chain, m, 1); }
    case IR_I_RST: {
      const char *m[] = { "-p", "tcp", "-m", "multiport", "--sports", "80,443", "--tcp-flags", "RST", "RST", NULL };
      return ipt(op, chain, m, 1); }
    case IR_I_SYNACK: {
      const char *m[] = { "-p", "tcp", "-m", "multiport", "--sports", "80,443", "--tcp-flags", "SYN,ACK", "SYN,ACK", NULL };
      return ipt(op, chain, m, 1); }
    case IR_I_ALERT: {
      /* A plaintext TLS alert: u32 walks the IP and TCP header lengths to
       * the first payload bytes; a packet without payload never matches. */
      const char *m[] = { "-p", "tcp", "--sport", "443", "-m", "u32", "--u32", "0>>22&0x3C@12>>26&0x3C@0>>16=0x1503", NULL };
      return ipt(op, chain, m, 1); }
    case IR_I_400: {
      /* "HTTP/1.x 400" from a plain web server, the same way: " 400" is the
       * payload's bytes 8 to 11. */
      const char *m[] = { "-p", "tcp", "--sport", "80", "-m", "u32", "--u32", "0>>22&0x3C@12>>26&0x3C@0=0x48545450&&0>>22&0x3C@12>>26&0x3C@8=0x20343030", NULL };
      return ipt(op, chain, m, 1); }
    case IR_I443_GROWN: {
      const char *m[] = { "-p", "tcp", "--sport", "443", "-m", "connmark", "--mark", g_grm, NULL };
      return ipt(op, chain, m, 1); }
    case IR_I443_ALL: {
      const char *m[] = { "-p", "tcp", "--sport", "443", NULL };
      return ipt(op, chain, m, 1); }
    case IR_GROW_MARK: {
      /* OUTPUT only: the grown records this engine sends, their mark copied
       * to their connection's. */
      const char *m[] = { "-m", "mark", "--mark", g_grm, "-j", "CONNMARK", "--set-xmark", g_grm, NULL };
      return ipt(op, chain, m, 0); }
  }
  return -1;
}

static void ipt_rule_drain(int id, const char *chain) {
  for (int i = 0; i < 8 && ipt_rule("-D", id, chain) == 0; i++) {}
}

/* The UDP counterparts of the TCP rule, over the same NFQUEUE, our own marked
 * fakes excluded. UDPR_QUIC, UDPR_DISCOVERY and UDPR_STUN each queue one kind
 * of datagram, tested by the u32 match; UDPR_PORTS is the fallback without
 * u32: every datagram to the enabled features' ports. The tested ones are the
 * same whatever is on, so leftovers of any earlier run can be removed; the
 * fallback returns 127 (never 0) when no UDP feature is on, so a "-D" drain
 * loop stops at once. */
enum { UDPR_QUIC = 0, UDPR_DISCOVERY, UDPR_STUN, UDPR_PORTS };
static int iptables_udp_rule(const char *op, int which, const char *chain) {
  const char *ports, *u32 = NULL;
  switch (which) {
    case UDPR_QUIC:      ports = "443";         u32 = UDP_U32_QUIC_LONG; break;
    case UDPR_DISCOVERY: ports = UDP_PORTS_IPT; u32 = UDP_U32_DISCOVERY; break;
    case UDPR_STUN:      ports = UDP_PORTS_IPT; u32 = UDP_U32_STUN;      break;
    default:
      if (!g_udp_ports[0]) return 127;
      ports = g_udp_ports;
  }
  const char *m[24];
  int n = 0;
  m[n++] = "-p"; m[n++] = "udp"; m[n++] = "-m"; m[n++] = "multiport"; m[n++] = "--dports"; m[n++] = ports;
  if (u32) { m[n++] = "-m"; m[n++] = "u32"; m[n++] = "--u32"; m[n++] = u32; }
  m[n++] = "-m"; m[n++] = "mark"; m[n++] = "!"; m[n++] = "--mark"; m[n++] = g_fwm;
  m[n] = NULL;
  return ipt(op, chain, m, 1);
}

/* Remove every rule of one UDP kind (at most a few left by crashed runs). */
static void iptables_udp_drain(int which, const char *chain) {
  for (int i = 0; i < 8 && iptables_udp_rule("-D", which, chain) == 0; i++) {}
}

/* The UDP rules for the features that are on: the tested ones when the
 * kernel has u32, else the ports alone. Best effort: TCP works without any. */
static void iptables_udp_install(const char *chain) {
  g_udp_match = 0;
  if (!g_udp_ports[0]) return;
  int ok = 1;
  if (g_quic_block) ok = iptables_udp_rule("-I", UDPR_QUIC, chain) == 0;
  if (ok && g_udp_fake) ok = iptables_udp_rule("-I", UDPR_DISCOVERY, chain) == 0 && iptables_udp_rule("-I", UDPR_STUN, chain) == 0;
  if (ok) { g_udp_match = 1; return; }
  for (int k = UDPR_QUIC; k <= UDPR_STUN; k++) iptables_udp_drain(k, chain);
  iptables_udp_rule("-I", UDPR_PORTS, chain);
}

/* OUTBOUND rule: queue other programs' DNS questions for the gate: UDP to
 * port 53, not to loopback (a local resolver's own upstream question is
 * queued instead), our own marked packets excluded. */
static int ipt_dns(const char *op) {
  char q[16], mark[32];
  snprintf(q, sizeof(q), "%d", g_queue_num);
  snprintf(mark, sizeof(mark), "0x%x/0x%x", SHROUDLY_FWMARK, SHROUDLY_FWMARK);
  char *argv[] = { "iptables", "-w", "-t", "mangle", (char *)op, "OUTPUT", "-p", "udp", "--dport", "53",
    "!", "-d", "127.0.0.0/8", "-m", "mark", "!", "--mark", mark,
    "-j", "NFQUEUE", "--queue-num", q, "--queue-bypass", NULL };
  return run_quiet(argv);
}

/* OUTBOUND rule for the UDP gate: every other datagram to a unicast address
 * elsewhere, but for the ones the system needs here (DNS has its own gate;
 * DHCP and the local network's names), our own marked packets excluded. The
 * gate leaves the rest it does not want (the user's server, the local
 * network) unchanged. Without the addrtype match, every address. */
#define UGATE_SKIP_PORTS "53,67,68,137,138,1900,5353,5355"
static int ipt_ugate_as(const char *op, int addrtype, char *mark) {
  char q[16];
  snprintf(q, sizeof(q), "%d", g_queue_num);
  char *with[] = { "iptables", "-w", "-t", "mangle", (char *)op, "OUTPUT", "-p", "udp",
    "-m", "multiport", "!", "--dports", UGATE_SKIP_PORTS, "-m", "addrtype", "--dst-type", "UNICAST",
    "-m", "mark", "!", "--mark", mark, "-j", "NFQUEUE", "--queue-num", q, "--queue-bypass", NULL };
  char *without[] = { "iptables", "-w", "-t", "mangle", (char *)op, "OUTPUT", "-p", "udp",
    "-m", "multiport", "!", "--dports", UGATE_SKIP_PORTS,
    "-m", "mark", "!", "--mark", mark, "-j", "NFQUEUE", "--queue-num", q, "--queue-bypass", NULL };
  return run_quiet(addrtype ? with : without);
}

static int ipt_ugate(const char *op, int addrtype) {
  char mark[32];
  snprintf(mark, sizeof(mark), "0x%x/0x%x", SHROUDLY_FWMARK, SHROUDLY_FWMARK);
  return ipt_ugate_as(op, addrtype, mark);
}

static void ipt_ugate_drain(void) {
  /* 2.7.17 and before wrote the mask short; one left by a crash goes too. */
  char cut[] = "0x10000000/0x10";
  for (int t = 1; t >= 0; t--) {
    for (int i = 0; i < 8 && ipt_ugate("-D", t) == 0; i++) {}
    for (int i = 0; i < 8 && ipt_ugate_as("-D", t, cut) == 0; i++) {}
  }
}

/* The last nft command refused and what nft said, for the error line when
 * no rule could be made (a router's nft or kernel may lack a part). */
static char g_nft_fail[512];

static int nft(const char *cmd) {
  char *argv[] = { "nft", (char *)cmd, NULL };
  int fds[2];
  if (pipe2(fds, O_CLOEXEC) != 0) return run_quiet(argv);
  pid_t pid = fork();
  if (pid < 0) { close(fds[0]); close(fds[1]); return -1; }
  if (pid == 0) {
    int dn = open("/dev/null", O_WRONLY);
    if (dn >= 0) dup2(dn, 1);
    dup2(fds[1], 2);
    close(fds[0]);
    execvp(argv[0], argv);
    _exit(127);
  }
  close(fds[1]);
  char said[256];
  size_t n = 0;
  ssize_t r;
  while ((r = read_on(fds[0], said + n, sizeof(said) - 1 - n)) > 0 && n < sizeof(said) - 1) n += (size_t)r;
  while (r > 0) { char sink[256]; r = read_on(fds[0], sink, sizeof sink); }
  close(fds[0]);
  said[n] = 0;
  int rc = wait_child(pid);
  if (rc != 0) {
    /* one line: nft's first line, quotes and controls left out */
    char *nl = strchr(said, '\n'); if (nl) *nl = 0;
    snprintf(g_nft_fail, sizeof g_nft_fail, "%s -> %s", cmd, rc == 127 ? "nft not found" : said);
    for (char *p = g_nft_fail; *p; p++) if (*p == '"' || *p == '\\' || (unsigned char)*p < 0x20) *p = '\'';
  }
  return rc;
}

/* The UDP gate's rule in a chain of its own (removed whole), after the
 * others: a datagram they queued and accepted comes here next. */
static int nft_ugate_add(void) {
  char rule[512];
  if (nft("add chain ip shroudly ugate { type filter hook output priority -149 ; }") != 0) return -1;
  snprintf(rule, sizeof(rule),
    "add rule ip shroudly ugate udp dport != { " UGATE_SKIP_PORTS " } "
    "ip daddr != { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/3 } "
    "meta mark and 0x%x == 0 queue num %d bypass", SHROUDLY_FWMARK, g_queue_num);
  if (nft(rule) != 0) { nft("delete chain ip shroudly ugate"); return -1; }
  return 0;
}

static void nft_ugate_del(void) {
  nft("flush chain ip shroudly ugate");
  nft("delete chain ip shroudly ugate");
}

/* The devices' IPv6 web traffic refused on a router (see "On a router"):
 * a TCP reset for a connection to 80/443, an ICMP error for QUIC, so a
 * browser takes IPv4 at once. Best effort, ip6tables or nft. */
static int ip6_rule(const char *op, int quic) {
  char *tcp[] = { "ip6tables", "-w", (char *)op, "FORWARD", "-p", "tcp", "-m", "multiport", "--dports", "80,443",
                  "-j", "REJECT", "--reject-with", "tcp-reset", NULL };
  char *udp[] = { "ip6tables", "-w", (char *)op, "FORWARD", "-p", "udp", "--dport", "443",
                  "-j", "REJECT", NULL };
  return run_quiet(quic ? udp : tcp);
}

static void ip6_refuse_off(void) {
  for (int i = 0; i < 8 && ip6_rule("-D", 0) == 0; i++) {}
  for (int i = 0; i < 8 && ip6_rule("-D", 1) == 0; i++) {}
  nft("delete table ip6 shroudly6");
  g_v6_refused = 0;
}

/* 1 when the router has an IPv4 way out (a default route): an IPv6-only
 * line (NAT64) has none, and refusing IPv6 there would leave nothing. */
static int has_v4_default(void) {
  FILE *f = fopen("/proc/net/route", "r");
  if (!f) return 1;   /* cannot tell: as if it had */
  char line[256];
  int found = 0;
  while (!found && fgets(line, sizeof line, f)) {
    char ifc[64]; unsigned long dst, gw; unsigned flags;
    if (sscanf(line, "%63s %lx %lx %x", ifc, &dst, &gw, &flags) == 4 && dst == 0 && (flags & 1)) found = 1;
  }
  fclose(f);
  return found;
}

static void ip6_refuse_on(void) {
  ip6_refuse_off();
  if (!has_v4_default()) return;
  if (ip6_rule("-I", 0) == 0) { ip6_rule("-I", 1); g_v6_refused = 1; return; }
  if (nft("add table ip6 shroudly6") != 0) return;
  if (nft("add chain ip6 shroudly6 sfwd { type filter hook forward priority -150 ; }") == 0 &&
      nft("add rule ip6 shroudly6 sfwd tcp dport { 80, 443 } reject with tcp reset") == 0) {
    nft("add rule ip6 shroudly6 sfwd udp dport 443 reject");
    g_v6_refused = 1;
    return;
  }
  nft("delete table ip6 shroudly6");
}

/* Remove any rules a previous (possibly crashed) run left behind. Returns
 * 127 from the UDP rule when no UDP feature is on, so its loop stops at once. */
static void ipt_clean_all(void) {
  static const char *const outs[] = { "OUTPUT", "FORWARD" };
  static const char *const ins[] = { "INPUT", "FORWARD" };
  for (int c = 0; c < 2; c++) {
    for (int id = IR_OUT_FIRST; id <= IR_OUT_LAST; id++) ipt_rule_drain(id, outs[c]);
    for (int id = IR_IN_FIRST; id <= IR_IN_LAST; id++) ipt_rule_drain(id, ins[c]);
    for (int k = UDPR_QUIC; k <= UDPR_PORTS; k++) iptables_udp_drain(k, outs[c]);
  }
  ipt_rule_drain(IR_GROW_MARK, "OUTPUT");
  ipt_ugate_drain();
  for (int i = 0; i < 8 && ipt_dns("-D") == 0; i++) {}
}

/* iptables: the rules on OUTPUT/INPUT (and FORWARD with --router). 0 when the
 * outbound one is in place. */
static int install_iptables(void) {
  const char *outs[2] = { "OUTPUT", g_cfg.router ? "FORWARD" : NULL };
  const char *ins[2]  = { "INPUT",  g_cfg.router ? "FORWARD" : NULL };
  /* Grown connections queued by their mark (tlsrec): all three parts, or none. */
  g_grow_mark = 0;
  if (g_cfg.tlsrec && !g_grow_mark_off) {
    int ok = ipt_rule("-I", IR_GROW_MARK, "OUTPUT") == 0;
    for (int c = 0; c < 2 && ok; c++) if (outs[c]) ok = ipt_rule("-I", IR_O443_GROWN, outs[c]) == 0;
    for (int c = 0; c < 2 && ok; c++) if (ins[c])  ok = ipt_rule("-I", IR_I443_GROWN, ins[c]) == 0;
    if (ok) g_grow_mark = 1;
    else {
      ipt_rule_drain(IR_GROW_MARK, "OUTPUT");
      for (int c = 0; c < 2; c++) {
        if (outs[c]) ipt_rule_drain(IR_O443_GROWN, outs[c]);
        if (ins[c])  ipt_rule_drain(IR_I443_GROWN, ins[c]);
      }
    }
  }
  /* The start of each connection, or (no connbytes / length match, or a
   * grown connection that could not be marked) every segment, as before. */
  g_limited = !g_cfg.tlsrec || g_grow_mark;
  if (g_limited) {
    for (int c = 0; c < 2 && g_limited; c++) {
      if (!outs[c]) continue;
      if (ipt_rule("-I", IR_O443_FIRST, outs[c]) != 0 || ipt_rule("-I", IR_O80_REQ, outs[c]) != 0) g_limited = 0;
    }
    if (!g_limited)
      for (int c = 0; c < 2; c++) if (outs[c]) { ipt_rule_drain(IR_O443_FIRST, outs[c]); ipt_rule_drain(IR_O80_REQ, outs[c]); }
  }
  if (!g_limited) {
    if (ipt_rule("-I", IR_OALL, "OUTPUT") != 0) {
      ipt_clean_all();
      g_grow_mark = 0;
      return -1;
    }
    if (outs[1]) ipt_rule("-I", IR_OALL, outs[1]);
  }
  /* Inbound: the resets to drop, the SYN-ACKs to measure, the alerts; with
   * tlsrec and no mark, every segment from 443 (ack translation). */
  g_alert_watch = 1;
  for (int c = 0; c < 2; c++) {
    if (!ins[c]) continue;
    if (g_cfg.drop_rst) ipt_rule("-I", IR_I_RST, ins[c]);
    if (g_cfg.autottl)  ipt_rule("-I", IR_I_SYNACK, ins[c]);
    if (ipt_rule("-I", IR_I_ALERT, ins[c]) != 0) g_alert_watch = 0;   /* best effort: needs the u32 match */
    ipt_rule("-I", IR_I_400, ins[c]);   /* best effort, the same */
    if (g_cfg.tlsrec && !g_grow_mark) ipt_rule("-I", IR_I443_ALL, ins[c]);
  }
  for (int c = 0; c < 2; c++) if (outs[c]) iptables_udp_install(outs[c]);  /* best effort: TCP still works without it */
  if (g_cfg.dns_gate > 0 && ipt_dns("-I") != 0) g_cfg.dns_gate = 0;
  return 0;
}

/* nft: the outbound rules of chain c (out, or sfwd with --router). */
static int nft_out_rules(const char *c) {
  char rule[400];
  if (g_limited) {
    snprintf(rule, sizeof(rule),
      "add rule ip shroudly %s tcp dport 443 meta mark and 0x%x == 0 ct original packets 1-%d queue num %d bypass",
      c, SHROUDLY_FWMARK, SHROUDLY_FIRST_PACKETS, g_queue_num);
    int a = nft(rule);
    snprintf(rule, sizeof(rule),
      "add rule ip shroudly %s tcp dport 80 ip length > 60 meta mark and 0x%x == 0 queue num %d bypass",
      c, SHROUDLY_FWMARK, g_queue_num);
    if (a == 0 && nft(rule) == 0) goto grown;
    return -1;
  }
  snprintf(rule, sizeof(rule),
    "add rule ip shroudly %s tcp dport { 80, 443 } meta mark and 0x%x == 0 queue num %d bypass",
    c, SHROUDLY_FWMARK, g_queue_num);
  if (nft(rule) != 0) return -1;
grown:
  if (g_grow_mark) {
    snprintf(rule, sizeof(rule),
      "add rule ip shroudly %s tcp dport 443 ct mark and 0x%x == 0x%x meta mark and 0x%x == 0 queue num %d bypass",
      c, SHROUDLY_GROWN, SHROUDLY_GROWN, SHROUDLY_FWMARK, g_queue_num);
    if (nft(rule) != 0) return -1;
  }
  if (g_udp_ports[0]) {
    /* The tested rules first; should nft refuse one, the ports alone after
     * them (a datagram is queued by the first rule that takes it). Best
     * effort, like the iptables ones. */
    int ok = 1;
    if (g_quic_block) {
      snprintf(rule, sizeof(rule),
        "add rule ip shroudly %s udp dport 443 " UDP_NFT_QUIC_LONG " meta mark and 0x%x == 0 queue num %d bypass",
        c, SHROUDLY_FWMARK, g_queue_num);
      ok = nft(rule) == 0;
    }
    if (ok && g_udp_fake) {
      snprintf(rule, sizeof(rule),
        "add rule ip shroudly %s udp dport { " UDP_PORTS_NFT " } " UDP_NFT_DISCOVERY " meta mark and 0x%x == 0 queue num %d bypass",
        c, SHROUDLY_FWMARK, g_queue_num);
      ok = nft(rule) == 0;
      snprintf(rule, sizeof(rule),
        "add rule ip shroudly %s udp dport { " UDP_PORTS_NFT " } " UDP_NFT_STUN " meta mark and 0x%x == 0 queue num %d bypass",
        c, SHROUDLY_FWMARK, g_queue_num);
      ok = ok && nft(rule) == 0;
    }
    if (ok) g_udp_match = 1;
    else {
      g_udp_match = 0;
      snprintf(rule, sizeof(rule),
        "add rule ip shroudly %s udp dport { %s } meta mark and 0x%x == 0 queue num %d bypass",
        c, g_udp_nft, SHROUDLY_FWMARK, g_queue_num);
      nft(rule);
    }
  }
  return 0;
}

/* nft: the inbound rules of chain c (in, or sfwd with --router). */
static int nft_in_rules(const char *c) {
  char rule[400];
  /* The TLS alert rule, best effort: the payload base (@ih) where nft and
   * the kernel know it, else the two usual TCP header lengths (20 bytes,
   * and 32 with timestamps) read from the TCP header base. */
  snprintf(rule, sizeof(rule), "add rule ip shroudly %s tcp sport 443 @ih,0,16 0x1503 queue num %d bypass", c, g_queue_num);
  if (nft(rule) != 0) {
    snprintf(rule, sizeof(rule), "add rule ip shroudly %s tcp sport 443 tcp doff 8 @th,256,16 0x1503 queue num %d bypass", c, g_queue_num);
    int a = nft(rule);
    snprintf(rule, sizeof(rule), "add rule ip shroudly %s tcp sport 443 tcp doff 5 @th,160,16 0x1503 queue num %d bypass", c, g_queue_num);
    int b = nft(rule);
    if (a != 0 && b != 0) g_alert_watch = 0;
  }
  /* "HTTP/1.x 400" from a plain web server (rawscope.h), best effort. */
  snprintf(rule, sizeof(rule), "add rule ip shroudly %s tcp sport 80 @ih,0,32 0x48545450 @ih,64,32 0x20343030 queue num %d bypass", c, g_queue_num);
  if (nft(rule) != 0) {
    snprintf(rule, sizeof(rule), "add rule ip shroudly %s tcp sport 80 tcp doff 8 @th,256,32 0x48545450 @th,320,32 0x20343030 queue num %d bypass", c, g_queue_num);
    nft(rule);
    snprintf(rule, sizeof(rule), "add rule ip shroudly %s tcp sport 80 tcp doff 5 @th,160,32 0x48545450 @th,224,32 0x20343030 queue num %d bypass", c, g_queue_num);
    nft(rule);
  }
  if (g_cfg.drop_rst) {
    snprintf(rule, sizeof(rule), "add rule ip shroudly %s tcp sport { 80, 443 } tcp flags & rst == rst queue num %d bypass", c, g_queue_num);
    if (nft(rule) != 0) return -1;
  }
  if (g_cfg.autottl) {
    snprintf(rule, sizeof(rule), "add rule ip shroudly %s tcp sport { 80, 443 } tcp flags & (syn|ack) == (syn|ack) queue num %d bypass", c, g_queue_num);
    if (nft(rule) != 0) return -1;
  }
  if (g_cfg.tlsrec) {
    /* Every segment of a grown connection (by its mark), or from 443 at all. */
    if (g_grow_mark)
      snprintf(rule, sizeof(rule), "add rule ip shroudly %s tcp sport 443 ct mark and 0x%x == 0x%x queue num %d bypass",
               c, SHROUDLY_GROWN, SHROUDLY_GROWN, g_queue_num);
    else
      snprintf(rule, sizeof(rule), "add rule ip shroudly %s tcp sport 443 queue num %d bypass", c, g_queue_num);
    if (nft(rule) != 0) return -1;
  }
  return 0;
}

/* nftables: one table, an output chain and an input chain (and a forward
 * chain with --router). */
static int install_nft(void) {
  char rule[320];
  nft("delete table ip shroudly");
  if (nft("add table ip shroudly") != 0) return -1;
  if (nft("add chain ip shroudly out { type filter hook output priority -150 ; }") != 0) goto fail;
  if (nft("add chain ip shroudly in { type filter hook input priority -150 ; }") != 0) goto fail;
  /* Not "fwd": a keyword of nft's ("fwd to"), refused as a chain name. */
  if (g_cfg.router && nft("add chain ip shroudly sfwd { type filter hook forward priority -150 ; }") != 0) goto fail;
  /* Grown connections queued by their mark (tlsrec). */
  g_grow_mark = 0;
  if (g_cfg.tlsrec && !g_grow_mark_off) {
    snprintf(rule, sizeof(rule), "add rule ip shroudly out meta mark and 0x%x == 0x%x ct mark set ct mark or 0x%x",
             SHROUDLY_GROWN, SHROUDLY_GROWN, SHROUDLY_GROWN);
    g_grow_mark = nft(rule) == 0;
  }
  /* "ct original packets" counts only with conntrack's accounting on: with
   * it off the rule would match nothing, so without it every segment is
   * queued, as before. */
  g_limited = (!g_cfg.tlsrec || g_grow_mark) && sysctl_set(SYS_ACCT, 1, &g_acct_was) == 0;
  for (int pass = 0; pass < 2; pass++) {
    g_alert_watch = 1;
    int ok = nft_out_rules("out") == 0 && nft_in_rules("in") == 0 &&
             (!g_cfg.router || (nft_out_rules("sfwd") == 0 && nft_in_rules("sfwd") == 0));
    if (g_cfg.dns_gate > 0 && ok) {
      snprintf(rule, sizeof(rule),
        "add rule ip shroudly out udp dport 53 ip daddr != 127.0.0.0/8 meta mark and 0x%x == 0 queue num %d bypass",
        SHROUDLY_FWMARK, g_queue_num);
      if (nft(rule) != 0) g_cfg.dns_gate = 0;
    }
    if (ok) return 0;
    /* A match this nft or kernel does not know: once more, as before 2.7.3. */
    if (pass == 1 || (!g_limited && !g_grow_mark)) break;
    nft("flush chain ip shroudly out");
    nft("flush chain ip shroudly in");
    if (g_cfg.router) nft("flush chain ip shroudly sfwd");
    g_limited = 0;
    g_grow_mark = 0;
  }
fail:
  nft("delete table ip shroudly");
  return -1;
}

static int install_rule(void) {
  build_udp_ports();
  snprintf(g_fwm, sizeof(g_fwm), "0x%x/0x%x", SHROUDLY_FWMARK, SHROUDLY_FWMARK);
  snprintf(g_grm, sizeof(g_grm), "0x%x/0x%x", SHROUDLY_GROWN, SHROUDLY_GROWN);
  /* A grown connection's acknowledgements are ahead of what conntrack saw
   * (see "On a router"): its window check is made liberal while tlsrec runs.
   * Best effort: without it a desktop still works, a router may drop them. */
  if (g_cfg.tlsrec) sysctl_set(SYS_LIBERAL, 1, &g_liberal_was);
  ipt_clean_all();
  /* SHROUDLY_RULES=nft (tests): nft even where iptables is there. */
  const char *only = getenv("SHROUDLY_RULES");
  int nft_only = only && !strcmp(only, "nft");
  if (!nft_only && install_iptables() == 0) g_rule = RULE_IPTABLES;
  else if (install_nft() == 0) g_rule = RULE_NFT;
  else { restore_sysctls(); return -1; }
  if (g_cfg.router) ip6_refuse_on();
  return 0;
}

static void teardown_rules(void) {
  if (g_rule == RULE_IPTABLES) ipt_clean_all();
  else if (g_rule == RULE_NFT) nft("delete table ip shroudly");
  if (g_v6_refused) ip6_refuse_off();
  restore_sysctls();
  g_rule = RULE_NONE;
  g_alert_watch = 0;
  g_udp_match = 0;
  g_ugate_rule = 0;
  g_limited = 0;
  g_grow_mark = 0;
}

/* At a stop, from the watchdog; the process ends right after. */
void raw_linux_teardown(void) {
  int had = life_lock();
  g_over = 1;
  teardown_rules();
  life_unlock(had);
}

/* Inject a self-made IPv4 segment (headers included) via the raw socket. It
 * carries SHROUDLY_FWMARK (SO_MARK), so the OUTPUT rule skips it. */
static void raw_send(const uint8_t *seg, int len, uint32_t daddr, uint16_t dport) {
  if (g_raw_fd < 0 || len <= 0) return;
  struct sockaddr_in dst;
  memset(&dst, 0, sizeof(dst));
  dst.sin_family = AF_INET;
  dst.sin_addr.s_addr = daddr;
  dst.sin_port = dport;
  sendto(g_raw_fd, seg, (size_t)len, 0, (struct sockaddr *)&dst, sizeof(dst));
}

/* The two records tlsrec sends in place of a ClientHello: marked
 * SHROUDLY_GROWN too, so a rule marks their connection, whose later packets
 * are then queued for translation ("What is queued"). */
static void raw_send_grown(const uint8_t *seg, int len, uint32_t daddr, uint16_t dport) {
  if (g_raw_grow_fd < 0) { raw_send(seg, len, daddr, dport); return; }
  if (len <= 0) return;
  struct sockaddr_in dst;
  memset(&dst, 0, sizeof(dst));
  dst.sin_family = AF_INET;
  dst.sin_addr.s_addr = daddr;
  dst.sin_port = dport;
  sendto(g_raw_grow_fd, seg, (size_t)len, 0, (struct sockaddr *)&dst, sizeof(dst));
}

/* The decoy's payload, written to pay (room for 1600 bytes; plen is at most
 * 1500): a name the network allows (--decoy-name), where one is given and
 * fits; else the SNI/host bytes scrambled so the DPI reassembles garbage.
 * Returns its length. Shared by send_fake and send_strong. */
static int decoy_payload(uint8_t *pay, int cap, const uint8_t *payload, int plen,
                         const proto_info *pi, int iphl, int tcphl) {
  int dlen = proto_decoy_rename(pay, cap, payload, plen, pi->kind == PROTO_TLS,
                                 pi->host_off, pi->host_len, decoy_room(plen, iphl, tcphl));
  if (dlen > 0) {
    rawscope_count(RAWSCOPE_DECOY_NAMED);
    return dlen;
  }
  memcpy(pay, payload, (size_t)plen);
  if (pi->host_off >= 0 && pi->host_off + pi->host_len <= plen) {
    for (int i = pi->host_off; i < pi->host_off + pi->host_len; i++) pay[i] ^= 0x5a;
  } else {
    for (int i = plen / 3; i < plen; i++) pay[i] ^= 0x5a;
  }
  return plen;
}

/* Send a fake decoy copy of the original packet: scrambled SNI, low TTL and a
 * deliberately bad TCP checksum, so it reaches the DPI but the server drops it.
 * `ttl` is the effective decoy TTL (autottl or the fixed fallback). */
static void send_fake(const struct iphdr *oip, const struct tcphdr *otcp,
                      const uint8_t *payload, int plen, const proto_info *pi, int ttl) {
  if (g_raw_fd < 0 || plen <= 0 || plen > 1500) return;
  int iphl = oip->ihl * 4, tcphl = otcp->doff * 4;

  uint8_t pay[1600];
  int dlen = decoy_payload(pay, (int)sizeof pay, payload, plen, pi, iphl, tcphl);

  uint8_t out[1600];
  int eff = ttl > 0 ? ttl : g_cfg.fake_ttl;
  int n = tcpdpi_build_segment4(out, sizeof out, (const uint8_t *)oip, iphl,
                                (const uint8_t *)otcp, tcphl, g_ipid++, ntohl(otcp->seq),
                                eff, pay, dlen, 1 /* bad checksum: server drops it */);
  if (n > 0) raw_send(out, n, oip->daddr, otcp->dest);
}

/* Effective decoy TTL for this destination: the measured one if autottl has a
 * hop count for it, else the fixed configured TTL. */
static int decoy_ttl_for(uint32_t daddr) {
  if (g_cfg.autottl) {
    int hops = tcpdpi_hops_get(daddr, now_ms());
    if (hops > 0) return tcpdpi_decoy_ttl(hops, g_cfg.autottl_margin, g_cfg.autottl_min);
  }
  return g_cfg.fake_ttl;
}

/* The stronger first segment can be sent this way: a TLS ClientHello to port
 * 443, in the default decoy mode (the fakedsplit modes are a user's own
 * choice, left as they are). With tlsrec, not on a connection whose record
 * already grew (a resend of its first segment): the stronger way would leave
 * it out of step with the translation table; it is grown the same way again. */
static int strong_fits(const proto_info *pi, int dport, const struct iphdr *ip, const struct tcphdr *tcp, int plen) {
  if (ip->ihl * 4 + tcp->doff * 4 + plen > TCPDPI_WIRE_MAX) return 0;   /* larger than a packet */
  if (pi->kind != PROTO_TLS || dport != 443 || g_cfg.desync_mode != RAW_DESYNC_FAKE) return 0;
  return !g_cfg.tlsrec || !tcpdpi_xlate_has(ip->saddr, ip->daddr, tcp->source, tcp->dest);
}

/* How a ClientHello's record is to go (RAWSCOPE_REC_*: rawscope.h, "the TLS
 * record in two: for whom"). One already in several records (the engine's
 * own split) is left as it is. --tlsrec 2: every other one is cut. Asked
 * once for each time a ClientHello goes out. */
static int rec_way(const struct iphdr *ip, const struct tcphdr *tcp, const uint8_t *payload, int plen,
                   const proto_info *pi, uint64_t now) {
  if (!g_cfg.tlsrec || pi->kind != PROTO_TLS || pi->host_off < 1) return RAWSCOPE_REC_WHOLE;
  if (!tcpdpi_hello_one_record(payload, plen)) { rawscope_count(RAWSCOPE_GROW_SPLIT); return RAWSCOPE_REC_WHOLE; }
  if (g_cfg.tlsrec > 1) return RAWSCOPE_REC_LISTED;
  uint32_t seq = ntohl(tcp->seq);
  return rawscope_rec_way((const uint8_t *)&ip->daddr, 4, ntohs(tcp->source), seq, ntohl(tcp->ack_seq),
                          rawscope_tls_next_seq(seq, payload, plen), pi->host, now);
}

/* A ClientHello to be cut in two records (way: rec_way) can be. Not a first
 * segment that went the stronger way before (its bytes may be at the server
 * cut that way). A connection that grew already grows the same way again
 * (a resend). The Windows backend also leaves the engine's own connections
 * (rawown.h); here tlsrec is the user's choice. */
static int grow_fits(const struct iphdr *ip, const struct tcphdr *tcp, int way) {
  if (tcpdpi_xlate_has(ip->saddr, ip->daddr, tcp->source, tcp->dest)) return 1;
  if (way == RAWSCOPE_REC_WHOLE) return 0;
  return !rawscope_first_went_strong((const uint8_t *)&ip->daddr, 4, ntohs(tcp->dest), ntohs(tcp->source),
                                     ntohl(tcp->seq), now_ms());
}

/* The stronger first segment, only for a server the usual way did not open
 * (rawscope.h, "escalate"; tcpdpi.h, tcpdpi_build_strong4): the decoy eight
 * times ("ts" decoys where the connection carries timestamps, else the usual
 * low-TTL, bad-checksum ones), then the real segment cut after its first
 * byte, that byte behind the decoy's ClientHello as a seqovl prefix. Returns
 * 1 when it went out (the original is replaced), 0 when it could not be
 * built: then nothing was sent and the caller goes the usual way. */
static int send_strong(const struct iphdr *ip, const struct tcphdr *tcp,
                       const uint8_t *payload, int plen, const proto_info *pi) {
  if (g_raw_fd < 0 || plen < 2 || plen > 1500) return 0;
  int iphl = ip->ihl * 4, tcphl = tcp->doff * 4;
  int otl = ip->ttl ? ip->ttl : 64;
  uint8_t pay[1600];
  int dlen = decoy_payload(pay, (int)sizeof pay, payload, plen, pi, iphl, tcphl);
  static tcpdpi_seg segs[TCPDPI_STRONG_SEGS];   /* the packet thread's alone */
  int ns = 0, ts = 0;
  if (!tcpdpi_build_strong4(segs, TCPDPI_STRONG_SEGS, &ns, &ts, (const uint8_t *)ip, iphl,
                            (const uint8_t *)tcp, tcphl, g_ipid, ntohl(tcp->seq), otl,
                            payload, plen, pay, dlen, decoy_ttl_for(ip->daddr), TCPDPI_STRONG_REPEATS))
    return 0;
  g_ipid = (uint16_t)(g_ipid + ns);
  for (int i = 0; i < ns; i++) raw_send(segs[i].data, segs[i].len, ip->daddr, tcp->dest);
  rawscope_count(RAWSCOPE_STRONG);
  if (ts) rawscope_count(RAWSCOPE_STRONG_TS);
  return 1;
}

/* Send the real first segment cut so that no segment carries the whole name.
 * Returns 1 when the parts went out (the original is replaced), 0 when there
 * is no name to cut or they cannot be built. */
static int send_cut(const struct iphdr *ip, const struct tcphdr *tcp,
                    const uint8_t *payload, int plen, const proto_info *pi, int disorder) {
  int otl = ip->ttl ? ip->ttl : 64;
  int cuts[2], nc = tcpdpi_split_points(payload, plen, pi->host_off, pi->host_len, cuts);
  tcpdpi_seg segs[3]; int ns = 0;
  if (nc > 0 && tcpdpi_build_multisplit4(segs, &ns, (const uint8_t *)ip, ip->ihl * 4,
                                         (const uint8_t *)tcp, tcp->doff * 4, g_ipid, ntohl(tcp->seq), otl,
                                         payload, plen, cuts, nc, disorder)) {
    g_ipid = (uint16_t)(g_ipid + ns);
    for (int i = 0; i < ns; i++) raw_send(segs[i].data, segs[i].len, ip->daddr, tcp->dest);
    return 1;
  }
  return 0;
}

/* A grown connection's first segment, or a part of it, sent again by the
 * system (tcpdpi_xlate_again): out as it went the first time, the decoy ahead
 * of it when it is all of it. 1 when it went out. */
static int grow_again(const struct iphdr *ip, const struct tcphdr *tcp, const uint8_t *payload, int plen) {
  static uint8_t pay[TCPDPI_BIG_MAX];                 /* the packet loop's alone */
  static tcpdpi_seg segs[TCPDPI_BIG_SEGS];
  uint32_t seq = ntohl(tcp->seq);
  int at = 0, ns = 0;
  int n = tcpdpi_xlate_again(ip->saddr, ip->daddr, tcp->source, tcp->dest, seq, payload, plen,
                             pay, (int)sizeof pay, &at, now_ms());
  if (n < 2 || !tcpdpi_build_big4(segs, TCPDPI_BIG_SEGS, &ns, (const uint8_t *)ip, ip->ihl * 4,
                                  (const uint8_t *)tcp, tcp->doff * 4, g_ipid, seq, ip->ttl ? ip->ttl : 64,
                                  pay, n, &at, at > 0 && at < n ? 1 : 0, 0, 0)) return 0;
  g_ipid = (uint16_t)(g_ipid + ns);
  proto_info pi;
  proto_inspect(payload, (size_t)plen, &pi);
  if (pi.kind == PROTO_TLS && !rawscope_nodecoy((const uint8_t *)&ip->daddr, 4, now_ms()))
    send_fake(ip, tcp, payload, plen, &pi, decoy_ttl_for(ip->daddr));
  for (int i = 0; i < ns; i++) raw_send_grown(segs[i].data, segs[i].len, ip->daddr, tcp->dest);
  rawscope_count(RAWSCOPE_GROW_AGAIN);
  rawscope_rec_again((const uint8_t *)&ip->daddr, 4, ntohs(tcp->source), seq, now_ms());
  return 1;
}

/* Handle an outbound ClientHello / first request. decoy is 0 for a server in
 * the no-decoy table: then only the cut is sent; way: how the record goes
 * (rec_way). Returns 1 if the original was consumed (caller must DROP it), 0
 * if it must be ACCEPTED unchanged. */
static int handle_outbound(const struct iphdr *ip, const struct tcphdr *tcp,
                           const uint8_t *payload, int plen, const proto_info *pi, int decoy, int way) {
  int iphl = ip->ihl * 4, tcphl = tcp->doff * 4;
  const uint8_t *ip_tmpl = (const uint8_t *)ip;
  const uint8_t *tcp_tmpl = (const uint8_t *)tcp;
  uint32_t seq = ntohl(tcp->seq);
  int otl = ip->ttl ? ip->ttl : 64;
  int faked = g_cfg.desync_mode == RAW_DESYNC_FAKEDSPLIT || g_cfg.desync_mode == RAW_DESYNC_FAKEDDISORDER;

  /* tlsrec: split the ClientHello's TLS record into two records (for a DPI that
   * reassembles the TCP stream, issue #48). The split grows the segment by five
   * bytes, so the connection is entered in the translation table; its later
   * segments are shifted by judge(). If it cannot be built or tracked, fall
   * through to the TCP cut below. */
  if (g_cfg.tlsrec && pi->kind == PROTO_TLS && pi->host_off >= 1 && grow_fits(ip, tcp, way)) {
    int cuts[2], nc = tcpdpi_split_points(payload, plen, pi->host_off, pi->host_len, cuts);
    int cut = nc >= 2 ? cuts[1] : (nc == 1 ? cuts[0] : 0);  /* mid-name where there is one */
    tcpdpi_seg segs[2]; int ns = 0;
    int ok = cut > 5 && tcpdpi_build_tlsrec_pair(segs, &ns, ip_tmpl, iphl, tcp_tmpl, tcphl,
                                                 g_ipid, seq, otl, payload, plen, cut);
    if (ok && tcpdpi_xlate_begin(ip->saddr, ip->daddr, tcp->source, tcp->dest,
                                 seq + (uint32_t)cut, TCPDPI_TLSREC_GROWTH, now_ms())) {
      tcpdpi_xlate_record(ip->saddr, ip->daddr, tcp->source, tcp->dest, seq, payload, cut);
      g_ipid = (uint16_t)(g_ipid + 2);
      if (decoy) send_fake(ip, tcp, payload, plen, pi, decoy_ttl_for(ip->daddr));
      for (int i = 0; i < ns; i++) raw_send_grown(segs[i].data, segs[i].len, ip->daddr, tcp->dest);
      rawscope_rec_cut((const uint8_t *)&ip->daddr, 4, ntohs(tcp->source), decoy, now_ms());
      rawscope_count(RAWSCOPE_GROWN);
      return 1;                          /* the original is replaced by the two records */
    }
  }

  if (!decoy) {
    /* Nothing the server could take for data: just the cut, in the order the
     * chosen technique would have used. */
    if (g_cfg.split == RAW_SPLIT_OFF && !faked) return 0;
    int disorder = g_cfg.split == RAW_SPLIT_DISORDER || g_cfg.desync_mode == RAW_DESYNC_FAKEDDISORDER;
    return send_cut(ip, tcp, payload, plen, pi, disorder);
  }

  int ttl = decoy_ttl_for(ip->daddr);
  if (faked) {
    int split = (pi->host_off > 0 && pi->host_off < plen) ? pi->host_off : (plen > 2 ? 2 : 1);
    tcpdpi_seg segs[3]; int ns = 0;
    if (tcpdpi_build_fakedsplit4(segs, &ns, ip_tmpl, iphl, tcp_tmpl, tcphl, g_ipid, seq, otl,
                                 payload, plen, split, ttl, g_cfg.fake_pattern,
                                 g_cfg.desync_mode == RAW_DESYNC_FAKEDDISORDER)) {
      g_ipid += 3;
      for (int i = 0; i < ns; i++) raw_send(segs[i].data, segs[i].len, ip->daddr, tcp->dest);
      return 1; /* original replaced */
    }
    return 0;   /* build failed: fall back to accepting the real packet */
  }

  /* RAW_DESYNC_FAKE: the proven decoy, then the real packet ... */
  send_fake(ip, tcp, payload, plen, pi, ttl);
  if (g_cfg.seqovl > 0 && plen > 0) {
    uint8_t out[1600];
    int n = tcpdpi_build_seqovl4(out, sizeof out, ip_tmpl, iphl, tcp_tmpl, tcphl, g_ipid,
                                 seq, otl, payload, plen, g_cfg.seqovl, g_cfg.seqovl_pattern);
    if (n > 0) { g_ipid++; raw_send(out, n, ip->daddr, tcp->dest); return 1; }
  }
  /* ... and the real one cut, so no segment carries the whole name: a filter
   * the decoy does not fool still never reads it. Left whole when there is no
   * name to cut or the parts cannot be built. */
  if (g_cfg.split != RAW_SPLIT_OFF)
    return send_cut(ip, tcp, payload, plen, pi, g_cfg.split == RAW_SPLIT_DISORDER); /* 1: original replaced */
  return 0; /* accept the real packet unchanged */
}

/* Inject g_fake_repeats decoy UDP datagrams to the SAME 5-tuple ahead of the
 * real one (it waits in the queue until they are out): random payload of the
 * same length, valid checksums, and a TTL that should run out before the
 * server (the measured one when this address answered a TCP handshake lately,
 * else the fixed one). They carry SHROUDLY_FWMARK (SO_MARK on g_raw_fd), so
 * the NFQUEUE rule skips them. */
static void send_udp_decoys(const struct iphdr *ip, const struct udphdr *udp, int plen) {
  if (g_raw_fd < 0 || plen <= 0 || plen > 1400) return;
  uint8_t buf[1600];
  struct sockaddr_in dst;
  memset(&dst, 0, sizeof(dst));
  dst.sin_family = AF_INET;
  dst.sin_addr.s_addr = ip->daddr;
  dst.sin_port = udp->dest;
  uint32_t t = (uint32_t)now_ms();
  int ttl = decoy_ttl_for(ip->daddr);
  for (int i = 0; i < g_fake_repeats; i++) {
    uint16_t ipid = (uint16_t)(t + (uint32_t)i * 7u + 1u);
    uint32_t seed = ip->saddr ^ (ip->daddr << 1) ^ ((uint32_t)udp->source << 3) ^
                    ((uint32_t)udp->dest << 5) ^ (uint32_t)i * 2654435761u ^ t;
    int n = udp_build_decoy(buf, (int)sizeof(buf), ip->saddr, ip->daddr,
                            udp->source, udp->dest, plen, ttl, ipid, seed);
    if (n <= 0) break;
    if (sendto(g_raw_fd, buf, (size_t)n, 0, (struct sockaddr *)&dst, sizeof(dst)) == n)
      rawscope_count(RAWSCOPE_UDP_DECOYS);
  }
}

/* Does an alert come from as far away as the server's own SYN-ACK did? One
 * injected by a filter on the way arrives with a different hop count, and
 * must not switch the decoy off. Unknown distance: taken as the server's. */
static int alert_from_server(uint32_t key, int ttl) {
  int known = tcpdpi_hops_get(key, now_ms());
  int h = tcpdpi_hops_from_ttl(ttl);
  if (known <= 0 || h <= 0) return 1;
  return h - known <= 1 && known - h <= 1;
}

/* The system's DNS caches emptied (systemd-resolved's, nscd's): answers the
 * network's DNS forged before the gate was there would otherwise be handed to
 * programs from them, with no question for the gate to answer. 1 when one
 * was. */
static int flush_dns_cache(void) {
  char *resolvectl[] = { "resolvectl", "flush-caches", NULL };
  char *resolve[] = { "systemd-resolve", "--flush-caches", NULL };
  char *nscd[] = { "nscd", "-i", "hosts", NULL };
  int ok = run_quiet(resolvectl) == 0 || run_quiet(resolve) == 0;
  if (run_quiet(nscd) == 0) ok = 1;
  return ok;
}

/* What the DNS gate sends, from its own threads: an answer to the program
 * that asked (delivered locally), or its question sent on unchanged (with
 * the UDP checksum the kernel may have left to the network card). Through
 * the marked raw socket, so neither is queued again. */
static void gate_send(const uint8_t *pkt, int len, const void *meta, int inbound) {
  (void)meta;
  if (len < 28 || len > 4096 || (pkt[0] >> 4) != 4) return;
  uint8_t buf[4096];
  memcpy(buf, pkt, (size_t)len);
  if (!inbound) dnsgate_checksum(buf, len);
  int ihl = (buf[0] & 0x0f) * 4;
  uint32_t daddr; uint16_t dport;
  memcpy(&daddr, buf + 16, 4);
  memcpy(&dport, buf + ihl + 2, 2);
  raw_send(buf, len, daddr, dport);
}

/* A QUIC Initial the backend drops, answered back to the program (see the
 * QUIC case in judge): sent in as the DNS gate's answers are. */
static void quic_answer_local(const unsigned char *pkt, int len) {
  uint8_t vn[128];
  int vl = quic_vn_ipv4_reply(pkt, len, vn, (int)sizeof(vn));
  if (vl > 0) gate_send(vn, vl, NULL, 1);
}

/* What the UDP gate sends, from its own threads: a reply for a program,
 * delivered locally as if from where it went (loopback carries a packet of
 * any size), or one of the program's own sent on unchanged (its checksum
 * filled in: the system may have left that to the network card). Through
 * the marked raw socket, so neither is queued again. IPv4 only: the rules
 * queue no IPv6. */
static void ugate_send(const uint8_t *pkt, int len, const void *meta, int inbound) {
  (void)meta;
  if (len < 28 || len > 65535 || (pkt[0] >> 4) != 4) return;
  uint8_t *buf = (uint8_t *)malloc((size_t)len);
  if (!buf) return;
  memcpy(buf, pkt, (size_t)len);
  if (!inbound) udpgate_checksum(buf, len);
  int ihl = (buf[0] & 0x0f) * 4;
  uint32_t daddr; uint16_t dport;
  memcpy(&daddr, buf + 16, 4);
  memcpy(&dport, buf + ihl + 2, 2);
  raw_send(buf, len, daddr, dport);
  free(buf);
}

static int ugate_rule_add(void) {
  if (g_ugate_rule) return 0;
  int ok = -1;
  if (g_rule == RULE_IPTABLES) {
    ipt_ugate_drain();
    ok = ipt_ugate("-I", 1) == 0 || ipt_ugate("-I", 0) == 0 ? 0 : -1;
  } else if (g_rule == RULE_NFT) {
    nft_ugate_del();
    ok = nft_ugate_add();
  }
  g_ugate_rule = ok == 0;
  return ok;
}

static void ugate_rule_del(void) {
  if (!g_ugate_rule) return;
  if (g_rule == RULE_IPTABLES) ipt_ugate_drain();
  else if (g_rule == RULE_NFT) nft_ugate_del();
  g_ugate_rule = 0;
}

/* The gate on with g_ugate_conf (its rule last, so nothing is queued for a
 * gate not yet there), or off (the rule first). From the watchdog thread. */
static void ugate_up(void) {
  if (g_ugate || !g_ugate_want || !g_run || g_rule == RULE_NONE) return;
  if (udpgate_start(g_ugate_conf.port, g_ugate_conf.user, g_ugate_conf.pass, ugate_send, 0) != 0) return;
  udpgate_exclude(g_ugate_conf.exclude);
  if (ugate_rule_add() != 0) { udpgate_stop(); return; }
  g_ugate = 1;
}

static void ugate_down(void) {
  ugate_rule_del();
  if (g_ugate) { udpgate_stop(); g_ugate = 0; }
}

/* F.udpgate (supervise.h): its text, or NULL once it is gone. 0 before the
 * packet loop runs (asked again at the next look). */
int raw_linux_udpgate(const char *text, int len) {
  if (!g_run) return 0;
  udpgate_conf c;
  int ok = text && udpgate_conf_parse(text, len, &c) == 0;
  int had = life_lock();
  ugate_down();
  g_ugate_want = ok;
  if (ok) { g_ugate_conf = c; ugate_up(); }
  printf("{\"type\":\"udpgate\",\"on\":%d,\"asked\":%d,\"bad\":%d}\n", g_ugate, text != NULL, text && !ok);
  fflush(stdout);
  life_unlock(had);
  return 1;
}

/* What becomes of one queued packet: NF_ACCEPT or NF_DROP. */
/* judge already sent a mangled-packet verdict itself; on_packet sends none. */
#define NFQ_HANDLED 0xffffffffu

/* A packet rewritten here, handed back in place of the one queued. When it
 * cannot be (no memory, the kernel's buffer full), the queued one is dropped
 * rather than left waiting for a verdict: TCP sends it again. */
static uint32_t verdict_changed(uint32_t id, const uint8_t *pkt, int len) {
  return nfq_verdict_mangle(g_nfq, (uint16_t)g_queue_num, id, NF_ACCEPT, pkt, len) == 0 ? NFQ_HANDLED : NF_DROP;
}

static uint32_t judge(const nfq_packet *q) {
  if (q->mark & SHROUDLY_FWMARK) return NF_ACCEPT;

  unsigned char *pkt = q->payload;
  int len = pkt ? q->len : 0;
  if (len < (int)sizeof(struct iphdr)) return NF_ACCEPT;

  struct iphdr *ip = (struct iphdr *)pkt;
  if (ip->version != 4) return NF_ACCEPT;
  int iphl = ip->ihl * 4;
  if (iphl < 20 || len < iphl) return NF_ACCEPT;

  if (ip->protocol == IPPROTO_TCP) {
    if (len < iphl + (int)sizeof(struct tcphdr)) return NF_ACCEPT;
    struct tcphdr *tcp = (struct tcphdr *)(pkt + iphl);
    int tcphl = tcp->doff * 4;
    if (tcphl < 20 || iphl + tcphl > len) return NF_ACCEPT;
    rawscope_count(RAWSCOPE_TCP_SEEN);
    int sport = ntohs(tcp->source), dport = ntohs(tcp->dest);
    int web_src = (sport == 80 || sport == 443);
    int web_dst = (dport == 80 || dport == 443);

    /* Inbound (from a web port): the RST-drop, the SYN-ACK hop measurement and
     * the plaintext TLS alerts the INPUT rules queue. */
    if (web_src && !web_dst) {
      /* A reset before any answer: the word on how the ClientHello went
       * (rawscope.h, "the TLS record in two"), dropped below or not. */
      if (g_cfg.tlsrec == 1 && tcp->rst)
        rawscope_rec_reset((const uint8_t *)&ip->saddr, 4, (uint16_t)dport, ntohl(tcp->seq), now_ms());
      if (g_cfg.drop_rst && (tcp->rst) && tcpdpi_is_injected_rst4(pkt, len)) {
        /* Only from a server we desynced: any other host's reset passes. */
        if (rawscope_touched((const uint8_t *)&ip->saddr, 4, now_ms())) {
          rawscope_count(RAWSCOPE_RST_DROPPED);
          return NF_DROP;          /* forged: drop it */
        }
        rawscope_count(RAWSCOPE_RST_PASSED);
      }
      if (g_cfg.autottl && tcp->syn && tcp->ack) {
        int hops = tcpdpi_hops_from_ttl(ip->ttl);
        if (hops > 0) tcpdpi_hops_put(ip->saddr, hops, now_ms());
      }
      /* A plaintext TLS alert from a server whose ClientHello carried a
       * decoy: noted (no decoy next time), accepted unchanged. */
      if (sport == 443 && iphl + tcphl < len && alert_from_server(ip->saddr, ip->ttl)) {
        rawscope_decoy_hurt_in((const uint8_t *)&ip->saddr, 4, (uint16_t)sport, (uint16_t)dport,
                               pkt + iphl + tcphl, len - iphl - tcphl, now_ms());
        if (g_cfg.tlsrec == 1 && pkt[iphl + tcphl] == 0x15)
          rawscope_rec_back((const uint8_t *)&ip->saddr, 4, (uint16_t)dport, 0,
                            pkt + iphl + tcphl, len - iphl - tcphl, 0, now_ms());
      }
      /* "400" to a plain request that carried a decoy: the same, noted. */
      if (sport == 80 && iphl + tcphl < len)
        rawscope_http_hurt_in((const uint8_t *)&ip->saddr, 4, (uint16_t)dport,
                              pkt + iphl + tcphl, len - iphl - tcphl, now_ms());
      /* tlsrec: bring the acknowledgement back for a connection whose
       * ClientHello record we grew, and forget the connection when it ends. */
      if (g_cfg.tlsrec) {
        int changed = 0;
        if (tcp->ack) {
          uint32_t ack = ntohl(tcp->ack_seq);
          if (tcpdpi_xlate_in(ip->saddr, ip->daddr, tcp->source, tcp->dest, &ack, now_ms())) { tcp->ack_seq = htonl(ack); changed = 1; }
          if (tcphl > 20 && iphl + tcphl <= len)
            changed |= tcpdpi_xlate_sack(ip->saddr, ip->daddr, tcp->source, tcp->dest, pkt + iphl, tcphl);
        }
        /* How the two records went (rawscope.h); an alert was looked at above. */
        if (sport == 443 && !tcp->rst && !(len > iphl + tcphl && pkt[iphl + tcphl] == 0x15))
          rawscope_rec_back((const uint8_t *)&ip->saddr, 4, (uint16_t)dport, ntohl(tcp->ack_seq),
                            pkt + iphl + tcphl, len - iphl - tcphl, tcp->fin, now_ms());
        /* The stored tuple is the outbound one (client -> server). */
        if (tcp->rst) tcpdpi_xlate_end(ip->daddr, ip->saddr, tcp->dest, tcp->source);
        else if (tcp->fin) tcpdpi_xlate_fin(ip->daddr, ip->saddr, tcp->dest, tcp->source, 0, now_ms());
        if (changed) {
          tcpdpi_refresh_csum4(pkt, len, iphl);
          return verdict_changed(q->id, pkt, len);
        }
      }
      return NF_ACCEPT;            /* everything else kept */
    }

    /* The client giving up on a handshake whose ClientHello carried a decoy:
     * noted, and the packet goes on. Before a grown connection's numbers are
     * shifted: this goes by the client's own. */
    if (dport == 443 && len > iphl + tcphl) {
      rawscope_decoy_hurt_out((const uint8_t *)&ip->daddr, 4, (uint16_t)dport, (uint16_t)sport,
                              ntohl(tcp->seq), pkt + iphl + tcphl, len - iphl - tcphl, now_ms());
      /* The rest of a ClientHello, sent again unanswered (rawscope.h). */
      if (g_cfg.tlsrec == 1)
        rawscope_rec_sent((const uint8_t *)&ip->daddr, 4, (uint16_t)sport, ntohl(tcp->seq), ntohl(tcp->ack_seq), now_ms());
    }

    /* tlsrec: a later outbound segment on a connection whose ClientHello record
     * we grew sits five behind what the server expects; shift its sequence (and
     * forget the connection on its FIN/RST). The ClientHello itself is before
     * the growth, so it is left for handle_outbound below. */
    if (g_cfg.tlsrec) {
      if (len > iphl + tcphl && grow_again(ip, tcp, pkt + iphl + tcphl, len - iphl - tcphl)) return NF_DROP;
      uint32_t s = ntohl(tcp->seq);
      int changed = 0;
      if (tcp->syn && !tcp->ack) tcpdpi_xlate_end(ip->saddr, ip->daddr, tcp->source, tcp->dest);   /* a new connection */
      else changed = tcpdpi_xlate_out(ip->saddr, ip->daddr, tcp->source, tcp->dest, &s, now_ms());
      if (tcp->rst || tcp->fin) rawscope_rec_over((const uint8_t *)&ip->daddr, 4, (uint16_t)sport, now_ms());
      if (tcp->rst) tcpdpi_xlate_end(ip->saddr, ip->daddr, tcp->source, tcp->dest);
      else if (tcp->fin) tcpdpi_xlate_fin(ip->saddr, ip->daddr, tcp->source, tcp->dest, 1, now_ms());
      if (changed) {
        tcp->seq = htonl(s);
        tcpdpi_refresh_csum4(pkt, len, iphl);
        return verdict_changed(q->id, pkt, len);
      }
    }

    /* Outbound ClientHello / first request. */
    int poff = iphl + tcphl;
    int plen = len - poff;
    if (plen <= 0) return NF_ACCEPT;
    uint64_t now = now_ms();
    uint32_t seq = ntohl(tcp->seq);
    proto_info pi;
    proto_inspect(pkt + poff, (size_t)plen, &pi);
    if (pi.kind == PROTO_UNKNOWN) return NF_ACCEPT;
    /* The router, the LAN and other local hosts are left alone. */
    if (rawscope_local4((const uint8_t *)&ip->daddr)) {
      rawscope_count(RAWSCOPE_SKIPPED);
      return NF_ACCEPT;
    }
    rawscope_touch((const uint8_t *)&ip->daddr, 4, now);
    rawscope_count(RAWSCOPE_DESYNCED);
    int decoy = !rawscope_nodecoy((const uint8_t *)&ip->daddr, 4, now);
    /* A plain request sent again unanswered goes a milder way each time
     * (rawscope.h, "plain web servers"). */
    if (pi.kind == PROTO_HTTP && dport == 80) {
      int way = rawscope_http_way((const uint8_t *)&ip->daddr, 4, (uint16_t)sport, seq, now);
      if (way == RAWSCOPE_HTTP_ASIS) return NF_ACCEPT;
      decoy = way == RAWSCOPE_HTTP_USUAL;
    }
    if (!decoy) rawscope_count(RAWSCOPE_NODECOY);
    else if (pi.kind == PROTO_TLS)
      rawscope_decoy_sent((const uint8_t *)&ip->daddr, 4, (uint16_t)dport, (uint16_t)sport,
                          rawscope_tls_next_seq(seq, pkt + poff, plen), now);
    /* A server the usual way did not open (its decoyed first segment came
     * back out unanswered): the stronger way, for it alone (rawscope.h,
     * "escalate"). Any other server, or one the decoy upsets (no decoy),
     * goes on below exactly as before. */
    rawscope_escalate_drain(now);   /* the app's cut servers, taken in here (rawscope.h) */
    /* A name this network stops in one record goes in two first: the stronger
     * way is one record too. */
    int way = dport == 443 ? rec_way(ip, tcp, pkt + poff, plen, &pi, now) : RAWSCOPE_REC_WHOLE;
    if (way != RAWSCOPE_REC_STOPPED && strong_fits(&pi, dport, ip, tcp, plen) &&
        rawscope_escalate_first((const uint8_t *)&ip->daddr, 4, (uint16_t)dport, (uint16_t)sport,
                                seq, decoy, now) &&
        send_strong(ip, tcp, pkt + poff, plen, &pi))
      return NF_DROP;  /* replaced by our segments */
    if (handle_outbound(ip, tcp, pkt + poff, plen, &pi, decoy, way))
      return NF_DROP;  /* replaced by our segments */
    return NF_ACCEPT;   /* real packet unchanged */
  }

  if (ip->protocol == IPPROTO_UDP) {
    if (len < iphl + (int)sizeof(struct udphdr)) return NF_ACCEPT;
    struct udphdr *udp = (struct udphdr *)(pkt + iphl);
    uint16_t dport_h = ntohs(udp->dest);

    /* A DNS question: the gate answers it, or sends it on itself. Not one of
     * the datagrams udp_seen counts (those the UDP features look at). */
    if (dport_h == 53) {
      static const uint8_t none = 0;
      if (g_gate && dnsgate_take(pkt, len, &none)) return NF_DROP;
      return NF_ACCEPT;
    }
    rawscope_count(RAWSCOPE_UDP_SEEN);
    int poff = iphl + (int)sizeof(struct udphdr);
    int plen = len - poff;
    const uint8_t *up = pkt + poff;
    int local = rawscope_local4((const uint8_t *)&ip->daddr);

    /* (1) QUIC: drop the Initial so the browser falls back to TCP (which the
     * proxy handles). Everything else on 443, and any QUIC to a local
     * address, is accepted unchanged. */
    if (g_quic_block && dport_h == 443) {
      if (plen > 0 && quic_is_initial(up, plen)) {
        if (!local) {
          rawscope_count(RAWSCOPE_QUIC_DROPPED);
          /* Dropped, and answered back to the program as from the server
           * with a Version Negotiation it cannot take (udpdpi.h): it gives
           * QUIC up at once and uses TCP, not after its own timeout. */
          quic_answer_local(pkt, len);
          return NF_DROP;
        }
        rawscope_count(RAWSCOPE_SKIPPED);
      }
      if (!g_ugate) return NF_ACCEPT;
    }

    /* (2) The UDP gate: through the user's own server (udpgate.h). The
     * gate leaves what it does not want (the local network, the server
     * itself) to the rest below. */
    if (g_ugate) {
      static const uint8_t none = 0;
      if (udpgate_take(pkt, len, &none)) return NF_DROP;
      if (dport_h == 443) return NF_ACCEPT;
    }

    /* (3) Discord voice / STUN: decoys ahead of the first datagrams of a flow,
     * never toward a local address; the real datagram is always accepted
     * unchanged. */
    if (g_udp_fake && discord_voice_port(dport_h) && plen > 0 && udp_is_discord_voice(up, plen)) {
      if (local) rawscope_count(RAWSCOPE_SKIPPED);
      else if (udp_flow_note(&g_flows, ip->saddr, udp->source, ip->daddr, udp->dest, (uint32_t)now_ms()))
        send_udp_decoys(ip, udp, plen);
    }
    return NF_ACCEPT;
  }

  return NF_ACCEPT;
}

static void on_packet(const nfq_packet *q, void *ud) {
  (void)ud;
  uint32_t v = judge(q);
  if (v != NFQ_HANDLED)                 /* judge gave a mangled packet its own verdict */
    nfq_verdict(g_nfq, (uint16_t)g_queue_num, q->id, v);
}

int raw_linux_start(int queue_num, const raw_config *cfg) {
  g_cfg = *cfg;
  if (g_cfg.fake_ttl <= 0) g_cfg.fake_ttl = 4;
  g_queue_num = queue_num;
  g_quic_block = g_cfg.quic_block ? 1 : 0;
  g_udp_fake = g_cfg.udp_fake ? 1 : 0;
  g_fake_repeats = (g_cfg.fake_repeats > 0 && g_cfg.fake_repeats <= 64) ? g_cfg.fake_repeats : 6;
  udp_flow_init(&g_flows);
  tcpdpi_hops_reset();
  tcpdpi_xlate_reset();
  rawscope_touch_reset();
  rawscope_nodecoy_reset();
  rawscope_http_reset();
  rawscope_escalate_reset();
  rawscope_rec_reset_all();

  g_raw_fd = socket(AF_INET, SOCK_RAW | SOCK_CLOEXEC, IPPROTO_RAW);
  if (g_raw_fd < 0) { perror("raw socket"); return -1; }
  int one = 1;
  if (setsockopt(g_raw_fd, IPPROTO_IP, IP_HDRINCL, &one, sizeof(one)) < 0) {
    perror("IP_HDRINCL"); close(g_raw_fd); g_raw_fd = -1; return -1;
  }
  int mark = SHROUDLY_FWMARK;
  if (setsockopt(g_raw_fd, SOL_SOCKET, SO_MARK, &mark, sizeof(mark)) < 0) {
    perror("SO_MARK"); close(g_raw_fd); g_raw_fd = -1; return -1;
  }
  /* The grown records' socket: without it they go out on the other one, and
   * a grown connection is then queued whole by the rule of 2.7.2. */
  if (g_cfg.tlsrec) {
    g_raw_grow_fd = socket(AF_INET, SOCK_RAW | SOCK_CLOEXEC, IPPROTO_RAW);
    int gm = SHROUDLY_FWMARK | SHROUDLY_GROWN;
    if (g_raw_grow_fd >= 0 && (setsockopt(g_raw_grow_fd, IPPROTO_IP, IP_HDRINCL, &one, sizeof(one)) < 0 ||
                               setsockopt(g_raw_grow_fd, SOL_SOCKET, SO_MARK, &gm, sizeof(gm)) < 0)) {
      close(g_raw_grow_fd); g_raw_grow_fd = -1;
    }
    /* Grown connections can only be told by their mark when it reaches them. */
    g_grow_mark_off = g_raw_grow_fd < 0;
  }

  g_nfq = nfq_open_queue((uint16_t)queue_num, 0xffff);
  if (g_nfq < 0) { fprintf(stderr, "could not open the packet queue: %s\n", strerror(errno)); return -1; }
  int had = life_lock();
  if (g_over) { life_unlock(had); return 0; }   /* stopped before it began */
  /* Standby asked for already (F.standby was there): begun without its rules. */
  int early = g_standby;
  if (!early && install_rule() != 0) {
    life_unlock(had);
    fprintf(stderr, "could not install the NFQUEUE rule (need iptables or nft)%s%s\n",
            g_nft_fail[0] ? "; nft: " : "", g_nft_fail);
    return -1;
  }

  g_gate = !early && g_cfg.dns_gate > 0 && dnsgate_start(g_cfg.dns_gate, gate_send, 0) == 0;
  int flushed = g_gate && flush_dns_cache();
  g_run = 1;
  int fd = g_nfq;
  /* A whole packet (up to the 64 KB copied) and its headers, at once. */
  static uint8_t buf[65536 + 4096] __attribute__((aligned));
  printf("{\"type\":\"raw_ready\",\"queue\":%d,\"ttl\":%d,\"drop_rst\":%d,\"autottl\":%d,\"seqovl\":%d,\"split\":%d,\"mode\":%d,\"quic_block\":%d,\"udp_fake\":%d,\"alert_watch\":%d,\"udp_match\":%d,\"dns_gate\":%d,\"dns_flushed\":%d,\"tlsrec\":%d,\"decoy_names\":%d,"
         "\"router\":%d,\"rules\":\"%s\",\"limited\":%d,\"grow_mark\":%d,\"v6_refused\":%d}\n",
         queue_num, g_cfg.fake_ttl, g_cfg.drop_rst, g_cfg.autottl, g_cfg.seqovl, g_cfg.split, g_cfg.desync_mode, g_quic_block, g_udp_fake, g_alert_watch, g_udp_match, g_gate, flushed, g_cfg.tlsrec, proto_decoy_name_count(),
         g_cfg.router, g_rule == RULE_IPTABLES ? "iptables" : "nft", g_limited, g_grow_mark, g_v6_refused);
  if (early) printf("{\"type\":\"raw_paused\"}\n");
  fflush(stdout);
  life_unlock(had);
  while (g_run) {
    int rv = recv(fd, buf, sizeof(buf), 0);
    if (rv >= 0) { nfq_parse(buf, (size_t)rv, on_packet, NULL); continue; }
    if (errno == ENOBUFS) continue;      /* dropped under load; keep going */
    if (errno == EINTR) continue;
    break;
  }
  return 0;
}

/* Standby (supervise.h, F.standby): the firewall rules removed, so nothing
 * is queued any more and every packet goes as without Advanced mode, while
 * the process, root, stays with its queue open; raw_linux_resume puts the
 * rules back with no password asked (pkexec asked it at every Start until
 * 2.6.86). From the watchdog thread; the packet loop just waits in recv. */
void raw_linux_pause(void) {
  int had = life_lock();
  /* Not begun yet: raw_linux_start sees g_standby and says it. */
  if (g_standby || !g_run) { g_standby = 1; life_unlock(had); return; }
  g_standby = 1;
  if (g_gate) { dnsgate_stop(); g_gate = 0; }
  ugate_down();
  teardown_rules();
  printf("{\"type\":\"raw_paused\"}\n");
  fflush(stdout);
  life_unlock(had);
}

void raw_linux_resume(void) {
  int had = life_lock();
  if (!g_standby || !g_run) { g_standby = 0; life_unlock(had); return; }
  if (install_rule() != 0) {
    printf("{\"type\":\"raw_resume_failed\"}\n");
    fflush(stdout);
    life_unlock(had);
    return;
  }
  g_standby = 0;
  g_gate = g_cfg.dns_gate > 0 && dnsgate_start(g_cfg.dns_gate, gate_send, 0) == 0;
  ugate_up();
  printf("{\"type\":\"raw_resumed\",\"n\":%d,\"dns_gate\":%d,\"udpgate\":%d}\n", ++g_resumes, g_gate, g_ugate);
  fflush(stdout);
  life_unlock(had);
}

void raw_linux_stop(void) {
  g_run = 0;
  int had = life_lock();
  g_over = 1;
  if (g_gate) { dnsgate_stop(); g_gate = 0; }
  if (g_ugate) { udpgate_stop(); g_ugate = 0; }
  teardown_rules();
  if (g_nfq >= 0) { nfq_close_queue(g_nfq, (uint16_t)g_queue_num); g_nfq = -1; }
  if (g_raw_fd >= 0) { close(g_raw_fd); g_raw_fd = -1; }
  if (g_raw_grow_fd >= 0) { close(g_raw_grow_fd); g_raw_grow_fd = -1; }
  life_unlock(had);
}

#endif /* __linux__ */
#endif /* SHROUDLY_RAW */
