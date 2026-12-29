package me.codeshare.shroudly

import android.content.Context
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.net.URL
import java.util.zip.GZIPInputStream
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

/*
 * The bridge store, as the desktop's (electron/bridge-store.js): hundreds of
 * Tor bridges kept in the app's files, fetched again every 24 hours while
 * the last way out is on, and when the user presses Update (Settings). From
 * shroudly.codeshare.me/v1/bridges/store (the Tor Project's built-in ones,
 * this country's, and those three public collectors gather and find
 * reachable; one checks from inside Russia, only its Tor bridges are taken); the same sources directly
 * when that server cannot be reached. Through the engine while protection
 * is on, straight out while it is off. Every line is checked for its form;
 * each Tor start takes a few of each kind at random, those that answer on
 * this network first (pick, BridgeScan).
 */
object BridgeStore {
    val KINDS = listOf("webtunnel", "obfs4", "vanilla", "snowflake", "meek")
    const val DAY_MS = 24 * 60 * 60 * 1000L
    const val SERVER = "https://shroudly.codeshare.me/v1/bridges/store"
    private const val MOAT_BUILTIN = "https://bridges.torproject.org/moat/circumvention/builtin"
    // {kind}: obfs4, {KIND}: OBFS4.
    private val COLLECTORS = listOf(
        "https://raw.githubusercontent.com/scriptzteam/Tor-Bridges-Collector-v2/HEAD/bridges/{kind}_tested.txt",
        "https://raw.githubusercontent.com/center2055/OnionHop-Bridges-Collector/HEAD/bridge/{kind}_tested.txt",
        "https://raw.githubusercontent.com/igareck/vpn-configs-for-russia/HEAD/TOR-BRIDGES/TOR_BRIDGES_{KIND}.txt",
    )
    private val MAX = mapOf("webtunnel" to 300, "obfs4" to 400, "vanilla" to 300, "snowflake" to 8, "meek" to 4)
    val PICK = mapOf("webtunnel" to 8, "obfs4" to 10, "vanilla" to 6, "snowflake" to 2, "meek" to 1)
    private const val FILE = "bridge-store.json"
    private const val MAX_BODY = 2 shl 20

    private const val ADDR = "(\\d{1,3}(\\.\\d{1,3}){3}|\\[[0-9a-fA-F:]+\\]):\\d{1,5}"
    private val VANILLA = Regex("^$ADDR [0-9A-Fa-f]{40}$")
    private val CHARS = Regex("^[\\x21-\\x7e ]+$")
    private val OF_KIND = KINDS.filter { it != "vanilla" }.associateWith { k -> Regex("^${if (k == "meek") "meek_lite" else k} $ADDR( |$)") }

    /* A bridge line of a kind, cleaned, or null. Pure. */
    fun line(kind: String, raw: String?): String? {
        if (raw == null || raw.trim().contains('\n') || raw.trim().contains('\r')) return null
        val s = raw.trim().replace(Regex("\\s+"), " ").replace(Regex("^bridge ", RegexOption.IGNORE_CASE), "")
        if (s.isEmpty() || s.length > 1500 || !CHARS.matches(s)) return null
        if (kind == "vanilla") return if (VANILLA.matches(s)) s else null
        return if (OF_KIND[kind]?.containsMatchIn(s) == true) s else null
    }

    /* Good lines only, once each, at most MAX of a kind. Pure. */
    fun clean(lists: Map<String, List<String?>>): Map<String, List<String>> {
        val out = LinkedHashMap<String, List<String>>()
        for (k in KINDS) {
            val u = (lists[k] ?: emptyList()).mapNotNull { line(k, it) }.distinct().take(MAX.getValue(k))
            if (u.isNotEmpty()) out[k] = u
        }
        return out
    }

    fun counts(b: Map<String, List<String>>) = KINDS.associateWith { b[it]?.size ?: 0 }

    /* A few of each kind at random, for one Tor start. known: true, it answers
     * on this network; false, it does not; null, not known. Those that answer
     * first, two not known among them, the silent ones last. */
    fun pick(b: Map<String, List<String>>, rand: java.util.Random = java.util.Random(), known: (String, String) -> Boolean? = { _, _ -> null }): Map<String, List<String>> {
        val out = LinkedHashMap<String, List<String>>()
        for (k in KINDS) {
            val all = b[k] ?: continue
            if (all.isEmpty()) continue
            val by = all.shuffled(rand).groupBy { known(k, it) }
            val good = by[true] ?: emptyList(); val open = by[null] ?: emptyList()
            val spare = if (good.isEmpty()) 0 else minOf(2, open.size)
            val first = PICK.getValue(k) - spare
            out[k] = (good.take(first) + open.take(spare) + good.drop(first) + open.drop(spare) + (by[false] ?: emptyList())).take(PICK.getValue(k))
        }
        return out
    }

