#ifndef SHROUDLY_TCPDPI_H
#define SHROUDLY_TCPDPI_H

#include <stddef.h>
#include <stdint.h>

/*
 * tcpdpi — packet-layer DPI-evasion helpers shared by the Advanced-mode raw
 * backends (raw_windows.c, raw_linux.c) and verified directly by the unit tests
 * (core/test/test_tcpdpi.c). Everything here is pure and platform-independent:
 * it reads and writes plain byte buffers holding IPv4/IPv6 + TCP headers,
 * computes the Internet checksums itself, and keeps one small bounded table of
 * measured hop counts. No sockets, no privileges, no OS packet API — so the
 * exact code the backends run at the packet layer is what the tests exercise,
 * on every platform the engine builds for.
 *
 * These are the techniques GoodbyeDPI and zapret use and that users on Türk
 * Telekom, Turkcell and Superonline rely on, wired conservatively: the decoys
 * built here always carry a deliberately bad TCP checksum (and a low TTL), so
 * even if a TTL estimate is wrong the server's stack drops the junk — the real
 * payload is only ever carried by the real, good-checksum segments.
 */

/* ───────── injected-RST classifier (GoodbyeDPI -p, "passive DPI") ─────────
 * Censors such as Türk Telekom and Turkcell inject a forged TCP RST to tear
 * down a blocked TLS/HTTP connection. A forged RST is recognised, kept as
 * narrow as the reference tools keep it, by ALL of:
 *   - the TCP RST flag is set (covers RST and RST+ACK),
 *   - the segment carries no TCP payload,
 *   - the source port is 80 or 443 (a monitored flow),
 *   - IPv4: the IP ID is in [0, TCPDPI_INJ_RST_IPID_MAX] — the small range the
 *           reference tools key on. A real server's reset normally carries a
 *           per-connection ID well above this window, BUT there is one genuine
 *           exception: Linux sends its socket-less resets (connection-refused
 *           to a closed port, resets of a flow whose socket is already gone)
 *           with DF set, and ip_select_ident_segs() then writes IP ID 0. So the
 *           exact fingerprint "DF set AND IP ID 0" is treated as a real reset
 *           and KEPT — otherwise a connect() to a closed 80/443 port would hang
 *           on its own timeout instead of failing fast. The trade-off is one
 *           false negative (a forged RST that also sets DF with IP ID 0 is let
 *           through); it fails safe, a dropped connection, never a swallowed one.
 *   - IPv6: the flow label is zero. (This v6 path is wired on Windows, where
 *           WinDivert queues both families; the Linux NFQUEUE backend queues
 *           IPv4 only, as GoodbyeDPI's passive RST drop also does.)
 * The caller only ever consults this for inbound segments whose source port is
 * 80 or 443, and drops a match only when its source is a server the engine
 * recently desynced (rawscope_touched in rawscope.h): a reset from any other
 * host passes. The constant is the exact rule, documented in one place. */
#define TCPDPI_INJ_RST_IPID_MAX 0x0F

/* pkt/len is one complete inbound IPv4 (…_rst4) or IPv6 (…_rst6) packet.
 * Returns 1 when it matches the injected-RST signature (the caller drops it),
 * 0 otherwise (the caller re-injects it unchanged). */
int tcpdpi_is_injected_rst4(const uint8_t *pkt, int len);
int tcpdpi_is_injected_rst6(const uint8_t *pkt, int len);

/* ───────── measured decoy TTL (GoodbyeDPI/zapret autottl) ─────────
 * Hop distance to the server from an inbound SYN-ACK's TTL / hop limit. Hosts
 * start the field at one of 64, 128 or 255 and every router decrements it, so
 * the distance is the initial value minus what arrived. Returns the hop count
 * (>= 1), or 0 when the value is in none of the three recognised bands
 * (unmeasurable — the caller then keeps the fixed configured decoy TTL). */
int tcpdpi_hops_from_ttl(int ttl);

/* Decoy TTL for a path `nhops` long: nhops - margin, floored at `min_ttl` (and
 * never below 1), so the decoy dies one or more hops before the server. */
