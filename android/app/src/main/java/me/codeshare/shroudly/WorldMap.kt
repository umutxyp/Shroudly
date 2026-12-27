package me.codeshare.shroudly

import android.animation.ObjectAnimator
import android.animation.PropertyValuesHolder
import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.os.SystemClock
import android.util.AttributeSet
import android.view.Choreographer
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import android.view.ViewTreeObserver
import android.widget.FrameLayout
import android.widget.OverScroller
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/*
 * The map behind the Protection page, as on the desktop (components/
 * WorldMap.js): the countries in grey with their borders and their names in
 * the user's language, the one this phone is in lit (green while protected,
 * amber with a problem, grey while off), a dot on the user's own city, and a
 * line to the user's own server's country while it carries the traffic. The
 * shapes are assets/world-map.txt (made by scripts/world-map.js from Natural
 * Earth, public domain): one country a line, "CC x,y M.. l.. z" on a
 * 4000 x 2832 Mercator plane.
 *
 * It moves as a map does: a finger drags it (every edge and corner can be
 * brought to the middle), two pinch it, a double tap puts it back. Where
 * Shroudly is open now (show(crowd)): a glow on each city, kept inside its
 * country's borders, how many after the country's name, and a tint on a
 * country for those whose city is not known.
 *
 * Drawn only when something in it changes: the ring going out from the dot
 * is a small view of its own over it. While it is moved each frame draws only
 * the countries in view and the names are chosen anew ten times a second; a
 * phone or TV whose graphics cannot keep up with that (slow) has the picture
 * it drew last moved along, and drawn anew every CARRY_MS.
 */
class WorldMap(context: Context, attrs: AttributeSet? = null) : FrameLayout(context, attrs) {
    enum class Tone { ON, WARN, OFF }

    /* wide: each country's largest piece of land, its width and height. */
    class Data(val w: Float, val h: Float, val places: Map<String, FloatArray>, val shapes: List<Pair<String, Path>>, val wide: Map<String, FloatArray>) {
        /* What of the plane each shape covers: out of view, it is not drawn. */
        val boxes: List<RectF> = shapes.map { (_, p) -> RectF().also { p.computeBounds(it, true) } }
        private val lands = HashMap<String, Path?>()
        /* A country's borders as one path. */
        fun land(cc: String): Path? = lands.getOrPut(cc) {
            val all = shapes.filter { it.first == cc }
            if (all.isEmpty()) null else Path().apply { for (s in all) addPath(s.second) }
        }
    }
    class City(val cc: String, val city: String, val lat: Double, val lon: Double, val n: Int)
    class Crowd(val countries: Map<String, Int>, val cities: List<City>) {
        /* Everyone the map shows (Stats says it under the live total). */
        val total: Int get() = countries.values.sum()
    }
    /* The user's own city (the live count's answer: OnlineCount). */
    data class Place(val cc: String, val city: String, val lat: Double, val lon: Double)
    private class Spot(val cc: String, val x: Float, val y: Float, val n: Int)

