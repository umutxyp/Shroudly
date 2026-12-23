package me.codeshare.shroudly

import java.net.InetSocketAddress
import java.net.Socket

/* A port on 127.0.0.1 where nothing answers, held while [f] runs: a socket
 * bound to it that never listens, so a connection there is refused. A port
 * only opened, closed and remembered is free again at once, and Linux may
 * give it to the next listener (a client's own port) or to the connection
 * made to it, which then reaches itself: the test meets a TLS handshake or a
 * SOCKS answer instead of nothing (VlessTest, 1 run in 60 on Linux CI). */
fun <T> withDeadPort(f: (Int) -> T): T = Socket().use { s ->
    s.reuseAddress = false
    s.bind(InetSocketAddress("127.0.0.1", 0))
    f(s.localPort)
}