int tcpdpi_decoy_ttl(int nhops, int margin, int min_ttl);

/* Bounded, self-expiring per-destination table of measured hop counts, keyed by
 * the server's IPv4 address (network byte order). Written when its SYN-ACK is
 * seen, read when its ClientHello is about to be faked. Used only from the
 * backend's single packet-loop thread, so no locking. */
#define TCPDPI_HOPS_CAP     512    /* at most this many destinations remembered */
#define TCPDPI_HOPS_TTL_MS  120000 /* an entry older than this is ignored/reused */
void tcpdpi_hops_reset(void);
void tcpdpi_hops_put(uint32_t ip_be, int hops, uint64_t now_ms);
int  tcpdpi_hops_get(uint32_t ip_be, uint64_t now_ms); /* 0 if absent/expired */

/* ───────── raw IPv4 TCP segment builders ─────────
 * Each writes one complete IPv4 + TCP segment into dst (capacity dstcap) from a
 * header template (the captured packet's IP and TCP headers) plus new fields,
 * and fills in the IPv4 total length, the IP ID, the IPv4 header checksum and
 * the TCP checksum. With bad_tcp_csum != 0 the TCP checksum is deliberately
 * inverted so the destination drops the segment (a decoy the DPI still ingests
 * but the server never accepts). ihl and tcphl are the header lengths in bytes.
 * Return the segment length, or 0 on any error (bad lengths, capacity) — never
 * a partially written buffer. */

/* A copy of the headers carrying payload[0,seg_len) at sequence `seq` with IP
 * TTL `ttl` and IP id `ip_id`. Used for the real split parts and the fakes. */
int tcpdpi_build_segment4(uint8_t *dst, size_t dstcap,
                          const uint8_t *ip_tmpl, int ihl,
                          const uint8_t *tcp_tmpl, int tcphl,
                          uint16_t ip_id, uint32_t seq, int ttl,
                          const uint8_t *payload, int seg_len,
                          int bad_tcp_csum);

/* seqovl (zapret split-seqovl): the real first segment, but its sequence number
 * moved back by `overlap` and `overlap` `pattern` bytes prepended to the
 * payload. The server discards the out-of-window prefix and keeps
 * real[0,real_len); the DPI reads the pattern bytes first. Good checksum,
 * normal TTL. `overlap` must be in [1, seq] and the result must fit dstcap. */
int tcpdpi_build_seqovl4(uint8_t *dst, size_t dstcap,
                         const uint8_t *ip_tmpl, int ihl,
                         const uint8_t *tcp_tmpl, int tcphl,
                         uint16_t ip_id, uint32_t seq, int ttl,
                         const uint8_t *real, int real_len,
                         int overlap, uint8_t pattern);

/* fakedsplit / fakeddisorder: the real payload split at `split_pos` into two
 * real segments, with one low-TTL junk fake at the split boundary mixed in.
 *   disorder == 0 (fakedsplit)   : real[0,split) , fake@split , real[split,n)
 *   disorder != 0 (fakeddisorder): real[split,n), fake@0     , real[0,split)
 * The real segments carry `ttl` and a good checksum; the one fake carries
 * `fake_ttl`, `pattern` junk and a bad TCP checksum, so it can never be
 * accepted by the server however the TTL lands. Fills segs[0..2] and *nsegs
 * (always 3), each a complete IPv4+TCP segment. Returns 1, or 0 on error. */
typedef struct {
  uint8_t data[2048];
  int     len;
  int     is_fake; /* 1 for the low-TTL junk segment */
} tcpdpi_seg;

int tcpdpi_build_fakedsplit4(tcpdpi_seg segs[3], int *nsegs,
                             const uint8_t *ip_tmpl, int ihl,
                             const uint8_t *tcp_tmpl, int tcphl,
                             uint16_t ip_id, uint32_t seq, int ttl,
                             const uint8_t *real, int real_len,
                             int split_pos, int fake_ttl, uint8_t pattern,
                             int disorder);

