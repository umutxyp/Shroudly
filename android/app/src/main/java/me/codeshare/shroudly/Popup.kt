package me.codeshare.shroudly

import android.app.Activity
import android.app.Dialog
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import kotlin.math.max
import kotlin.math.min

/*
 * The one box Shroudly says things in that everybody should read: what a new
 * version changed, a note from its makers, an update. In the middle of the
 * screen, over everything, the same on every device (the desktop's
 * components/Popup.js, apple/App/Popup.swift).
 *
 * It fits every language, font size and screen: the text scrolls inside it
 * when it is long, and the buttons are always in sight below it, beside each
 * other where they fit and under each other where they do not.
 */
class Popup(private val activity: Activity, val key: String) {
    class Action(val label: CharSequence, val primary: Boolean = false, val run: () -> Unit)

    /* lead: said first, in the quieter colour. percent: a bar under the
     * text (-1: under way, how far is not known; null: none). close: the back
     * button and a touch beside the box; without it the box stays until
     * one of its buttons ends it. */
    class Content(
        val icon: Int, val title: CharSequence, val text: CharSequence, val lead: CharSequence? = null, val detail: CharSequence? = null,
        val percent: Int? = null, val actions: List<Action> = emptyList(), val close: (() -> Unit)? = null,
    )

    private val d = activity.resources.displayMetrics.density
    private fun dp(v: Int) = (v * d).toInt()

    private val icon = ImageView(activity).apply {
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        scaleType = ImageView.ScaleType.CENTER
        imageTintList = ColorStateList.valueOf(Accent.color(activity, R.attr.accentLight))
        background = GradientDrawable().apply { cornerRadius = 12 * d; setColor(Accent.color(activity, R.attr.accentSoft)) }
    }
    private val title = words(17.5f, R.color.text, strong = true)
    private val lead = words(14.5f, R.color.text_dim)
    private val text = words(14.5f, R.color.text)
    private val detail = words(14.5f, R.color.text_dim)
    private val bar = ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal).apply {
        max = 100
        progressTintList = ColorStateList.valueOf(Accent.color(activity, R.attr.accentLight))
        indeterminateTintList = progressTintList
    }
    private val buttons = Buttons()
    private var shown: List<String> = emptyList()
    private var close: (() -> Unit)? = null

    private fun words(size: Float, color: Int, strong: Boolean = false) = TextView(activity).apply {
        textSize = size
        setTextColor(activity.getColor(color))
        textAlignment = View.TEXT_ALIGNMENT_VIEW_START
        setLineSpacing(0f, 1.15f)
        if (strong) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    }

    private val dialog = Dialog(activity, R.style.Theme_Shroudly_Popup).apply {
        val head = LinearLayout(activity).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(icon, LinearLayout.LayoutParams(dp(40), dp(40)).apply { marginEnd = dp(12) })
            addView(title, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
        }
        val body = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            for ((v, top) in listOf(lead to 0, text to 8, detail to 8)) addView(v, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(top) })
            addView(bar, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(12) })
        }
        val card = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(20), dp(20), dp(14))
            clipToPadding = false
            background = GradientDrawable().apply { cornerRadius = 22 * d; setColor(activity.getColor(R.color.surface_pop)); setStroke(max(1, dp(1)), activity.getColor(R.color.line_strong)) }
            elevation = 12 * d
            isClickable = true      // a touch on it is not one beside it
            addView(head, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
            // As tall as its text while there is room, less (and scrolling)
            // when there is not: the buttons keep theirs.
            // Its bar runs beside the text, in the card's own edge.
            addView(ScrollView(activity).apply {
                isVerticalFadingEdgeEnabled = true; setFadingEdgeLength(dp(18)); addView(body)
                setPadding(dp(14), 0, dp(14), 0); scrollBarStyle = View.SCROLLBARS_OUTSIDE_OVERLAY
            }, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT, 1f).apply { topMargin = dp(12); marginStart = -dp(14); marginEnd = -dp(14) })
            addView(buttons, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(10) })
        }
        val room = Room(card).apply { setOnClickListener { this@Popup.close?.let { f -> dismiss(); f() } } }
        setContentView(room, ViewGroup.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        setCanceledOnTouchOutside(false)   // Room's
        setOnCancelListener { this@Popup.close?.invoke() }
    }

    val open: Boolean get() = dialog.isShowing

    fun show(c: Content) {
        val named = c.title.toString()
        dialog.setTitle(named)             // what TalkBack reads first
        dialog.setCancelable(c.close != null)
        close = c.close
        icon.setImageResource(c.icon)
        put(title, named); put(lead, c.lead); put(text, c.text); put(detail, c.detail)
        bar.visibility = if (c.percent == null) View.GONE else View.VISIBLE
        bar.isIndeterminate = c.percent == -1
        bar.progress = max(0, c.percent ?: 0)
        // The buttons are made anew only when they are others: the one in
        // focus (a TV's remote) stays in focus while a download counts up.
        val now = c.actions.map { "${it.primary}|${it.label}" }
        if (now != shown) { shown = now; buttons.fill(c.actions) } else buttons.runs(c.actions)
        if (dialog.isShowing) return
        dialog.show()
        dialog.window?.setLayout(MATCH_PARENT, MATCH_PARENT)
        buttons.getChildAt(0)?.requestFocus()
    }

    fun dismiss() { try { if (dialog.isShowing) dialog.dismiss() } catch (_: Exception) {} }

    private fun put(v: TextView, s: CharSequence?) {
        v.visibility = if (s.isNullOrEmpty()) View.GONE else View.VISIBLE
        if (v.text?.toString() != (s ?: "").toString()) v.text = s ?: ""
    }

    /* The whole screen under its bars, the card in its middle, no wider than
     * a line of text is easy to read. */
    private inner class Room(private val card: View) : FrameLayout(activity) {
        init {
            fitsSystemWindows = true
            addView(card, LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.CENTER).apply { setMargins(dp(18), dp(18), dp(18), dp(18)) })
        }
        override fun onMeasure(w: Int, h: Int) {
            val width = min(MeasureSpec.getSize(w) - paddingLeft - paddingRight - dp(36), dp(440))
            card.layoutParams.width = max(dp(160), width)
            super.onMeasure(w, h)
        }
    }

    private inner class Buttons : ButtonRow(activity) {
        private var acts: List<Action> = emptyList()

        fun runs(a: List<Action>) { acts = a }
        fun fill(a: List<Action>) {
            acts = a
            removeAllViews()
            visibility = if (a.isEmpty()) View.GONE else View.VISIBLE
            a.forEachIndexed { i, act -> add(act.label, act.primary) { acts.getOrNull(i)?.run?.invoke() } }
        }
    }
}
