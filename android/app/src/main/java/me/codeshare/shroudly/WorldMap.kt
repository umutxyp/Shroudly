package me.codeshare.shroudly

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.util.AttributeSet
import android.view.View
import kotlin.math.abs
import kotlin.math.hypot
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
 */
class WorldMap(context: Context, attrs: AttributeSet? = null) : View(context, attrs) {
    enum class Tone { ON, WARN, OFF }

    class Data(val w: Float, val h: Float, val places: Map<String, FloatArray>, val shapes: List<Pair<String, Path>>)

    companion object {
        @Volatile private var data: Data? = null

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
    }

    /* The phone's country (or null), the own server's (or null), and how
     * things stand; the label is what TalkBack reads. */
    fun show(home: String?, to: String?, tone: Tone, label: String) {
        if (home == this.home && to == this.to && tone == this.tone && contentDescription == label) return
        this.home = home
        this.to = to?.takeIf { it != home }
        this.tone = tone
        contentDescription = label
        syncPulse()
        invalidate()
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
        val aspect = if (width > 0) height.toFloat() / width else 0.62f
        var vh = vw * aspect
        // Taller than the plane: narrower instead, the height whole.
        if (vh > m.h) { vh = m.h; vw = vh / aspect }
        cx = max(vw / 2, min(m.w - vw / 2, cx))
        cy = max(vh / 2, min(m.h - vh / 2, cy))
        return RectF(cx - vw / 2, cy - vh / 2, cx + vw / 2, cy + vh / 2)
    }

    override fun onDraw(canvas: Canvas) {
        val m = map ?: return
        if (width == 0 || height == 0) return
        val at = home?.let { m.places[it] }
        val far = to?.let { m.places[it] }
        val b = box(m, at, far)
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