/* ───────── cutting the real first segment (zapret multisplit / multidisorder) ─────────
 * The plain decoy goes first and the real ClientHello after it. Sent whole, a
 * filter the decoy does not fool reads the whole name in one segment; programs
 * that ignore the proxy (and so get none of its techniques) stay blocked that
 * way. Cut, no segment carries the name a filter matches on.
 *
 * tcpdpi_split_points: where to cut a payload whose SNI / Host value is
 * payload[host_off, host_off+host_len): one byte into the name, and in the
 * middle of its second-level label ("dis|cord" in
 * remote-auth-gateway.discord.gg; the middle of the whole name when there is
 * no such label). Fills cuts[] ascending and distinct, each in (0, plen), and
 * returns how many (0 when there is no usable name: the caller sends the
 * payload whole). */
int tcpdpi_split_points(const uint8_t *payload, int plen, int host_off, int host_len, int cuts[2]);

/* The real payload as ncuts+1 real segments cut at cuts[0..ncuts) (ascending,
 * in (0, real_len)), each with `ttl` and a good checksum and the sequence
 * number of its first byte. reverse == 0: in order; reverse != 0: last first
 * (the receiver puts them back in order; a filter that does not, never sees the
 * name). Fills segs[] and *nsegs in the order to send. Returns 1, or 0 on any
 * error (the caller sends the payload whole). */
int tcpdpi_build_multisplit4(tcpdpi_seg segs[3], int *nsegs,
                             const uint8_t *ip_tmpl, int ihl,
                             const uint8_t *tcp_tmpl, int tcphl,
                             uint16_t ip_id, uint32_t seq, int ttl,
                             const uint8_t *real, int real_len,
                             const int *cuts, int ncuts, int reverse);

/* ───────── splitting the TLS record itself (zapret tlsrec, GoodbyeDPI -r) ─────────
 * The cut above is a TCP one: it puts the name across two TCP segments. A DPI
 * that reassembles the TCP stream before it looks (as some do, Türkiye's
 * Superonline among them, issue #48) reads the whole name back out of the
 * segments and blocks it anyway. The proxy gets past such a filter by splitting
 * the TLS record, not the TCP stream: the ClientHello becomes two TLS records,
 * each a valid record of its own, with the name across the boundary. Rebuilt
 * from the stream, the handshake is identical; but a filter that matches the
 * name inside one record never sees it whole. This is the single technique the
 * engine's proxy tries first (tlsrec-sni-mid), done here at the packet layer so
 * every program gets it, proxy-aware or not.
 *
 * `real` is the outbound first-payload TCP segment, which must begin with a
 * complete TLS record (real[0]==0x16, and 5 + record-length <= real_len).
 * `cut` is a byte offset into `real` (as tcpdpi_split_points returns), which
 * must fall strictly inside that record's body (5 < cut < 5 + record_len). The
 * record is split there into two records; any bytes of `real` after the first
 * record are kept, unchanged, after the second. One TCP segment is written to
 * dst at `seq`, good checksum, TTL `ttl`. It is five bytes longer than `real`
 * (the second record's own 5-byte header), so the sender's later bytes on this
 * connection sit five behind what the server now expects: the caller shifts
 * them with the sequence-translation table below. Returns the segment length,
 * or 0 on any error (the caller then sends `real` unchanged). */
/* 1 when the payload starts with a ClientHello whose first TLS record holds
 * the whole handshake message, as a TLS library sends it; 0 for anything
 * else, and for a ClientHello already split into several records (the
 * engine's own tlsrec techniques: splitting it again at the packet layer is
 * left alone). */
int tcpdpi_hello_one_record(const uint8_t *p, int len);

int tcpdpi_build_tlsrec4(uint8_t *dst, size_t dstcap,
                         const uint8_t *ip_tmpl, int ihl,
                         const uint8_t *tcp_tmpl, int tcphl,
                         uint16_t ip_id, uint32_t seq, int ttl,
                         const uint8_t *real, int real_len, int cut);

