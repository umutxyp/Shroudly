#ifndef SHROUDLY_RAWSCOPE_H
#define SHROUDLY_RAWSCOPE_H

#include <stddef.h>
#include <stdint.h>

/*
 * rawscope — what the Advanced-mode packet engine may touch. Shared by both
 * raw backends (raw_windows.c, raw_linux.c) and tested directly
 * (core/test/test_rawscope.c). Pure: no sockets, no OS packet API.
 *
 * The engine sends decoys, cuts segments, drops QUIC Initials and drops
 * resets. All of that is meant for servers out on the internet. On a shared
 * network (an internet cafe, an office, a dorm) the same tricks aimed at the
 * router or at other machines on the LAN could upset them, so:
 *   - traffic to a local / private / special destination is never changed:
 *     no TCP decoy, cut, seqovl or fakedsplit, no UDP decoys, no QUIC drop;
 *   - an inbound reset is only ever dropped when it comes from a remote
 *     address this engine itself desynced a short while ago. A reset from any
 *     other host passes, whatever it looks like.
 */

/* 1 when the destination must be left alone, 0 when it is a normal internet
 * address. a4 is the 4 address bytes as on the wire, a6 the 16 bytes.
 * IPv4: 0/8, 10/8, 100.64/10 (CGNAT), 127/8, 169.254/16, 172.16/12,
 *       192.168/16, 224/4 (multicast) and 240/4 (reserved + broadcast).
 * IPv6: :: and ::1, fc00::/7 (unique local), fe80::/10 (link-local),
 *       ff00::/8 (multicast), and an IPv4-mapped ::ffff:a.b.c.d by its IPv4
 *       rule. The documentation ranges (192.0.2/24, 198.51.100/24,
 *       203.0.113/24, 2001:db8::/32) are not in the list. */
int rawscope_local4(const uint8_t a4[4]);
int rawscope_local6(const uint8_t a6[16]);

/* ── recently desynced destinations ──────────────────────────────────────
 * A small fixed table of the remote addresses the engine sent decoys or cut
 * segments to, each with the time it last did. A reset is only a candidate
 * for dropping when its source is in here and not older than
 * RAWSCOPE_TOUCH_TTL_MS. A full table reuses its oldest entry. Each backend
 * reads and writes it from its single packet-loop thread only, so it has no
 * lock (the same as the hop-count table in tcpdpi.c). */
#define RAWSCOPE_TOUCH_CAP    256
#define RAWSCOPE_TOUCH_TTL_MS 180000 /* 3 minutes */

void rawscope_touch_reset(void);
/* alen is 4 (IPv4) or 16 (IPv6); anything else is ignored / never touched. */
void rawscope_touch(const uint8_t *addr, int alen, uint64_t now_ms);
int  rawscope_touched(const uint8_t *addr, int alen, uint64_t now_ms);
/* 1 when the address was desynced no more than `ms` ago (and is still in the
 * table), 0 otherwise. */
int  rawscope_touched_within(const uint8_t *addr, int alen, uint64_t now_ms, uint64_t ms);

/* ── servers the decoy hurts ─────────────────────────────────────────────
 * The decoy is a copy of the first segment with the name scrambled, a bad
 * TCP checksum and a TTL that should run out before the server. A server only
 * a few hops away, on a path that does not drop bad checksums, can still get
 * it, take it into the stream and fail the handshake. When that is seen, the
 * server goes into a second table, "no decoy", for RAWSCOPE_NODECOY_TTL_MS:
 * its first segments are still cut (a cut never reaches the server as
 * garbage), but get no decoy, no fakedsplit junk and no seqovl prefix.
 *
 * What counts as "the decoy hurt", on a flow whose first segment carried a
 * decoy less than RAWSCOPE_HURT_WINDOW_MS ago, to a server desynced within
 * that time:
 *   - the server sends a plaintext TLS alert (only possible before the
 *     handshake keys exist);
 *   - the client sends a plaintext TLS alert;
 *   - the client sends a TLS 1.3 encrypted alert (an application_data record
 *     of exactly 19 bytes) as the very next thing after its ClientHello (an
 *     optional 6-byte ChangeCipherSpec in between). The position matters: a
 *     close_notify at the end of a short, healthy connection is the same 19
 *     bytes, but comes after the client's Finished and its requests.
 * Same threading as the touched table: one packet thread, no lock. */
