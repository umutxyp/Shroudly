package me.codeshare.shroudly

import android.app.Activity
import android.content.Context
import android.content.res.Resources
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.LinearGradient
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.RenderEffect
import android.graphics.RenderNode
import android.graphics.Shader
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.util.AttributeSet
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.WindowInsets
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import java.util.Collections
import java.util.WeakHashMap

/*
 * Liquid glass, chosen under Settings → Appearance as on the desktop
 * ("look": glass or solid; app/globals.css) and the Apple apps: the world
 * map lies under the whole window, and the cards, the tab bar and the panels
 * are panes of glass floating over it. A pane shows what is under it blurred
 * (Android 12 and later; before that a nearly solid one), a light film over
 * it and one fine lit edge. Nothing is cut at an edge: pages pass under the
 * status bar and the tab bar.
 */
object Glass {
    private const val PREFS = "settings"
    /* On for everyone since 2.7.24, once for whoever updates too, whatever they
     * had: hence a key of its own. Turned off after that, it stays off. */
    private const val KEY = "look"

    fun on(ctx: Context): Boolean =
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "glass") != "solid"

    fun set(ctx: Context, on: Boolean) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, if (on) "glass" else "solid").apply()
    }

    /* Before setContentView, with the accent (Accent.apply). */
    fun apply(activity: Activity) {
        if (!on(activity)) return
        activity.theme.applyStyle(R.style.Surface_Glass, true)
        activity.window.setBackgroundDrawable(Wallpaper(activity))
        if (Build.VERSION.SDK_INT in Build.VERSION_CODES.R until Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            @Suppress("DEPRECATION")
            activity.window.statusBarColor = Color.TRANSPARENT
            @Suppress("DEPRECATION")
            activity.window.navigationBarColor = Color.TRANSPARENT
        }
        if (Build.VERSION.SDK_INT >= 29) activity.window.isNavigationBarContrastEnforced = false
    }

    /* A page's own colour: none over the map. */
    fun page(ctx: Context): Int = if (on(ctx)) Color.TRANSPARENT else ctx.getColor(R.color.bg)

    /* A pane, or what stands in its place in the solid look. */
    fun pane(ctx: Context, radius: Float, tint: Int = 0, edge: Int = 0): Drawable =
        CardDrawable().apply { style(ctx.resources, ctx.theme, radius * ctx.resources.displayMetrics.density, tint, edge) }

    /*
     * A screen's frame (the page over the tabs, or beside a tablet's rail)
     * in the glass look: the page fills the window and passes under the
     * status bar and the floating tab bar; what is at the side floats with
     * room around it. False in the solid look: the caller keeps its own.
     */
    fun float(a: Activity, frame: View, scroll: ScrollView, bar: View?, sides: List<View> = emptyList()): Boolean {
        if (!on(a)) return false
        val gap = (12 * a.resources.displayMetrics.density).toInt()
        val content = frame.parent as ViewGroup
        val size = frame.layoutParams
        content.removeView(frame)
        val all = FrameLayout(a)
        content.addView(all, size)
        all.addView(frame, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        frame.background = null
        scroll.background = null
        scroll.clipToPadding = false
        val shade = Shade(a, top = true)
        all.addView(shade, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, Gravity.TOP))
        var under = 0
        // The page fades out behind the tab bar.
        bar?.background = fade(a, top = false)
        val own = bar?.let { intArrayOf(it.paddingLeft, it.paddingTop, it.paddingRight, it.paddingBottom) } ?: IntArray(4)
        fun room(): Boolean {
            val b = maxOf(under, bar?.height ?: 0)
            if (scroll.paddingBottom == b) return false
            scroll.setPadding(0, scroll.paddingTop, 0, b)
            return true
        }
        if (bar != null) {
            (bar.parent as ViewGroup).removeView(bar)
            all.addView(bar, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM))
            // The bar's height is known only once it is laid out: the page is laid out again
            // before anything is drawn, not a moment later with its button under the bar.
            all.viewTreeObserver.addOnPreDrawListener { !room() }
        }
        for (s in sides) (s.layoutParams as LinearLayout.LayoutParams).setMargins(gap, gap, gap, gap)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
                @Suppress("DEPRECATION")
                a.window.setDecorFitsSystemWindows(false)
            }
            all.setOnApplyWindowInsetsListener { _, insets ->
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                frame.setPadding(bars.left, 0, bars.right, 0)
                scroll.setPadding(0, bars.top, 0, scroll.paddingBottom)
                under = bars.bottom
                bar?.setPadding(own[0] + bars.left, own[1], own[2] + bars.right, own[3] + bars.bottom)
                for (s in sides) {
                    (s.layoutParams as LinearLayout.LayoutParams).setMargins(gap, bars.top + gap, gap, bars.bottom + gap)
                    s.requestLayout()
                }
                shade.layoutParams = shade.layoutParams.apply { height = bars.top + gap }
                room()
                insets
            }
        }
        return true
    }

    /* A screen that is one long page (Report, Connections). */
    fun page(a: Activity, scroll: ScrollView) {
        if (!on(a)) return
        scroll.background = null
        scroll.clipToPadding = false
        val shade = Shade(a, top = true)
        a.addContentView(shade, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, Gravity.TOP))
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) shade.setOnApplyWindowInsetsListener { v, insets ->
            val top = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout()).top
            v.layoutParams = v.layoutParams.apply { height = top + (12 * a.resources.displayMetrics.density).toInt() }
            insets
        }
    }

    /* The page fades out under the status bar and behind the tab bar. */
    @android.annotation.SuppressLint("ViewConstructor")
    class Shade(a: Activity, top: Boolean) : View(a) {
        init {
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            background = fade(a, top)
        }
    }
    fun fade(ctx: Context, top: Boolean): Drawable {
        val sea = ctx.getColor(R.color.map_sea) and 0x00FFFFFF
        if (top) return GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, intArrayOf(sea or (0xF0 shl 24), sea or (0xC8 shl 24), sea))
        // Nothing of the page under the bar itself, where the line below it is read.
        val full = sea or (0xFF shl 24)
        return GradientDrawable(GradientDrawable.Orientation.BOTTOM_TOP, intArrayOf(full, full, full, sea or (0xC8 shl 24), sea))
    }

    /* The map under the pages: the land alone, still, without borders and
     * so faint and soft that no title or line of text over it is hard to
     * read. Made once and kept. */
    private class Wallpaper(private val ctx: Context) : Drawable() {
        private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
        override fun draw(canvas: Canvas) {
            val b = bounds
            canvas.drawColor(ctx.getColor(R.color.map_sea))
            if (b.isEmpty) return
            val pic = picture(ctx, b.width(), b.height()) ?: return
            canvas.drawBitmap(pic, null, b, paint)
        }
        override fun setAlpha(alpha: Int) {}
        override fun setColorFilter(colorFilter: ColorFilter?) {}
        @Deprecated("Deprecated in Java")
        override fun getOpacity() = PixelFormat.OPAQUE
    }
    private var kept: Pair<String, Bitmap>? = null
    private fun picture(ctx: Context, width: Int, height: Int): Bitmap? {
        val home = Country.here(ctx)
        val sea = ctx.getColor(R.color.map_sea)
        val full = ctx.getColor(R.color.map_land)
        fun mix(a: Int, b: Int) = b + (a - b) * 45 / 100
        val land = Color.rgb(mix(Color.red(full), Color.red(sea)), mix(Color.green(full), Color.green(sea)), mix(Color.blue(full), Color.blue(sea)))
        val key = "$width $height $home $land"
        kept?.let { if (it.first == key) return it.second }
        val m = WorldMap.load(ctx) ?: return null
        val at = OnlineCount.place(ctx)?.takeIf { it.cc == home }?.let { WorldMap.project(m.w, m.h, it.lat, it.lon) } ?: home?.let { m.places[it] } ?: floatArrayOf(m.w / 2, m.h * 0.46f)
        // (Small: drawn larger with the bitmap filter, its edges are soft.)
        val w = maxOf(1, width / 10); val h = maxOf(1, height / 10)
        val out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val c = Canvas(out)
        c.drawColor(ctx.getColor(R.color.map_sea))
        val s = w / (m.w / (if (width > height) 3.4f else 4.2f))
        c.translate(w / 2f, h / 2f); c.scale(s, s); c.translate(-at[0], -at[1])
        // The edge in the land's own colour: no gap shows between two countries.
        val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = land; style = Paint.Style.FILL_AND_STROKE; strokeJoin = Paint.Join.ROUND; strokeWidth = 1f / s }
        for ((_, p) in m.shapes) c.drawPath(p, fill)
        kept = key to out
        return out
    }
}

