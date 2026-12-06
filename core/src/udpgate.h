#ifndef SHROUDLY_UDPGATE_H
#define SHROUDLY_UDPGATE_H
/*
 * udpgate — Advanced mode carries other programs' datagrams through the
 * user's own server.
 *
 * On a phone every app's datagrams reach the engine through the tunnel, and
 * with a server of the user's own they leave from there (engine.c,
 * udp_up_ready): calls and games work where the network blocks them (the
 * UAE's WhatsApp calls). A computer's programs send theirs past the system
 * proxy. In Advanced mode the packet layer sees them, and hands each
 * outbound one here: the gate takes it out of the network, sends it to the
 * engine's own SOCKS port as a UDP ASSOCIATE datagram (one association for
 * each of the program's sockets, given the gate's user and password, so the
 * engine sends it through the server and nowhere else), and delivers what
 * comes back to the program as if from the address it went to.
 *
 * Not taken (sent on unchanged): DNS (the DNS gate's), DHCP, the local
 * network's names (mDNS, LLMNR, NetBIOS, SSDP), anything to the local
 * network, loopback, link-local, multicast or broadcast, and the addresses
 * the app names (the server itself, where its relay and a Shadowsocks
 * server's UDP port are: the engine's own datagrams must not come back
 * here). A program whose association cannot be had is left alone for
 * UDPGATE_REST_MS.
 *
 * The packet layer gives the whole IP packet (IPv4, or IPv6 without
 * extension headers) and an opaque blob of its own (WinDivert's address, a
 * queue's ids) that comes back with every packet the gate sends.
 */

#include <stdint.h>

#define UDPGATE_META_MAX 128
#define UDPGATE_FLOWS    64
#define UDPGATE_IDLE_MS  120000
#define UDPGATE_REST_MS  30000
#define UDPGATE_PEND     8
#define UDPGATE_EXCLUDE_MAX 16
#define UDPGATE_PKT_MAX  65575   /* an IPv6 header, a UDP one, 65527 bytes */

/* Deliver a packet: inbound != 0 is one for the program (a reply, from the
 * address it sent to); 0 the program's own sent on unchanged (one the gate
 * held while an association was being asked for, and then could not have).
 * meta is what udpgate_take was given. Called from the gate's threads. */
typedef void (*udpgate_send_fn)(const uint8_t *pkt, int len, const void *meta, int inbound);

/* socks_port: the engine's port on 127.0.0.1; user and pass: the gate's
 * (engine --gate-auth-file). meta_len: the size of the packet layer's blob. */
int  udpgate_start(int socks_port, const char *user, const char *pass, udpgate_send_fn send_fn, int meta_len);
void udpgate_stop(void);
int  udpgate_on(void);

/* The addresses never taken, comma separated (IPv4 or IPv6); replaces the
 * list. The number taken, or -1 for one that is no address. */
int  udpgate_exclude(const char *list);

/* An outbound UDP packet. 1: the gate has it (the original must not go
 * out); 0: send it on now, unchanged. */
int  udpgate_take(const uint8_t *pkt, int len, const void *meta);

/* What the gate did since the engine started, for its stats line. */
unsigned long udpgate_carried(void);
unsigned long udpgate_replies(void);
unsigned long udpgate_passed(void);
int udpgate_flows(void);

/* A udpgate_stats line on stdout, once the gate has been on. */
void udpgate_stats_print(void);

/* ── how the app turns it on ───────────────────────────────────────────────
 * The elevated engine takes no file from its command line (advtask.c), so
 * the app writes F.udpgate next to its other control files (supervise.h):
 *
 *   port=<the engine's SOCKS port>
 *   user=<the gate's user>
 *   pass=<the gate's password>
 *   exclude=<addresses never taken, comma separated; may be empty>
 *
 * one per line, each once, nothing else. Gone again: the gate stops. */
#define UDPGATE_CONF_MAX 2048
typedef struct {
  int  port;
  char user[256], pass[256];
  char exclude[UDPGATE_EXCLUDE_MAX * 48];
} udpgate_conf;

/* 0, or -1 for text that is not exactly that. */
int udpgate_conf_parse(const char *text, int len, udpgate_conf *c);

/* ── the pure parts, for tests ──────────────────────────────────────────── */

typedef struct {
  int      v6;
  uint8_t  src[16], dst[16];   /* IPv4 in the first 4 */
  uint16_t sport, dport;
  int      off, plen;          /* the payload in the packet */
} udpgate_pkt;

/* An IPv4 or IPv6 (no extension headers) UDP packet, whole: 0, or -1. */
int udpgate_parse(const uint8_t *pkt, int len, udpgate_pkt *p);

/* Whether the gate carries it: 1, or 0 (sent on unchanged). */
int udpgate_wanted(const udpgate_pkt *p);

/* A UDP packet from src:sport to dst:dport carrying pay, checksums filled
 * in. Its length, or -1 when it does not fit cap. */
/* The UDP checksum (and an IPv4 header's) filled in again, for a packet the
 * system left that to the network card for. */
void udpgate_checksum(uint8_t *pkt, int len);

int udpgate_build(int v6, const uint8_t *src, uint16_t sport, const uint8_t *dst, uint16_t dport,
                  const uint8_t *pay, int plen, uint8_t *out, int cap);

#endif