#define RAWSCOPE_NODECOY_CAP     256
#define RAWSCOPE_NODECOY_TTL_MS  600000 /* 10 minutes */
#define RAWSCOPE_FLOW_CAP        256
#define RAWSCOPE_HURT_WINDOW_MS  5000

void rawscope_nodecoy_reset(void);   /* also forgets the decoy flows */
void rawscope_nodecoy_add(const uint8_t *addr, int alen, uint64_t now_ms);
int  rawscope_nodecoy(const uint8_t *addr, int alen, uint64_t now_ms);

/* What the start of a TCP payload is, as far as this goes. A leading complete
 * ChangeCipherSpec record (14 03 0X 00 01 01) is skipped first. The record
 * must be whole in the buffer:
 *   RAWSCOPE_TLS_ALERT      15 03 0X (X <= 4), length 2: a plaintext alert;
 *   RAWSCOPE_TLS_ENC_ALERT  17 03 03, length 19: a TLS 1.3 encrypted alert
 *                           (2-byte alert + content type + 16-byte tag);
 *   RAWSCOPE_TLS_OTHER      anything else (a Finished is 53 bytes or more). */
enum { RAWSCOPE_TLS_OTHER = 0, RAWSCOPE_TLS_ALERT = 1, RAWSCOPE_TLS_ENC_ALERT = 2 };
int rawscope_tls_kind(const uint8_t *p, int len);
/* Bytes of the classified record's start past the payload start: 6 when a
 * ChangeCipherSpec was skipped, else 0. */
int rawscope_tls_skip(const uint8_t *p, int len);

/* The sequence number right after a first segment's TLS record: seq + 5 +
 * the record length when the payload starts with a handshake record header
 * (the ClientHello may go on in later segments), else seq + plen. */
uint32_t rawscope_tls_next_seq(uint32_t seq, const uint8_t *p, int plen);

/* A first segment on this flow carried a decoy. raddr/rport are the server,
 * lport the client's port, next_seq from rawscope_tls_next_seq. */
void rawscope_decoy_sent(const uint8_t *raddr, int alen, uint16_t rport, uint16_t lport,
                         uint32_t next_seq, uint64_t now_ms);
/* Look at a client -> server payload (seq: its TCP sequence number) or a
 * server -> client payload on a flow. Returns 1 when it shows the decoy hurt:
 * the server is then in the no-decoy table, RAWSCOPE_DECOY_HURT is counted
 * and the flow is forgotten (one count per flow). 0 otherwise. */
int rawscope_decoy_hurt_out(const uint8_t *raddr, int alen, uint16_t rport, uint16_t lport,
                            uint32_t seq, const uint8_t *p, int plen, uint64_t now_ms);
int rawscope_decoy_hurt_in(const uint8_t *raddr, int alen, uint16_t rport, uint16_t lport,
                           const uint8_t *p, int plen, uint64_t now_ms);

/* ── plain web servers (port 80) ─────────────────────────────────────────
 * A plain http:// request gets the decoy and the cut as well, each one, on a
 * kept connection too. There is no handshake to fail and no alert to see: a
 * server or a provider's own cache (one a few hops away, which many big
 * downloads come from) that takes the decoy in, or cannot put the parts
 * together, answers "400 Bad Request" or not at all, and the program behind
 * it gives up after a minute (issue #183, a Microsoft Store game). So:
 *   - "400" right after a decoyed request puts the server in the no-decoy
 *     table (rawscope_http_hurt_in);
 *   - a request the TCP stack sends again, unanswered, goes the next milder
 *     way each time: decoy and cut, then the cut alone, then exactly as the
 *     program wrote it. A way that worked where the milder start had failed
 *     (the same connection goes on to its next request, or it is not sent
 *     again for RAWSCOPE_HTTP_CALM_MS and the server is asked on another
 *     connection) is used for that server at once for RAWSCOPE_HTTP_TTL_MS.
 * A server that answers is never treated differently from before. */