    /* The store's first, then what Tor would have had, without repeats. Pure. */
    fun withStore(picked: Map<String, List<String>>, bridges: Map<String, List<String>>): Map<String, List<String>> {
        val out = LinkedHashMap(bridges)
        for (k in KINDS) {
            val mine = picked[k] ?: continue
            if (mine.isEmpty()) continue
            out[k] = (mine + (out[k] ?: emptyList())).distinct()
        }
        return out
    }

    /* {"bridges": {"obfs4": [...], ...}} (the server's answer). */
    fun fromJson(text: String): Map<String, List<String>> = try {
        val b = org.json.JSONObject(text).optJSONObject("bridges")
        val lists = HashMap<String, List<String?>>()
        if (b != null) for (k in KINDS) {
            val a = b.optJSONArray(k) ?: continue
            lists[k] = (0 until a.length()).map { a.optString(it, null) }
        }
        clean(lists)
    } catch (_: Exception) { emptyMap() }

    class Info(val at: Long, val counts: Map<String, Int>, val updating: Boolean, val failed: Boolean)

    @Volatile private var cached: Pair<Long, Map<String, List<String>>>? = null
    @Volatile private var busy = false
    @Volatile private var failed = false
    private val lock = Any()

    private fun file(ctx: Context) = File(ctx.filesDir, FILE)

    private fun load(ctx: Context): Pair<Long, Map<String, List<String>>> {
        cached?.let { return it }
        val got = try {
            val j = org.json.JSONObject(file(ctx).readText())
            j.optLong("at", 0L) to fromJson(j.toString())
        } catch (_: Exception) { 0L to emptyMap() }
        cached = got
        return got
    }

    fun info(ctx: Context): Info { val (at, b) = load(ctx); return Info(at, counts(b), busy, failed) }

    fun due(ctx: Context, now: Long = System.currentTimeMillis()) = load(ctx).first.let { it == 0L || now - it >= DAY_MS }

    fun all(ctx: Context): Map<String, List<String>> = load(ctx).second

    fun sample(ctx: Context): Map<String, List<String>> = pick(load(ctx).second) { k, l -> BridgeScan.known(ctx, k, l) }

    private fun save(ctx: Context, at: Long, b: Map<String, List<String>>) {
        val o = org.json.JSONObject()
        val bo = org.json.JSONObject()
        for ((k, v) in b) bo.put(k, org.json.JSONArray(v))
        o.put("at", at); o.put("bridges", bo)
        try {
            val tmp = File(ctx.filesDir, "$FILE.tmp")
            tmp.writeText(o.toString())
            tmp.renameTo(file(ctx))
        } catch (_: Exception) {}
        cached = at to b
    }

    /* Fetch them again (off the main thread: it waits on the network).
     * Returns whether new bridges were kept; one fetch at a time. */
    fun update(ctx: Context, manual: Boolean): Boolean {
        synchronized(lock) { if (busy) return false; busy = true }
        try {
            var from = "Shroudly's server"
            var got = try { fromJson(get(SERVER)) } catch (_: Exception) { emptyMap() }
            if (got.isEmpty()) {
                from = "the Tor Project and the bridge collectors"
                got = direct(RemoteConfig.bridgeSources(RemoteConfig.settings(ctx)) ?: COLLECTORS)
            }
            return if (got.isNotEmpty()) {
                save(ctx, System.currentTimeMillis(), got)
                failed = false
                val c = counts(got)
                ShroudlyVpnService.log("Tor bridge store ${if (manual) "updated" else "renewed"} from $from: ${KINDS.filter { c.getValue(it) > 0 }.joinToString(", ") { "${c.getValue(it)} $it" }}")
                TorRoute.storeChanged()
                true
            } else {
                failed = true
                ShroudlyVpnService.log("Tor bridge store: no bridges could be fetched (Shroudly's server and the Tor Project both unreachable); the last ones are kept")
                false
            }
        } finally { busy = false }
    }

    /* Once a day has passed, while the last way out is on. */
    fun renewIfDue(ctx: Context) {
        if (!TorRoute.enabled(ctx) || !TorRoute.bundled(ctx) || !due(ctx) || busy) return
        Thread({ try { update(ctx, false) } catch (_: Exception) {} }, "bridge-store").apply { isDaemon = true }.start()
    }

