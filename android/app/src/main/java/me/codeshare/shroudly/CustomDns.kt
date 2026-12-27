package me.codeshare.shroudly

import java.io.DataInputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URI
import java.util.concurrent.ConcurrentLinkedDeque
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

/*
 * A DNS server of the user's own (Settings, "DNS server", issue #34), in place
 * of the built-in encrypted routes: the Android side of
 * electron/custom-dns.js.
 *
 *   doh   https://host:port/path   DNS over HTTPS, HTTP/1.1 (as the
 *                                  built-in routes: a server that speaks
 *                                  only HTTP/2 does not answer here)
 *   dot   host:port, 853 if none   DNS over TLS
 *   tcp   host:port, 53 if none    plain DNS over TCP, where a network
 *                                  blocks or forges UDP port 53
 *   udp   host:port, 53 if none    plain DNS
 *
 * The encrypted ones go through the engine when it is up (the name in the
 * handshake is split like any other site's), the plain ones straight out;
 * this app is left out of its own VPN. A server given by name is looked up
 * through the built-in encrypted routes (bootstrap), never the network's DNS.
 * Connections are kept for the next question, one question at a time on
 * each. Nothing is logged or stored.
 *
 * Through a proxy of the user's own (issue #58): a server blocked by its
 * address is reached through a SOCKS5 or HTTP proxy the user has, for these
 * connections only. The server's name goes to the proxy, so nothing is
 * looked up here. DoH, DoT and TCP; not UDP.
 */
data class DnsSpec(val kind: String, val host: String, val port: Int, val path: String = "")

/* socks5://[user:pass@]host:port or http://[user:pass@]host:port. */
data class DnsProxy(val type: String, val host: String, val port: Int, val user: String = "", val pass: String = "")

/*
 * A time for all of an exchange on a connection. A socket's own timeout is
 * for each read alone: a server that sends a byte now and then, or answers to
 * other questions without end, held the lookup, and its thread, for as long
 * as it liked. Closed at the end of its time, whatever it waits for then
 * throws.
 */
object Within {
    private val closer = ScheduledThreadPoolExecutor(1) { r -> Thread(r, "dns-deadline").apply { isDaemon = true } }
        .apply { removeOnCancelPolicy = true; setKeepAliveTime(30, TimeUnit.SECONDS); allowCoreThreadTimeOut(true) }

    fun <T> ms(ms: Long, end: () -> Unit, f: () -> T): T {
        val t = closer.schedule({ try { end() } catch (_: Exception) {} }, ms, TimeUnit.MILLISECONDS)
        try { return f() } finally { t.cancel(false) }
    }
}

