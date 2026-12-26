package me.codeshare.shroudly

import android.app.Activity
import android.content.Context
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.SystemClock
import android.text.Editable
import android.text.InputType
import android.text.Spanned
import android.text.SpannableStringBuilder
import android.text.TextUtils
import android.text.TextWatcher
import android.text.format.DateUtils
import android.text.style.ForegroundColorSpan
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.text.NumberFormat

/*
 * A tablet's window, as the desktop's wide one (app/page.js,
 * components/SitesPanel.js, ControlPanel.js; the iPad's WideHome.swift): the
 * pages on a rail at the side instead of the bar at the bottom, and with the
 * room for it the sites opened beside the map, how it is going along the
 * bottom. A phone, on its side too, keeps the bar at the bottom.
 */
object Wide {
    /* From 700 dp across, on a screen of 600 or more. A resource by width
     * (values/wide.xml and its two others), so that Android makes a window
     * anew when a fold opened or a window drawn wider crosses it: one made
     * for a phone cannot take the rail. */
    fun rail(ctx: Context): Boolean = !Tv.isTv(ctx) && ctx.resources.getBoolean(R.bool.wide_rail)

    /* The sites beside the map, from the desktop's width for it (980 dp). */
    fun sites(ctx: Context): Boolean = rail(ctx) && ctx.resources.getBoolean(R.bool.wide_sites)

    /* A window's frame (one under the other) with the rail at its side. */
    fun arrange(frame: LinearLayout, rail: View) {
        val kids = (0 until frame.childCount).map { frame.getChildAt(it) }.filter { it !== rail }
        frame.removeAllViews()
        val inner = LinearLayout(frame.context).apply { orientation = LinearLayout.VERTICAL }
        for (k in kids) inner.addView(k, k.layoutParams)
        frame.orientation = LinearLayout.HORIZONTAL
        frame.addView(inner, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f))
        frame.addView(rail, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }
}

/* The quick switches: the chips on a phone's Protection page, the rail's
 * last buttons on a tablet: ads and trackers (the copy from GitHub,
 * AdBlock.offered) and the last way out (not in the lite APK, which has no
 * Tor: TorRoute.bundled). */
object QuickModes {
    data class Mode(val id: String, val label: Int, val icon: Int, val on: Boolean)

    fun list(ctx: Context): List<Mode> = listOfNotNull(
        if (AdBlock.offered(ctx)) Mode("ads", R.string.modeAds, R.drawable.ic_ads_off, AdBlock.enabled(ctx)) else null,
        if (TorRoute.bundled(ctx)) Mode("tor", R.string.sitesTor, R.drawable.ic_globe, TorRoute.enabled(ctx)) else null,
    )

    fun flip(ctx: Context, m: Mode) {
        if (m.id == "ads") {
            AdBlock.setEnabled(ctx, !m.on)
            Protector.tell(ctx, ShroudlyVpnService.ACTION_ADBLOCK)
        } else {
            TorRoute.setEnabled(ctx, !m.on)
            if (m.on) TorAsk.rest(ctx)
            Protector.tell(ctx, ShroudlyVpnService.ACTION_SETTINGS, "torLastResort")
        }
    }

    /* A switch to TalkBack: its name, on or off. */
    fun asSwitch(v: View, on: Boolean) {
        v.accessibilityDelegate = object : View.AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.className = android.widget.Switch::class.java.name
                info.isCheckable = true
                info.isChecked = on
            }
        }
    }
}

/* The rail: the pages, their names under their icons, then the switches. */
@android.annotation.SuppressLint("ViewConstructor")
class Rail(private val a: Activity, selected: Chrome.Tab, onTab: (Chrome.Tab) -> Unit) : LinearLayout(a) {
    private val d = resources.displayMetrics.density
    private fun dp(v: Float) = (v * d).toInt()
    private val modes = LinearLayout(a).apply { orientation = VERTICAL; gravity = Gravity.CENTER_HORIZONTAL }
    private var shown: List<QuickModes.Mode>? = null
    // Settings has the same switches: looked at again while it is seen.
    private val again = object : Runnable {
        override fun run() { showModes(); postDelayed(this, 1000) }
    }

