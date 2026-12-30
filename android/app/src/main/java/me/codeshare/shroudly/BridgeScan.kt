package me.codeshare.shroudly

import android.content.Context
import java.io.File
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

/*
 * The bridge scan, as the desktop's (electron/bridge-scan.js, where it is all
 * told): which of the bridge store's bridges answer on this very network,
 * picked first for Tor (BridgeStore.pick). obfs4 and vanilla: a TCP
 * connection; webtunnel: a TLS session with the name in its url=, looked up
 * over encrypted DNS. Nothing is sent through a bridge, only addresses on the
 * internet are dialled, a few at a time. By itself (need) only when Snowflake
 * has not got Tor through for a while, on some of them until enough
 * answered; "Scan" in Settings goes through all. Kept a day, for the network
 * it was found on. Shroudly's own connections go past its VPN.
 */
object BridgeScan {
    val KINDS = listOf("webtunnel", "obfs4", "vanilla")
    const val KEEP_MS = 24 * 60 * 60 * 1000L
    private const val RECHECK_MS = 60 * 60 * 1000L
    private val WANT = mapOf("webtunnel" to 12, "obfs4" to 15, "vanilla" to 8)
    private const val TRIES = 60
    private const val AUTO_AT_ONCE = 8
    private const val ALL_AT_ONCE = 12
    private const val TIMEOUT_MS = 5000
    private const val FILE = "bridge-scan.json"

    class Target(val host: String, val port: Int, val tls: Boolean)
    class Info(val scanning: Boolean, val done: Int, val total: Int, val tried: Int, val good: Int)
    private class Run { @Volatile var stop = false }

    private val URL_PART = Regex(" url=(https?)://(\\[[^\\]]+\\]|[^/:\\s@]+)(?::(\\d{1,5}))?(?:[/?# ]|$)")
    private val OBFS4 = Regex("^obfs4 (\\S+):(\\d{1,5})( |$)")
    private val PLAIN = Regex("^(\\S+):(\\d{1,5}) ")
    private val IP = Regex("^(\\d{1,3}(\\.\\d{1,3}){3}|[0-9a-fA-F]*:[0-9a-fA-F:.]*)$")

    /* Where a bridge of a kind is reached, or null (it names no server of its own). Pure. */
    fun target(kind: String, line: String): Target? {
        if (kind == "webtunnel") {
            val m = URL_PART.find(line) ?: return null
            val port = m.groupValues[3].toIntOrNull() ?: if (m.groupValues[1] == "https") 443 else 80
            return if (port !in 1..65535) null else Target(m.groupValues[2].removePrefix("[").removeSuffix("]").lowercase(java.util.Locale.ROOT), port, m.groupValues[1] == "https")
        }
        val m = (when (kind) { "obfs4" -> OBFS4; "vanilla" -> PLAIN; else -> return null }).find(line) ?: return null
        val host = m.groupValues[1].removePrefix("[").removeSuffix("]")
        val port = m.groupValues[2].toInt()
        return if (IP.matches(host) && port in 1..65535) Target(host, port, false) else null
    }

    /* Only an address on the internet: the lists are other people's. Pure. */
    fun publicAddr(a: InetAddress): Boolean {
        val b = a.address
        if (b.size == 4) return TorRoute.publicAddr(a.hostAddress ?: "") && !(b[0].toInt() and 0xff == 192 && b[1].toInt() == 0 && b[2].toInt() == 0)
        // An IPv4 address inside an IPv6 one (NAT64, 6to4) is judged as itself;
        // ::/96 and a network's own NAT64 (64:ff9b:1::/48) are nobody's outside.
        fun u(i: Int) = b[i].toInt() and 0xff
        fun v4(i: Int) = publicAddr(InetAddress.getByAddress(b.copyOfRange(i, i + 4)))
        if ((0..11).all { u(it) == 0 }) return false
        if ((0..9).all { u(it) == 0 } && u(10) == 0xff && u(11) == 0xff) return v4(12)
        if (u(0) == 0 && u(1) == 0x64 && u(2) == 0xff && u(3) == 0x9b) return (4..11).all { u(it) == 0 } && v4(12)
        if (u(0) == 0x20 && u(1) == 0x02) return v4(2)
        return !(a.isAnyLocalAddress || a.isLoopbackAddress || a.isLinkLocalAddress || a.isSiteLocalAddress || a.isMulticastAddress ||
            (b[0].toInt() and 0xfe) == 0xfc || (b[0].toInt() == 0x20 && b[1].toInt() == 1 && b[2].toInt() == 0x0d && (b[3].toInt() and 0xff) == 0xb8))
    }