#define RAWSCOPE_HTTP_CAP     256
#define RAWSCOPE_HTTP_TTL_MS  600000 /* 10 minutes, renewed while in use */
#define RAWSCOPE_HTTP_CALM_MS 3000   /* not sent again for this long: it got through */
enum { RAWSCOPE_HTTP_USUAL = 0, RAWSCOPE_HTTP_CUT = 1, RAWSCOPE_HTTP_ASIS = 2 };

void rawscope_http_reset(void);
/* A plain request about to go out (lport the client's port, seq its sequence
 * number): the way it is to go. A server in the no-decoy table starts at
 * RAWSCOPE_HTTP_CUT. */
int  rawscope_http_way(const uint8_t *raddr, int alen, uint16_t lport, uint32_t seq, uint64_t now_ms);
/* A payload from port 80: 1 when it is a "400" to a request that carried the
 * decoy less than RAWSCOPE_HURT_WINDOW_MS ago (counted as RAWSCOPE_DECOY_HURT). */
int  rawscope_http_hurt_in(const uint8_t *raddr, int alen, uint16_t lport,
                           const uint8_t *p, int plen, uint64_t now_ms);

/* ── servers the usual way did not open ──────────────────────────────────
 * The usual first segment (one decoy, then the real one cut) gets most
 * servers through. Where it does not, a filter that drops silently (as
 * Rostelecom's did for YouTube's video servers) lets nothing come back, and
 * the client's TCP stack sends the same first segment again after its
 * retransmission timeout: the same server, the same ports, the same sequence
 * number. That is the sign used here. Such a server goes into a third table,
 * "escalate", for RAWSCOPE_ESCALATE_TTL_MS, and while it is there its first
 * segments go the stronger way (tcpdpi_build_strong4): the retransmission
 * itself, so the connection that was stuck gets a second chance, and every
 * new connection's.
 *
 * Each time the same first segment goes out again, it goes the other way
 * from the last time: the usual way, then the stronger one, then the usual
 * one again, and so on. A resend after the stronger way takes the server out
 * of the table again (the usual way may be what it needs, and the stronger
 * way did not get an answer either); a resend after the usual way puts it
 * back. So a server wrongly taken in (its first segment resent for another
 * reason: a tail-loss probe of a TCP stack while a slow server thinks, a
 * lost answer) and that the stronger way does not suit (a firewall in front
 * of it that drops a segment starting that far behind the window) costs one
 * connection one resend, never more: no connection is ever left with only
 * the stronger way.
 *
 * Only a first segment that carried the decoy counts, and only one the
 * backend could send the stronger way (a TLS ClientHello to port 443, in the
 * default decoy mode, without tlsrec: the caller checks that before calling).
 * A server in the no-decoy table never escalates: the decoy upsets it, and
 * the stronger way is more decoys. A server never seen to resend keeps the
 * usual way exactly as before: nothing here changes what is sent to it.
 *
 * First segments are remembered by flow for RAWSCOPE_RETX_WINDOW_MS (a TCP
 * stack resends an unanswered one within a few seconds; a later one with the
 * same numbers is another connection reusing the port). Same threading as
 * the other tables: one packet thread, no lock. */
#define RAWSCOPE_ESCALATE_CAP     256
#define RAWSCOPE_ESCALATE_TTL_MS  600000 /* 10 minutes, renewed while in use */
#define RAWSCOPE_FIRST_CAP        256
#define RAWSCOPE_RETX_WINDOW_MS   15000

