package me.codeshare.shroudly

import android.content.Context
import android.graphics.Typeface
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.LayerDrawable
import android.view.Gravity
import android.view.View
import android.widget.ImageView
import android.widget.TextView

/* The small square in front of a site's name: the service's own logo, the icon
 * the site itself has (SiteIcons), or the name's first letter (the desktop's
 * SiteBadge, components/SitesPanel.js). */
fun siteBadge(a: Context, host: String, line: Int): View {
    val d = a.resources.displayMetrics.density
    val box = GradientDrawable().apply {
        cornerRadius = 8 * d
        setColor(Accent.color(a, R.attr.raisedFill))
        setStroke(d.toInt().coerceAtLeast(1), a.getColor(line))
    }
    val logo = Brands.site(host)
    val p = (6 * d).toInt()
    val name = host
    val v = if (logo != 0) ImageView(a).apply {
        setImageResource(logo)
        setPadding(p, p, p, p)
    } else object : TextView(a), SiteIcons.Shown {
        override val host = name
        // The icon in the letter's place, as soon as the site has given it.
        override fun iconCame() {
            val icon = SiteIcons.icon(name) ?: return
            text = ""
            background = LayerDrawable(arrayOf(box, BitmapDrawable(resources, icon).apply { setTint(a.getColor(R.color.text)) })).apply { setLayerInset(1, p, p, p, p) }
        }
        override fun onAttachedToWindow() { super.onAttachedToWindow(); SiteIcons.show(this) }
        override fun onDetachedFromWindow() { SiteIcons.hide(this); super.onDetachedFromWindow() }
    }.apply {
        text = (host.removePrefix("www.").firstOrNull() ?: '?').uppercaseChar().toString()
        textSize = 13f
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        setTextColor(a.getColor(R.color.text_dim))
        gravity = Gravity.CENTER
    }
    v.background = box
    (v as? SiteIcons.Shown)?.iconCame()
    v.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    return v
}
