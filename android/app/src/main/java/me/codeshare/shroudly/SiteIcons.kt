package me.codeshare.shroudly

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.os.Handler
import android.os.Looper
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPInputStream
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

/*
 * How a site's own icon is asked for: the desktop's electron/site-icons.js,
 * which says why each of these is so. Only names in `open` (open right now)
 * are ever asked, by redirect or by a page's own link too. Pure, for the
 * tests: `ask` makes the request.
 */
class SiteIconFinder(private val open: (String) -> Boolean, private val ask: (host: String, path: String, max: Int, part: Boolean) -> Http1.Response) {
    companion object {
        const val MAX_ICON = 128 * 1024
        const val MAX_PAGE = 96 * 1024
        private val HOST = Regex("^(?=.{4,253}$)[a-z0-9-]{1,63}(?:\\.[a-z0-9-]{1,63})+$")
        private val LINK = Regex("<link\\b[^>]{0,2000}>", RegexOption.IGNORE_CASE)

        /* A name, not an address. */
        fun isName(h: String) = HOST.matches(h) && h.any { it.isLetter() }

        private fun attr(tag: String, name: String): String =
            Regex("\\s$name\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", RegexOption.IGNORE_CASE).find(tag)
                ?.groupValues?.drop(1)?.firstOrNull { it.isNotEmpty() } ?: ""

        /* The icons a page names in its <head>, the ones nearest to 64
         * pixels first. An SVG is none here: Android cannot draw one. */
        fun links(html: String, base: String): List<String> {
            val head = html.indexOf("</head>", ignoreCase = true).let { if (it < 0) html else html.substring(0, it) }
            return LINK.findAll(head).mapNotNull { m ->
                val rel = attr(m.value, "rel").lowercase().split(Regex("\\s+"))
                if ("icon" !in rel && "apple-touch-icon" !in rel) return@mapNotNull null
                val u = at(base, attr(m.value, "href").replace("&amp;", "&")) ?: return@mapNotNull null
                if (attr(m.value, "type").contains("svg", true) || u.path.orEmpty().endsWith(".svg", true)) return@mapNotNull null
                val side = Regex("(\\d+)x\\d+", RegexOption.IGNORE_CASE).find(attr(m.value, "sizes"))?.groupValues?.get(1)?.toIntOrNull()
                    ?: if ("icon" in rel) 32 else 180
                Math.abs(side - 64) to u.toString()
            }.sortedBy { it.first }.map { it.second }.distinct().take(3).toList()
        }

        /* `to` seen from the page `base`; null for anything but HTTPS. */
        private fun at(base: String, to: String): URI? = try {
            if (to.isEmpty()) null else URI(base).resolve(to.trim().replace(" ", "%20")).takeIf { it.scheme.equals("https", true) && it.host != null }
        } catch (_: Exception) { null }

        /* A picture Android draws, by its first bytes. */
        fun isPicture(b: ByteArray): Boolean {
            if (b.size < 24) return false
            fun at(i: Int) = b[i].toInt() and 255
            fun text(from: Int, to: Int) = String(b, from, to - from, Charsets.ISO_8859_1)
            return (at(0) == 0x89 && text(1, 4) == "PNG") || text(0, 4) == "GIF8" || (at(0) == 0xff && at(1) == 0xd8) ||
                (text(0, 4) == "RIFF" && text(8, 12) == "WEBP") || (at(0) == 0 && at(1) == 0 && at(2) == 1 && at(3) == 0 && at(4) in 1..32 && at(5) == 0)
        }

        /* The answer, at most `max` bytes of it: of a page (`part`) its
         * beginning is enough, an icon this large is none. */
        internal fun read(input: InputStream, max: Int, part: Boolean): Http1.Response {
            val head = Http1.head(input)
            if (head.status != 200) return Http1.Response(head.status, head.headers, ByteArray(0))
            val out = object : ByteArrayOutputStream() {
                override fun write(b: ByteArray, off: Int, len: Int) {
                    super.write(b, off, minOf(len, max - count))
                    if (count >= max) throw Full()
                }
            }
            try { Http1.copyBody(input, head, out, Long.MAX_VALUE) } catch (e: Full) { if (!part) throw IOException("too large") }
            var body = out.toByteArray()
            if (head.headers["content-encoding"]?.contains("gzip", true) == true) body = plain(body, max)
            return Http1.Response(200, head.headers, body)
        }

        private class Full : IOException()

        private fun plain(gz: ByteArray, max: Int): ByteArray {
            val out = ByteArrayOutputStream()
            try {
                GZIPInputStream(ByteArrayInputStream(gz)).use { s ->
                    val buf = ByteArray(8192)
                    while (out.size() < max) { val r = s.read(buf); if (r < 0) break; out.write(buf, 0, minOf(r, max - out.size())) }
                }
            } catch (_: IOException) {}   // a page cut off in the middle: what came is enough
            return out.toByteArray()
        }
    }

