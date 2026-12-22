package me.codeshare.shroudly

import android.app.Activity
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import java.text.NumberFormat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/* The B design's Statistics (the desktop's StatsPanel.js): the last day,
 * week or month of what Shroudly opened (SiteHistory): the traffic, the
 * sites, how many on the first try; one bar a day; the top five sites with
 * the technique that worked. Built in code into the page's statsB box. */
class StatsPage(private val a: Activity, private val box: LinearLayout) {
    private var span = 7
    private val seg = LinearLayout(a)
    private val totals = LinearLayout(a)
    private val daily = LinearLayout(a)
    private val dailyHead = TextView(a)
    private val dailyToday = TextView(a)
    private val bars = Bars(a)
    private val top = LinearLayout(a)
    private var shown = ""

    private fun dp(v: Float) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, a.resources.displayMetrics).toInt()
    private fun color(attrOrColor: Int, attr: Boolean = false) = if (attr) Accent.color(a, attrOrColor) else a.getColor(attrOrColor)
    private val locale: Locale get() = a.resources.configuration.locales[0]

    private fun card(v: LinearLayout, pad: Int = 16) = v.apply {
        background = a.getDrawable(R.drawable.card)
        setPadding(dp(pad.toFloat()), dp(pad.toFloat()), dp(pad.toFloat()), dp(pad.toFloat()))
    }

    private fun text(size: Float, c: Int, bold: Boolean = false) = TextView(a).apply {
        textSize = size
        setTextColor(c)
        if (bold) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    }

    private fun lp(w: Int = ViewGroup.LayoutParams.MATCH_PARENT, h: Int = ViewGroup.LayoutParams.WRAP_CONTENT, weight: Float = 0f, top: Int = 0) =
        LinearLayout.LayoutParams(w, h, weight).apply { topMargin = dp(top.toFloat()) }

    init {
        box.orientation = LinearLayout.VERTICAL
        // Today / 7 days / 30 days: a segmented control, as on the desktop.
        seg.orientation = LinearLayout.HORIZONTAL
        seg.background = GradientDrawable().apply { cornerRadius = dp(12f).toFloat(); setColor(a.getColor(R.color.surface)); setStroke(dp(1f), a.getColor(R.color.line)) }
        seg.setPadding(dp(3f), dp(3f), dp(3f), dp(3f))
        seg.contentDescription = a.getString(R.string.statsSpan)
        for (n in listOf(1, 7, 30)) {
            seg.addView(TextView(a).apply {
                tag = n
                text = if (n == 1) a.getString(R.string.statsToday) else a.text(R.string.statsDays, "count" to n)
                gravity = Gravity.CENTER
                textSize = 13f
                maxLines = 1
                setPadding(dp(8f), dp(7f), dp(8f), dp(7f))
                isClickable = true
                isFocusable = true
                setOnClickListener { span = n; shown = ""; refresh() }
            }, lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        }
        box.addView(seg, lp())

        card(totals).orientation = LinearLayout.HORIZONTAL
        box.addView(totals, lp(top = 14))

        card(daily).orientation = LinearLayout.VERTICAL
        val head = LinearLayout(a).apply { orientation = LinearLayout.HORIZONTAL }
        dailyHead.apply { textSize = 12f; setTextColor(a.getColor(R.color.text_dim)); text = a.getString(R.string.statsDaily) }
        dailyToday.apply { textSize = 12f; setTextColor(a.getColor(R.color.text_dim)) }
        head.addView(dailyHead, lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        head.addView(dailyToday, lp(ViewGroup.LayoutParams.WRAP_CONTENT))
        daily.addView(head, lp())
        daily.addView(bars, lp(h = dp(112f), top = 12))
        box.addView(daily, lp(top = 14))

        card(top).orientation = LinearLayout.VERTICAL
        top.setPadding(dp(16f), dp(16f), dp(16f), dp(6f))
        box.addView(top, lp(top = 14))
        refresh()
    }

    /* Bytes in the language's own number style ("1,8 GB" in Turkish). */
    private fun bytes(n: Long): String {
        if (n <= 0) return "0 MB"
        val u = listOf("B", "KB", "MB", "GB", "TB")
        var i = 0; var v = n.toDouble()
        while (v >= 1024 && i < u.size - 1) { v /= 1024; i++ }
        val f = NumberFormat.getNumberInstance(locale).apply {
            val d = if (i > 0 && v < 100) 1 else 0
            minimumFractionDigits = d; maximumFractionDigits = d
        }
        return "${f.format(v)} ${u[i]}"
    }

    private fun day(at: Long, long: Boolean = false): String =
        SimpleDateFormat(if (long) "d MMM" else "EEE", locale).format(Date(at))

    /* Read the history again; drawn again only when something changed. */
    fun refresh() {
        val h = SiteHistory.summary(a, span)
        val key = "$span|${h.bytes}|${h.sites}|${h.firstTry}|${h.top}|${h.bars.lastOrNull()}|$locale"
        if (key == shown) return
        shown = key
        val accent = Accent.color(a, R.attr.accent)
        for (i in 0 until seg.childCount) {
            val b = seg.getChildAt(i) as TextView
            val on = b.tag == span
            b.isSelected = on
            b.background = if (on) GradientDrawable().apply { cornerRadius = dp(9f).toFloat(); setColor(a.getColor(R.color.surface_2)) } else null
            b.setTextColor(a.getColor(if (on) R.color.text else R.color.text_dim))
            b.typeface = Typeface.create(if (on) "sans-serif-medium" else "sans-serif", Typeface.NORMAL)
            if (android.os.Build.VERSION.SDK_INT >= 30) b.stateDescription = if (on) a.getString(R.string.statsSpan) else null
        }

        totals.removeAllViews()
        val pct = h.firstTry?.let { NumberFormat.getPercentInstance(locale).format(it / 100.0) } ?: "—"
        listOf(bytes(h.bytes) to R.string.statsOpenedTraffic, NumberFormat.getIntegerInstance(locale).format(h.sites) to R.string.statsSites, pct to R.string.statsFirstTry)
            .forEachIndexed { i, (v, l) ->
                val col = LinearLayout(a).apply { orientation = LinearLayout.VERTICAL }
                col.addView(text(16f, a.getColor(R.color.text)).apply { text = v; maxLines = 1; ellipsize = TextUtils.TruncateAt.END; textDirection = View.TEXT_DIRECTION_LTR; textAlignment = View.TEXT_ALIGNMENT_VIEW_START }, lp())
                col.addView(text(12f, a.getColor(R.color.text_dim)).apply { text = a.getString(l) }, lp(top = 4))
                totals.addView(col, lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { if (i > 0) marginStart = dp(12f) })
            }

        val shownBars = h.bars.takeLast(maxOf(7, minOf(span, 30)))
        val today = shownBars.lastOrNull()
        dailyToday.text = if (today != null) "${day(today.at)} · ${bytes(today.bytes)}" else ""
        bars.set(shownBars.map { it.bytes }, shownBars.mapIndexed { i, b ->
            if (shownBars.size <= 7) day(b.at) else if ((shownBars.size - 1 - i) % 7 == 0) day(b.at, true) else ""
        }, accent)
        bars.contentDescription = shownBars.joinToString(", ") { "${day(it.at, true)}: ${bytes(it.bytes)}" }

        top.removeAllViews()
        top.addView(text(12f, a.getColor(R.color.text_dim)).apply { text = a.getString(R.string.statsTopSites) }, lp())
        if (h.top.isEmpty()) {
            top.addView(text(12f, a.getColor(R.color.text_faint)).apply { text = a.getString(R.string.statsNoneYet); setPadding(0, dp(12f), 0, dp(10f)) }, lp())
        }
        val max = maxOf(1L, h.top.firstOrNull()?.bytes ?: 1L)
        h.top.forEachIndexed { i, s ->
            if (i > 0) top.addView(View(a).apply { setBackgroundColor(a.getColor(R.color.line)) }, lp(h = dp(1f)))
            val row = LinearLayout(a).apply { orientation = LinearLayout.HORIZONTAL; setPadding(0, dp(10f), 0, dp(10f)) }
            val left = LinearLayout(a).apply { orientation = LinearLayout.VERTICAL }
            left.addView(text(14f, a.getColor(R.color.text), bold = true).apply {
                text = s.host; maxLines = 1; ellipsize = TextUtils.TruncateAt.END
                textDirection = View.TEXT_DIRECTION_LTR; textAlignment = View.TEXT_ALIGNMENT_VIEW_START
            }, lp())
            val track = android.widget.FrameLayout(a).apply {
                background = GradientDrawable().apply { cornerRadius = dp(2f).toFloat(); setColor(a.getColor(R.color.surface_2)) }
            }
            val fill = View(a).apply { background = GradientDrawable().apply { cornerRadius = dp(2f).toFloat(); setColor(accent) } }
            track.addView(fill, android.widget.FrameLayout.LayoutParams(0, dp(4f)))
            track.addOnLayoutChangeListener { v, l, _, r, _, _, _, _, _ ->
                val w = maxOf(dp(3f), ((r - l) * s.bytes / max).toInt())
                if (fill.layoutParams.width != w) v.post { fill.layoutParams = fill.layoutParams.apply { width = w }; fill.requestLayout() }
            }
            left.addView(track, lp(h = dp(4f), top = 10))
            row.addView(left, lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            val right = LinearLayout(a).apply { orientation = LinearLayout.VERTICAL; gravity = Gravity.END }
            right.addView(text(16f, a.getColor(R.color.text)).apply { text = bytes(s.bytes); maxLines = 1; textDirection = View.TEXT_DIRECTION_LTR }, lp(ViewGroup.LayoutParams.WRAP_CONTENT))
            right.addView(text(11f, a.getColor(R.color.text_dim)).apply { text = s.technique.ifEmpty { "—" }; maxLines = 1; ellipsize = TextUtils.TruncateAt.END; textDirection = View.TEXT_DIRECTION_LTR }, lp(ViewGroup.LayoutParams.WRAP_CONTENT, top = 4))
            row.addView(right, lp(dp(104f)).apply { marginStart = dp(12f) })
            top.addView(row, lp())
        }
    }

    /* One bar a day, today's in the accent, its name under it. */
    private class Bars(c: Context) : View(c) {
        private var values: List<Long> = emptyList()
        private var labels: List<String> = emptyList()
        private var accent = 0
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val label = Paint(Paint.ANTI_ALIAS_FLAG).apply { textAlign = Paint.Align.CENTER }
        private val r = RectF()
        private val d = c.resources.displayMetrics.density

        init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES }

        fun set(v: List<Long>, l: List<String>, accentColor: Int) { values = v; labels = l; accent = accentColor; invalidate() }

        override fun onDraw(canvas: Canvas) {
            if (values.isEmpty()) return
            val n = values.size
            val many = n > 7
            val gap = if (many) 3 * d else 10 * d
            val w = (width - gap * (n - 1)) / n
            val labelH = 20 * d
            val top = height - labelH
            val max = maxOf(1L, values.max())
            label.textSize = (if (many) 10f else 11f) * d
            val soft = (accent and 0x00FFFFFF) or (0x40 shl 24)
            for (i in 0 until n) {
                // Left to right in every language: the days run that way on the desktop too.
                val x = i * (w + gap)
                val hgt = maxOf(top * 0.03f, top * values[i] / max)
                r.set(x, top - hgt, x + w, top)
                paint.color = if (i == n - 1) accent else soft
                canvas.drawRoundRect(r, 4 * d, 4 * d, paint)
                val t = labels.getOrNull(i) ?: ""
                if (t.isNotEmpty()) {
                    label.color = if (i == n - 1) accent else context.getColor(R.color.text_faint)
                    label.typeface = Typeface.create(if (i == n - 1) "sans-serif-medium" else "sans-serif", Typeface.NORMAL)
                    canvas.drawText(t, x + w / 2, height - 5 * d, label)
                }
            }
        }
    }
}
