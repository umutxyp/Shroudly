package me.codeshare.shroudly

import android.app.Activity
import android.content.Intent
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import java.text.NumberFormat

/*
 * The Routes page, as the desktop's (components/RoutesPanel.js): the ways a
 * site can take, in the order Shroudly tries them, with what each did this
 * session; then the sites that needed one, each with its way and, where Tor
 * can be used, a button to send it through Tor or back.
 *
 * Without the user's own server: direct first (the engine's techniques,
 * the user's own address), Tor last, only for a site nothing else opens.
 * With the user's own server: every site goes through it, the others wait.
 */
class RoutesPage(private val a: Activity) {
    val view: LinearLayout = LinearLayout(a).apply {
        orientation = LinearLayout.VERTICAL
        visibility = View.GONE
    }
    private val d = a.resources.displayMetrics.density
    private fun dp(v: Float) = (v * d).toInt()
    private val main = android.os.Handler(android.os.Looper.getMainLooper())
    private var asked = 0L
    private var shown: String? = null

    init {
        view.addView(Chrome.pageTitle(a, R.string.navRoutes))
    }

    private fun text(res: Int, vararg pairs: Pair<String, Any>): String {
        var s = a.getString(res)
        for ((k, v) in pairs) s = s.replace("{$k}", v.toString())
        return s
    }

    /* Called each second while the page shows: the engine is asked for its
     * list every two seconds; the page is drawn again only when something
     * it shows changed. */
    fun render() {
        val on = Protection.state == Protection.State.ON
        val now = android.os.SystemClock.elapsedRealtime()
        if (on && now - asked > 2000) {
            asked = now
            Protector.tell(a, ShroudlyVpnService.ACTION_CONNS, "CONNS")
        }
        val own = AppSettings.ownServer(a)
        val ownOn = own != null
        // No Tor in this copy (the lite APK): nothing to turn on or choose.
        val lite = !TorRoute.bundled(a)
        val torOn = !lite && TorRoute.enabled(a)
        val torSites = Conns.torSites(a)
        val ownHost = own?.let { OwnServer.describe(it) }
        val rows = if (on) Conns.rows.filter { !it.blocked && !Conns.isSystem(it.host, ownHost) && (it.down > 0 || it.active > 0) } else emptyList()
        val learned = Learned(Saver.shared.get(a.getSharedPreferences("engine", Activity.MODE_PRIVATE), "learned"))
        val ms = System.currentTimeMillis()
        fun technique(host: String) = learned.techniqueFor(host, ms)
        val list = rows.filter { it.route in BYPASSED || chosen(torSites, it.host) != null }.take(80)
        val exit = if (on) Protection.ownServerExit else null
        val key = listOf(on, ownOn, ownHost, torOn, lite, TorRoute.state, Protection.ownServerDown != null, exit, Protection.ownServerExitCc,
            Protection.lastOpened?.technique, torSites.sorted(), list.map { "${it.host}|${it.route}|${it.active > 0}|${it.ago / 60000}" }).joinToString("\u0001")
        if (key == shown) return
        shown = key
        while (view.childCount > 1) view.removeViewAt(1)
        val n = NumberFormat.getIntegerInstance(a.resources.configuration.locales[0])
        fun count(route: String) = n.format(rows.count { it.route == route })

        view.addView(TextView(a).apply {
            text = a.getString(if (ownOn) R.string.routesDescOwn else R.string.routesDesc)
            textSize = 14f
            setTextColor(a.getColor(R.color.text_dim))
            setLineSpacing(0f, 1.1f)
            textAlignment = View.TEXT_ALIGNMENT_VIEW_START
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(14f) })

        val ok = a.getColor(R.color.ok)
        val warn = a.getColor(R.color.warn)
        val faint = a.getColor(R.color.text_faint)
        val accent = Accent.color(a, R.attr.accentLight)
        val last = Protection.lastOpened
        val direct = card(
            if (ownOn) null else text(R.string.routeStep, "n" to n.format(1)), R.drawable.ic_zap, a.getString(R.string.routeDirect), ownOn,
            a.getString(if (ownOn) R.string.routeNotUsed else if (on) R.string.routeOn else R.string.routeOff),
            if (!ownOn && on) ok else faint,
            listOf(
                a.getString(R.string.routeOpened) to count("technique"),
                a.getString(R.string.techniqueLabel) to (last?.technique?.takeIf { it.isNotEmpty() && it != "Tor" } ?: "—"),
                a.getString(R.string.sitesSeeIp) to a.getString(R.string.yourOwnIp),
            ), null, null,
        )
        val server = card(
            if (ownOn) a.getString(R.string.routeEverySite) else null, R.drawable.ic_server, a.getString(R.string.ownServer), !ownOn,
            a.getString(when {
                !ownOn -> R.string.routeNotSet
                !on -> R.string.routeOff
                Protection.ownServerDown != null -> R.string.ownServerDown
                else -> R.string.routeConnected
            }),
            if (!ownOn || !on) faint else if (Protection.ownServerDown != null) warn else accent,
            listOf(
                a.getString(R.string.routeServer) to (ownHost ?: "—"),
                a.getString(R.string.routeOpened) to count("server"),
                a.getString(R.string.sitesSeeIp) to (exit?.let { OwnServer.withPlace(it, Protection.ownServerExitCc, a.resources.configuration.locales[0]) } ?: "—"),
            ),
            a.getString(if (ownOn) R.string.routeEditServer else R.string.routeAddServer), { settings(2) },
        )
        val tor = card(
            if (ownOn) null else text(R.string.routeStep, "n" to n.format(2)), R.drawable.ic_globe, a.getString(R.string.routeTorTitle), ownOn || !torOn,
            a.getString(when {
                lite -> R.string.routeUnavailable
                ownOn -> R.string.routeNotUsed
                !torOn -> R.string.routeOff
                TorRoute.state == "failed" -> R.string.lastResortFailed
                else -> R.string.routeWhenNeeded
            }),
            if (lite || ownOn || !torOn) faint else warn,
            listOf(
                a.getString(R.string.routeOpened) to count("tor"),
                a.getString(R.string.routeChosenSites) to n.format(torSites.size),
            ),
            if (lite) null else a.getString(R.string.routeTorSettings), { settings(1) },
        )
        for (c in if (ownOn) listOf(server, direct, tor) else listOf(direct, tor, server)) {
            view.addView(c, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(12f) })
        }