    /* The icon's file, or null: the usual place first, then what the page names. */
    fun find(host: String): ByteArray? {
        picture("https://$host/favicon.ico")?.let { return it }
        val (url, page) = get("https://$host/", MAX_PAGE, true) ?: return null
        if (page.status != 200 || page.headers["content-type"]?.contains("html", true) != true) return null
        return links(String(page.body, Charsets.UTF_8), url).firstNotNullOfOrNull { picture(it) }
    }

    private fun picture(url: String): ByteArray? = get(url, MAX_ICON, false)?.second?.takeIf { it.status == 200 && isPicture(it.body) }?.body

    private fun get(url: String, max: Int, part: Boolean): Pair<String, Http1.Response>? {
        var at = url
        repeat(3) {
            val u = try { URI(at) } catch (_: Exception) { return null }
            val host = u.host?.lowercase() ?: return null
            if (!u.scheme.equals("https", true) || (u.port != -1 && u.port != 443) || u.userInfo != null || !isName(host) || !open(host)) return null
            val path = (u.rawPath.orEmpty().ifEmpty { "/" }) + (u.rawQuery?.let { "?$it" } ?: "")
            val r = try { ask(host, path, max, part) } catch (_: IOException) { return null }
            val to = r.headers["location"]
            if (r.status !in 300..399 || to == null) return at to r
            at = at(at, to)?.toString() ?: return null
        }
        return null
    }
}

/*
 * The icons of sites whose logo the app does not carry, for the lists that
 * show names (SiteBadge). In memory only: what was opened is written nowhere.
 * Asked for while such a name is on the screen and open, through the engine.
 */
object SiteIcons {
    private const val SIZE = 64
    private const val EVERY_MS = 3000L
    private const val OPEN_MS = 2 * 60 * 1000L
    private const val AGAIN_MS = 60 * 60 * 1000L
    private const val TIMEOUT_MS = 10000
    private const val MAX_KEPT = 300

    /* A badge on the screen that would show one. */
    interface Shown { val host: String; fun iconCame() }

    private class Kept(val icon: Bitmap?, val at: Long)
    private val kept = ConcurrentHashMap<String, Kept>()
    private val lately = ConcurrentHashMap<String, Long>()
    private val shown = LinkedHashSet<Shown>()
    private val main = Handler(Looper.getMainLooper())
    private val pool by lazy {
        ThreadPoolExecutor(2, 2, 10, TimeUnit.SECONDS, LinkedBlockingQueue()) { r -> Thread(r, "shroudly-icons").apply { isDaemon = true } }
            .apply { allowCoreThreadTimeOut(true) }
    }

    /* Its own, or the one of the site it is part of. */
    fun icon(host: String): Bitmap? {
        var h = host
        while (h.contains('.')) {
            (kept[h]?.icon ?: kept["www.$h"]?.icon)?.let { return it }
            h = h.substringAfter('.')
        }
        return null
    }

    // On the main thread.
    fun show(s: Shown) { shown.add(s); if (shown.size == 1) main.post(tick) }
    fun hide(s: Shown) { shown.remove(s); if (shown.isEmpty()) main.removeCallbacks(tick) }

    private val tick = object : Runnable {
        override fun run() {
            if (shown.isEmpty()) return
            ask(shown.map { it.host }.toSet())
            main.postDelayed(this, EVERY_MS)
        }
    }