    private val seen = ConcurrentHashMap<String, LongArray>()   // "kind line" -> when, ms or -1
    @Volatile private var loaded = false
    @Volatile private var at = 0L
    @Volatile private var run: Run? = null
    @Volatile private var gen = 0
    private val done = AtomicInteger()
    @Volatile private var total = 0
    private val lock = Any()
    /* A name's address over encrypted DNS, while protection runs (TorRoute). */
    @Volatile var resolver: ((String) -> String?)? = null

    private fun load(ctx: Context) = synchronized(lock) {
        if (loaded) return@synchronized
        loaded = true
        try {
            val o = org.json.JSONObject(File(ctx.filesDir, FILE).readText())
            at = o.optLong("at", 0L)
            val s = o.optJSONObject("seen")
            if (s != null) for (k in s.keys()) s.optJSONArray(k)?.let { seen[k] = longArrayOf(it.optLong(0), it.optLong(1, -1)) }
        } catch (_: Exception) {}
    }

    private fun save(ctx: Context) = synchronized(lock) {
        try {
            val s = org.json.JSONObject()
            for ((k, v) in seen) s.put(k, org.json.JSONArray().put(v[0]).put(v[1]))
            val tmp = File(ctx.filesDir, "$FILE.tmp")
            tmp.writeText(org.json.JSONObject().put("at", at).put("seen", s).toString())
            tmp.renameTo(File(ctx.filesDir, FILE))
        } catch (_: Exception) {}
        Unit
    }

    /* true: it answered here within the day; false: it did not; null: not known. */
    fun known(ctx: Context, kind: String, line: String): Boolean? {
        load(ctx)
        val v = seen["$kind $line"] ?: return null
        return if (System.currentTimeMillis() - v[0] < KEEP_MS) v[1] >= 0 else null
    }

    fun info(ctx: Context): Info {
        var tried = 0; var good = 0
        val b = BridgeStore.all(ctx)
        for (k in KINDS) for (l in b[k] ?: emptyList()) { val w = known(ctx, k, l) ?: continue; tried++; if (w) good++ }
        return Info(run != null, done.get(), total, tried, good)
    }

    /* Another network: what answered on the last one says nothing here. */
    fun networkChanged(ctx: Context) {
        load(ctx)
        gen++
        stop()
        if (at == 0L && seen.isEmpty()) return
        seen.clear(); at = 0L
        save(ctx)
    }

    fun stop() { run?.stop = true }

    /* Tor is wanted and not through yet: a scan, unless one was just made. */
    fun need(ctx: Context) {
        load(ctx)
        if (run != null || System.currentTimeMillis() - at < RECHECK_MS) return
        Thread({ try { scan(ctx, false) } catch (_: Exception) {} }, "bridge-scan").apply { isDaemon = true }.start()
    }

    private fun address(t: Target): InetAddress? = try {
        if (IP.matches(t.host)) InetAddress.getByName(t.host).takeIf(::publicAddr)
        else {
            val ip = try { resolver?.invoke(t.host) } catch (_: Exception) { null }
            val all = if (ip != null) listOf(InetAddress.getByName(ip)) else InetAddress.getAllByName(t.host).toList()
            all.filter(::publicAddr).let { l -> l.firstOrNull { it.address.size == 4 } ?: l.firstOrNull() }
        }
    } catch (_: Exception) { null }

