package me.codeshare.shroudly

import android.app.Activity
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.min

/* What a quick switch did, said at the top of the screen for a few seconds:
 * that it is on and what it is for, or that it is off (the desktop's
 * components/QuickModes.js and Toast.js). A card of the app's own: Android
 * cuts its own toast after two lines. A touch puts it away. */
object ModeNotice {
    private const val TAG = "modeNotice"

    /* The first line, and the ones under it (null: none). Pure, for the
     * tests. */
    fun words(said: String, waits: String?): Pair<String, String?> {
        val title = said.substringBefore('\n')
        return title to listOfNotNull(said.substringAfter('\n', "").ifEmpty { null }, waits).joinToString(" ").ifEmpty { null }
    }

    fun show(a: Activity, id: String, on: Boolean) {
        val said = when (id) {
            "ads" -> if (on) R.string.modeOnAds else R.string.modeOffAds
            else -> if (on) R.string.modeOnTor else R.string.modeOffTor
        }
        // Both work only while protection is on.
        val waits = if (on && Protection.state != Protection.State.ON) a.getString(R.string.modeWaits) else null
        val (title, note) = words(a.getString(said), waits)
        val d = a.resources.displayMetrics.density
        fun dp(v: Int) = (v * d).toInt()
        val over = a.findViewById<FrameLayout>(android.R.id.content) ?: return
        over.findViewWithTag<View>(TAG)?.let { over.removeView(it) }
        val card = LinearLayout(a).apply {
            tag = TAG
            gravity = Gravity.TOP
            setPadding(dp(14), dp(12), dp(16), dp(12))
            background = GradientDrawable().apply {
                cornerRadius = 14 * d
                setColor(a.getColor(R.color.surface))
                setStroke(dp(1), a.getColor(R.color.line_strong))
            }
            elevation = 8 * d
            addView(View(a).apply {
                background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(a.getColor(if (on) R.color.ok else R.color.text_dim)) }
            }, LinearLayout.LayoutParams(dp(9), dp(9)).apply { topMargin = dp(6); marginEnd = dp(11) })
            addView(LinearLayout(a).apply {
                orientation = LinearLayout.VERTICAL
                addView(TextView(a).apply {
                    text = title; textSize = 14.5f; setTextColor(a.getColor(R.color.text))
                    typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
                    textAlignment = View.TEXT_ALIGNMENT_VIEW_START
                })
                if (note != null) addView(TextView(a).apply {
                    text = note; textSize = 13f; setTextColor(a.getColor(R.color.text_dim))
                    setLineSpacing(0f, 1.15f)
                    textAlignment = View.TEXT_ALIGNMENT_VIEW_START
                    setPadding(0, dp(3), 0, 0)
                })
            })
            // Said once to TalkBack, without taking its focus.
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
            contentDescription = listOfNotNull(title, note).joinToString(". ")
            setOnClickListener { over.removeView(this) }
        }
        // Below the status bar and the camera, where the window goes under them.
        val insets = over.rootWindowInsets
        @Suppress("DEPRECATION")
        val bar = if (insets == null) 0 else if (android.os.Build.VERSION.SDK_INT >= 30)
            insets.getInsets(android.view.WindowInsets.Type.systemBars() or android.view.WindowInsets.Type.displayCutout()).top
        else insets.systemWindowInsetTop
        val at = IntArray(2).also { over.getLocationInWindow(it) }
        over.addView(card, FrameLayout.LayoutParams(if (note == null) WRAP_CONTENT else min(over.width - dp(32), dp(440)).coerceAtLeast(dp(200)), WRAP_CONTENT, Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply {
            topMargin = maxOf(0, bar - at[1]) + dp(10); leftMargin = dp(16); rightMargin = dp(16)
        })
        card.alpha = 0f
        card.animate().alpha(1f).setDuration(160).start()
        card.postDelayed({ card.animate().alpha(0f).setDuration(200).withEndAction { over.removeView(card) }.start() }, if (note == null) 2800L else 7000L)
    }
}
