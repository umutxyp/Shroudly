package me.codeshare.shroudly

import android.app.Activity
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.security.SecureRandom
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

/*
 * "Check my connection" (Settings), as line-check.js on the desktop: one
 * press says where the trouble is, between this phone and the router, on the
 * line, in voice and calls (UDP), or with the sites people miss most.
 * Measured without Shroudly (this app is outside its own VPN), so that what
 * it cannot change is not looked for in it. A few pings, one STUN question
 * and a first handshake with each site; nothing is downloaded and nothing
 * is sent to us.
 */
object LineCheck {
    data class Trip(val ms: Double, val jitter: Double, val loss: Int)
    data class Result(val modem: Trip?, val net: Trip?, val voice: Long?, val services: List<Pair<String, String>>, val verdict: String)

    private const val COUNT = 20
    private val FAR = listOf("1.1.1.1", "8.8.8.8")
    private val STUN = listOf("stun.cloudflare.com" to 3478, "stun.l.google.com" to 19302, "stun.nextcloud.com" to 443)
    val SERVICES = listOf("Discord" to "discord.com", "Roblox" to "www.roblox.com", "YouTube" to "www.youtube.com", "Instagram" to "www.instagram.com")

    private val REPLY = Regex("""ttl=\d+.*?time[=<]\s*(\d+(?:\.\d+)?)""", RegexOption.IGNORE_CASE)
    fun parsePing(out: String): List<Double> = out.lineSequence().mapNotNull { REPLY.find(it)?.groupValues?.get(1)?.toDoubleOrNull() }.toList()

    /* The round trips that came back out of `sent`; null: none did. */
    fun sum(times: List<Double>, sent: Int): Trip? {
        if (times.isEmpty()) return null
        fun r(n: Double) = if (n < 10) Math.round(n * 10) / 10.0 else Math.round(n).toDouble()
        val swing = times.zipWithNext { a, b -> Math.abs(a - b) }
        return Trip(r(times.sorted()[times.size / 2]), r(if (swing.isEmpty()) 0.0 else swing.average()), maxOf(0, Math.round(100f * (sent - times.size) / sent)))
    }

    /* The same limits as the desktop's. */
    fun verdict(modem: Trip?, net: Trip?, voice: Long?, services: List<Pair<String, String>>): String = when {
        net == null && services.none { it.second == "open" || it.second == "helped" } -> "offline"
        modem != null && (modem.ms > 60 || modem.loss >= 8 || modem.jitter > 35) -> "modem"
        net != null && (net.ms > 350 || net.loss >= 8 || net.jitter > 35) -> "line"
        voice == null -> "voice"
        else -> "good"
    }

    private fun ping(ip: String): Trip? = try {
        val p = ProcessBuilder("/system/bin/ping", "-n", "-c", "$COUNT", "-i", "0.25", "-W", "1", ip).redirectErrorStream(true).start()
        val killer = Thread { try { Thread.sleep(16_000) } catch (_: InterruptedException) { return@Thread }; p.destroy() }.apply { isDaemon = true; start() }
        val out = p.inputStream.bufferedReader().readText()
        p.waitFor(); killer.interrupt()
        sum(parsePing(out), COUNT)
    } catch (_: Exception) { null }

    /* Where pings are not let through: the time a connection takes. */
    private fun knock(ip: String): Trip? {
        val times = ArrayList<Double>()
        for (i in 0 until 10) {
            val t0 = System.nanoTime()
            if (try { Socket(Proxy.NO_PROXY).use { it.connect(InetSocketAddress(ip, 443), 1000); true } } catch (_: Exception) { false }) times += (System.nanoTime() - t0) / 1e6
            else if (i == 2 && times.isEmpty()) return null
        }
        return sum(times, 10)
    }