    /* One bridge asked: the milliseconds it took to answer, or -1. */
    private fun knock(t: Target): Long {
        val ip = address(t) ?: return -1
        val from = System.nanoTime()
        val s = Socket(Proxy.NO_PROXY)
        return try {
            s.connect(InetSocketAddress(ip, t.port), TIMEOUT_MS)
            if (t.tls) {
                s.soTimeout = TIMEOUT_MS
                val ssl = (SSLSocketFactory.getDefault() as SSLSocketFactory).createSocket(s, t.host, t.port, true) as SSLSocket
                if (!IP.matches(t.host)) ssl.sslParameters = ssl.sslParameters.apply { serverNames = listOf(SNIHostName(t.host)) }
                ssl.startHandshake()
                if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(t.host, ssl.session)) return -1
            }
            maxOf(1, (System.nanoTime() - from) / 1_000_000)
        } catch (_: Exception) { -1 } finally { try { s.close() } catch (_: Exception) {} }
    }

    /* all: every bridge ("Scan"); otherwise some of each kind, until enough
     * answered. Off the main thread: it waits on the network. One at a time. */
    fun scan(ctx: Context, all: Boolean) {
        load(ctx)
        val tune = RemoteConfig.bridgeScan(RemoteConfig.settings(ctx))
        if (!all && tune.off) return
        val me = Run()
        synchronized(lock) { if (run != null) return; run = me; done.set(0); total = 0 }
        val g = gen
        val b = BridgeStore.all(ctx)
        val found = KINDS.associateWith { AtomicInteger() }
        val jobs = ArrayList<Triple<Int, String, String>>()
        try {
            for (k in KINDS) {
                var lines = (b[k] ?: emptyList()).filter { target(k, it) != null }.shuffled()
                // Those that answered before first: asked again, they are soonest enough.
                if (!all) lines = lines.sortedByDescending { known(ctx, k, it) == true }.take(if (tune.tries > 0) tune.tries else TRIES)
                lines.forEachIndexed { i, l -> jobs.add(Triple(i, k, l)) }
            }
            jobs.sortBy { it.first }   // the kinds in turn
            total = jobs.size
            val next = AtomicInteger()
            val work = Runnable {
                while (!me.stop) {
                    val (_, k, l) = jobs.getOrNull(next.getAndIncrement()) ?: break
                    val n = found.getValue(k)
                    if (all || n.get() < WANT.getValue(k)) {
                        val ms = target(k, l)?.let(::knock) ?: -1L
                        // Stopped or on another network meanwhile: this answer is not kept.
                        if (me.stop || g != gen) break
                        seen["$k $l"] = longArrayOf(System.currentTimeMillis(), ms)
                        if (ms >= 0) n.incrementAndGet()
                    }
                    done.incrementAndGet()
                }
            }
            val ts = (1..minOf(jobs.size, if (tune.atOnce > 0) tune.atOnce else if (all) ALL_AT_ONCE else AUTO_AT_ONCE)).map { Thread(work, "bridge-scan-$it").apply { isDaemon = true; start() } }
            ts.forEach { it.join() }
        } finally { run = null }
        if (g != gen || jobs.isEmpty()) return
        val here = KINDS.flatMap { k -> (b[k] ?: emptyList()).map { "$k $it" } }.toHashSet()
        val now = System.currentTimeMillis()
        seen.entries.removeAll { it.key !in here || now - it.value[0] >= KEEP_MS }
        if (!me.stop) at = now
        save(ctx)
        val n = found.values.sumOf { it.get() }
        ShroudlyVpnService.log("Tor bridge scan${if (me.stop) " (stopped)" else ""}: $n of ${done.get()} bridges tried answer on this network (${KINDS.joinToString(", ") { "${found.getValue(it).get()} $it" }})")
        if (n > 0) TorRoute.scanned()
    }
}