class CustomDns(
    val spec: DnsSpec,
    private val socksPort: () -> Int,
    private val socksAuth: () -> SocksAuth?,
    /* The user's proxy for this server (#58), or null. */
    private val proxy: DnsProxy? = null,
    /* With the user's own server: through the engine, and so through that
     * server, by name; plain DNS over TCP (issue #67). */
    private val throughEngine: () -> Boolean = { false },
    /* The server's IPv4 address through the built-in routes, or null. */
    private val bootstrap: (String) -> String?,
) {
    companion object {
        val KINDS = listOf("doh", "dot", "tcp", "udp")
        private val PORTS = mapOf("doh" to 443, "dot" to 853, "tcp" to 53, "udp" to 53)
        const val TIMEOUT_MS = 2500
        // Plain DNS over UDP: sent again this long after, once, as any
        // resolver's client does, so a lost packet costs a moment.
        const val UDP_RESEND_MS = 800
        // All of connecting, and all of one question on a connection.
        const val OPEN_MS = 8000L
        const val EXCHANGE_MS = 5000L
        // Answers to earlier questions that may come first on a connection.
        private const val STALE_MAX = 8
        private const val KEEP = 4
        private val HOST = Regex("^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$", RegexOption.IGNORE_CASE)
        private val V4 = Regex("^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$")

        /* An IPv4 or IPv6 address as typed (no lookup is made). */
        fun isIp(h: String): Boolean {
            val s = h.removePrefix("[").removeSuffix("]")
            V4.matchEntire(s)?.let { m -> return m.groupValues.drop(1).all { it.toInt() <= 255 } }
            if (!s.contains(':') || !Regex("^[0-9a-fA-F:.]+$").matches(s) || s.split("::").size > 2 || s.contains(":::")) return false
            if ((s.startsWith(":") && !s.startsWith("::")) || (s.endsWith(":") && !s.endsWith("::"))) return false
            val tail = s.substringAfterLast(':')
            val v4tail = tail.contains('.')
            if (v4tail && !isIp(tail)) return false
            val groups = s.split(':').filter { it.isNotEmpty() }.let { if (v4tail) it.dropLast(1) else it }
            if (groups.any { it.length > 4 }) return false
            val n = groups.size + if (v4tail) 2 else 0
            return if (s.contains("::")) n <= 7 else n == 8
        }

        /* An address, or a name (not one of digits only: "300.1.1.1" is a
         * mistyped address, not a name). */
        private fun hostOk(h: String) = isIp(h) || (HOST.matches(h) && !Regex("^[0-9.]+$").matches(h))

        /* What the user typed for `kind`: the server, or what is wrong ("kind",
         * "empty", "url", "host", "port"), as on the desktop. */
        fun parse(kind: String, text: String): Pair<DnsSpec?, String?> {
            if (kind !in KINDS) return null to "kind"
            var s = text.trim()
            if (s.isEmpty()) return null to "empty"
            if (kind == "doh") {
                val u = try { URI(if (Regex("^[a-z]+://", RegexOption.IGNORE_CASE).containsMatchIn(s)) s else "https://$s") } catch (_: Exception) { return null to "url" }
                if (!u.scheme.equals("https", true) || u.rawUserInfo != null) return null to "url"
                val host = (u.host ?: return null to "host").removePrefix("[").removeSuffix("]")
                if (!hostOk(host)) return null to "host"
                val port = if (u.port == -1) 443 else u.port
                if (port !in 1..65535) return null to "port"
                val path = (u.rawPath?.takeIf { it.isNotEmpty() && it != "/" } ?: "/dns-query") + (u.rawQuery?.let { "?$it" } ?: "")
                return DnsSpec(kind, host, port, path) to null
            }
            val scheme = mapOf("dot" to "^(tls|dot)://", "tcp" to "^tcp://", "udp" to "^(udp|dns)://")[kind]!!
            s = s.replace(Regex(scheme, RegexOption.IGNORE_CASE), "").trimEnd('/')
            if (Regex("^[a-z]+://", RegexOption.IGNORE_CASE).containsMatchIn(s)) return null to "url"
            var host = s
            var port = PORTS[kind]!!
            val v6 = Regex("^\\[([^\\]]+)\\](?::(\\d+))?$").matchEntire(s)
            if (v6 != null) {
                host = v6.groupValues[1]
                if (v6.groupValues[2].isNotEmpty()) port = v6.groupValues[2].toIntOrNull() ?: -1
            } else if (s.count { it == ':' } == 1) {
                host = s.substringBefore(':')
                port = s.substringAfter(':').toIntOrNull() ?: -1
            }
            if (port !in 1..65535) return null to "port"
            if (!hostOk(host)) return null to "host"
            return DnsSpec(kind, host, port) to null
        }

        private val PROXY = Regex("^(socks5h?|socks|http)://(?:([^:@/\\s]*)(?::([^@/\\s]*))?@)?(\\[[0-9a-fA-F:.]+\\]|[^:/\\s\\[\\]]+):(\\d{1,5})/?$", RegexOption.IGNORE_CASE)

        /* %XX escapes in a typed login, as UTF-8; null when one is broken. */
        private fun unescape(s: String): String? {
            if (!s.contains('%')) return s
            val out = java.io.ByteArrayOutputStream()
            var i = 0
            while (i < s.length) {
                val c = s[i]
                if (c == '%') {
                    if (i + 2 >= s.length) return null
                    out.write(s.substring(i + 1, i + 3).toIntOrNull(16) ?: return null)
                    i += 3
                } else {
                    out.write(c.toString().toByteArray(Charsets.UTF_8))
                    i++
                }
            }
            return out.toString("UTF-8")
        }

        /* The proxy typed for the DNS server, as on the desktop: (null, null)
         * for none, the proxy, or (null, "proxy") when it cannot be read. */
        fun parseProxy(text: String?): Pair<DnsProxy?, String?> {
            val s = text?.trim() ?: ""
            if (s.isEmpty()) return null to null
            val m = PROXY.matchEntire(s) ?: return null to "proxy"
            val host = m.groupValues[4].removePrefix("[").removeSuffix("]")
            val port = m.groupValues[5].toIntOrNull() ?: -1
            if (!hostOk(host) || port !in 1..65535) return null to "proxy"
            val user = unescape(m.groupValues[2]) ?: return null to "proxy"
            val pass = unescape(m.groupValues[3]) ?: return null to "proxy"
            if (user.toByteArray(Charsets.UTF_8).size > 255 || pass.toByteArray(Charsets.UTF_8).size > 255) return null to "proxy"
            val type = if (m.groupValues[1].equals("http", true)) "http" else "socks5"
            return DnsProxy(type, host, port, user, pass) to null
        }

        /* As the user sees it, without a password: "socks5://127.0.0.1:1080". */
        fun shownProxy(p: DnsProxy): String = "${p.type}://${if (p.host.contains(':')) "[${p.host}]" else p.host}:${p.port}"

        /* An HTTP CONNECT to host:port on a connection to an HTTP proxy. */
        fun httpConnect(s: Socket, host: String, port: Int, p: DnsProxy) {
            val h = if (host.contains(':')) "[$host]" else host
            val auth = if (p.user.isNotEmpty() || p.pass.isNotEmpty())
                "Proxy-Authorization: Basic ${java.util.Base64.getEncoder().encodeToString("${p.user}:${p.pass}".toByteArray(Charsets.UTF_8))}\r\n" else ""
            s.getOutputStream().apply { write("CONNECT $h:$port HTTP/1.1\r\nHost: $h:$port\r\n$auth\r\n".toByteArray(Charsets.UTF_8)); flush() }
            val input = s.getInputStream()
            val head = StringBuilder()
            while (!head.endsWith("\r\n\r\n")) {
                val c = input.read()
                if (c < 0) throw IOException("the proxy closed the connection")
                head.append(c.toChar())
                if (head.length > 8192) throw IOException("the proxy answered with no end")
            }
            val status = Regex("^HTTP/1\\.[01] (\\d{3})").find(head)?.groupValues?.get(1)
            if (status != "200") throw IOException("the proxy refused (HTTP ${status ?: "?"})")
        }

        /* As the user sees it: "https://dns.google/dns-query", "tls://1.1.1.1:853". */
        fun shown(spec: DnsSpec): String {
            val h = if (spec.host.contains(':')) "[${spec.host}]" else spec.host
            if (spec.kind == "doh") return "https://$h${if (spec.port == 443) "" else ":${spec.port}"}${spec.path}"
            return "${mapOf("dot" to "tls", "tcp" to "tcp", "udp" to "udp")[spec.kind]}://$h:${spec.port}"
        }
    }

    private class Conn(val sock: Socket, val input: InputStream, val output: OutputStream, val raw: Socket = sock)

    @Volatile private var ip: String? = if (isIp(spec.host)) spec.host else null
    @Volatile private var ipAt = 0L
    private val idle = ConcurrentLinkedDeque<Conn>()
    @Volatile private var closed = false
    @Volatile var ewma = 0L
    // Not answering twice in a row: the built-in routes answer until
    // restUntil (DohForwarder.resolve); toldAt: when the log last said so.
    @Volatile var fails = 0
    @Volatile var restUntil = 0L
    @Volatile var toldAt = 0L
    // Used alone ("Only this server"): no fallback when it does not answer.
    @Volatile var strict = false

    private val verifier = HttpsURLConnection.getDefaultHostnameVerifier()
    private val name: String? = if (isIp(spec.host)) null else spec.host

    private fun address(): String {
        if (isIp(spec.host)) return spec.host.removePrefix("[").removeSuffix("]")
        val now = System.currentTimeMillis()
        ip?.let { if (now - ipAt < 10 * 60_000L) return it }
        val got = bootstrap(spec.host) ?: throw IOException("${spec.host} could not be looked up")
        ip = got
        ipAt = now
        return got
    }

    /* A new connection: through the engine for DoT and DoH (an IPv4 address,
     * the engine up), else straight; TLS checked against the server's name,
     * or the address it was given by. */
    private fun open(): Conn {
        // Through the user's proxy, by name: nothing is looked up here (#58).
        val via = proxy?.takeIf { spec.kind != "udp" }
        // With the user's own server: through the engine by name, never
        // straight, not even before the engine is up (issue #67).
        val carried = via == null && throughEngine()
        val carriedPort = if (carried) socksPort() else 0
        if (carried && carriedPort <= 0) throw IOException("waiting for the engine, to go through your own server")
        val addr = if (via != null || carried) spec.host.removePrefix("[").removeSuffix("]") else address()
        val engine = if (spec.kind == "tcp") 0 else socksPort()
        val raw = Socket(Proxy.NO_PROXY)
        return Within.ms(OPEN_MS, { raw.close() }) { try {
            if (carried) {
                raw.connect(InetSocketAddress(InetAddress.getByName("127.0.0.1"), carriedPort), TIMEOUT_MS)
                raw.soTimeout = TIMEOUT_MS * 2
                Socks5.connect(raw, addr, spec.port, socksAuth())
                raw.soTimeout = TIMEOUT_MS
            } else if (via != null) {
                raw.connect(InetSocketAddress(via.host, via.port), TIMEOUT_MS)
                raw.soTimeout = TIMEOUT_MS * 2
                if (via.type == "http") httpConnect(raw, addr, spec.port, via)
                else Socks5.connectWith(raw, addr, spec.port, if (via.user.isNotEmpty() || via.pass.isNotEmpty()) via.user to via.pass else null)
                raw.soTimeout = TIMEOUT_MS
            } else if (engine > 0 && !addr.contains(':')) {
                raw.connect(InetSocketAddress(InetAddress.getByName("127.0.0.1"), engine), TIMEOUT_MS)
                raw.soTimeout = TIMEOUT_MS
                Socks5.connect(raw, addr, spec.port, socksAuth())
            } else {
                raw.connect(InetSocketAddress(InetAddress.getByName(addr), spec.port), TIMEOUT_MS)
                raw.soTimeout = TIMEOUT_MS
            }
            // Plain DNS through the engine: over TCP, which it carries.
            if (spec.kind == "tcp" || spec.kind == "udp") return@ms Conn(raw, raw.getInputStream().buffered(), raw.getOutputStream())
            val ssl = (SSLSocketFactory.getDefault() as SSLSocketFactory).createSocket(raw, name ?: addr, spec.port, true) as SSLSocket
            if (name != null) ssl.sslParameters = ssl.sslParameters.apply { serverNames = listOf(SNIHostName(name)) }
            ssl.soTimeout = TIMEOUT_MS
            ssl.startHandshake()
            val who = name ?: addr
            if (!verifier.verify(who, ssl.session)) throw IOException("certificate does not belong to $who")
            Conn(ssl, ssl.inputStream.buffered(), ssl.outputStream, raw)
        } catch (e: Exception) {
            try { raw.close() } catch (_: IOException) {}
            throw e
        } }
    }

    private fun close(c: Conn) { try { c.sock.close() } catch (_: IOException) {} }

    /* One question on a connection: the answer, and whether the connection
     * may be used again. Throws on anything else. */
    private fun exchange(c: Conn, msg: ByteArray): Pair<ByteArray, Boolean> {
        if (spec.kind == "doh") {
            val h = if (spec.host.contains(':')) "[${spec.host}]" else spec.host
            val head = "POST ${spec.path} HTTP/1.1\r\nHost: $h\r\nContent-Type: application/dns-message\r\n" +
                "Accept: application/dns-message\r\nContent-Length: ${msg.size}\r\n\r\n"
            c.output.write(head.toByteArray(Charsets.ISO_8859_1) + msg)
            c.output.flush()
            val r = Http1.read(c.input)
            if (r.status != 200) throw IOException("HTTP ${r.status}")
            val a = Dns.matchAnswer(msg, r.body) ?: throw IOException("not an answer to the query")
            val keep = r.headers["connection"]?.lowercase()?.contains("close") != true &&
                (r.headers["content-length"] != null || r.headers["transfer-encoding"] != null)
            return a to keep
        }
        val out = ByteArray(2 + msg.size)
        out[0] = (msg.size shr 8).toByte(); out[1] = msg.size.toByte()
        msg.copyInto(out, 2)
        c.output.write(out)
        c.output.flush()
        val input = DataInputStream(c.input)
        // An answer to an earlier question that timed out may come first.
        repeat(STALE_MAX) {
            val len = input.readUnsignedShort()
            val body = ByteArray(len)
            input.readFully(body)
            Dns.matchAnswer(msg, body)?.let { return it to true }
        }
        throw IOException("no answer to the query among $STALE_MAX")
    }

    private fun udp(msg: ByteArray): ByteArray {
        val to = InetSocketAddress(InetAddress.getByName(address()), spec.port)
        DatagramSocket().use { s ->
            s.send(DatagramPacket(msg, msg.size, to))
            val buf = ByteArray(4096)
            val start = System.nanoTime() / 1_000_000
            val until = start + TIMEOUT_MS
            var resent = false
            while (true) {
                val now = System.nanoTime() / 1_000_000
                if (now >= until) throw SocketTimeoutException("timeout")
                if (!resent && now - start >= UDP_RESEND_MS) { resent = true; s.send(DatagramPacket(msg, msg.size, to)) }
                val wait = if (resent) until - now else minOf(until, start + UDP_RESEND_MS) - now
                s.soTimeout = wait.coerceAtLeast(1).toInt()
                val p = DatagramPacket(buf, buf.size)
                try { s.receive(p) } catch (_: SocketTimeoutException) { continue }
                if (p.address != to.address) continue
                Dns.matchAnswer(msg, buf.copyOf(p.length))?.let { return it }
            }
        }
    }

    /* The server's answer to one query, under the query's id. A kept
     * connection the server has closed meanwhile is tried once more on a
     * new one. */
    fun query(msg: ByteArray): ByteArray {
        if (closed) throw IOException("closed")
        val t0 = System.nanoTime()
        val answer = if (spec.kind == "udp" && !throughEngine()) udp(msg) else {
            val kept = idle.pollFirst()
            try {
                once(kept ?: open(), msg)
            } catch (e: Exception) {
                if (kept == null) throw e
                once(open(), msg)
            }
        }
        val ms = (System.nanoTime() - t0) / 1_000_000
        ewma = if (ewma == 0L) ms else (ewma * 7 + ms * 3) / 10
        return answer
    }

    private fun once(c: Conn, msg: ByteArray): ByteArray {
        try {
            val (a, keep) = Within.ms(EXCHANGE_MS, { c.raw.close() }) { exchange(c, msg) }
            if (keep && !closed && idle.size < KEEP) idle.addFirst(c) else close(c)
            return a
        } catch (e: Exception) {
            close(c)
            throw e
        }
    }

    /* The kept connections closed (the network changed, protection stopped). */
    fun drop() { while (true) close(idle.pollFirst() ?: return) }

    fun close() { closed = true; drop() }
}