        // The sites that needed a way, newest first.
        val table = LinearLayout(a).apply {
            orientation = LinearLayout.VERTICAL
            background = a.getDrawable(R.drawable.card)
            setPadding(dp(16f), dp(14f), dp(16f), dp(8f))
        }
        table.addView(TextView(a).apply {
            setText(R.string.rememberedTitle)
            textSize = 15f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setTextColor(a.getColor(R.color.text))
            if (android.os.Build.VERSION.SDK_INT >= 28) isAccessibilityHeading = true
        })
        table.addView(TextView(a).apply {
            setText(R.string.rememberedDesc)
            textSize = 12.5f
            setTextColor(faint)
            setPadding(0, dp(2f), 0, dp(6f))
        })
        for (r in list) table.addView(siteRow(r, technique(r.host), chosen(torSites, r.host), !lite && !ownOn))
        if (list.isEmpty()) table.addView(TextView(a).apply {
            setText(if (on) R.string.rememberedEmpty else R.string.statsInactiveHint)
            textSize = 13f
            setTextColor(faint)
            setPadding(0, dp(4f), 0, dp(8f))
        })
        view.addView(table, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }

    private fun chosen(torSites: Set<String>, host: String): String? = torSites.firstOrNull { host == it || host.endsWith(".$it") }

    /* Settings on one of its tabs (0 General, 1 Connection, 2 Sharing). */
    private fun settings(tabIndex: Int) {
        a.getSharedPreferences("ui", Activity.MODE_PRIVATE).edit().putInt("settingsTab", tabIndex).apply()
        Chrome.go(a, Chrome.Tab.SETTINGS)
    }