/*
 * A card's background (drawable/card, tile, banner): the theme's fill and
 * edge, or a pane of glass (Glass.kt) in the glass look. Named in the
 * drawables' <drawable class="...">, so every card in every screen has it.
 */
class CardDrawable : Drawable() {
    private var radius = 0f
    private var tint = 0            // over the fill: a notice's wash
    private var line = 0            // the edge's own colour, or the theme's
    private var fill = 0
    private var glass = false
    private var film = 0
    private var dense = 0
    private var base = 0
    private var top = 0
    private var mid = 0
    private var end = 0
    private var rimTop = 0
    private var rim = 0
    private var d = 1f
    private val p = Paint(Paint.ANTI_ALIAS_FLAG)
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val r = RectF()
    private val path = Path()
    private val at = IntArray(2)
    private var seenX = Int.MIN_VALUE
    private var seenY = Int.MIN_VALUE

    override fun inflate(res: Resources, parser: org.xmlpull.v1.XmlPullParser, attrs: AttributeSet, theme: Resources.Theme?) {
        super.inflate(res, parser, attrs, theme)
        // In the order of their numbers, as obtainStyledAttributes wants.
        val want = intArrayOf(android.R.attr.radius, android.R.attr.color, android.R.attr.strokeColor)
        val order = want.sortedArray()
        val v = theme?.obtainStyledAttributes(attrs, order, 0, 0) ?: res.obtainAttributes(attrs, order)
        try {
            // Android reads a drawable without a theme and gives it one after
            // (applyTheme): a colour of the theme's is kept by its attribute.
            fun colour(attr: Int, slot: Int): Int {
                val i = order.indexOf(attr)
                if (v.getType(i) != TypedValue.TYPE_ATTRIBUTE) return v.getColor(i, 0)
                themed[slot] = v.peekValue(i).data
                return 0
            }
            style(res, theme, v.getDimension(order.indexOf(android.R.attr.radius), 0f), colour(android.R.attr.color, 0), colour(android.R.attr.strokeColor, 1))
        } finally { v.recycle() }
    }