/* The same split, emitted as two TCP segments cut at the record boundary:
 * record 1 at `seq`, then record 2 (and any trailing bytes) at seq + its length.
 * Each segment is no larger than `real`, so growing the stream by five bytes can
 * never push a segment past the path MTU (one combined segment could), and the
 * two records travel in separate segments. Fills segs[0..1] and *nsegs (2).
 * Returns 1, or 0 on any error (the caller then sends `real` unchanged). The
 * connection still grows by TCPDPI_TLSREC_GROWTH overall, tracked as below. */
int tcpdpi_build_tlsrec_pair(tcpdpi_seg segs[2], int *nsegs,
                             const uint8_t *ip_tmpl, int ihl,
                             const uint8_t *tcp_tmpl, int tcphl,
                             uint16_t ip_id, uint32_t seq, int ttl,
                             const uint8_t *real, int real_len, int cut);

/* The extra bytes tcpdpi_build_tlsrec4 adds (one TLS record header). */
#define TCPDPI_TLSREC_GROWTH 5

/* ───────── a first segment larger than a packet ─────────
 * Windows hands a program's first bytes over as one "segment" however long
 * they are when the network card cuts them up itself (large send offload):
 * a ClientHello with a post-quantum key share, as Chrome, Edge, Discord and
 * every other Chromium program sends, is about 1,750 bytes. The builders
 * above make one packet each and refuse it, so such a ClientHello used to go
 * out exactly as it was, name and all. These cut it into packets of at most
 * TCPDPI_BIG_CHUNK bytes of payload as well (it fits a PPPoE line and a
 * phone's tunnel).
 *   tcpdpi_build_big4: the real payload, cut at cuts[0..ncuts) (ascending)
 *     and wherever a packet is full; with rec_cut > 0 the TLS record split
 *     there instead (tcpdpi_build_tlsrec_pair; the stream grows by
 *     TCPDPI_TLSREC_GROWTH) and cuts[] not used. reverse: last part first.
 *   tcpdpi_build_big_decoy4: a decoy as long, the same way, with a bad
 *     checksum and the decoy's TTL.
 * Return 1, or 0 on any error (nothing is to be sent then). */
#define TCPDPI_BIG_CHUNK 1360
#define TCPDPI_BIG_MAX   8192
#define TCPDPI_BIG_SEGS  12
int tcpdpi_build_big4(tcpdpi_seg *segs, int cap, int *nsegs,
                      const uint8_t *ip_tmpl, int ihl, const uint8_t *tcp_tmpl, int tcphl,
                      uint16_t ip_id, uint32_t seq, int ttl, const uint8_t *real, int real_len,
                      const int *cuts, int ncuts, int rec_cut, int reverse);
int tcpdpi_build_big_decoy4(tcpdpi_seg *segs, int cap, int *nsegs,
                            const uint8_t *ip_tmpl, int ihl, const uint8_t *tcp_tmpl, int tcphl,
                            uint16_t ip_id, uint32_t seq, int ttl, const uint8_t *decoy, int decoy_len);

/* Recompute the IPv4 and TCP checksums of a complete IPv4+TCP segment in place
 * (good checksums), after its sequence or acknowledgement number was changed by
 * the sequence translation below. `len` is the whole packet, `ihl` the IPv4
 * header length in bytes. */
void tcpdpi_refresh_csum4(uint8_t *pkt, int len, int ihl);

/* ───────── sequence-number translation for a grown connection ─────────
 * Splitting the TLS record adds TCPDPI_TLSREC_GROWTH bytes to the one segment,
 * so from that point every byte the client sends is five earlier in the stream
 * than the byte the server now acknowledges. For the rest of the connection the
 * backend must add the growth to the sequence number of each later outbound
 * segment, and take it back off the acknowledgement number of each inbound one,
 * so both stacks stay in step. This small table remembers, per connection (its
 * four-tuple, addresses and ports in network byte order), the growth and the
 * sequence at which it began.
 *
 * It is not locked: Linux reads and writes it from its single packet-loop
 * thread; Windows, which reads grown connections' packets on a second thread
 * too, holds its own lock around every call. Entries live until the connection's
 * RST is seen, or a new SYN on its ports (the backend calls _end then), or, as a
 * backstop for a connection whose close is never seen, until
 * TCPDPI_XLATE_TTL_MS of silence. After a FIN (_fin) an entry lives on for
 * TCPDPI_XLATE_FIN_MS of silence, TCPDPI_XLATE_DONE_MS once both sides have
 * sent theirs: until then the other side may still have a whole download to
 * send, and what was lost on the way comes after the FIN. Forgotten at the
 * first FIN, those segments carried acknowledgements the client had never
 * reached (five bytes on), it dropped them, and the end of an answer never
 * arrived. The table is sized for many
 * concurrent long-lived connections (a Discord gateway socket lasts hours);
 * when it is nonetheless full of live entries, _begin returns 0 and the caller
 * does not split that connection's record rather than ever corrupt another. */
