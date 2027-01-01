package me.codeshare.shroudly

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import android.os.Build
import android.text.SpannableString
import android.text.Spanned
import android.text.style.ReplacementSpan
import android.util.AttributeSet
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.LinearLayout
import kotlin.math.max

/*
 * Buttons that are always whole, in every language: beside each other where
 * all fit on one line, else under each other. The box's (Popup), the Logs
 * page's and the notices' (NoticeButtons). `share`: on one line they fill it
 * together; else each keeps its own width, from the line's start. `above`:
 * the room over the first line (dp), only while there is a button.
 */
open class ButtonRow(context: Context, attrs: AttributeSet? = null, private val share: Boolean = true, private val above: Int = 0) : LinearLayout(context, attrs) {
    private val d = resources.displayMetrics.density
    private fun dp(v: Int) = (v * d).toInt()

    fun add(label: CharSequence, primary: Boolean, run: () -> Unit): Button =
        Button(context, null, android.R.attr.borderlessButtonStyle).apply {
            text = label
            isAllCaps = false
            textSize = 14.5f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            stateListAnimator = null
            minHeight = dp(48); minimumHeight = dp(48); minWidth = 0; minimumWidth = 0
            setPadding(dp(16), dp(10), dp(16), dp(10))
            setBackgroundResource(if (primary) R.drawable.button_accent else R.drawable.button_ghost)
            setTextColor(if (primary) 0xFFFFFFFF.toInt() else context.getColor(R.color.text))
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) defaultFocusHighlightEnabled = true
            setOnClickListener { run() }
            this@ButtonRow.addView(this)
        }

    /* A label with its icon before it, in the text's own colour. */
    fun label(icon: Int, words: Int): CharSequence {
        val s = SpannableString("\uFFFC${context.getString(words)}")
        val pic = context.getDrawable(icon)?.mutate() ?: return context.getString(words)
        s.setSpan(IconSpan(pic, dp(17), dp(8), resources.configuration.layoutDirection == LAYOUT_DIRECTION_RTL), 0, 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        return s
    }

    override fun onMeasure(w: Int, h: Int) {
        val room = MeasureSpec.getSize(w)
        val any = MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
        var sum = 0
        val shown = (0 until childCount).map { getChildAt(it) }.filter { it.visibility != View.GONE }
        shown.forEachIndexed { i, v -> v.measure(any, any); sum += v.measuredWidth + if (i > 0) dp(8) else 0 }
        // (One button alone keeps its own width too, where they do not share.)
        val row = (shown.size > 1 || !share) && sum <= room
        orientation = if (row) HORIZONTAL else VERTICAL
        shown.forEachIndexed { i, v ->
            val p = v.layoutParams as LayoutParams
            // In a row each gets its own width and a like share of the rest.
            p.width = if (row) WRAP_CONTENT else MATCH_PARENT
            p.weight = if (row && share) 1f else 0f
            p.marginStart = if (row && i > 0) dp(8) else 0
            p.topMargin = if (row || i == 0) dp(above) else 0
            p.resolveLayoutDirection(layoutDirection)   // or the gap set here is not taken
        }
        super.onMeasure(w, h)
    }

    /* Drawn in the middle of the line, before the words on their side: left
     * of them, or right in a language read that way. */
    private class IconSpan(private val pic: Drawable, private val size: Int, private val gap: Int, private val rtl: Boolean) : ReplacementSpan() {
        override fun getSize(p: Paint, text: CharSequence?, start: Int, end: Int, fm: Paint.FontMetricsInt?): Int {
            fm?.let { p.getFontMetricsInt(it) }
            return size + gap
        }
        override fun draw(c: Canvas, text: CharSequence, start: Int, end: Int, x: Float, top: Int, y: Int, bottom: Int, p: Paint) {
            val m = p.fontMetricsInt
            val left = x.toInt() + if (rtl) gap else 0
            val up = max(top, y + (m.ascent + m.descent - size) / 2)
            pic.setTint(p.color)
            pic.setBounds(left, up, left + size, up + size)
            pic.draw(c)
        }
    }
}

/* A notice's buttons (activity_main.xml, style Notice): under its words. */
class NoticeButtons(context: Context, attrs: AttributeSet?) : ButtonRow(context, attrs, share = false, above = 6)
