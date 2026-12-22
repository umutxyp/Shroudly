package me.codeshare.shroudly

import android.content.Context
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/* What Shroudly opened, day by day, for the Statistics page (the desktop's
 * electron/site-history.js, the same numbers): the traffic of sites it
 * carried past a block, how many it opened, how many on the first try, and
 * each site's bytes with the technique that worked; and, as one number a
 * day with no names, all the traffic that went through it, so the page
 * moves on a network that blocks little. Kept on the phone for 30 days,
 * never sent anywhere.
 *
 * Bytes come from the engine's Connections counters, which start from zero
 * with the engine: what is added is the growth since the last look. */
object SiteHistory {
    private const val PREFS = "siteHistory"
    private const val KEY = "days"
    private const val DAYS = 30
    private const val HOSTS_PER_DAY = 300
    private const val DAY_MS = 86_400_000L

    class Site(var bytes: Long = 0, var technique: String = "", var opened: Boolean = false)
    class Day(var bytes: Long = 0, var opened: Int = 0, var first: Int = 0, val sites: MutableMap<String, Site> = HashMap(), var all: Long = 0)
    data class Bar(val day: String, val at: Long, val bytes: Long)
    data class Top(val host: String, val bytes: Long, val technique: String)
    data class Summary(val span: Int, val bytes: Long, val sites: Int, val firstTry: Int?, val bars: List<Bar>, val top: List<Top>, val traffic: Long = bytes)

    private var days: MutableMap<String, Day>? = null
    private val seen = HashMap<String, Long>()
    private var dirty = false
    var now: () -> Long = { System.currentTimeMillis() }

    fun dayKey(ms: Long): String = SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).format(Date(ms))

    @Synchronized private fun all(ctx: Context): MutableMap<String, Day> {
        days?.let { return it }
        val m = HashMap<String, Day>()
        try {
            val o = JSONObject(ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "{}") ?: "{}")
            for (k in o.keys()) {
                val d = o.getJSONObject(k)
                val day = Day(d.optLong("b"), d.optInt("o"), d.optInt("f"), all = d.optLong("a"))
                val s = d.optJSONObject("s")
                if (s != null) for (h in s.keys()) {
                    val x = s.getJSONObject(h)
                    day.sites[h] = Site(x.optLong("b"), x.optString("t"), x.optInt("n") == 1)
                }
                m[k] = day
            }
        } catch (_: Exception) {}
        days = m
        return m
    }

    @Synchronized private fun today(ctx: Context): Day {
        val m = all(ctx)
        val k = dayKey(now())
        return m[k] ?: Day().also {
            m[k] = it
            // Older than the longest view: dropped, by date.
            val oldest = dayKey(now() - DAYS * DAY_MS)
            m.keys.filter { d -> d < oldest }.forEach { d -> m.remove(d) }
        }
    }

    private fun site(day: Day, host: String): Site? =
        day.sites[host] ?: if (day.sites.size >= HOSTS_PER_DAY) null else Site().also { day.sites[host] = it }

    /* The engine said a blocked site opened: with which technique, after
     * how many tries. Counted once per site and day. */
    @Synchronized fun opened(ctx: Context, host: String, technique: String, attempts: Int) {
        if (host.isEmpty()) return
        val day = today(ctx)
        val s = site(day, host) ?: return
        if (technique.isNotEmpty()) s.technique = technique.take(40)
        if (!s.opened) {
            s.opened = true
            day.opened += 1
            if (attempts == 1) day.first += 1
        }
        dirty = true
    }

    /* The engine started again: its counters start from zero. */
    @Synchronized fun restarted() { seen.clear() }

    /* Rows of the Connections list: the growth of each site's bytes; all of
     * it into the day's total, a carried site's also under its name. */
    @Synchronized fun sample(ctx: Context, rows: List<Conns.Row>) {
        val day = today(ctx)
        for (r in rows) {
            if (r.host.isEmpty() || r.blocked) continue
            val total = r.up + r.down
            val before = seen[r.host]
            seen[r.host] = total
            val grew = if (before == null) total else total - before
            if (grew <= 0) continue
            day.all += grew
            dirty = true
            if (r.route.isEmpty() || r.route == "direct") continue
            day.bytes += grew
            site(day, r.host)?.let { it.bytes += grew }
            dirty = true
        }
        if (seen.size > 2000) seen.clear()
    }

    @Synchronized fun save(ctx: Context) {
        if (!dirty) return
        dirty = false
        val o = JSONObject()
        for ((k, d) in all(ctx)) {
            val s = JSONObject()
            for ((h, x) in d.sites) s.put(h, JSONObject().put("b", x.bytes).put("t", x.technique).put("n", if (x.opened) 1 else 0))
            o.put(k, JSONObject().put("a", d.all).put("b", d.bytes).put("o", d.opened).put("f", d.first).put("s", s))
        }
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, o.toString()).apply()
    }

    /* The last 1, 7 or 30 days: totals, one bar a day (oldest first; at
     * least a week of bars), and the top five sites. */
    @Synchronized fun summary(ctx: Context, span: Int): Summary {
        val n = if (span in listOf(1, 7, 30)) span else 7
        val m = all(ctx)
        val t = now()
        val bars = ArrayList<Bar>()
        for (i in maxOf(n, 7) - 1 downTo 0) {
            val k = dayKey(t - i * DAY_MS)
            // A day from before the total was kept: its carried bytes.
            bars.add(Bar(k, t - i * DAY_MS, m[k]?.let { maxOf(it.all, it.bytes) } ?: 0))
        }
        var bytes = 0L; var traffic = 0L; var opened = 0; var first = 0
        val sites = HashMap<String, Top>()
        for (i in n - 1 downTo 0) {
            val d = m[dayKey(t - i * DAY_MS)] ?: continue
            bytes += d.bytes; traffic += maxOf(d.all, d.bytes); opened += d.opened; first += d.first
            for ((h, x) in d.sites) {
                val was = sites[h]
                sites[h] = Top(h, (was?.bytes ?: 0) + x.bytes, x.technique.ifEmpty { was?.technique ?: "" })
            }
        }
        val top = sites.values.filter { it.bytes > 0 }.sortedByDescending { it.bytes }.take(5)
        return Summary(n, bytes, sites.values.count { it.bytes > 0 || it.technique.isNotEmpty() },
            if (opened > 0) Math.round(first * 100f / opened) else null, bars, top, traffic)
    }
}