#define TCPDPI_XLATE_CAP     4096
#define TCPDPI_XLATE_TTL_MS  (6 * 3600 * 1000) /* a long-lived socket, untouched */
#define TCPDPI_XLATE_FIN_MS  60000             /* half closed: the other side may still send */
#define TCPDPI_XLATE_DONE_MS 5000              /* closed both ways: the last segments, sent again */

void tcpdpi_xlate_reset(void);

/* A connection grew by `growth` bytes at outbound sequence `at_seq`. Returns 1
 * if remembered (the caller may send the grown segment), 0 if the table is full
 * of live connections (the caller must not grow this one). Refreshing an
 * existing four-tuple always succeeds. */
int  tcpdpi_xlate_begin(uint32_t saddr, uint32_t daddr, uint16_t sport, uint16_t dport,
                        uint32_t at_seq, int growth, uint64_t now_ms);

/* The record split behind that growth, so that the first segment, or any part
 * of it, can go out again the same way: `first` is the sequence number of the
 * ClientHello's first byte, `rec` the ClientHello as the program sent it (its
 * first 5 bytes are read), `cut` where its record was split (at_seq of _begin
 * is then first + cut: the five bytes stand exactly there). */
void tcpdpi_xlate_record(uint32_t saddr, uint32_t daddr, uint16_t sport, uint16_t dport,
                         uint32_t first, const uint8_t *rec, int cut);

/* An outbound payload of a grown connection that holds the split, or a byte
 * of the first record's length: something of the first segment sent again (all
 * of it, or only what the server has not acknowledged). Written to `out` as it
 * has to go: the record's length put right, the second record's header in its
 * place. It goes out at the segment's own sequence number, not shifted. *at is
 * where the second record starts in it (0: at its start, or not in it).
 * Returns its length (at most cap; what does not fit is left out, the client
 * sends it again), or 0 when the payload is no such one. */
int  tcpdpi_xlate_again(uint32_t saddr, uint32_t daddr, uint16_t sport, uint16_t dport,
                        uint32_t seq, const uint8_t *payload, int plen,
                        uint8_t *out, int cap, int *at, uint64_t now_ms);

/* Adjust an outbound segment's sequence `*seq` for its connection: += growth
 * when the segment is at or after where the growth began. Returns 1 if changed.
 * A matching entry's age is refreshed. */
int  tcpdpi_xlate_out(uint32_t saddr, uint32_t daddr, uint16_t sport, uint16_t dport,
                      uint32_t *seq, uint64_t now_ms);

/* Adjust an inbound segment's acknowledgement `*ack` for its connection: -=
 * growth when the server is acknowledging bytes past where the growth began
 * (back to where it began when it is somewhere inside the grown bytes).
 * The four-tuple is the inbound one (server -> client); it is matched against
 * the stored outbound tuple reversed. Returns 1 if changed. */
int  tcpdpi_xlate_in(uint32_t saddr, uint32_t daddr, uint16_t sport, uint16_t dport,
                     uint32_t *ack, uint64_t now_ms);

/* 1 when the connection (its outbound four-tuple) grew and is remembered. */
int  tcpdpi_xlate_has(uint32_t saddr, uint32_t daddr, uint16_t sport, uint16_t dport);