    companion object {
        @Volatile private var data: Data? = null
        private const val CARRY_MS = 50L
        private const val NAMES_MS = 100L
        private const val NORTH = 85.0
        private const val SOUTH = -60.0
        private fun merc(lat: Double) = kotlin.math.ln(kotlin.math.tan(Math.PI / 4 + lat * Math.PI / 360))

        /* A point on the plane from latitude and longitude (scripts/world-map.js). */
        fun project(w: Float, h: Float, lat: Double, lon: Double): FloatArray {
            val y0 = merc(NORTH); val y1 = merc(SOUTH)
            val la = lat.coerceIn(SOUTH, NORTH)
            return floatArrayOf(((lon + 180) / 360 * w).toFloat(), ((y0 - merc(la)) / (y0 - y1) * h).toFloat())
        }

        /* Read once for the whole app; null if the file is missing. */
        fun load(ctx: Context): Data? {
            data?.let { return it }
            synchronized(this) {
                data?.let { return it }
                val text = try { ctx.assets.open("world-map.txt").bufferedReader().use { it.readText() } } catch (_: Exception) { return null }
                return parse(text).also { data = it }
            }
        }

        fun parse(text: String): Data? {
            var w = 4000f
            var h = 2832f
            val places = HashMap<String, FloatArray>()
            val shapes = ArrayList<Pair<String, Path>>()
            val wide = HashMap<String, FloatArray>()
            for (line in text.lineSequence()) {
                if (line.isEmpty() || line[0] == '#') continue
                if (line.startsWith("size ")) {
                    val p = line.split(' ')
                    w = p.getOrNull(1)?.toFloatOrNull() ?: w
                    h = p.getOrNull(2)?.toFloatOrNull() ?: h
                    continue
                }
                val s1 = line.indexOf(' ')
                if (s1 <= 0) continue
                val s2 = line.indexOf(' ', s1 + 1)
                val cc = line.substring(0, s1)
                val pt = (if (s2 < 0) line.substring(s1 + 1) else line.substring(s1 + 1, s2)).split(',').mapNotNull { it.toFloatOrNull() }
                if (pt.size == 2 && cc != "XX" && cc !in places) places[cc] = floatArrayOf(pt[0], pt[1])
                if (s2 > 0) path(line.substring(s2 + 1)) { w1, h1 ->
                    if (cc != "XX") wide[cc].let { o -> if (o == null || w1 * h1 > o[0] * o[1]) wide[cc] = floatArrayOf(w1, h1) }
                }?.let { shapes += cc to it }
            }
            return if (shapes.isEmpty()) null else Data(w, h, places, shapes, wide)
        }

        /* The file's paths: M x y (a ring's start), l dx dy … (relative
         * lines), z (closed). Nothing else is written there. ring: each
         * ring's width and height. */
        fun path(d: String, ring: (Float, Float) -> Unit = { _, _ -> }): Path? {
            val p = Path()
            var i = 0
            var cmd = ' '
            var x = 0f
            var y = 0f
            val nums = FloatArray(2)
            var n = 0
            var any = false
            var x0 = 0f; var x1 = 0f; var y0 = 0f; var y1 = 0f
            fun num(): Boolean {
                while (i < d.length && d[i] == ' ') i++
                val start = i
                if (i < d.length && (d[i] == '-' || d[i] == '+')) i++
                while (i < d.length && (d[i].isDigit() || d[i] == '.')) i++
                if (start == i) return false
                nums[n++] = d.substring(start, i).toFloatOrNull() ?: return false
                return true
            }
            while (i < d.length) {
                val c = d[i]
                when {
                    c == 'M' || c == 'l' -> { cmd = c; i++ }
                    c == 'z' || c == 'Z' -> { p.close(); ring(x1 - x0, y1 - y0); i++ }
                    c == ' ' -> i++
                    else -> {
                        n = 0
                        if (!num() || !num()) return if (any) p else null
                        if (cmd == 'M') { x = nums[0]; y = nums[1]; x0 = x; x1 = x; y0 = y; y1 = y; p.moveTo(x, y); cmd = 'l' } else {
                            x += nums[0]; y += nums[1]; p.lineTo(x, y)
                            if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y
                        }
                        any = true
                    }
                }
            }
            return if (any) p else null
        }
    }

    private var map: Data? = null
    private var spots: List<Spot> = emptyList()
    private var spotTop = 1
    private var crowd: Crowd? = null
    private var tints: Map<String, Float> = emptyMap()
    // Where the user moved it: the middle's shift (plane units) and a scale.
    private var moveX = 0f
    private var moveY = 0f
    private var moveK = 1f
    private var home: String? = null
    private var place: Place? = null
    private var to: String? = null
    private var tone = Tone.OFF
    /* How many times closer than the whole world. */
    var zoom = 4.2f
        set(v) { field = v; changed() }
    /* What lies over the map: no name goes under it. */
    var over: List<View> = emptyList()
    /* The part of the screen free for the map: its middle is the map's. */
    var free: View? = null
    /* The gap between the cards over the map: its middle, the user's own dot,
     * is kept inside it (a TV and a small phone had the dot under a card). */
    var gap: View? = null
    /* Counts what was drawn: the glass over it (Glass.kt) follows. */
    var version = 0
        private set

    private val d = resources.displayMetrics.density
    private val land = Land(context)
    private val ring = Ring(context)
    private val dot = Dot(context)
    // The view worked out by changed(): the part of the plane shown.
    private var box: RectF? = null
    private var shiftX = 0f
    private var shiftY = 0f
    private var covered: List<FloatArray> = emptyList()   // in dp of the view

