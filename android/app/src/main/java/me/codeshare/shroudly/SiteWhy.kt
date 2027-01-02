package me.codeshare.shroudly

import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

/*
 * Why a site does not open, the same file and rules as the desktop
 * (electron/site-why.js): blocked in this country (since when, if known),
 * down for everybody by its own word, or the country's internet being cut.
 * One file about every country (now.json, scripts/watch) is taken whole and
 * looked up here: which site was tried, and where, is asked of nobody. The
 * country is the one of the phone's time zone.
 *
 * Only while protection is on, through the engine: every six hours, and when
 * a card about a site that stays shut is shown and the file is older than
 * half an hour. Kept in memory only.
 */
object SiteWhy {
    private val SOURCES = listOf(
        "raw.githubusercontent.com" to "/umutxyp/Shroudly/site-list/now.json",
        "cdn.jsdelivr.net" to "/gh/umutxyp/Shroudly@site-list/now.json",
    )
    private const val MIN = 60_000L
    private const val HOUR = 60 * MIN
    private const val EVERY_MS = 6 * HOUR
    private const val STALE_MS = 30 * MIN
    private const val RETRY_MS = 10 * MIN
    private const val LIVE_MS = 4 * HOUR
    private const val BLOCK_MS = 20 * 24 * HOUR
    private const val ID = 17

    class Down(val name: String, val domains: Set<String>)
    class Net(val level: String, val since: String)
    class File(val at: Long, val zones: Map<String, Set<String>>, val blocked: Map<String, Set<String>>,
               val since: Map<String, Map<String, String>>, val net: Map<String, Net>, val down: List<Down>)
    /* down: the service's name; blocked: since a day, or null. */
    sealed class Why {
        data class IsDown(val name: String) : Why()
        data class Blocked(val since: String?) : Why()
    }

    private val CC = Regex("^[a-z]{2}$")
    private val DAY = Regex("^\\d{4}-\\d{2}-\\d{2}$")
    private val LABEL = Regex("^[a-z0-9_-]{1,63}$")

    private fun words(s: String) = s.split(' ').filterTo(HashSet()) { it.isNotEmpty() }
    private fun <T> byCountry(o: JSONObject?, f: (Any) -> T?): Map<String, T> {
        val out = HashMap<String, T>()
        if (o != null) for (k in o.keys()) if (CC.matches(k)) f(o.get(k))?.let { out[k] = it }
        return out
    }

    /* The file as used, with only what has the right form, or null. */
    fun parse(text: String): File? = try {
        val o = JSONObject(text)
        val at = RemoteConfig.parseTime(o.optString("generated"))
        val blocked = o.opt("blocked") as? JSONObject
        val zones = o.opt("zones") as? JSONObject
        if (o.optInt("v") != 1 || at == null || blocked == null || zones == null) null
        else File(at, byCountry(zones) { (it as? String)?.let(::words) }, byCountry(blocked) { (it as? String)?.let(::words) },
            byCountry(o.opt("since") as? JSONObject) { m -> (m as? JSONObject)?.let { j -> j.keys().asSequence().mapNotNull { d -> (j.opt(d) as? String)?.takeIf { DAY.matches(it) }?.let { d to it } }.toMap() } },
            byCountry(o.opt("net") as? JSONObject) { n -> (n as? JSONObject)?.takeIf { it.optString("level") in setOf("cut", "disrupted") && RemoteConfig.parseTime(it.optString("since")) != null }?.let { Net(it.getString("level"), it.getString("since")) } },
            (o.opt("down") as? org.json.JSONArray)?.let { a -> (0 until minOf(a.length(), 50)).mapNotNull { i ->
                val d = a.opt(i) as? JSONObject; val n = d?.opt("name") as? String; val l = d?.opt("domains") as? org.json.JSONArray
                if (n == null || n.length > 40 || l == null) null else Down(n, (0 until l.length()).mapNotNullTo(HashSet()) { l.opt(it) as? String })
            } } ?: emptyList())
    } catch (_: Exception) { null }

    fun countryOf(f: File?, zone: String): String? = if (zone.isEmpty()) null else f?.zones?.entries?.firstOrNull { zone in it.value }?.key

    /* host and the names above it, down to the last two labels. */
    fun names(host: String): List<String> {
        val l = host.trim().lowercase(Locale.ROOT).removeSuffix(".").removePrefix("www.").split('.')
        if (l.size < 2 || !l.all { LABEL.matches(it) }) return emptyList()
        return (0 until l.size - 1).map { l.drop(it).joinToString(".") }
    }

    fun why(f: File?, host: String, zone: String, now: Long): Why? {
        val n = names(host)
        if (f == null || n.isEmpty()) return null
        val age = now - f.at
        if (age < LIVE_MS) f.down.firstOrNull { d -> n.any { it in d.domains } }?.let { return Why.IsDown(it.name) }
        val cc = countryOf(f, zone) ?: return null
        if (age > BLOCK_MS) return null
        val list = f.blocked[cc] ?: return null
        val hit = n.firstOrNull { it in list } ?: return null
        return Why.Blocked(f.since[cc]?.get(hit))
    }