    init {
        orientation = HORIZONTAL
        if (Glass.on(a)) background = Glass.pane(a, 20f) else {
            setBackgroundColor(a.getColor(R.color.surface))
            addView(View(a).apply { setBackgroundColor(a.getColor(R.color.line)) }, LayoutParams(dp(1f), ViewGroup.LayoutParams.MATCH_PARENT))
        }
        val col = LinearLayout(a).apply { orientation = VERTICAL; gravity = Gravity.CENTER_HORIZONTAL; setPadding(0, dp(10f), 0, dp(10f)) }
        val accent = Accent.color(a, R.attr.accentLight)
        val lit = Chrome.litFor(a, selected)
        for (t in Chrome.tabs(a)) {
            val on = t == lit
            col.addView(cell(t.icon, a.getString(t.label), if (on) accent else a.getColor(R.color.text_dim), on, false).apply {
                id = Chrome.idOf(t)
                isSelected = on
                setOnClickListener { if (!on) onTab(t) }
            }, cellSize())
        }
        col.addView(modes)
        addView(ScrollView(a).apply { isVerticalScrollBarEnabled = false; addView(col) }, LayoutParams(dp(84f), ViewGroup.LayoutParams.MATCH_PARENT))
        showModes()
    }

    private fun cellSize() = LayoutParams(dp(74f), ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(2f) }

    private fun showModes() {
        val now = QuickModes.list(a)
        if (now == shown) return
        shown = now
        modes.removeAllViews()
        if (now.isEmpty()) return
        modes.addView(View(a).apply { setBackgroundColor(a.getColor(R.color.line)) },
            LayoutParams(dp(40f), dp(1f)).apply { topMargin = dp(6f); bottomMargin = dp(8f) })
        for (m in now) modes.addView(cell(m.icon, a.getString(m.label), a.getColor(if (m.on) R.color.text else R.color.text_dim), false, m.on).apply {
            QuickModes.asSwitch(this, m.on)
            setOnClickListener { QuickModes.flip(a, m); showModes() }
        }, cellSize())
    }

    private fun cell(icon: Int, name: String, tint: Int, lit: Boolean, dot: Boolean): View {
        val c = LinearLayout(a).apply {
            orientation = VERTICAL
            gravity = Gravity.CENTER
            minimumHeight = dp(58f)
            setPadding(dp(2f), dp(7f), dp(2f), dp(7f))
            isClickable = true
            isFocusable = true
            contentDescription = name
        }
        val box = FrameLayout(a)
        box.addView(ImageView(a).apply {
            setImageResource(icon)
            imageTintList = android.content.res.ColorStateList.valueOf(tint)
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        }, FrameLayout.LayoutParams(dp(21f), dp(21f), Gravity.CENTER))
        if (dot) box.addView(View(a).apply {
            background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(a.getColor(R.color.ok)) }
        }, FrameLayout.LayoutParams(dp(7f), dp(7f), Gravity.TOP or Gravity.END))
        c.addView(box, LayoutParams(dp(30f), dp(23f)))
        c.addView(TextView(a).apply {
            text = name
            textSize = 11f
            gravity = Gravity.CENTER
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            if (lit) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setTextColor(a.getColor(if (lit || dot) R.color.text else R.color.text_dim))
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        }, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(3f) })
        return c
    }

    override fun onAttachedToWindow() { super.onAttachedToWindow(); post(again) }
    override fun onDetachedFromWindow() { removeCallbacks(again); super.onDetachedFromWindow() }
}

/* The sites opened since protection started, the newest first, each with
 * the way it went and how many connections it had. On top "Automatic":
 * Shroudly picks the way for each site by itself. */
@android.annotation.SuppressLint("ViewConstructor")
class SitesPanel(private val a: Activity) : LinearLayout(a) {
    private val d = resources.displayMetrics.density
    private fun dp(v: Float) = (v * d).toInt()
    private val rows = LinearLayout(a).apply { orientation = VERTICAL }
    private val tabs = LinearLayout(a).apply { orientation = HORIZONTAL }
    private var filter = "all"
    private var query = ""
    private var asked = 0L
    private var shown: String? = null