    private val scaler = ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
        override fun onScale(g: ScaleGestureDetector): Boolean { zoomBy(g.scaleFactor, g.focusX, g.focusY); return true }
    })
    private val scroller = OverScroller(context)
    private var flungX = 0
    private var flungY = 0
    private val glide = object : Runnable {
        override fun run() {
            if (!scroller.computeScrollOffset()) { rest(); return }
            moveBy((scroller.currX - flungX).toFloat(), (scroller.currY - flungY).toFloat())
            flungX = scroller.currX; flungY = scroller.currY
            postOnAnimation(this)
        }
    }
    private val gestures = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
        override fun onDown(e: MotionEvent): Boolean { scroller.forceFinished(true); return true }
        override fun onScroll(e1: MotionEvent?, e2: MotionEvent, dx: Float, dy: Float): Boolean { moveBy(dx, dy); return true }
        override fun onFling(e1: MotionEvent?, e2: MotionEvent, vx: Float, vy: Float): Boolean {
            if (!ValueAnimator.areAnimatorsEnabled()) return false
            flungX = 0; flungY = 0
            val far = 100_000
            scroller.fling(0, 0, (-vx).toInt(), (-vy).toInt(), -far, far, -far, far)
            postOnAnimation(glide)
            return true
        }
        override fun onDoubleTap(e: MotionEvent): Boolean { scroller.forceFinished(true); moveX = 0f; moveY = 0f; moveK = 1f; changed(); return true }
    })
    // While it moves the heat stays as it was, on its place; worked out
    // again once it rests.
    private var moving = false
    private val settle = Runnable { moving = false; changed() }
    // The view as it was last drawn, and when; how the frames come meanwhile.
    private val drawn = RectF()
    private var drawnAt = 0L
    private var copiedAt = 0L
    private var slow = false
    private var frameAt = 0L
    private var frames = 0
    private var late = 0
    private val pace = object : Choreographer.FrameCallback {
        override fun doFrame(at: Long) {
            if (!moving || slow) { frameAt = 0L; return }
            if (frameAt != 0L) {
                frames++
                if (at - frameAt > 1.6e9 / (display?.refreshRate ?: 60f).coerceAtLeast(30f)) late++
                if (frames >= 24) { slow = MapMath.slow(late, frames); frames = 0; late = 0 }
            }
            frameAt = at
            Choreographer.getInstance().postFrameCallback(this)
        }
    }
    private val again = Runnable { if (moving) changed() }
    private fun moves() {
        if (!moving && !slow) { frameAt = 0L; frames = 0; late = 0; Choreographer.getInstance().removeFrameCallback(pace); Choreographer.getInstance().postFrameCallback(pace) }
        moving = true
    }
    private fun rest() { removeCallbacks(settle); postDelayed(settle, 90) }

    private val look = ViewTreeObserver.OnGlobalLayoutListener { if (around()) changed() }

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
        // A map is the same way round in every language: the dot is placed
        // from the left edge, and in a right-to-left one it lay off the screen.
        layoutDirection = LAYOUT_DIRECTION_LTR
        // A finger that rests before it drags drags all the same.
        gestures.setIsLongpressEnabled(false)
        for (v in listOf(land, ring, dot)) v.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        setBackgroundColor(context.getColor(R.color.map_sea))
        map = load(context)
        val all = LayoutParams.MATCH_PARENT
        addView(land, LayoutParams(all, all))
        // Kept as a texture: the ring and what moves over the map do not
        // draw all the countries again.
        land.setLayerType(LAYER_TYPE_HARDWARE, null)
        land.pivotX = 0f; land.pivotY = 0f
        val side = (44 * d).toInt()
        addView(ring, LayoutParams(side, side))
        addView(dot, LayoutParams(side, side))
    }

    /* The phone's country (or null) and its city there, the own server's
     * country (or null), and how things stand; the label is what TalkBack
     * reads. */
    fun show(home: String?, place: Place?, to: String?, tone: Tone, label: String) {
        val p = place?.takeIf { it.cc == home }
        val far = to?.takeIf { it != home }
        if (contentDescription != label) contentDescription = label
        if (home == this.home && p == this.place && far == this.to && tone == this.tone) return
        if (home != this.home || p != this.place || far != this.to) { moveX = 0f; moveY = 0f; moveK = 1f }
        this.home = home
        this.place = p
        this.to = far
        this.tone = tone
        land.labels = null
        changed()
        syncPulse()
    }

    /* Where Shroudly is open now (null: nothing shown). */
    fun show(crowd: Crowd?) {
        if (crowd == null && this.crowd == null) return
        val m = map ?: return
        this.crowd = crowd
        val small = MapMath.small(crowd, m.wide).mapNotNull { (cc, n) -> m.places[cc]?.let { Spot(cc, it[0], it[1], n) } }
        spots = ((crowd?.cities ?: emptyList()).map { c -> project(m.w, m.h, c.lat, c.lon).let { Spot(c.cc, it[0], it[1], c.n) } } + small).sortedBy { it.n }
        spotTop = max(1, spots.maxOfOrNull { it.n } ?: 1)
        tints = MapMath.tints(crowd)
        land.heatKey = null
        land.labels = null
        changed()
    }

    /* How many are open in this country now, for the card, or null. */
    fun countIn(cc: String?): Int? = crowd?.countries?.get(cc)?.takeIf { it > 0 }

    /* The view worked out again and drawn. */
    private fun changed() {
        val m = map ?: return
        if (width == 0 || height == 0) return
        val b = work(m)
        box = b
        val s = width / b.width()
        val at = dotAt(m)
        val seen = if (at == null) GONE else VISIBLE
        if (dot.visibility != seen) { dot.visibility = seen; syncPulse() }
        if (at != null) {
            val x = (at[0] - b.left) * s - (44 * d).toInt() / 2f
            val y = (at[1] - b.top) * s - (44 * d).toInt() / 2f
            for (v in listOf(ring, dot)) { v.translationX = x; v.translationY = y }
            val mark = context.getColor(when (tone) { Tone.ON -> R.color.ok; Tone.WARN -> R.color.warn; Tone.OFF -> R.color.text_faint })
            val r = MapMath.dot(m.wide[home], s / d) * d
            dot.set(r, mark)
            ring.set(r, mark)
        }
        val now = SystemClock.uptimeMillis()
        // The glass over it is blurred: it follows a moving map less often.
        val copied = !moving || now - copiedAt >= CARRY_MS
        if (copied) { version++; copiedAt = now }
        val carried = if (slow && moving && now - drawnAt < CARRY_MS) MapMath.carry(drawn.left, drawn.top, drawn.width(), b.left, b.top, b.width(), width.toFloat()) else null
        land.scaleX = carried?.get(0) ?: 1f; land.scaleY = land.scaleX
        land.translationX = carried?.get(1) ?: 0f; land.translationY = carried?.get(2) ?: 0f
        if (carried == null) land.invalidate()
        // A finger that stops without lifting: what was put off is done.
        removeCallbacks(again)
        if (carried != null || !copied) postDelayed(again, CARRY_MS)
    }

    /* The city's own place; without one no dot (the country is lit), but for
     * a country too small for an outline: there is nothing else to light. */
    private fun dotAt(m: Data): FloatArray? =
        place?.let { project(m.w, m.h, it.lat, it.lon) } ?: home?.takeIf { it !in m.wide }?.let { m.places[it] }

    /* The part of the plane shown: centred on the user's city or country
     * (the whole world without one), wide enough for the own server's
     * country too, then as the user moved it. */
    private var baseX = 0f
    private var baseY = 0f
    private var baseW = 0f
    private var lim = floatArrayOf(1f, 1f)
    private fun work(m: Data): RectF {
        val at = dotAt(m) ?: home?.let { m.places[it] }
        val far = to?.let { m.places[it] }
        val aspect = height.toFloat() / width
        baseX = at?.get(0) ?: (m.w / 2)
        baseY = at?.get(1) ?: (m.h * 0.46f)
        baseW = if (at != null) m.w / zoom else min(m.w, m.h / aspect)
        if (at != null && far != null) {
            baseX = (at[0] + far[0]) / 2
            baseY = (at[1] + far[1]) / 2
            baseW = max(baseW, max(abs(far[0] - at[0]) * 1.5f, abs(far[1] - at[1]) * 2.4f))
        }
        baseW = min(baseW, m.w)
        lim = MapMath.limits(m.w, m.h, aspect)
        val (cx, cy, vw) = MapMath.keepOn(m.w, m.h, lim, baseX + moveX, baseY + moveY, baseW / moveK)
        // A drag past the edge is not kept: dragging back moves it at once.
        moveX = cx - baseX; moveY = cy - baseY; moveK = baseW / vw
        val u = vw / width
        val left = cx - (width / 2f + shiftX) * u
        val top = cy - (height / 2f + shiftY) * u
        return RectF(left, top, left + vw, top + vw * aspect)
    }

    private fun moveBy(dx: Float, dy: Float) {
        val b = box ?: return
        val u = b.width() / max(1, width)
        moves()
        moveX += dx * u; moveY += dy * u
        changed()
    }

    private fun zoomBy(f: Float, fx: Float, fy: Float) {
        val b = box ?: return
        val u = b.width() / max(1, width)
        moves()
        // The point under the fingers stays under them, at the last zoom too.
        val px = b.left + fx * u; val py = b.top + fy * u
        val cx = baseX + moveX; val cy = baseY + moveY
        val vw = (b.width() / f).coerceIn(lim[0], lim[1])
        val g = b.width() / vw
        moveX = px - (px - cx) / g - baseX
        moveY = py - (py - cy) / g - baseY
        moveK = baseW / vw
        changed()
    }

    @android.annotation.SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        scaler.onTouchEvent(event)
        if (!scaler.isInProgress) gestures.onTouchEvent(event)
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> { removeCallbacks(settle); parent?.requestDisallowInterceptTouchEvent(true) }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> if (scroller.isFinished) rest()
        }
        return true
    }

    /* What lies over the map and the middle of what is free, in this view:
     * true when they moved. */
    private fun around(): Boolean {
        if (width == 0) return false
        val me = IntArray(2); getLocationInWindow(me)
        val at = IntArray(2)
        val next = over.filter { it.isShown && it.width > 0 }.map { v ->
            v.getLocationInWindow(at)
            floatArrayOf((at[0] - me[0]) / d, (at[1] - me[1]) / d, (at[0] - me[0] + v.width) / d, (at[1] - me[1] + v.height) / d)
        }
        var sx = 0f; var sy = 0f
        free?.takeIf { it.isShown && it.width > 0 }?.let {
            it.getLocationInWindow(at)
            sx = at[0] - me[0] + it.width / 2f - width / 2f
            sy = at[1] - me[1] + it.height / 2f - height / 2f
        }
        // (A Space counts as not shown: what holds it is asked.)
        gap?.takeIf { it.height > 0 && (it.parent as? View)?.isShown == true }?.let {
            it.getLocationInWindow(at)
            val room = min(22 * d, it.height / 2f)
            val mid = height / 2f + sy
            val top = at[1] - me[1] + room
            sy += mid.coerceIn(top, maxOf(top, at[1] - me[1] + it.height - room)) - mid
        }
        val same = sx == shiftX && sy == shiftY && next.size == covered.size && next.indices.all { next[it].contentEquals(covered[it]) }
        shiftX = sx; shiftY = sy; covered = next
        return !same
    }

    private var pulser: ObjectAnimator? = null
    private fun syncPulse() {
        val run = tone != Tone.OFF && dot.visibility == VISIBLE && isAttachedToWindow && ValueAnimator.areAnimatorsEnabled() && isShown
        ring.visibility = if (run) VISIBLE else GONE
        if (run && pulser == null) {
            pulser = ObjectAnimator.ofPropertyValuesHolder(ring,
                PropertyValuesHolder.ofFloat(View.SCALE_X, 0.6f, 2.6f), PropertyValuesHolder.ofFloat(View.SCALE_Y, 0.6f, 2.6f),
                PropertyValuesHolder.ofFloat(View.ALPHA, 0.7f, 0f)).apply {
                duration = 2600
                repeatCount = ValueAnimator.INFINITE
                start()
            }
        } else if (!run) { pulser?.cancel(); pulser = null }
    }

    override fun onAttachedToWindow() { super.onAttachedToWindow(); viewTreeObserver.addOnGlobalLayoutListener(look); syncPulse() }
    override fun onDetachedFromWindow() {
        viewTreeObserver.removeOnGlobalLayoutListener(look)
        removeCallbacks(settle); removeCallbacks(glide); removeCallbacks(again)
        Choreographer.getInstance().removeFrameCallback(pace)
        moving = false
        pulser?.cancel(); pulser = null
        super.onDetachedFromWindow()
    }
    override fun onVisibilityChanged(changedView: View, visibility: Int) { super.onVisibilityChanged(changedView, visibility); if (isAttachedToWindow) syncPulse() }
    override fun onLayout(moved: Boolean, l: Int, t: Int, r: Int, b: Int) { super.onLayout(moved, l, t, r, b); if (moved) { around(); changed() } }

    /* The map as it is now, for the glass over it (Glass.kt). */
    fun render(c: Canvas) {
        c.drawColor(context.getColor(R.color.map_sea))
        land.paint(c, names = false)
    }

    /* Everything but the dot. */
    private inner class Land(context: Context) : View(context) {
        private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
        private val border = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeJoin = Paint.Join.ROUND; color = context.getColor(R.color.map_border) }
        private val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeJoin = Paint.Join.ROUND }
        private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; color = Accent.color(context, R.attr.accentLight) }
        private val end = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = context.getColor(R.color.map_sea) }
        private val arc = Path()
        private val normal = Typeface.create("sans-serif", Typeface.NORMAL)
        private val strong = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        private val text = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply { textSize = 11f * d * resources.configuration.fontScale.coerceIn(0.85f, 1.3f); typeface = strong }
        private val halo = Paint(text).apply { style = Paint.Style.STROKE; strokeJoin = Paint.Join.ROUND; strokeWidth = 3f * d; color = (context.getColor(R.color.map_sea) and 0x00FFFFFF) or (0xC0 shl 24) }
        private val locale = resources.configuration.locales[0]
        private val names = HashMap<String, String?>()
        private val widths = HashMap<String, Float>()
        private val digits = java.text.NumberFormat.getIntegerInstance(locale)

        override fun onDraw(canvas: Canvas) {
            box?.let { drawn.set(it); drawnAt = SystemClock.uptimeMillis() }
            paint(canvas)
        }

        fun paint(canvas: Canvas, names: Boolean = true) {
            val m = map ?: return
            val b = box ?: return
            val s = this@WorldMap.width / b.width()
            canvas.save()
            canvas.scale(s, s)
            canvas.translate(-b.left, -b.top)
            // Sizes in screen pixels, whatever the zoom.
            val px = d / s
            border.strokeWidth = 1.1f * px
            val lit = context.getColor(when (tone) { Tone.ON -> R.color.map_home_on; Tone.WARN -> R.color.map_home_warn; Tone.OFF -> R.color.map_home_off })
            val grey = context.getColor(R.color.map_land)
            val tint = context.getColor(R.color.map_lit) and 0x00FFFFFF
            val room = 2 * px
            for (i in m.shapes.indices) {
                val at = m.boxes[i]
                if (at.right < b.left - room || at.left > b.right + room || at.bottom < b.top - room || at.top > b.bottom + room) continue
                val (cc, p) = m.shapes[i]
                fill.color = if (cc == home) lit else grey
                canvas.drawPath(p, fill)
                val t = if (cc == home) null else tints[cc]
                if (t != null) { fill.color = tint or ((t * 255).toInt() shl 24); canvas.drawPath(p, fill) }
                canvas.drawPath(p, border)
            }
            if (spots.isNotEmpty()) heatFor(m, b)?.let { canvas.drawBitmap(it, null, heatBox, blit) }
            val mark = context.getColor(when (tone) { Tone.ON -> R.color.ok; Tone.WARN -> R.color.warn; Tone.OFF -> R.color.text_faint })
            home?.let { m.land(it) }?.let {
                edge.color = (mark and 0x00FFFFFF) or (0x8C shl 24)
                edge.strokeWidth = 1.4f * px
                canvas.drawPath(it, edge)
            }
            val at = dotAt(m) ?: home?.let { m.places[it] }
            val far = to?.let { m.places[it] }
            if (at != null && far != null) {
                line.strokeWidth = 2.2f * px
                arc.reset()
                arc.moveTo(at[0], at[1])
                val lift = hypot(far[0] - at[0], far[1] - at[1]) * 0.28f
                arc.quadTo((at[0] + far[0]) / 2, (at[1] + far[1]) / 2 - lift, far[0], far[1])
                canvas.drawPath(arc, line)
                canvas.drawCircle(far[0], far[1], 5f * px, end)
                canvas.drawCircle(far[0], far[1], 5f * px, line)
            }
            canvas.restore()
            if (names) write(canvas, m, b, s)
        }

        /* Which names, and where: kept for a moment while it moves (they
         * move with it), chosen anew otherwise. */
        var labels: List<MapMath.Label>? = null
        private var labelsAt = 0L
        private fun names(m: Data, b: RectF, dp: Float): List<MapMath.Label> {
            val now = SystemClock.uptimeMillis()
            labels?.let { if (moving && now - labelsAt < NAMES_MS) return it }
            labelsAt = now
            val ox = b.left * dp; val oy = b.top * dp
            return MapMath.labels(
                m.places, m.wide, dp, floatArrayOf(b.left, b.top, b.right, b.bottom), home,
                covered.map { floatArrayOf(it[0] + ox, it[1] + oy, it[2] + ox, it[3] + oy) }, crowd?.countries ?: emptyMap(),
                { cc -> names.getOrPut(cc) { Country.name(cc, locale) } }, { n -> digits.format(n) },
                { t -> widths.getOrPut(t) { text.typeface = strong; text.measureText(t) / d } }, dotAt(m),
            ).also { labels = it }
        }

        /* The names, and how many are open there in green. */
        private fun write(canvas: Canvas, m: Data, b: RectF, s: Float) {
            val labels = names(m, b, s / d)
            val dim = context.getColor(R.color.text_dim); val bright = context.getColor(R.color.text); val ok = context.getColor(R.color.ok)
            for (l in labels) {
                val x = (l.x - b.left) * s; val y = (l.y - b.top) * s
                val base = y - (text.ascent() + text.descent()) / 2
                fun put(t: String, at: Float, align: Paint.Align, color: Int, face: Typeface) {
                    halo.textAlign = align; halo.typeface = face; text.textAlign = align; text.typeface = face
                    text.color = color
                    canvas.drawText(t, at, base, halo)
                    canvas.drawText(t, at, base, text)
                }
                val own = l.cc == home
                val face = if (own) strong else normal
                if (l.count.isEmpty()) { put(l.name, x, Paint.Align.CENTER, if (own) bright else dim, face); continue }
                val cut = x + l.cut * d
                val way = if (l.rtl) -1 else 1
                put(l.name, cut, if (l.rtl) Paint.Align.LEFT else Paint.Align.RIGHT, if (own) bright else dim, face)
                fill.color = ok
                canvas.drawCircle(cut + 7 * way * d, y, 2.6f * d, fill)
                put(l.count, cut + 12 * way * d, if (l.rtl) Paint.Align.RIGHT else Paint.Align.LEFT, ok, strong)
            }
        }

        // The heat, drawn as the desktop draws it (components/WorldMap.js
        // drawHeat): soft glows added where they overlap, each inside its own
        // country, the sum coloured from a cool blue (a few) to red (the
        // most). Made at half the view's pixels and kept until the places or
        // the view change.
        private val glow = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = RadialGradient(0f, 0f, 1f, IntArray(MapMath.BELL.size) { (MapMath.BELL[it] * 255).toInt() shl 24 }, MapMath.BELL_AT, Shader.TileMode.CLAMP)
        }
        private val blit = Paint(Paint.FILTER_BITMAP_FLAG)
        private var bmp: Bitmap? = null
        private var pixels = IntArray(0)
        var heatKey: String? = null
        private val heatBox = RectF()
        private val palette: IntArray by lazy {
            val b = Bitmap.createBitmap(256, 1, Bitmap.Config.ARGB_8888)
            val p = Paint().apply {
                shader = LinearGradient(0f, 0f, 256f, 0f,
                    intArrayOf(0xFF2F6BFF.toInt(), 0xFF1FC7D4.toInt(), 0xFF3DDC84.toInt(), 0xFFFFD43B.toInt(), 0xFFFF922B.toInt(), 0xFFF03E3E.toInt()),
                    floatArrayOf(0f, 0.35f, 0.55f, 0.72f, 0.86f, 1f), Shader.TileMode.CLAMP)
            }
            Canvas(b).drawRect(0f, 0f, 256f, 1f, p)
            IntArray(256).also { b.getPixels(it, 0, 256, 0, 0, 256, 1); b.recycle() }
        }

        private fun heatFor(m: Data, b: RectF): Bitmap? {
            val w = max(1, this@WorldMap.width / 2); val h = max(1, this@WorldMap.height / 2)
            val old = bmp?.takeIf { it.width == w && it.height == h }
            // While it moves: the one there is, on its place.
            if (old != null && heatKey != null && moving) return old
            val key = "${b.left},${b.top},${b.width()},$w,$h"
            if (old != null && key == heatKey) return old
            val out = old ?: Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).also { bmp = it; pixels = IntArray(w * h) }
            out.eraseColor(0)
            val c = Canvas(out)
            val k = w / b.width()                         // bitmap pixels per unit
            val dp = this@WorldMap.width / b.width() / d  // dp per unit
            val closer = sqrt(4000f / 4.2f / b.width()).coerceIn(0.6f, 2.4f)
            val top = ln(1.0 + spotTop)
            val toPlane = Matrix().apply { setTranslate(-b.left, -b.top); postScale(k, k) }
            val clip = Path()
            for ((cc, list) in spots.groupBy { it.cc }) {
                c.save()
                m.land(cc)?.let { it.transform(toPlane, clip); c.clipPath(clip) }
                for (p in list) {
                    val x = (p.x - b.left) * k; val y = (p.y - b.top) * k
                    val weight = (ln(1.0 + p.n) / top).toFloat()
                    val r = MapMath.glow(weight, m.wide[cc], dp, closer) * d / 2
                    if (x < -r || y < -r || x > w + r || y > h + r) continue
                    glow.alpha = (MapMath.strength(weight) * 255).toInt().coerceIn(0, 255)
                    c.save(); c.translate(x, y); c.scale(r, r)
                    c.drawCircle(0f, 0f, 1f, glow)
                    c.restore()
                }
                c.restore()
            }
            val px = pixels
            out.getPixels(px, 0, w, 0, 0, w, h)
            for (i in px.indices) {
                val a = px[i] ushr 24
                if (a != 0) px[i] = shade[a]
            }
            out.setPixels(px, 0, w, 0, 0, w, h)
            heatBox.set(b)
            heatKey = key
            return out
        }
        // Fades in from nothing at the rim, never quite covers the land.
        private val shade: IntArray by lazy {
            IntArray(256) { a -> (min(235.0, 255 * (1 - kotlin.math.exp(-a / 80.0))).toInt() shl 24) or (palette[a] and 0x00FFFFFF) }
        }
    }

    /* The user's own place: a soft glow, the dot, a light edge. */
    private inner class Dot(context: Context) : View(context) {
        private var r = 0f
        private var color = 0
        private val p = Paint(Paint.ANTI_ALIAS_FLAG)
        fun set(r: Float, color: Int) { if (r != this.r || color != this.color) { this.r = r; this.color = color; invalidate() } }
        override fun onDraw(canvas: Canvas) {
            val m = width / 2f
            p.color = (color and 0x00FFFFFF) or 0x2E000000
            canvas.drawCircle(m, m, r * 3.2f, p)
            p.color = 0xFFFFFFFF.toInt()
            canvas.drawCircle(m, m, r * 1.22f, p)
            p.color = color
            canvas.drawCircle(m, m, r * 0.78f, p)
        }
    }

    /* The ring going out from it (syncPulse). */
    private inner class Ring(context: Context) : View(context) {
        private var r = 0f
        private val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = 1.2f * d }
        fun set(r: Float, color: Int) { if (r != this.r || color != p.color) { this.r = r; p.color = color; invalidate() } }
        override fun onDraw(canvas: Canvas) = canvas.drawCircle(width / 2f, height / 2f, r * 1.5f, p)
    }
}