void rawscope_escalate_reset(void);  /* also forgets the first segments */
void rawscope_escalate_add(const uint8_t *addr, int alen, uint64_t now_ms);
void rawscope_escalate_drop(const uint8_t *addr, int alen);
int  rawscope_escalated(const uint8_t *addr, int alen, uint64_t now_ms);

/* A first segment, raddr/rport the server, lport the client's port, seq its
 * sequence number; decoy is 0 when the server is in the no-decoy table.
 * Notes it, and returns 1 when it is to go the stronger way, 0 for the usual
 * way:
 *   - a new first segment: 1 while the server is in the escalate table
 *     (renewed then), else 0;
 *   - the same segment going out again: the other way from its last time.
 *     After the usual way the server is put in the table (RAWSCOPE_ESCALATED
 *     counted, once per flow); after the stronger way it is taken out.
 * Returns 0, and notes nothing, when decoy is 0. */
int  rawscope_escalate_first(const uint8_t *raddr, int alen, uint16_t rport, uint16_t lport,
                             uint32_t seq, int decoy, uint64_t now_ms);

/* 1 when this flow's first segment (raddr/rport the server, lport the
 * client's port, seq its sequence number) went the stronger way at some
 * point in the last RAWSCOPE_RETX_WINDOW_MS. Its bytes may have reached the
 * server cut that way, so a resend of it must not be framed anew (tlsrec:
 * a grown record would no longer match what the server holds). */
int  rawscope_first_went_strong(const uint8_t *raddr, int alen, uint16_t rport, uint16_t lport,
                                uint32_t seq, uint64_t now_ms);

/* Servers the app says cut a connection after its handshake was answered
 * (the engine's "cut_addr": a stall or a reset once data had come, the way
 * Russia's filter ends a connection after its first 16 to 20 KB; the decoy
 * that the filter takes for the connection's own ClientHello is what keeps
 * it from doing so, zapret's ALT strategies). Such a server goes into the
 * escalate table as one whose first segment went out again does, so its
 * next connections go the stronger way; the same safety holds (a resend
 * after the stronger way takes it out again).
 *
 * rawscope_escalate_request may be called from any one other thread (the
 * supervisor reading the app's file), rawscope_escalate_drain only from the
 * packet thread, which owns the tables: a small single-producer,
 * single-consumer queue between them; when it is full a request is dropped
 * (the app asks again at the next cut). IPv4 only, as the stronger way is. */
#define RAWSCOPE_REQ_CAP 64
void rawscope_escalate_request(const uint8_t addr4[4]);
int  rawscope_escalate_drain(uint64_t now_ms);   /* returns how many were taken in */
/* The app's file (supervise.h, F.escalate): buf[0..len) holds lines; each
 * complete one that is a dotted IPv4 address and nothing else is requested
 * (rawscope_escalate_request), any other is skipped. Returns how many bytes
 * were consumed: up to and including the last newline. */
int  rawscope_escalate_lines(const char *buf, int len);

/* ── the TLS record in two: for whom ─────────────────────────────────────
 * tlsrec sends a ClientHello in two TLS records, for a filter that puts the
 * stream back together and then reads the name in one record (issue #48). It
 * is legal, and most servers take it, but not all: of 245 well-known names
 * tried (2026-12), 45 did not, among them every Microsoft and Xbox sign-in,
 * Outlook, Teams, OneDrive, Windows Update and the big banks. Some answer
 * with an alert, some close, some acknowledge it and then never say a word.
 * With every ClientHello cut (2.7.2 to 2.7.21) a program outside the app's
 * proxy could not reach them at all while Advanced mode ran (issue #183).
 *
 * So a record is cut in two only for a name that needs it:
 *   - one of the services networks block (families.h), from its first
 *     connection on;
 *   - a name this network was seen to stop: a reset before any answer
 *     (rawscope_rec_reset), or the same part of a ClientHello sent three
 *     times unanswered. Not only its first segment: a browser's takes two,
 *     and a filter that puts the stream back together lets the first one
 *     through (the server acknowledges it) and stops the one that completes
 *     the name's record. Its next connections go in two records, before the
 *     stronger way is tried.
 * Any other name keeps its one record, with the decoy and the TCP cut as
 * ever. A name whose two records come to nothing (an alert to a hello
 * without a decoy, a close or a reset with nothing said, silence for
 * RAWSCOPE_REC_QUIET_MS after the server acknowledged all of it, three sends
 * unanswered) goes back to one record for RAWSCOPE_REC_WHOLE_MS, unless
 * two records opened it in the last RAWSCOPE_REC_TOOK_MS: then it was a bad
 * moment, not the server. If the network stops the one record too, it is two
 * again: neither is ever final.
 *
 * By name, not by address: these servers sit on addresses that change from
 * one question to the next. ways: 0 whole, 1 in two (a service of the list),
 * 2 in two (this network stopped it whole). Numbers are the client's own
 * (before any shift). The packet thread's alone on Linux; on Windows the
 * grown connections' hook calls in as well: under one lock there. */