    init {
        orientation = VERTICAL
        if (Glass.on(a)) { background = Glass.pane(a, 20f); clipToOutline = true } else setBackgroundColor(a.getColor(R.color.surface))
        setPadding(dp(10f), dp(14f), dp(10f), 0)
        // The search box does not take the focus (nor a keyboard) by itself.
        isFocusableInTouchMode = true
        descendantFocusability = FOCUS_BEFORE_DESCENDANTS
        addView(EditText(a).apply {
            setHint(R.string.sitesSearch)
            contentDescription = a.getString(R.string.sitesSearch)
            textSize = 14f
            maxLines = 1
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setTextColor(a.getColor(R.color.text))
            setHintTextColor(a.getColor(R.color.text_faint))
            background = box(8f)
            minHeight = dp(44f)
            setPadding(dp(12f), 0, dp(12f), 0)
            val icon = a.getDrawable(R.drawable.ic_search)?.mutate()?.apply { setBounds(0, 0, dp(16f), dp(16f)); setTint(a.getColor(R.color.text_faint)) }
            setCompoundDrawablesRelative(icon, null, null, null)
            compoundDrawablePadding = dp(8f)
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, st: Int, c: Int, n: Int) {}
                override fun onTextChanged(s: CharSequence?, st: Int, b: Int, c: Int) {}
                override fun afterTextChanged(s: Editable?) { query = s.toString().trim().lowercase(); render() }
            })
        }, across(0f, 4f))
        tabs.background = box(9f)
        tabs.setPadding(dp(3f), dp(3f), dp(3f), dp(3f))
        addView(tabs, across(12f, 4f))
        showTabs()
        addView(automatic(), across(12f, 0f))
        val head = LinearLayout(a).apply { orientation = HORIZONTAL; setPadding(dp(10f), 0, dp(10f), 0) }
        head.addView(small(R.string.recentSites).apply { if (android.os.Build.VERSION.SDK_INT >= 28) isAccessibilityHeading = true }, LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        head.addView(small(R.string.sitesConnections))
        addView(head, across(16f, 0f).apply { bottomMargin = dp(6f) })
        addView(ScrollView(a).apply { isVerticalScrollBarEnabled = false; addView(rows) }, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
    }

    private fun across(top: Float, side: Float) = LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        topMargin = dp(top); marginStart = dp(side); marginEnd = dp(side)
    }
    private fun box(r: Float) = GradientDrawable().apply { cornerRadius = r * d; setColor(if (Glass.on(a)) Accent.color(a, R.attr.raisedFill) else a.getColor(R.color.bg)); setStroke(dp(1f), a.getColor(R.color.line)) }
    private fun small(res: Int) = TextView(a).apply { setText(res); textSize = 12f; setTextColor(a.getColor(R.color.text_faint)) }

    private fun showTabs() {
        tabs.removeAllViews()
        val list = listOf("all" to R.string.sitesAll, "bypassed" to R.string.sitesBypassed) +
            (if (TorRoute.bundled(a)) listOf("tor" to R.string.sitesTor) else emptyList())
        for ((id, label) in list) tabs.addView(TextView(a).apply {
            setText(label)
            textSize = 12.5f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            gravity = Gravity.CENTER
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            minHeight = dp(36f)
            isSelected = filter == id
            isFocusable = true
            setTextColor(a.getColor(if (filter == id) R.color.text else R.color.text_dim))
            if (filter == id) background = GradientDrawable().apply { cornerRadius = 6 * d; setColor(Accent.color(a, R.attr.raisedFill)) }
            setOnClickListener { filter = id; showTabs(); render() }
        }, LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    }

    private fun automatic(): View {
        val row = LinearLayout(a).apply {
            orientation = HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(10f), dp(10f), dp(10f), dp(10f))
            background = GradientDrawable().apply { cornerRadius = 8 * d; setColor(Accent.color(a, R.attr.raisedFill)) }
        }
        row.addView(ImageView(a).apply {
            setImageResource(R.drawable.ic_zap)
            imageTintList = android.content.res.ColorStateList.valueOf(a.getColor(R.color.on_accent))
            setPadding(dp(7f), dp(7f), dp(7f), dp(7f))
            background = GradientDrawable().apply { cornerRadius = 8 * d; setColor(Accent.color(a, R.attr.accent)) }
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        }, LayoutParams(dp(30f), dp(30f)))
        val names = LinearLayout(a).apply { orientation = VERTICAL }
        names.addView(line(a.getString(R.string.autoRowTitle), 13.5f, R.color.text, true))
        names.addView(line(a.getString(R.string.autoRowDesc), 12f, R.color.text_dim, false))
        row.addView(names, LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(12f) })
        row.addView(ImageView(a).apply {
            setImageResource(R.drawable.ic_check)
            imageTintList = android.content.res.ColorStateList.valueOf(a.getColor(R.color.ok))
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        }, LayoutParams(dp(16f), dp(16f)))
        return row
    }

    private fun line(s: CharSequence, size: Float, color: Int, strong: Boolean) = TextView(a).apply {
        text = s
        textSize = size
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        setTextColor(a.getColor(color))
        if (strong) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        textAlignment = View.TEXT_ALIGNMENT_VIEW_START
    }

    /* Each second while the page shows; the engine is asked every two, and
     * the list is drawn again only when something in it changed. */
    fun render() {
        val on = Protection.state == Protection.State.ON
        val now = SystemClock.elapsedRealtime()
        if (on && now - asked > 2000) {
            asked = now
            Protector.tell(a, ShroudlyVpnService.ACTION_CONNS, "CONNS")
        }
        val own = AppSettings.ownServer(a)?.let { OwnServer.describe(it) }
        val list = if (!on) emptyList() else pick(Conns.rows, filter, query) { Conns.isSystem(it, own) }
        val key = "$on $filter $query " + list.joinToString("\u0001") { "${it.host}|${it.route}|${it.active > 0}|${it.conns}|${it.ago / 60000}" }
        if (key == shown) return
        shown = key
        rows.removeAllViews()
        val learned = Learned(Saver.shared.get(a.getSharedPreferences("engine", Activity.MODE_PRIVATE), "learned"))
        val n = NumberFormat.getIntegerInstance(resources.configuration.locales[0])
        for (r in list) rows.addView(row(r, learned.techniqueFor(r.host, System.currentTimeMillis()), n))
        if (list.isEmpty()) rows.addView(TextView(a).apply {
            setText(if (!on) R.string.statsInactiveHint else if (query.isEmpty() && filter == "all") R.string.connsEmpty else R.string.sitesNoneMatch)
            textSize = 12.5f
            setTextColor(a.getColor(R.color.text_faint))
            setPadding(dp(10f), dp(10f), dp(10f), dp(10f))
            textAlignment = View.TEXT_ALIGNMENT_VIEW_START
        })
    }

    private fun row(r: Conns.Row, technique: String, n: NumberFormat): View {
        val row = LinearLayout(a).apply {
            orientation = HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(10f), dp(8f), dp(10f), dp(8f))
        }
        row.addView(TextView(a).apply {
            text = (r.host.removePrefix("www.").firstOrNull() ?: '?').uppercaseChar().toString()
            textSize = 13f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setTextColor(a.getColor(R.color.text_dim))
            gravity = Gravity.CENTER
            background = GradientDrawable().apply { cornerRadius = 8 * d; setColor(Accent.color(a, R.attr.raisedFill)); setStroke(dp(1f), a.getColor(R.color.line)) }
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        }, LayoutParams(dp(30f), dp(30f)))
        val (way, tone) = when (r.route) {
            "tor" -> a.getString(R.string.routeTor) to a.getColor(R.color.warn)
            "server" -> a.getString(R.string.routeOwnServer) to Accent.color(a, R.attr.accentLight)
            "technique" -> (if (technique.isNotEmpty()) a.getString(R.string.routeTechniqueNamed).replace("{technique}", technique) else a.getString(R.string.routeTechnique)) to a.getColor(R.color.ok)
            "udp" -> "UDP" to a.getColor(R.color.text_faint)
            else -> a.getString(R.string.routeNotBlocked) to a.getColor(R.color.text_faint)
        }
        val now = System.currentTimeMillis()
        val ago = if (r.active > 0) a.getString(R.string.siteOpenNow)
            else if (r.ago >= 0) DateUtils.getRelativeTimeSpanString(now - r.ago, now, DateUtils.MINUTE_IN_MILLIS, DateUtils.FORMAT_ABBREV_RELATIVE).toString() else ""
        val sub = SpannableStringBuilder(way)
        sub.setSpan(ForegroundColorSpan(tone), 0, sub.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        if (ago.isNotEmpty()) sub.append(" · ").append(ago)
        val texts = LinearLayout(a).apply { orientation = VERTICAL }
        texts.addView(line(r.host, 13.5f, R.color.text, true).apply { textDirection = View.TEXT_DIRECTION_LTR })
        texts.addView(line(sub, 12f, R.color.text_faint, false))
        row.addView(texts, LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(12f); marginEnd = dp(8f) })
        row.addView(TextView(a).apply { text = n.format(r.conns); textSize = 12f; setTextColor(a.getColor(R.color.text_faint)) })
        return row
    }

    companion object {
        private val BYPASSED = setOf("technique", "server", "tor")
        /* What the list shows of the engine's (the desktop's sitesOf). */
        fun pick(rows: List<Conns.Row>, filter: String, query: String, system: (String) -> Boolean): List<Conns.Row> = rows.filter {
            !it.blocked && (it.down > 0 || it.active > 0) && !system(it.host) &&
                (filter == "all" || (if (filter == "tor") it.route == "tor" else it.route in BYPASSED)) &&
                (query.isEmpty() || query in it.host)
        }.take(60)
    }
}