/* The server's selective acknowledgements (TCP option 5) in an inbound
 * segment: the blocks past where the growth began brought back by it, as the
 * acknowledgement is. tcp is the whole TCP header, tcphl its length. Returns 1
 * if changed (the checksum is then the caller's to redo). The four-tuple is
 * the inbound one. */
int  tcpdpi_xlate_sack(uint32_t saddr, uint32_t daddr, uint16_t sport, uint16_t dport,
                       uint8_t *tcp, int tcphl);

/* A FIN went by (outbound: 1 the client's, 0 the server's), by the outbound
 * four-tuple: the entry ends soon after (above), not now. */
void tcpdpi_xlate_fin(uint32_t saddr, uint32_t daddr, uint16_t sport, uint16_t dport,
                      int outbound, uint64_t now_ms);

/* Forget a connection (its RST was seen, or a new one takes its ports), by its
 * outbound four-tuple. */
void tcpdpi_xlate_end(uint32_t saddr, uint32_t daddr, uint16_t sport, uint16_t dport);

/* How many connections are currently remembered (for the raw_stats line). */
int  tcpdpi_xlate_live(uint64_t now_ms);

/* The source ports of the remembered connections (as stored), each once, in
 * ascending order: up to `cap` of them written to `out`. Returns how many
 * distinct ports there are, which may be more than `cap` (the caller then
 * cannot name them all). Windows takes only these connections' packets
 * (raw_windows.c, "grown flows"). */
int  tcpdpi_xlate_sports(uint16_t *out, int cap, uint64_t now_ms);

/* ───────── the stronger first segment (zapret fake,multisplit, fooling=ts, seqovl with a ClientHello) ─────────
 * Only for a server the usual way did not open: its first data segment went
 * out with the decoy and the cut, and came back out again unanswered (the
 * TCP stack sent it once more), so the server is in rawscope's "escalate"
 * table (rawscope.h). Rostelecom's filter, in Russia, let none of YouTube's
 * video servers answer after the usual decoy and every technique of the
 * proxy, while zapret's recipe for Google opened them:
 *   --dpi-desync=fake,multisplit --dpi-desync-split-pos=1
 *   --dpi-desync-split-seqovl=681 --dpi-desync-split-seqovl-pattern=<a ClientHello>
 *   --dpi-desync-fooling=ts --dpi-desync-repeats=8 --dpi-desync-fake-tls=<the same>
 * That is, against the usual way:
 *   - the decoy sent several times over, not once;
 *   - the decoy kept from the server by the TCP timestamp ("ts" fooling), not
 *     by a low TTL and a bad checksum, where the connection carries
 *     timestamps: the decoy goes the whole way with a good checksum, and its
 *     timestamp is moved back far enough that the server drops it as an old
 *     duplicate (PAWS, RFC 7323). A filter that does not keep track of
 *     timestamps reads it. Without a timestamp option on the connection,
 *     the usual low-TTL, bad-checksum decoy is sent the same number of times;
 *   - the real first segment cut after its first byte, and that first byte
 *     sent with a whole ClientHello for an allowed name in front of it, its
 *     sequence number moved back by that length (seqovl): the server already
 *     has those sequence numbers behind it and keeps only the real byte,
 *     while a filter that does not check reads a ClientHello for the allowed
 *     name. The ClientHello is the decoy's own (proto_decoy_rename, the name
 *     from --decoy-name; the scrambled copy where there is none).
 * Everything here is pure, like the rest of this file; the backends send. */

/* What the "ts" fooling takes off the decoy's TSval (zapret's
 * --dpi-desync-ts-increment default, -600000): far behind anything the
 * server has seen on the connection, and still far from wrapping round. */
#define TCPDPI_TS_BACK 600000u

/* The decoys sent ahead of the stronger first segment (zapret's repeats=8),
 * and the most a caller may ask for. */
#define TCPDPI_STRONG_REPEATS 8

/* Segments tcpdpi_build_strong4 may write: the decoys and the two real parts. */
#define TCPDPI_STRONG_SEGS (TCPDPI_STRONG_REPEATS + 2)

