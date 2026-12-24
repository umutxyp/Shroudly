package me.codeshare.shroudly

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.util.AttributeSet
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.sqrt
import kotlin.math.max
import kotlin.math.min

/*
 * The map behind the Protection page, as on the desktop (components/
 * WorldMap.js): the countries in grey with their borders, the one this
 * phone is in lit (green while protected, amber with a problem, grey while
 * off), a dot on it, and a line to the user's own server's country while it
 * carries the traffic. The shapes are assets/world-map.txt (made by
 * scripts/world-map.js from Natural Earth, public domain): one country a
 * line, "CC x,y M.. l.. z" on a 4000 x 2832 Mercator plane.
 *
 * 2.7.16: it moves as a map does (a finger drags it, two pinch it, a double
 * tap puts it back), and it glows where Shroudly is open now (show(crowd)):
 * on each city, and on a country's middle for those whose city is unknown.
 */
class WorldMap(context: Context, attrs: AttributeSet? = null) : View(context, attrs) {
    enum class Tone { ON, WARN, OFF }

    class Data(val w: Float, val h: Float, val places: Map<String, FloatArray>, val shapes: List<Pair<String, Path>>)
    class City(val cc: String, val city: String, val lat: Double, val lon: Double, val n: Int)
    class Crowd(val countries: Map<String, Int>, val cities: List<City>)
    private class Spot(val x: Float, val y: Float, val n: Int)