/* Along the bottom while it works: how long, what sites see, what was
 * carried and how fast it goes. */
class StatusStrip(context: Context) : LinearLayout(context) {
    private val d = resources.displayMetrics.density
    private fun dp(v: Float) = (v * d).toInt()
    // Room for every cell (the desktop hides two in a window under 1180).
    private val roomy = resources.configuration.screenWidthDp >= 1180
    private val time = value(R.color.text_faint, 12f)
    private val opened = value()
    private val address = value()
    private val technique = value()
    private val bytes = value()
    private val speed = value()

    init {
        // The numbers that change each second keep their cell's width, so the lines between them stand still.
        bytes.minWidth = bytes.paint.measureText("888.8 MB").toInt()
        speed.minWidth = speed.paint.measureText("↓ 888 KB/s  ↑ 888 KB/s").toInt()
        orientation = HORIZONTAL
        background = context.getDrawable(R.drawable.card)
        // The lines between the cells: the row's own dividers. A View as tall as its
        // parent took all the height left on the page, and the strip covered the map.
        showDividers = SHOW_DIVIDER_MIDDLE
        dividerDrawable = android.graphics.drawable.GradientDrawable().apply { setColor(context.getColor(R.color.line)); setSize(dp(1f), 0) }
        val state = value(R.color.ok).apply { setText(R.string.protected_) }
        cell(state, time)
        if (roomy) cell(name(R.string.homeSitesOpened), opened)
        cell(name(R.string.sitesSeeIp), address)
        if (roomy) cell(name(R.string.techniqueLabel), technique)
        cell(name(R.string.dataTransferred), bytes)
        cell(TextView(context).apply {
            text = "${context.getString(R.string.download)} · ${context.getString(R.string.upload)}"
            style(R.color.text_faint, 12f)
        }, speed)
    }