    /* The theme's own: its colours, and whether the cards are glass. */
    private val themed = IntArray(2)   // the attributes of tint and edge (0: a colour of their own)
    private var edge = 0
    override fun canApplyTheme() = true
    override fun applyTheme(t: Resources.Theme) {
        super.applyTheme(t)
        fun colour(slot: Int, now: Int): Int {
            if (themed[slot] == 0) return now
            val a = t.obtainStyledAttributes(intArrayOf(themed[slot]))
            try { return a.getColor(0, 0) } finally { a.recycle() }
        }
        style(t.resources, t, radius, colour(0, tint), colour(1, edge))
    }

    fun style(res: Resources, theme: Resources.Theme?, radius: Float, tint: Int, edge: Int) {
        d = res.displayMetrics.density
        this.radius = radius
        this.tint = tint
        this.edge = edge
        val on = TypedValue()
        glass = theme?.resolveAttribute(R.attr.cardGlass, on, true) == true && on.data != 0
        fill = res.getColor(R.color.surface, theme)
        line = if (edge != 0) edge else res.getColor(R.color.line, theme)
        if (!glass) return
        film = res.getColor(R.color.glass_film, theme)
        dense = res.getColor(R.color.glass_dense, theme)
        base = res.getColor(R.color.glass_base, theme)
        top = res.getColor(R.color.glass_fill_start, theme)
        mid = res.getColor(R.color.glass_fill_mid, theme)
        end = res.getColor(R.color.glass_fill_end, theme)
        rimTop = res.getColor(R.color.glass_edge_top, theme)
        rim = if (edge != 0) edge else res.getColor(R.color.glass_edge, theme)
    }

    /* The view it is the background of. */
    private fun host(): View? {
        var c: Any? = callback
        while (c is Drawable) c = c.callback
        return c as? View
    }
    // Inside another pane: only a film, one blur is deep enough.
    private fun nested(v: View): Boolean {
        var up = v.parent
        while (up is View) { if (up.background is CardDrawable) return true; up = up.parent }
        return false
    }

    override fun draw(canvas: Canvas) {
        r.set(bounds)
        if (r.isEmpty) return
        val half = d / 2
        r.inset(half, half)
        val round = minOf(radius, r.height() / 2, r.width() / 2)
        val v = if (glass) host() else null
        p.shader = null
        when {
            !glass -> { p.color = fill; canvas.drawRoundRect(r, round, round, p) }
            v != null && nested(v) -> { p.color = film; canvas.drawRoundRect(r, round, round, p) }
            else -> {
                if (v != null && Build.VERSION.SDK_INT >= 31 && canvas.isHardwareAccelerated && behind(canvas, v, round)) p.color = base
                else p.color = dense
                if (p.color != 0) canvas.drawRoundRect(r, round, round, p)
                p.color = Color.BLACK
                p.shader = LinearGradient(r.left, r.top, r.left + r.width() * 0.35f, r.bottom, intArrayOf(top, mid, end), floatArrayOf(0f, 0.4f, 1f), Shader.TileMode.CLAMP)
                canvas.drawRoundRect(r, round, round, p)
                p.shader = null
            }
        }
        if (tint != 0) { p.color = tint; canvas.drawRoundRect(r, round, round, p) }
        stroke.strokeWidth = d
        stroke.shader = null
        if (glass && (v == null || !nested(v))) {
            // The rim: lit from above.
            stroke.color = Color.BLACK
            stroke.shader = LinearGradient(0f, r.top, 0f, r.bottom, intArrayOf(rimTop, rim, rim), floatArrayOf(0f, minOf(0.5f, 28 * d / r.height()), 1f), Shader.TileMode.CLAMP)
        } else stroke.color = line
        canvas.drawRoundRect(r, round, round, stroke)
    }

