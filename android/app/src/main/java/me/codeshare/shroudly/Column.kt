package me.codeshare.shroudly

import android.content.Context
import android.util.AttributeSet
import android.widget.LinearLayout

/* The main column: the whole width on a phone, at most content_max_width
 * (centred by its layout_gravity) on a tablet or in landscape. */
class Column(context: Context, attrs: AttributeSet?) : LinearLayout(context, attrs) {
    /* A tablet's Protection page takes the whole width (Wide). */
    var maxWidth = resources.getDimensionPixelSize(R.dimen.content_max_width)
        set(v) { if (field != v) { field = v; requestLayout() } }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val size = MeasureSpec.getSize(widthMeasureSpec)
        val spec = if (MeasureSpec.getMode(widthMeasureSpec) != MeasureSpec.UNSPECIFIED && size > maxWidth) {
            MeasureSpec.makeMeasureSpec(maxWidth, MeasureSpec.EXACTLY)
        } else {
            widthMeasureSpec
        }
        super.onMeasure(spec, heightMeasureSpec)
    }
}