#define RAWSCOPE_REC_CAP       256
#define RAWSCOPE_REC_FLOWS     256
#define RAWSCOPE_REC_SPLIT_MS  43200000  /* 12 hours, renewed each time it opens */
#define RAWSCOPE_REC_WHOLE_MS  1800000   /* 30 minutes */
#define RAWSCOPE_REC_TOOK_MS   600000    /* 10 minutes */
#define RAWSCOPE_REC_QUIET_MS  1500
enum { RAWSCOPE_REC_WHOLE = 0, RAWSCOPE_REC_LISTED = 1, RAWSCOPE_REC_STOPPED = 2 };

void rawscope_rec_reset_all(void);
/* A name of the services networks block (families.h), or under one. */
int  rawscope_rec_listed(const char *name);
/* A ClientHello for `name` about to go out: how its record is to go. seq and
 * ack are its segment's numbers, end the number right after its record
 * (rawscope_tls_next_seq). Also where an earlier connection to the name that
 * got no answer is noticed, and this one's own third send. */
int  rawscope_rec_way(const uint8_t *raddr, int alen, uint16_t lport, uint32_t seq, uint32_t ack,
                      uint32_t end, const char *name, uint64_t now_ms);
/* Any segment with data the client sends to port 443, with its own numbers
 * (before any shift): the later parts of a ClientHello, sent again and again
 * while the server has said nothing (ack is still the one the first part
 * went out with), are the word on it as the first part is. */
void rawscope_rec_sent(const uint8_t *raddr, int alen, uint16_t lport, uint32_t seq, uint32_t ack, uint64_t now_ms);
/* That ClientHello's record went in two (decoy: a decoy went ahead of it). */
void rawscope_rec_cut(const uint8_t *raddr, int alen, uint16_t lport, int decoy, uint64_t now_ms);
/* It was sent again, in two as before. */
void rawscope_rec_again(const uint8_t *raddr, int alen, uint16_t lport, uint32_t seq, uint64_t now_ms);
/* A segment from the server on a connection whose record went in two: its
 * acknowledgement (as the client knows the numbers), its payload, fin. */
void rawscope_rec_back(const uint8_t *raddr, int alen, uint16_t lport, uint32_t ack,
                       const uint8_t *p, int plen, int fin, uint64_t now_ms);
/* A reset from the server's side (or a filter's), seq its number: before any
 * answer it is the word on how the ClientHello went. */
void rawscope_rec_reset(const uint8_t *raddr, int alen, uint16_t lport, uint32_t seq, uint64_t now_ms);
/* The program ended the connection. */
void rawscope_rec_over(const uint8_t *raddr, int alen, uint16_t lport, uint64_t now_ms);

/* ── counters ────────────────────────────────────────────────────────────
 * Bumped by the packet thread, read by whoever reports them (the supervise
 * thread at stop), so they are atomic. */