    private fun ask(hosts: Set<String>) {
        val port = Protection.socksPort
        if (Protection.state != Protection.State.ON || port <= 0) return
        val now = System.currentTimeMillis()
        val open = Conns.rows.filter { it.active > 0 && it.down > 0 && !it.blocked && !Conns.isSystem(it.host, null) }.map { it.host }
        for (h in open) lately[h] = now
        lately.entries.removeAll { now - it.value > OPEN_MS }
        for (h in hosts) {
            if (h !in open || !SiteIconFinder.isName(h) || icon(h) != null || pool.queue.size > 40) continue
            if (kept[h]?.let { now - it.at < AGAIN_MS } == true) continue
            if (kept.size >= MAX_KEPT) kept.clear()
            kept[h] = Kept(null, now)
            pool.execute {
                val got = try { SiteIconFinder({ lately.containsKey(it) }, ::request).find(h)?.let(::draw) } catch (_: Exception) { null } catch (_: OutOfMemoryError) { null }
                if (got != null) {
                    kept[h] = Kept(got, System.currentTimeMillis())
                    main.post { shown.toList().forEach { it.iconCame() } }
                }
            }
        }
    }

    /* In one colour (IconInk), as large as it can be. */
    private fun draw(file: ByteArray): Bitmap? {
        val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(file, 0, file.size, o)
        if (o.outWidth !in 1..1024 || o.outHeight !in 1..1024) return null
        val pic = BitmapFactory.decodeByteArray(file, 0, file.size) ?: return null
        val paint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
        val whole = Bitmap.createBitmap(SIZE, SIZE, Bitmap.Config.ARGB_8888)
        val k = SIZE.toFloat() / maxOf(pic.width, pic.height)
        val w = pic.width * k; val h = pic.height * k
        Canvas(whole).drawBitmap(pic, null, RectF((SIZE - w) / 2, (SIZE - h) / 2, (SIZE + w) / 2, (SIZE + h) / 2), paint)
        val px = IntArray(SIZE * SIZE)
        whole.getPixels(px, 0, SIZE, 0, 0, SIZE, SIZE)
        val ink = IconInk.of(px, SIZE) ?: return null
        val part = IconInk.drawnOn(ink, SIZE) ?: return null
        val shape = Bitmap.createBitmap(IntArray(ink.size) { (ink[it] shl 24) or 0xffffff }, SIZE, SIZE, Bitmap.Config.ARGB_8888)
        val out = Bitmap.createBitmap(SIZE, SIZE, Bitmap.Config.ARGB_8888)
        Canvas(out).apply { scale(SIZE / part[2], SIZE / part[2]); translate(-part[0], -part[1]); drawBitmap(shape, null, Rect(0, 0, SIZE, SIZE), paint) }
        return out
    }

    /* One request through the engine, by name, to an internet address only.
     * No cookies, no referrer, and nothing that says it is Shroudly asking. */
    private fun request(host: String, path: String, max: Int, part: Boolean): Http1.Response {
        val port = Protection.socksPort
        if (Protection.state != Protection.State.ON || port <= 0) throw IOException("protection is not on")
        val raw = Socket(Proxy.NO_PROXY)
        try {
            raw.connect(InetSocketAddress(InetAddress.getByName("127.0.0.1"), port), TIMEOUT_MS)
            raw.soTimeout = TIMEOUT_MS
            Socks5.connect(raw, host, 443, Protection.socksAuth, publicOnly = true)
            val ssl = (SSLSocketFactory.getDefault() as SSLSocketFactory).createSocket(raw, host, 443, true) as SSLSocket
            ssl.sslParameters = ssl.sslParameters.apply { serverNames = listOf(SNIHostName(host)) }
            ssl.startHandshake()
            if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(host, ssl.session)) throw IOException("certificate does not belong to $host")
            ssl.outputStream.apply {
                write(("GET $path HTTP/1.1\r\nHost: $host\r\nUser-Agent: Mozilla/5.0\r\nAccept: ${if (part) "text/html" else "image/*"}\r\n" +
                    "Accept-Encoding: gzip\r\nConnection: close\r\n\r\n").toByteArray(Charsets.ISO_8859_1))
                flush()
            }
            return SiteIconFinder.read(ssl.inputStream.buffered(), max, part)
        } finally {
            try { raw.close() } catch (_: IOException) {}
        }
    }
}