    private fun TextView.style(color: Int, size: Float) {
        textSize = size
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        setTextColor(context.getColor(color))
        textAlignment = View.TEXT_ALIGNMENT_VIEW_START
    }
    private fun name(res: Int) = TextView(context).apply { setText(res); style(R.color.text_faint, 12f) }
    private fun value(color: Int = R.color.text, size: Float = 13.5f) = TextView(context).apply {
        style(color, size)
        if (size > 13f) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    }

    private fun cell(top: View, under: View) {
        val c = LinearLayout(context).apply { orientation = VERTICAL; gravity = Gravity.CENTER_VERTICAL; setPadding(dp(14f), dp(12f), dp(10f), dp(12f)) }
        c.addView(top)
        c.addView(under, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(4f) })
        // As wide as its words, and an equal share of what is left: with equal
        // cells the speeds and the longer names ended in "…" on a tablet.
        addView(c, LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT, 1f))
    }

    fun show(uptime: String, sites: String, seen: String, way: String, carried: String, down: CharSequence, up: CharSequence) {
        fun TextView.put(s: String) { if (text.toString() != s) text = s }
        time.put(uptime); opened.put(sites); address.put(seen); technique.put(way); bytes.put(carried)
        speed.put("↓ $down  ↑ $up")
    }
}