enum {
  RAWSCOPE_DESYNCED = 0, /* first segments to a remote server that got the decoy / cut */
  RAWSCOPE_SKIPPED,      /* packets the engine would have changed, left alone: local destination */
  RAWSCOPE_RST_DROPPED,  /* injected-looking resets dropped (from a desynced server) */
  RAWSCOPE_RST_PASSED,   /* injected-looking resets let through (from anywhere else) */
  RAWSCOPE_NODECOY,      /* first segments cut but sent without a decoy (no-decoy table) */
  RAWSCOPE_DECOY_HURT,   /* times a decoy was seen to break a handshake */
  RAWSCOPE_UDP_SEEN,     /* UDP datagrams the packet loop was handed (the kernel
                          * pre-filter keeps a call's own datagrams out) */
  RAWSCOPE_UDP_DECOYS,   /* decoy datagrams sent ahead of voice / STUN requests */
  RAWSCOPE_QUIC_DROPPED, /* QUIC Initials dropped so the browser takes TCP */
  RAWSCOPE_DNS_ANSWERED, /* other programs' DNS questions answered from encrypted DNS (dnsgate.h) */
  RAWSCOPE_DNS_PASSED,   /* ... and sent on to their own server unchanged */
  RAWSCOPE_GROWN,        /* ClientHellos whose TLS record was split (tlsrec, #48) */
  RAWSCOPE_DECOY_NAMED,  /* decoys that carried a name the network allows (--decoy-name) */
  RAWSCOPE_ESCALATED,    /* flows whose decoyed first segment went out again unanswered */
  RAWSCOPE_STRONG,       /* first segments sent the stronger way (tcpdpi_build_strong4) */
  RAWSCOPE_STRONG_TS,    /* ... of them, with "ts" decoys (the flow carried timestamps) */
  RAWSCOPE_CUT_ASKED,    /* servers taken into the escalate table because the app saw them cut */
  RAWSCOPE_GROW_SPLIT,   /* ClientHellos tlsrec left as they were: already in several records */
  RAWSCOPE_GROW_OWN,     /* ClientHellos tlsrec left as they were: the app's own engine's connection */
  RAWSCOPE_TCP_SEEN,     /* TCP segments the packet loop was handed (what the kernel queued) */
  RAWSCOPE_GROW_SEEN,    /* Windows: segments of grown connections on their own hook */
  RAWSCOPE_HTTP_MILDER,  /* plain requests sent again a milder way, unanswered before */
  RAWSCOPE_GROW_AGAIN,   /* a grown first segment, or a part of it, sent again the same way */
  RAWSCOPE_BIG,          /* first segments larger than a packet, cut into packets (tcpdpi_build_big4) */
  RAWSCOPE_REC_NEEDED,   /* names this network stopped whole: in two records from then on */
  RAWSCOPE_REC_REFUSED,  /* names whose two records came to nothing: whole again */
  RAWSCOPE_NCOUNTERS
};
void          rawscope_count(int which);
unsigned long rawscope_counter(int which);
void          rawscope_counters_reset(void);

/* The counters as one status line, without a newline:
 *   {"type":"raw_stats","desynced":N,"skipped":N,"rst_dropped":N,"rst_passed":N,
 *    "nodecoy":N,"decoy_hurt":N,"udp_seen":N,"udp_decoys":N,"quic_dropped":N,
 *    "dns_answered":N,"dns_passed":N,"grown":N,"decoy_named":N,
 *    "escalated":N,"strong":N,"strong_ts":N,"cut_asked":N,"grow_split":N,"grow_own":N,
 *    "tcp_seen":N,"grow_seen":N,"http_milder":N,"grow_again":N,
 *    "big":N,"rec_needed":N,"rec_refused":N}
 * ("desynced" counts every first segment the engine cut or decoyed, the
 * no-decoy and the stronger ones included.)
 * Returns its length, or 0 when it does not fit cap. */
int  rawscope_stats_json(char *buf, size_t cap);
/* Print that line to stdout (the status file when the engine is elevated). */
void rawscope_stats_print(void);

#endif