    private fun card(step: String?, icon: Int, title: String, dim: Boolean, state: String, tone: Int, rows: List<Pair<String, String>>, button: String?, onButton: (() -> Unit)?): View {
        val c = LinearLayout(a).apply {
            orientation = LinearLayout.VERTICAL
            background = a.getDrawable(R.drawable.card)
            setPadding(dp(16f), dp(14f), dp(16f), dp(12f))
            alpha = if (dim) 0.72f else 1f
        }
        val head = LinearLayout(a).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        head.addView(ImageView(a).apply {
            setImageResource(icon)
            imageTintList = android.content.res.ColorStateList.valueOf(a.getColor(R.color.text))
            setPadding(dp(7f), dp(7f), dp(7f), dp(7f))
            background = GradientDrawable().apply {
                cornerRadius = 9 * d
                setColor(Accent.color(a, R.attr.raisedFill))
                setStroke(dp(1f), a.getColor(R.color.line_strong))
            }
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }, LinearLayout.LayoutParams(dp(34f), dp(34f)))
        val names = LinearLayout(a).apply { orientation = LinearLayout.VERTICAL }
        if (step != null) names.addView(TextView(a).apply { text = step; textSize = 12f; setTextColor(a.getColor(R.color.text_faint)) })
        names.addView(TextView(a).apply {
            text = title
            textSize = 16f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setTextColor(a.getColor(R.color.text))
            if (android.os.Build.VERSION.SDK_INT >= 28) isAccessibilityHeading = true
        })
        head.addView(names, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(11f) })
        c.addView(head)
        c.addView(TextView(a).apply {
            text = state
            textSize = 13f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setTextColor(tone)
            setPadding(0, dp(10f), 0, dp(6f))
        })
        for ((k, v) in rows) {
            c.addView(View(a).apply { setBackgroundColor(a.getColor(R.color.line)) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1f)))
            val row = LinearLayout(a).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(0, dp(9f), 0, dp(9f))
                // One sentence for TalkBack.
                isFocusable = true
                contentDescription = "$k: $v"
            }
            row.addView(TextView(a).apply { text = k; textSize = 13.5f; setTextColor(a.getColor(R.color.text_dim)); importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO },
                LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            row.addView(TextView(a).apply {
                text = v
                textSize = 13.5f
                typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
                setTextColor(a.getColor(R.color.text))
                gravity = Gravity.END
                textDirection = View.TEXT_DIRECTION_ANY_RTL
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1.2f).apply { marginStart = dp(10f) })
            c.addView(row)
        }
        if (button != null && onButton != null) {
            c.addView(TextView(a).apply {
                text = button
                textSize = 13.5f
                typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
                setTextColor(a.getColor(R.color.text))
                gravity = Gravity.CENTER
                minHeight = dp(48f)
                setPadding(dp(14f), 0, dp(14f), 0)
                setBackgroundResource(R.drawable.button_ghost)
                isFocusable = true
                setOnClickListener { onButton() }
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(4f) })
        }
        return c
    }

    private fun siteRow(r: Conns.Row, technique: String, chosen: String?, torUsable: Boolean): View {
        val row = LinearLayout(a).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(8f), 0, dp(8f))
        }
        val name = r.host.removePrefix("www.")
        row.addView(TextView(a).apply {
            text = (name.firstOrNull() ?: '?').uppercaseChar().toString()
            textSize = 13f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setTextColor(a.getColor(R.color.text_dim))
            gravity = Gravity.CENTER
            background = GradientDrawable().apply {
                cornerRadius = 8 * d
                setColor(Accent.color(a, R.attr.raisedFill))
                setStroke(dp(1f), a.getColor(R.color.line_strong))
            }
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }, LinearLayout.LayoutParams(dp(30f), dp(30f)))
        val tone = when (r.route) {
            "tor" -> a.getColor(R.color.warn)
            "server" -> Accent.color(a, R.attr.accentLight)
            "technique" -> a.getColor(R.color.ok)
            else -> a.getColor(R.color.text_faint)
        }
        val way = when (r.route) {
            "tor" -> a.getString(R.string.routeTor)
            "server" -> a.getString(R.string.routeOwnServer)
            "technique" -> if (technique.isNotEmpty()) text(R.string.routeTechniqueNamed, "technique" to technique) else a.getString(R.string.routeTechnique)
            "udp" -> "UDP"
            else -> a.getString(R.string.routeNotBlocked)
        }
        val ago = if (r.active > 0) a.getString(R.string.siteOpenNow)
            else if (r.ago >= 0) android.text.format.DateUtils.getRelativeTimeSpanString(System.currentTimeMillis() - r.ago, System.currentTimeMillis(), android.text.format.DateUtils.MINUTE_IN_MILLIS).toString()
            else ""
        val texts = LinearLayout(a).apply { orientation = LinearLayout.VERTICAL }
        texts.addView(TextView(a).apply {
            text = r.host
            textSize = 14.5f
            setTextColor(a.getColor(R.color.text))
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            textDirection = View.TEXT_DIRECTION_LTR
            textAlignment = View.TEXT_ALIGNMENT_VIEW_START
        })
        val sb = android.text.SpannableStringBuilder(way)
        sb.setSpan(android.text.style.ForegroundColorSpan(tone), 0, sb.length, android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        if (ago.isNotEmpty()) sb.append(" · ").append(ago)
        texts.addView(TextView(a).apply {
            text = sb
            textSize = 12.5f
            setTextColor(a.getColor(R.color.text_faint))
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
        })
        row.addView(texts, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(12f) })
        val button = when {
            chosen != null -> a.getString(R.string.connsTorBack)
            torUsable -> a.getString(R.string.connsTor)
            else -> null
        }
        if (button != null) row.addView(TextView(a).apply {
            text = button
            textSize = 12.5f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setTextColor(if (chosen != null) Accent.color(a, R.attr.accentLight) else a.getColor(R.color.text))
            gravity = Gravity.CENTER
            minHeight = dp(44f)
            setPadding(dp(12f), 0, dp(12f), 0)
            setBackgroundResource(R.drawable.button_ghost)
            contentDescription = "$button: ${r.host}"
            setOnClickListener {
                // As Connections does it (ConnectionsActivity): kept, the
                // engine told, and choosing Tor is consent to it.
                Conns.setTorSite(a, chosen ?: r.host, chosen == null)
                shown = null
                render()
            }
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = dp(8f) })
        return row
    }

    companion object {
        private val BYPASSED = setOf("technique", "server", "tor")
    }
}
