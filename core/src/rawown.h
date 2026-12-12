#ifndef SHROUDLY_RAWOWN_H
#define SHROUDLY_RAWOWN_H

#include <stdint.h>

/*
 * rawown — whether a TCP connection the packet layer sees is the app's own
 * engine's (Windows).
 *
 * Advanced mode's record split (tlsrec) grows a ClientHello by five bytes and
 * keeps the connection's sequence numbers in step for the rest of its life.
 * The engine (the proxy every browser goes through) shapes its own
 * connections already, with the technique it found for each site; growing
 * those again at the packet layer broke nearly every site through Shroudly
 * in 2.6.29. So tlsrec is for the other programs only: a game, a launcher,
 * a client that goes around the proxy. The engine's connections keep exactly
 * what the engine sent.
 *
 * Told by the connection's owner in the system's TCP table (as netstat -ano
 * shows it) and that program's file name: shroudly-core*.exe. A program's
 * name is remembered for a minute. Asked once per ClientHello that tlsrec
 * would grow, from the packet thread only (no lock).
 *
 * ip is the IPv4 header, tcp the TCP header of an outbound segment. Returns
 * 1 for the engine's own connection, 0 for any other or when it cannot be
 * told (the table cannot be read, the connection is not in it).
 * Elsewhere than Windows: always 0.
 */
int rawown_engine4(const uint8_t *ip, const uint8_t *tcp, uint64_t now_ms);

/* 1 when a program file name (no folder) is one of the engine's. */
int rawown_engine_name(const char *base);

#endif