    /* Does UDP get out and back? The round trip in ms, or null. */
    fun voice(servers: List<Pair<String, Int>> = STUN, ms: Int = 3000): Long? = try {
        DatagramSocket().use { s ->
            val to = servers.mapNotNull { (h, p) -> try { InetAddress.getAllByName(h).firstOrNull { it is Inet4Address }?.let { InetSocketAddress(it, p) } } catch (_: Exception) { null } }
            val asked = HashMap<String, Long>()
            val rnd = SecureRandom()
            val end = System.nanoTime() + ms * 1_000_000L
            var next = 0L
            s.soTimeout = 100
            val buf = ByteArray(1500)
            var got: Long? = null
            while (got == null && to.isNotEmpty() && System.nanoTime() < end) {
                if (System.nanoTime() >= next) {
                    next = System.nanoTime() + 700_000_000L
                    for (a in to) {
                        val id = ByteArray(12).also { rnd.nextBytes(it) }
                        asked[id.joinToString()] = System.nanoTime()
                        val q = byteArrayOf(0, 1, 0, 0, 0x21, 0x12, 0xa4.toByte(), 0x42) + id
                        try { s.send(DatagramPacket(q, q.size, a)) } catch (_: Exception) {}
                    }
                }
                val p = DatagramPacket(buf, buf.size)
                try { s.receive(p) } catch (_: java.net.SocketTimeoutException) { continue }
                if (p.length < 20 || buf[0].toInt() != 1 || buf[1].toInt() != 1) continue
                asked[buf.copyOfRange(8, 20).joinToString()]?.let { got = (System.nanoTime() - it) / 1_000_000 }
            }
            got
        }
    } catch (_: Exception) { null }

    /* A whole handshake with host, its certificate checked: straight (port
     * 0), or through the engine. */
    private fun handshake(host: String, port: Int, auth: SocksAuth?): Boolean = try {
        Socket(Proxy.NO_PROXY).use { s ->
            s.soTimeout = 7000
            if (port > 0) { s.connect(InetSocketAddress(InetAddress.getByName("127.0.0.1"), port), 3000); s.soTimeout = 15000; Socks5.connect(s, host, 443, auth) }
            else s.connect(InetSocketAddress(InetAddress.getByName(host), 443), 7000)
            (SSLSocketFactory.getDefault() as SSLSocketFactory).createSocket(s, host, 443, true).use { t ->
                (t as SSLSocket).sslParameters = t.sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS" }
                t.startHandshake(); true
            }
        }
    } catch (_: Exception) { false }

    /* 'open' straight; 'helped' only through Shroudly; 'down' neither way;
     * 'blocked' not straight, and protection is off. */
    fun state(straight: () -> Boolean, through: (() -> Boolean)?): String = when {
        straight() || straight() -> "open"
        through == null -> "blocked"
        through() -> "helped"
        else -> "down"
    }