    private fun direct(collectors: List<String>): Map<String, List<String>> {
        val lists = HashMap<String, MutableList<String?>>()
        fun add(k: String, l: List<String?>) { lists.getOrPut(k) { ArrayList() }.addAll(l) }
        try {
            val j = org.json.JSONObject(get(MOAT_BUILTIN, post = "{}"))
            fun arr(name: String) = j.optJSONArray(name)?.let { a -> (0 until a.length()).map { a.optString(it, null) } } ?: emptyList()
            add("obfs4", arr("obfs4")); add("snowflake", arr("snowflake")); add("meek", arr("meek") + arr("meek-azure"))
        } catch (_: Exception) {}
        for (c in collectors) for (k in listOf("webtunnel", "obfs4", "vanilla")) {
            try { add(k, get(c.replace("{kind}", k).replace("{KIND}", k.uppercase(java.util.Locale.ROOT))).split(Regex("\\r?\\n"))) } catch (_: Exception) {}
        }
        return clean(lists)
    }

    /* A body over HTTPS: through the engine (by name, as UpdateCheck does)
     * while protection is on, straight out otherwise. */
    private fun get(url: String, post: String? = null): String {
        val u = URL(url)
        val port = Protection.socksPort
        if (port > 0) return viaEngine(u, post, port)
        val c = u.openConnection(Proxy.NO_PROXY) as HttpsURLConnection
        c.connectTimeout = 20_000; c.readTimeout = 25_000
        c.setRequestProperty("User-Agent", "Shroudly/${BuildConfig.VERSION_NAME} (Android)")
        if (post != null) {
            c.requestMethod = "POST"; c.doOutput = true
            c.setRequestProperty("Content-Type", "application/vnd.api+json")
            c.outputStream.use { it.write(post.toByteArray()) }
        }
        try {
            if (c.responseCode != HttpURLConnection.HTTP_OK) throw IOException("HTTP ${c.responseCode}")
            return c.inputStream.use { s -> s.readNBytesCompat(MAX_BODY).toString(Charsets.UTF_8) }
        } finally { c.disconnect() }
    }

    private fun viaEngine(u: URL, post: String?, port: Int): String {
        val host = u.host
        val raw = Socket(Proxy.NO_PROXY)
        try {
            raw.connect(InetSocketAddress(InetAddress.getByName("127.0.0.1"), port), 20_000)
            raw.soTimeout = 25_000
            Socks5.connect(raw, host, 443, Protection.socksAuth)
            val ssl = (SSLSocketFactory.getDefault() as SSLSocketFactory).createSocket(raw, host, 443, true) as SSLSocket
            ssl.sslParameters = ssl.sslParameters.apply { serverNames = listOf(SNIHostName(host)) }
            ssl.startHandshake()
            if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(host, ssl.session)) throw IOException("certificate does not belong to $host")
            val body = post?.toByteArray() ?: ByteArray(0)
            val head = "${if (post != null) "POST" else "GET"} ${u.file.ifEmpty { "/" }} HTTP/1.1\r\nHost: $host\r\nConnection: close\r\n" +
                "User-Agent: Shroudly/${BuildConfig.VERSION_NAME} (Android)\r\nAccept-Encoding: gzip\r\n" +
                (if (post != null) "Content-Type: application/vnd.api+json\r\nContent-Length: ${body.size}\r\n" else "") + "\r\n"
            ssl.outputStream.apply { write(head.toByteArray(Charsets.ISO_8859_1)); write(body); flush() }
            val resp = Http1.read(ssl.inputStream.buffered(), MAX_BODY)
            ssl.close()
            if (resp.status != 200) throw IOException("HTTP ${resp.status}")
            val enc = resp.headers["content-encoding"]?.trim()?.lowercase() ?: ""
            return when (enc) {
                "", "identity" -> resp.body.toString(Charsets.UTF_8)
                "gzip", "x-gzip" -> GZIPInputStream(ByteArrayInputStream(resp.body)).use { it.readNBytesCompat(MAX_BODY).toString(Charsets.UTF_8) }
                else -> throw IOException("encoding $enc")
            }
        } finally {
            try { raw.close() } catch (_: IOException) {}
        }
    }

    private fun java.io.InputStream.readNBytesCompat(max: Int): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(8192)
        while (true) {
            val r = read(buf)
            if (r < 0) break
            out.write(buf, 0, r)
            if (out.size() > max) throw IOException("too large")
        }
        return out.toByteArray()
    }
}
