package me.codeshare.shroudly

import android.app.Activity
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.text.Editable
import android.text.TextUtils
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView

/* The B design's Logs (the desktop's LogsPanel.js): a search box, All /
 * Warnings · N / Opened, and the lines as cards, newest first: an opened
 * site as "x.com opened" over "technique · 3 tries · 1.2 s", other lines cut
 * at their first "; " or ": " into a title and the rest. */
class LogsPage(private val a: Activity, private val box: LinearLayout) {
    private enum class Filter { ALL, WARN, OPENED }

    private class Entry(val time: String, val title: String, val sub: String, val opened: Boolean, val warn: Boolean, val raw: String)

    private var filter = Filter.ALL
    private var query = ""
    private val pills = LinearLayout(a)
    private val list = LinearLayout(a)
    private val empty = TextView(a)
    private var shown = ""
    private var lines: List<String> = emptyList()

    private fun dp(v: Float) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, a.resources.displayMetrics).toInt()
    private fun lp(w: Int = ViewGroup.LayoutParams.MATCH_PARENT, h: Int = ViewGroup.LayoutParams.WRAP_CONTENT, weight: Float = 0f, top: Int = 0) =
        LinearLayout.LayoutParams(w, h, weight).apply { topMargin = dp(top.toFloat()) }

    init {
        box.orientation = LinearLayout.VERTICAL
        val search = EditText(a).apply {
            hint = a.getString(R.string.logsSearch)
            textSize = 14f
            setTextColor(a.getColor(R.color.text))
            setHintTextColor(a.getColor(R.color.text_faint))
            isSingleLine = true
            background = Glass.pane(a, 12f)
            setPadding(dp(14f), dp(10f), dp(14f), dp(10f))
            textDirection = View.TEXT_DIRECTION_LTR
            textAlignment = View.TEXT_ALIGNMENT_VIEW_START
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, st: Int, c: Int, af: Int) {}
                override fun onTextChanged(s: CharSequence?, st: Int, b: Int, c: Int) {}
                override fun afterTextChanged(s: Editable?) { query = s?.toString()?.trim()?.lowercase() ?: ""; draw() }
            })
        }
        box.addView(search, lp())
        pills.orientation = LinearLayout.HORIZONTAL
        box.addView(pills, lp(top = 12))
        list.orientation = LinearLayout.VERTICAL
        box.addView(list, lp(top = 12))
        empty.apply { textSize = 13f; setTextColor(a.getColor(R.color.text_faint)); gravity = Gravity.CENTER; setPadding(0, dp(24f), 0, dp(24f)) }
    }

    /* The lines again (AppLog); drawn again only when something changed. */
    fun set(all: List<String>) {
        lines = all
        draw()
    }

    private fun entry(line: String): Entry {
        // "12-22 19:04:05.123 message": the time of day, then the message.
        val m = STAMP.find(line)
        val time = m?.groupValues?.get(1) ?: ""
        val msg = if (m != null) line.substring(m.range.last + 1) else line
        OPENED.find(msg)?.let { o ->
            val parts = mutableListOf(o.groupValues[2], a.text(R.string.logsTries, "count" to o.groupValues[3]))
            o.groupValues[4].toDoubleOrNull()?.let { parts += Format.seconds((it * 1000).toLong(), a.resources.configuration.locales[0]) }
            return Entry(time, a.text(R.string.lastOpenedTitle, "host" to o.groupValues[1]), parts.joinToString(" · "), true, false, line)
        }
        val warn = WARN.containsMatchIn(msg)
        for (sep in listOf("; ", ": ")) {
            val i = msg.indexOf(sep)
            if (i in 3..48 && msg.length - i - sep.length >= 6) return Entry(time, msg.substring(0, i), msg.substring(i + sep.length), false, warn, line)
        }
        return Entry(time, msg, "", false, warn, line)
    }

    private fun draw() {
        val all = lines.asReversed().map { entry(it) }
        val warnings = all.count { it.warn }
        val key = "${lines.size}|${lines.lastOrNull()}|$filter|$query|$warnings"
        if (key == shown) return
        shown = key

        pills.removeAllViews()
        for ((f, label) in listOf(
            Filter.ALL to a.getString(R.string.logAll),
            Filter.WARN to (if (warnings > 0) "${a.getString(R.string.logsWarnings)} · $warnings" else a.getString(R.string.logsWarnings)),
            Filter.OPENED to a.getString(R.string.logsOpened),
        )) {
            val on = f == filter
            pills.addView(TextView(a).apply {
                text = label
                textSize = 13f
                maxLines = 1
                setPadding(dp(14f), dp(7f), dp(14f), dp(7f))
                setTextColor(a.getColor(if (on) R.color.bg else R.color.text_dim))
                background = if (!on && Glass.on(a)) Glass.pane(a, 16f) else GradientDrawable().apply {
                    cornerRadius = dp(16f).toFloat()
                    if (on) setColor(a.getColor(R.color.text)) else { setColor(0); setStroke(dp(1f), a.getColor(R.color.line_strong)) }
                }
                isClickable = true
                isFocusable = true
                isSelected = on
                setOnClickListener { filter = f; draw() }
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginEnd = dp(8f) })
        }

        list.removeAllViews()
        val rows = all.filter {
            (filter == Filter.ALL || (filter == Filter.WARN && it.warn) || (filter == Filter.OPENED && it.opened)) &&
                (query.isEmpty() || it.raw.lowercase().contains(query) || it.title.lowercase().contains(query))
        }.take(MAX)
        if (rows.isEmpty()) {
            empty.text = a.getString(R.string.noLogs)
            list.addView(empty, lp())
            return
        }
        val accent = Accent.color(a, R.attr.accent)
        for ((i, e) in rows.withIndex()) {
            val card = LinearLayout(a).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                background = a.getDrawable(R.drawable.card)
                setPadding(dp(14f), dp(12f), dp(14f), dp(12f))
            }
            val tint = when { e.opened -> accent; e.warn -> a.getColor(R.color.warn); else -> a.getColor(R.color.text_dim) }
            val icon = FrameLayout(a).apply {
                background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(Accent.color(a, R.attr.raisedFill)) }
            }
            // The site's own logo, how it went as a dot on it; the sign alone for a line about no known site.
            val logo = Brands.named(e.raw)
            icon.addView(ImageView(a).apply {
                setImageResource(if (logo != 0) logo else if (e.opened) R.drawable.ic_check else R.drawable.ic_info)
                if (logo == 0) imageTintList = android.content.res.ColorStateList.valueOf(tint)
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }, FrameLayout.LayoutParams(dp(15f), dp(15f), Gravity.CENTER))
            if (logo != 0 && (e.opened || e.warn)) icon.addView(View(a).apply {
                background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(tint) }
            }, FrameLayout.LayoutParams(dp(7f), dp(7f), Gravity.BOTTOM or Gravity.END))
            card.addView(icon, LinearLayout.LayoutParams(dp(28f), dp(28f)))
            val texts = LinearLayout(a).apply { orientation = LinearLayout.VERTICAL }
            texts.addView(TextView(a).apply {
                text = e.title
                textSize = 13.5f
                setTextColor(a.getColor(R.color.text))
                typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
                maxLines = 2
                ellipsize = TextUtils.TruncateAt.END
                textAlignment = View.TEXT_ALIGNMENT_VIEW_START
            }, lp())
            if (e.sub.isNotEmpty()) texts.addView(TextView(a).apply {
                text = e.sub
                textSize = 12f
                setTextColor(a.getColor(R.color.text_dim))
                maxLines = 3
                ellipsize = TextUtils.TruncateAt.END
                textAlignment = View.TEXT_ALIGNMENT_VIEW_START
            }, lp(top = 2))
            card.addView(texts, lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(12f) })
            card.addView(TextView(a).apply {
                text = e.time
                textSize = 11.5f
                setTextColor(a.getColor(R.color.text_faint))
                textDirection = View.TEXT_DIRECTION_LTR
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = dp(8f) })
            list.addView(card, lp(top = if (i == 0) 0 else 8))
        }
    }

    companion object {
        private const val MAX = 200
        private val STAMP = Regex("^\\d\\d-\\d\\d (\\d\\d:\\d\\d):\\d\\d\\.\\d{3} ")
        private val OPENED = Regex("^([A-Za-z0-9.:_-]+): blocked here, opened with (\\S+) \\((\\d+) tries, [^,)]+(?:, ([\\d.]+) s)?\\)")
        private val WARN = Regex("(?i)\\b(could not|cannot|can't|failed|fails|did not|error|not reachable|unavailable|giving up|refused|denied|timed out)\\b")
    }
}