/* The largest packet built here for the wire: a 1500-byte path, as
 * decoy_room (raw_desync.h) keeps the decoys within. */
#define TCPDPI_WIRE_MAX 1500

/* The packet size every IPv4 path carries (RFC 791): what the stronger
 * first segment's seqovl part may grow to when the real first segment is
 * smaller (tcpdpi_build_strong4). */
#define TCPDPI_PATH_MIN 576

/* Where the TSval of a TCP timestamp option (kind 8, length 10) sits in a TCP
 * header tcp[0, tcphl): its offset from the start of the TCP header (the
 * TSecr follows it), or -1 when the header carries none. The options are
 * walked as a receiver walks them: End of Options stops, a No-Operation is
 * one byte, every other option gives its own length; a list that runs past
 * the header, or a timestamp option of the wrong length, is taken as none. */
int tcpdpi_ts_offset(const uint8_t *tcp, int tcphl);

/* The "ts" decoy: what tcpdpi_build_segment4 writes, with a GOOD checksum and
 * TTL `ttl`, but the TSval of the template's timestamp option moved back by
 * `ts_back` (the TSecr unchanged). Returns the length, or 0 when the
 * template has no timestamp option (the caller sends its TTL / bad-checksum
 * decoy) or on any error. */
int tcpdpi_build_ts_decoy4(uint8_t *dst, size_t dstcap,
                           const uint8_t *ip_tmpl, int ihl,
                           const uint8_t *tcp_tmpl, int tcphl,
                           uint16_t ip_id, uint32_t seq, int ttl,
                           const uint8_t *payload, int seg_len, uint32_t ts_back);

/* seqovl whose overlap is real bytes, not a fill byte: the segment carries
 * prefix[0, overlap) and then real[0, real_len), at sequence seq - overlap,
 * good checksum, TTL `ttl`. The overlap is the whole prefix, made shorter
 * where it has to be so the packet stays within `max_total` bytes (the path:
 * TCPDPI_WIRE_MAX); *overlap_out (optional) says how long it came out.
 * Returns the length, or 0 when not one prefix byte fits, or on any error. */
int tcpdpi_build_seqovl_prefix4(uint8_t *dst, size_t dstcap,
                                const uint8_t *ip_tmpl, int ihl,
                                const uint8_t *tcp_tmpl, int tcphl,
                                uint16_t ip_id, uint32_t seq, int ttl,
                                const uint8_t *prefix, int prefix_len,
                                const uint8_t *real, int real_len,
                                int max_total, int *overlap_out);

/* The whole stronger first segment, in the order to send:
 *   segs[0 .. repeats)   the decoy (decoy[0, decoy_len), at seq), `repeats`
 *                        times: "ts" decoys with TTL `ttl` and a good
 *                        checksum when the template has a timestamp option
 *                        (*ts_used = 1), else low-TTL (`decoy_ttl`),
 *                        bad-checksum ones (*ts_used = 0); is_fake = 1;
 *   segs[repeats]        real[0, 1) with the decoy in front of it as the
 *                        seqovl prefix (tcpdpi_build_seqovl_prefix4), no
 *                        larger than the real segment it stands for (at
 *                        least TCPDPI_PATH_MIN, at most TCPDPI_WIRE_MAX):
 *                        the path has carried that size already;
 *   segs[repeats + 1]    real[1, real_len) at seq + 1.
 * The real parts carry `ttl` and good checksums. `cap` is the room in segs
 * (at least repeats + 2), repeats in [1, TCPDPI_STRONG_REPEATS], real_len at
 * least 2. Returns 1 and fills *nsegs, or 0 on any error, with nothing to
 * send (the caller then goes the usual way). */
int tcpdpi_build_strong4(tcpdpi_seg *segs, int cap, int *nsegs, int *ts_used,
                         const uint8_t *ip_tmpl, int ihl,
                         const uint8_t *tcp_tmpl, int tcphl,
                         uint16_t ip_id, uint32_t seq, int ttl,
                         const uint8_t *real, int real_len,
                         const uint8_t *decoy, int decoy_len, int decoy_ttl, int repeats);

#endif
