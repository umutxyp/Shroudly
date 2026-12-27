package me.codeshare.shroudly

import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min

/*
 * What the map works out before it draws (WorldMap.kt), the same as the
 * desktop's (components/WorldMap.js) and the Apple apps' (MapMath.swift):
 * how far it can be moved, which countries' names fit and where, and how
 * strongly a country is tinted. Plain numbers, no Android in it (MapMathTest).
 */
object MapMath {
    /* How far the view may go: until the whole world fits, whatever the
     * screen's shape (aspect: height over width), and 40 times closer. */
    fun limits(w: Float, h: Float, aspect: Float): FloatArray = floatArrayOf(w / 40, max(w, if (aspect > 0) h / aspect else w))

    /* The view's middle may reach any point of the map, so that every edge
     * and corner can be brought clear of what lies over it. */
    fun keepOn(w: Float, h: Float, lim: FloatArray, cx: Float, cy: Float, vw: Float): FloatArray =
        floatArrayOf(cx.coerceIn(0f, w), cy.coerceIn(0f, h), vw.coerceIn(lim[0], lim[1]))

    /* How many in each country have no city known. */
    private fun unplaced(crowd: WorldMap.Crowd): Map<String, Int> {
        val rest = HashMap(crowd.countries)
        for (c in crowd.cities) rest[c.cc]?.let { rest[c.cc] = it - c.n }
        return rest.filterValues { it > 0 }
    }

    /* Those in countries too small for an outline of their own (Bahrain,
     * Singapore, Malta): there is nothing to tint, so they are a glow on the
     * country itself, which is as good as a point. */
    fun small(crowd: WorldMap.Crowd?, wide: Map<String, FloatArray>): Map<String, Int> =
        if (crowd == null) emptyMap() else unplaced(crowd).filterKeys { it !in wide }

    /* The countries with some whose city is not known: how strong their
     * tint is, 0.25 to 0.7, by how many. (A point on the country's middle
     * would be a place nobody is at.) */
    fun tints(crowd: WorldMap.Crowd?): Map<String, Float> {
        if (crowd == null) return emptyMap()
        val left = unplaced(crowd)
        val top = ln(1.0 + (left.values.maxOrNull() ?: 1))
        return left.mapValues { (0.25 + 0.45 * ln(1.0 + it.value) / top).toFloat() }
    }

    /* From how close a country without an outline has its name (dp per unit). */
    private const val TINY = 1.6f

    /* A country's name on the map, and how many are open in it now after it. */
    class Label(
        val cc: String, val name: String, val count: String, val rtl: Boolean,
        /* Its middle, on the map; */
        val x: Float, val y: Float,
        /* from there to where the name ends and the count begins, in dp. */
        val cut: Float,
    )