    @android.annotation.TargetApi(31)
    private fun behind(canvas: Canvas, v: View, round: Float): Boolean {
        val back = Backdrop.of(v) ?: return false
        if (!back.ready()) return false
        back.panes.add(this)
        v.getLocationInWindow(at)
        seenX = at[0]; seenY = at[1]
        path.rewind()
        path.addRoundRect(r, round, round, Path.Direction.CW)
        canvas.save()
        canvas.clipPath(path)
        canvas.translate(-at[0].toFloat(), -at[1].toFloat())
        back.draw(canvas)
        canvas.restore()
        return true
    }

    /* It moved over what is under it (a page scrolled): drawn again. */
    fun follow() {
        val v = host() ?: return
        if (!v.isAttachedToWindow || !v.isShown) return
        v.getLocationInWindow(at)
        if (at[0] == seenX && at[1] == seenY) return
        // Noted here and not only as it is drawn: a pane that has come to lie inside another one
        // no longer draws what is behind it, and asked for a new frame after every frame.
        seenX = at[0]; seenY = at[1]
        invalidateSelf()
    }

    override fun getOutline(outline: Outline) {
        outline.setRoundRect(bounds, minOf(radius, bounds.height() / 2f, bounds.width() / 2f))
        outline.alpha = if (glass) 0f else 1f
    }
    override fun getPadding(padding: android.graphics.Rect): Boolean { padding.set(0, 0, 0, 0); return false }
    override fun setAlpha(alpha: Int) {}
    override fun setColorFilter(colorFilter: ColorFilter?) {}
    @Deprecated("Deprecated in Java")
    override fun getOpacity() = PixelFormat.TRANSLUCENT
}

/*
 * What lies under a window's panes, blurred: the map on the Protection page
 * as it is now, the still map under the others. One picture for all the
 * panes, a quarter of the window's size, drawn again only when the map
 * changed; each pane shows its own part of it.
 */
@android.annotation.TargetApi(31)
class Backdrop private constructor(private val a: Activity) : ViewTreeObserver.OnPreDrawListener {
    val panes: MutableSet<CardDrawable> = Collections.newSetFromMap(WeakHashMap())
    private val node = RenderNode("shroudly-glass")
    private var shown = ""
    private val root: View = a.window.decorView

    init {
        val blur = 22 * a.resources.displayMetrics.density / SMALLER
        node.setRenderEffect(RenderEffect.createColorFilterEffect(
            ColorMatrixColorFilter(ColorMatrix().apply { setSaturation(1.6f) }),
            RenderEffect.createBlurEffect(blur, blur, Shader.TileMode.CLAMP)))
        root.viewTreeObserver.addOnPreDrawListener(this)
    }

    override fun onPreDraw(): Boolean {
        if (panes.isEmpty()) return true
        if (record()) for (p in panes.toList()) p.invalidateSelf() else for (p in panes.toList()) p.follow()
        return true
    }

    fun ready(): Boolean { if (!node.hasDisplayList()) record(); return node.hasDisplayList() }
    fun draw(c: Canvas) { c.scale(SMALLER, SMALLER); c.drawRenderNode(node) }

    /* True when what is under the panes changed. */
    private fun record(): Boolean {
        val w = root.width; val h = root.height
        if (w == 0 || h == 0) return false
        val map = a.findViewById<WorldMap>(R.id.homeMap)?.takeIf { it.isShown && it.width > 0 }
        val now = if (map != null) "map ${map.version} $w $h" else "still $w $h"
        if (now == shown && node.hasDisplayList()) return false
        shown = now
        val small = intArrayOf((w / SMALLER).toInt() + 1, (h / SMALLER).toInt() + 1)
        node.setPosition(0, 0, small[0], small[1])
        val c = node.beginRecording(small[0], small[1])
        try {
            c.scale(1 / SMALLER, 1 / SMALLER)
            if (map != null) {
                val at = IntArray(2); map.getLocationInWindow(at)
                c.translate(at[0].toFloat(), at[1].toFloat())
                map.render(c)
            } else root.background?.draw(c)
        } finally { node.endRecording() }
        return true
    }

    companion object {
        private const val SMALLER = 4f

        /* The window's own, or null for a view in another window (a dialog). */
        fun of(v: View): Backdrop? {
            var c: Context? = v.context
            while (c is android.content.ContextWrapper && c !is Activity) c = c.baseContext
            val a = c as? Activity ?: return null
            val root = a.window.decorView
            if (v.rootView !== root) return null
            return root.getTag(R.id.glassBackdrop) as? Backdrop ?: Backdrop(a).also { root.setTag(R.id.glassBackdrop, it) }
        }
    }
}