    companion object {
        @Volatile private var data: Data? = null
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
                if (s2 > 0) path(line.substring(s2 + 1))?.let { shapes += cc to it }
            }
            return if (shapes.isEmpty()) null else Data(w, h, places, shapes)
        }

        /* The file's paths: M x y (a ring's start), l dx dy … (relative
         * lines), z (closed). Nothing else is written there. */
        fun path(d: String): Path? {
            val p = Path()
            var i = 0
            var cmd = ' '
            var x = 0f
            var y = 0f
            val nums = FloatArray(2)
            var n = 0
            var any = false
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
                    c == 'z' || c == 'Z' -> { p.close(); i++ }
                    c == ' ' -> i++
                    else -> {
                        n = 0
                        if (!num() || !num()) return if (any) p else null
                        if (cmd == 'M') { x = nums[0]; y = nums[1]; p.moveTo(x, y); cmd = 'l' } else { x += nums[0]; y += nums[1]; p.lineTo(x, y) }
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
    // Where the user moved it: the centre's shift (plane units) and a scale.
    private var moveX = 0f
    private var moveY = 0f
    private var moveK = 1f
    private var lastBox: RectF? = null
    private var home: String? = null
    private var to: String? = null
    private var tone = Tone.OFF
    /* How many times closer than the whole world. */
    var zoom = 4.2f
        set(v) { field = v; invalidate() }

    private val d = resources.displayMetrics.density
    private val land = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val border = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeJoin = Paint.Join.ROUND }
    private val lit = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val dot = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND }
    private val arc = Path()
    // The heat, drawn as the desktop draws it (components/WorldMap.js
    // drawHeat): soft spots added where they overlap, the sum coloured from
    // a cool blue (a few) to red (the most). Made at half the view's pixels
    // and kept until the places or the view change (the pulse redraws often).
    private val heat = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val heatBlit = Paint(Paint.FILTER_BITMAP_FLAG)
    private var heatBmp: Bitmap? = null
    private var heatPx: IntArray = IntArray(0)
    private var heatKey: String? = null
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
    private val scaler = ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
        override fun onScale(g: ScaleGestureDetector): Boolean { zoomBy(g.scaleFactor, g.focusX, g.focusY); return true }
    })
    private val gestures = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
        override fun onDown(e: MotionEvent) = true
        override fun onScroll(e1: MotionEvent?, e2: MotionEvent, dx: Float, dy: Float): Boolean {
            val b = lastBox ?: return false
            val u = b.width() / max(1, width)
            moveX += dx * u; moveY += dy * u
            invalidate(); return true
        }
        override fun onDoubleTap(e: MotionEvent): Boolean { moveX = 0f; moveY = 0f; moveK = 1f; invalidate(); return true }
    })
    private var pulse = 0f
    private val pulser = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = 2400
        repeatCount = ValueAnimator.INFINITE
        addUpdateListener { pulse = it.animatedValue as Float; invalidate() }
    }

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
        colors()
        map = load(context)
    }

    private fun colors() {
        setBackgroundColor(context.getColor(R.color.map_sea))
        land.color = context.getColor(R.color.map_land)
        border.color = context.getColor(R.color.map_border)
        line.color = Accent.color(context, R.attr.accentLight)
        heat.shader = RadialGradient(0f, 0f, 1f, intArrayOf(0xFF000000.toInt(), 0x00000000), null, Shader.TileMode.CLAMP)
        heatKey = null
    }

    /* The phone's country (or null), the own server's (or null), and how
     * things stand; the label is what TalkBack reads. */
    fun show(home: String?, to: String?, tone: Tone, label: String) {
        if (home == this.home && to == this.to && tone == this.tone && contentDescription == label) return
        if (home != this.home || to != this.to) { moveX = 0f; moveY = 0f; moveK = 1f }
        this.home = home
        this.to = to?.takeIf { it != home }
        this.tone = tone
        contentDescription = label
        syncPulse()
        invalidate()
    }

    /* Where Shroudly is open now (null: nothing shown). */
    fun show(crowd: Crowd?) {
        val m = map
        val out = ArrayList<Spot>()
        if (m != null && crowd != null) {
            val inCities = HashMap<String, Int>()
            for (c in crowd.cities) {
                val p = project(m.w, m.h, c.lat, c.lon)
                out.add(Spot(p[0], p[1], c.n))
                inCities[c.cc] = (inCities[c.cc] ?: 0) + c.n
            }
            for ((cc, n) in crowd.countries) {
                val rest = n - (inCities[cc] ?: 0)
                val at = m.places[cc]
                if (rest > 0 && at != null) out.add(Spot(at[0], at[1], rest))
            }
        }
        out.sortBy { it.n }
        spots = out
        spotTop = max(1, out.maxOfOrNull { it.n } ?: 1)
        invalidate()
    }

    /* The heat for this part of the plane (b) at this scale (s: pixels per
     * unit), drawn over it; null when the view has no size. */
    private fun heatFor(b: RectF, s: Float): Bitmap? {
        val w = max(1, width / 2); val h = max(1, height / 2)
        val key = "${b.left},${b.top},${b.width()},$w,$h,${spots.hashCode()}"
        heatBmp?.let { if (key == heatKey && it.width == w && it.height == h) return it }
        val bmp = heatBmp?.takeIf { it.width == w && it.height == h } ?: Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).also { heatBmp?.recycle(); heatBmp = it; heatPx = IntArray(w * h) }
        bmp.eraseColor(0)
        val c = Canvas(bmp)
        val k = w / b.width()                     // bitmap pixels per unit
        val closer = sqrt(4000f / 4.2f / b.width()).coerceIn(1f, 2.2f)
        val top = spotTop.toDouble()
        for (p in spots) {
            val x = (p.x - b.left) * k; val y = (p.y - b.top) * k
            val r = (9f + 17f * sqrt(p.n / top).toFloat()) * closer * d / 2
            if (x < -r || y < -r || x > w + r || y > h + r) continue
            heat.alpha = ((0.22 + 0.78 * (ln(1.0 + p.n) / ln(1.0 + top))) * 255).toInt().coerceIn(0, 255)
            c.save(); c.translate(x, y); c.scale(r, r)
            c.drawCircle(0f, 0f, 1f, heat)
            c.restore()
        }
        val px = heatPx
        bmp.getPixels(px, 0, w, 0, 0, w, h)
        val pal = palette
        for (i in px.indices) {
            val a = px[i] ushr 24
            if (a == 0) continue
            px[i] = (min(235, (a * 1.6f).toInt()) shl 24) or (pal[a] and 0x00FFFFFF)
        }
        bmp.setPixels(px, 0, w, 0, 0, w, h)
        heatKey = key
        return bmp
    }

    private fun zoomBy(f: Float, fx: Float, fy: Float) {
        val m = map ?: return
        val b = lastBox ?: return
        val u = b.width() / max(1, width)
        // The point under the fingers stays under them.
        val px = b.left + fx * u; val py = b.top + fy * u
        val k = (moveK * f).coerceIn(0.25f, 12f)
        val real = k / moveK
        val cx = b.centerX(); val cy = b.centerY()
        moveX += (px - cx) * (1 - 1 / real)
        moveY += (py - cy) * (1 - 1 / real)
        moveK = k
        if (moveK * m.w < 1) moveK = 1f
        invalidate()
    }

    @android.annotation.SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        scaler.onTouchEvent(event)
        if (!scaler.isInProgress) gestures.onTouchEvent(event)
        if (event.actionMasked == MotionEvent.ACTION_DOWN) parent?.requestDisallowInterceptTouchEvent(true)
        return true
    }

    private fun syncPulse() {
        val run = tone != Tone.OFF && home != null && isAttachedToWindow && ValueAnimator.areAnimatorsEnabled() && visibility == VISIBLE
        if (run && !pulser.isStarted) pulser.start() else if (!run && pulser.isStarted) { pulser.cancel(); pulse = 0f }
    }

    override fun onAttachedToWindow() { super.onAttachedToWindow(); syncPulse() }
    override fun onDetachedFromWindow() { pulser.cancel(); super.onDetachedFromWindow() }
    override fun onVisibilityChanged(changedView: View, visibility: Int) { super.onVisibilityChanged(changedView, visibility); if (isAttachedToWindow) syncPulse() }

    /* The part of the plane shown: centred on home (the whole world without
     * it), wide enough for the own server's country too; then cut to the
     * view's shape, filling it (as the desktop's "slice"). */
    private fun box(m: Data, at: FloatArray?, far: FloatArray?): RectF {
        var cx = at?.get(0) ?: (m.w / 2)
        var cy = at?.get(1) ?: (m.h * 0.46f)
        var vw = if (at != null) m.w / zoom else m.w
        if (at != null && far != null) {
            cx = (at[0] + far[0]) / 2
            cy = (at[1] + far[1]) / 2
            vw = max(vw, max(abs(far[0] - at[0]) * 1.5f, abs(far[1] - at[1]) * 2.4f))
        }
        vw = min(vw, m.w)
        // As the user moved it, at most 40 times closer than the whole world.
        vw = (vw / moveK).coerceIn(m.w / 40, m.w)
        val baseX = cx; val baseY = cy
        cx += moveX; cy += moveY
        val aspect = if (width > 0) height.toFloat() / width else 0.62f
        var vh = vw * aspect
        // Taller than the plane: narrower instead, the height whole.
        if (vh > m.h) { vh = m.h; vw = vh / aspect }
        cx = max(vw / 2, min(m.w - vw / 2, cx))
        cy = max(vh / 2, min(m.h - vh / 2, cy))
        // A drag past the edge is not kept: dragging back moves it at once.
        moveX = cx - baseX; moveY = cy - baseY
        return RectF(cx - vw / 2, cy - vh / 2, cx + vw / 2, cy + vh / 2)
    }

    override fun onDraw(canvas: Canvas) {
        val m = map ?: return
        if (width == 0 || height == 0) return
        val at = home?.let { m.places[it] }
        val far = to?.let { m.places[it] }
        val b = box(m, at, far)
        lastBox = RectF(b)
        val s = width / b.width()
        canvas.save()
        canvas.scale(s, s)
        canvas.translate(-b.left, -b.top)
        // Sizes in screen pixels, whatever the zoom.
        val px = 1f / s
        border.strokeWidth = 1.1f * d * px
        lit.color = context.getColor(when (tone) { Tone.ON -> R.color.map_home_on; Tone.WARN -> R.color.map_home_warn; Tone.OFF -> R.color.map_home_off })
        for ((cc, p) in m.shapes) {
            canvas.drawPath(p, if (cc == home) lit else land)
            canvas.drawPath(p, border)
        }
        if (spots.isNotEmpty()) {
            val bmp = heatFor(b, s)
            if (bmp != null) canvas.drawBitmap(bmp, null, b, heatBlit)
        }
        val mark = context.getColor(when (tone) { Tone.ON -> R.color.ok; Tone.WARN -> R.color.warn; Tone.OFF -> R.color.text_faint })
        if (at != null && far != null) {
            line.strokeWidth = 2.2f * d * px
            arc.reset()
            arc.moveTo(at[0], at[1])
            val lift = hypot(far[0] - at[0], far[1] - at[1]) * 0.28f
            arc.quadTo((at[0] + far[0]) / 2, (at[1] + far[1]) / 2 - lift, far[0], far[1])
            canvas.drawPath(arc, line)
            dot.color = context.getColor(R.color.map_sea)
            canvas.drawCircle(far[0], far[1], 5f * d * px, dot)
            canvas.drawCircle(far[0], far[1], 5f * d * px, line)
        }
        if (at != null) {
            // The glow, the ring going out, the dot with the sea's edge.
            dot.color = (mark and 0x00FFFFFF) or 0x1F000000
            canvas.drawCircle(at[0], at[1], 34f * d * px, dot)
            if (pulse > 0f) {
                ring.color = (mark and 0x00FFFFFF) or (((1f - pulse) * 200).toInt().coerceIn(0, 255) shl 24)
                ring.strokeWidth = 2f * d * px
                canvas.drawCircle(at[0], at[1], (10f + 28f * pulse) * d * px, ring)
            }
            dot.color = context.getColor(R.color.map_sea)
            canvas.drawCircle(at[0], at[1], 10f * d * px, dot)
            dot.color = mark
            canvas.drawCircle(at[0], at[1], 7f * d * px, dot)
        }
        canvas.restore()
    }
}