    /* The names to write for this view: the user's own country first, then
     * those with some open now, then the largest; each only where it fits
     * its own land and touches no other name nor what lies over the map
     * (avoid, in dp of the map). dp: how many dp one unit of the map is;
     * box: what is seen (left, top, right, bottom, in units); measure: a
     * text's width in dp. dot: the user's own place, in units; the name of
     * their country stands over or under it, not on it. */
    fun labels(
        places: Map<String, FloatArray>, wide: Map<String, FloatArray>, dp: Float, box: FloatArray, home: String?,
        avoid: List<FloatArray>, counts: Map<String, Int>, nameOf: (String) -> String?, countOf: (Int) -> String,
        measure: (String) -> Float, dot: FloatArray? = null,
    ): List<Label> {
        val out = ArrayList<Label>()
        val taken = ArrayList(avoid)
        // Those without an outline too, where there is something to say.
        val small = (counts.keys + listOfNotNull(home)).filter { it !in wide }
        val order = (wide.keys + small).sortedWith(
            compareByDescending<String> { it == home }.thenByDescending { counts[it] ?: 0 }.thenByDescending { wide[it]?.let { s -> s[0] * s[1] } ?: 0f }.thenBy { it },
        )
        for (cc in order) {
            val at = places[cc] ?: continue
            if (at[0] < box[0] || at[0] > box[2] || at[1] < box[1] || at[1] > box[3]) continue
            val land = wide[cc]
            val w = (land?.get(0) ?: 0f) * dp
            val h = (land?.get(1) ?: 0f) * dp
            val n = counts[cc]?.takeIf { it > 0 }?.let(countOf) ?: ""
            val own = cc == home
            if (!own && (if (land == null) dp < TINY else if (n.isNotEmpty()) w < 13 else w < 26 || h < 12)) continue
            val name = nameOf(cc) ?: continue
            val nameLen = measure(name)
            val countLen = if (n.isEmpty()) 0f else 14 + measure(n)
            val len = nameLen + countLen
            if (!own && land != null && len > (if (n.isNotEmpty()) w * 2 + 60 else w * 1.15f + 10)) continue
            val x = at[0] * dp
            var y = at[1] * dp + (if (land == null && !own) 16 else 0)   // under its glow
            if (own && dot != null && kotlin.math.abs(dot[0] * dp - x) < len / 2 + 12 && kotlin.math.abs(dot[1] * dp - y) < 17)
                y = dot[1] * dp + (if (y < dot[1] * dp) -17 else 17)
            val r = floatArrayOf(x - len / 2 - 5, y - 9, x + len / 2 + 5, y + 9)
            if (taken.any { r[0] < it[2] && r[2] > it[0] && r[1] < it[3] && r[3] > it[1] }) continue
            taken.add(r)
            // A name read from the right has its count on its left.
            val rtl = name.any { it in '\u0590'..'\u08ff' }
            out.add(Label(cc, name, n, rtl, at[0], y / dp, (if (rtl) countLen - nameLen else nameLen - countLen) / 2))
            if (out.size >= 90) break
        }
        return out
    }

    /* The dot's radius in dp: 3.2 to 5.5, by its country's size on screen. */
    fun dot(wide: FloatArray?, dp: Float): Float =
        if (wide == null) 4.5f else (kotlin.math.sqrt(wide[0] * wide[1]) * dp * 0.028f).coerceIn(3.2f, 5.5f)

    /* A glow's radius in dp (weight 0 to 1), and how strong it is; a small
     * country is not all glow. */
    fun glow(weight: Float, wide: FloatArray?, dp: Float, closer: Float): Float {
        val own = if (wide == null) Float.MAX_VALUE else kotlin.math.sqrt(wide[0] * wide[1]) * dp
        return min((26 + 36 * weight) * closer, max(16f, own * 0.36f))
    }
    fun strength(weight: Float): Float = 0.34f + 0.6f * weight * weight

    /* A glow's fall from its middle to its edge: a bright heart in a wide,
     * faint bell. */
    val BELL_AT = floatArrayOf(0f, 0.06f, 0.12f, 0.2f, 0.3f, 0.45f, 0.6f, 0.75f, 0.88f, 1f)
    val BELL: FloatArray = FloatArray(BELL_AT.size) { i ->
        val r = BELL_AT[i].toDouble()
        val e = kotlin.math.exp(-4.5)
        max(0.0, 0.5 * ((kotlin.math.exp(-4.5 * r * r) - e) / (1 - e)) + 0.5 * kotlin.math.exp(-26 * r * r)).toFloat()
    }

    /* Whether the frames of a map being moved come too late too often: a
     * quarter of them. */
    fun slow(late: Int, frames: Int): Boolean = frames > 0 && late * 4 >= frames

    /* How a picture of one part of the plane (left, top, its width) is laid
     * to stand for another on a view this wide: its scale and its shift from
     * the view's corner; null when that would be too coarse. */
    fun carry(left: Float, top: Float, w: Float, toLeft: Float, toTop: Float, toW: Float, view: Float): FloatArray? {
        if (w <= 0f || toW <= 0f) return null
        val k = w / toW
        if (k < 0.7f || k > 1.4f) return null
        return floatArrayOf(k, (left - toLeft) * view / toW, (top - toTop) * view / toW)
    }
}