    private fun router(ctx: Context): String? = try {
        val cm = ctx.getSystemService(ConnectivityManager::class.java)
        cm.activeNetwork?.takeIf { cm.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) == false }?.let { n ->
            cm.getLinkProperties(n)?.routes?.firstOrNull { it.isDefaultRoute && it.gateway is Inet4Address }?.gateway?.hostAddress?.takeIf { it != "0.0.0.0" }
        }
    } catch (_: Exception) { null }

    /* Not on the main thread. */
    fun run(ctx: Context): Result {
        val pool = Executors.newCachedThreadPool { r -> Thread(r, "line-check").apply { isDaemon = true } }
        try {
            fun <T> go(f: () -> T) = pool.submit(Callable { f() })
            val port = Protection.socksPort; val auth = Protection.socksAuth
            val modem = go { router(ctx)?.let { ping(it) } }
            val far = FAR.map { go { ping(it) } }
            val udp = go { voice() }
            val sites = SERVICES.map { (name, host) -> name to go { state({ handshake(host, 0, null) }, if (port > 0) ({ handshake(host, port, auth) }) else null) } }
            fun <T> java.util.concurrent.Future<T>.take(): T? = try { get(40, TimeUnit.SECONDS) } catch (_: Exception) { null }
            val m = modem.take()
            val n = far.mapNotNull { it.take() }.minWithOrNull(compareBy({ it.loss }, { it.ms })) ?: knock(FAR[0])
            val v = udp.take()
            val s = sites.map { (name, f) -> name to (f.take() ?: "unknown") }
            return Result(m, n, v, s, verdict(m, n, v, s))
        } finally { pool.shutdownNow() }
    }

    fun line(r: Result): String {
        fun t(x: Trip?) = x?.let { "${num(it.ms)} ms, varies by ${num(it.jitter)} ms, ${it.loss}% lost" } ?: "no answer"
        return "Connection check: ${r.verdict} (modem ${t(r.modem)}; internet ${t(r.net)}; UDP ${r.voice?.let { "$it ms" } ?: "no answer"}; ${r.services.joinToString(", ") { "${it.first} ${it.second}" }})"
    }

    private fun num(n: Double) = if (n == Math.floor(n)) n.toLong().toString() else n.toString()

    /* ── the card in Settings ─────────────────────────────────────────── */

    fun card(a: Activity): View {
        val d = a.resources.displayMetrics.density
        fun dp(v: Int) = (v * d).toInt()
        val wide = LinearLayout.LayoutParams.MATCH_PARENT; val own = LinearLayout.LayoutParams.WRAP_CONTENT
        fun label(size: Float, color: Int) = TextView(a).apply { textSize = size; setTextColor(a.getColor(color)); textAlignment = View.TEXT_ALIGNMENT_VIEW_START }
        val card = LinearLayout(a).apply { orientation = LinearLayout.VERTICAL; background = a.getDrawable(R.drawable.card); setPadding(dp(14), dp(12), dp(14), dp(14)) }
        card.addView(label(13f, R.color.text_dim).apply { setText(R.string.lineCheckDesc) })
        val out = LinearLayout(a).apply { orientation = LinearLayout.VERTICAL; accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        fun show(r: Result) {
            out.removeAllViews()
            fun trip(x: Trip?) = x?.let { listOfNotNull("${num(it.ms)} ms", if (it.jitter >= 1) "±${Math.round(it.jitter)}" else null, if (it.loss > 0) a.text(R.string.lineLost, "n" to it.loss) else null).joinToString(" · ") } ?: a.getString(R.string.lineNoAnswer)
            out.addView(label(14f, if (r.verdict == "good") R.color.ok else R.color.warn).apply {
                setText(when (r.verdict) {
                    "good" -> R.string.lineGood
                    "modem" -> R.string.lineBadModem
                    "line" -> if (r.modem != null) R.string.lineBadLine else R.string.lineBadNet
                    "voice" -> R.string.lineBadVoice
                    else -> R.string.noInternetBody
                })
            }, LinearLayout.LayoutParams(wide, own).apply { topMargin = dp(12); bottomMargin = dp(6) })
            if (r.verdict == "offline") return
            val rows = ArrayList<Triple<CharSequence, CharSequence, Boolean>>()
            r.modem?.let { rows += Triple(a.getString(R.string.lineModem), trip(it), r.verdict != "modem") }
            rows += Triple(a.getString(R.string.lineNet), trip(r.net), r.verdict != "line")
            rows += Triple(a.getString(R.string.lineVoice), r.voice?.let { "$it ms" } ?: a.getString(R.string.lineNoAnswer), r.voice != null)
            for ((name, s) in r.services) {
                val w = when (s) { "open" -> R.string.lineOpen; "helped" -> R.string.lineHelped; "blocked" -> R.string.lineBlocked; "down" -> R.string.lineDown; else -> continue }
                rows += Triple(name, a.getString(w), s == "open" || s == "helped")
            }
            for ((name, value, fine) in rows) out.addView(LinearLayout(a).apply {
                setPadding(0, dp(6), 0, dp(6))
                addView(label(13.5f, R.color.text_dim).apply { text = name }, LinearLayout.LayoutParams(0, own, 1f))
                addView(label(13.5f, if (fine) R.color.text else R.color.warn).apply { text = value; textAlignment = View.TEXT_ALIGNMENT_VIEW_END }, LinearLayout.LayoutParams(0, own, 1.3f).apply { marginStart = dp(10) })
            })
        }
        val row = ButtonRow(a, null, share = false)
        lateinit var b: android.widget.Button
        b = row.add(a.getString(R.string.test), true) {
            b.isEnabled = false; b.setText(R.string.testing); out.removeAllViews()
            val app = a.applicationContext
            Thread({
                val r = try { run(app) } catch (_: Exception) { null }
                r?.let { ShroudlyVpnService.log(line(it)) }
                a.runOnUiThread {
                    if (a.isFinishing || a.isDestroyed) return@runOnUiThread
                    b.isEnabled = true; b.setText(R.string.test)
                    r?.let { show(it) }
                }
            }, "line-check").apply { isDaemon = true }.start()
        }
        card.addView(row, LinearLayout.LayoutParams(wide, own).apply { topMargin = dp(10) })
        card.addView(out, LinearLayout.LayoutParams(wide, own))
        return card
    }
}