    /* The same id for as long as it is the same trouble, or null. */
    fun net(f: File?, zone: String, now: Long): String? {
        val cc = countryOf(f, zone) ?: return null
        val e = f?.takeIf { now - it.at < LIVE_MS }?.net?.get(cc) ?: return null
        return "net-$cc-${e.since.take(10)}"
    }

    // ── on this phone ──────────────────────────────────────────────────────

    @Volatile private var file: File? = null
    @Volatile private var at = 0L
    @Volatile private var tried = 0L
    @Volatile private var busy = false
    private fun zone() = try { TimeZone.getDefault().id ?: "" } catch (_: Exception) { "" }

    /* From the services, now and then, and the window. */
    fun refreshIfDue(ctx: Context) = refresh(ctx, EVERY_MS)

    private fun refresh(ctx: Context, older: Long) {
        val now = System.currentTimeMillis()
        val port = Protection.socksPort
        // Never straight out: it would tell the network what runs here.
        if (busy || port <= 0 || Protection.state != Protection.State.ON || now - at in 0 until older || now - tried in 0 until RETRY_MS) return
        synchronized(this) { if (busy) return; busy = true }
        tried = now
        val app = ctx.applicationContext
        val auth = Protection.socksAuth
        Thread({
            try {
                for ((host, path) in SOURCES) {
                    val r = try { UpdateCheck.fetch(host, path, "application/json", port, auth) } catch (_: Exception) { null }
                    val f = r?.takeIf { it.status == 200 }?.let { parse(it.body.toString(Charsets.UTF_8)) } ?: continue
                    file = f; at = System.currentTimeMillis()
                    Protection.changed()
                    tellNet(app)
                    break
                }
            } finally { busy = false }
        }, "site-why").apply { isDaemon = true }.start()
    }

    /* The line for a card about `host`, or null while nothing is known (a
     * newer file is fetched meanwhile, and the card looks again then). */
    fun line(ctx: Context, host: String, shown: String): String? {
        refresh(ctx, STALE_MS)
        val site = try { RawApps.of(ctx).siteOf(host) } catch (_: Exception) { host }
        return when (val w = why(file, site, zone(), System.currentTimeMillis())) {
            null -> null
            is Why.IsDown -> ctx.text(R.string.whyDown, "host" to w.name)
            is Why.Blocked -> day(ctx, w.since)?.let { ctx.text(R.string.whyBlockedSince, "host" to shown, "date" to it) } ?: ctx.text(R.string.whyBlocked, "host" to shown)
        }
    }

    private fun day(ctx: Context, since: String?): String? = try {
        since?.let { SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).parse(it) }?.let {
            java.text.DateFormat.getDateInstance(java.text.DateFormat.MEDIUM, ctx.resources.configuration.locales[0] ?: Locale.getDefault()).format(it)
        }
    } catch (_: Exception) { null }

    /* This country's internet is being cut while the last way out is off and
     * could be had: the box in the window (RemoteConfig.notice's rules). */
    fun notice(ctx: Context): RemoteConfig.Notice? {
        if (Protection.state != Protection.State.ON || TorRoute.enabled(ctx) || !TorRoute.bundled(ctx) || AppSettings.ownServerTyped(ctx).isNotBlank()) return null
        val id = net(file, zone(), System.currentTimeMillis()) ?: return null
        return RemoteConfig.Notice(id, ctx.getString(R.string.whyNet), null)
    }

    /* ...and, once for each such trouble, a notification, or a message on a TV. */
    private fun tellNet(ctx: Context) {
        val n = notice(ctx) ?: return
        val p = ctx.getSharedPreferences("ui", Context.MODE_PRIVATE)
        if (p.getString("netTold", "") == n.id) return
        p.edit().putString("netTold", n.id).apply()
        ShroudlyVpnService.log("This country's internet is being cut or held back; turning on the last way out (Tor) is suggested")
        if (Tv.isTv(ctx)) {
            Handler(Looper.getMainLooper()).post { try { Toast.makeText(ctx, n.text, Toast.LENGTH_LONG).show() } catch (_: Exception) {} }
            return
        }
        try {
            ShroudlyVpnService.channels(ctx)
            ctx.getSystemService(NotificationManager::class.java).notify(ID, Notification.Builder(ctx, ShroudlyVpnService.ALERT_CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_logo)
                .setContentTitle(ctx.getString(R.string.app_name))
                .setContentText(n.text)
                .setStyle(Notification.BigTextStyle().bigText(n.text))
                .setContentIntent(ShroudlyVpnService.openApp(ctx))
                .setAutoCancel(true)
                .setColor(Accent.swatch(ctx))
                .build())
        } catch (_: Exception) {}
    }
}
