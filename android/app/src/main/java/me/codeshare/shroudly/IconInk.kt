package me.codeshare.shroudly

import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/* A site's icon in one colour, as the logos beside it: from its pixels, how
 * much of the text's colour each one gets. The same as the desktop's
 * components/icon-ink.js, which says how and why; a change goes to both, and
 * to apple/App/IconInk.swift. Pure, for the tests. */
object IconInk {
    private fun r(c: Int) = c shr 16 and 255
    private fun g(c: Int) = c shr 8 and 255
    private fun b(c: Int) = c and 255
    private fun alpha(c: Int) = c ushr 24

    private class Main(val colour: DoubleArray, val near: Double)

    private fun far(c: Int, m: DoubleArray): Double {
        val x = r(c) - m[0]; val y = g(c) - m[1]; val z = b(c) - m[2]
        return sqrt(x * x + y * y + z * z)
    }

    /* The commonest colour among them, and what part of them is near it. */
    private fun main(px: List<Int>): Main {
        val bins = LinkedHashMap<Int, DoubleArray>()
        for (c in px) {
            val v = bins.getOrPut((r(c) shr 5 shl 6) or (g(c) shr 5 shl 3) or (b(c) shr 5)) { DoubleArray(4) }
            v[0] += 1.0; v[1] += r(c).toDouble(); v[2] += g(c).toDouble(); v[3] += b(c).toDouble()
        }
        val top = bins.values.maxByOrNull { it[0] }!!
        val m = doubleArrayOf(top[1] / top[0], top[2] / top[0], top[3] / top[0])
        return Main(m, px.count { far(it, m) < 60 }.toDouble() / px.size)
    }

    /* px: the ARGB of an n×n picture. null when there is nothing to see in it. */
    fun of(px: IntArray, n: Int): IntArray? {
        val solid = ArrayList<Int>(); val edge = ArrayList<Int>(); var edges = 0
        for (y in 0 until n) for (x in 0 until n) {
            val c = px[y * n + x]
            val rim = x == 0 || y == 0 || x == n - 1 || y == n - 1
            if (rim) edges++
            if (alpha(c) < 128) continue
            solid.add(c)
            if (rim) edge.add(c)
        }
        if (solid.size < n * n * 0.02) return null
        val back = if (edge.size > edges * 0.9) main(edge) else null
        val filled = back != null && back.near > 0.8
        val from = if (filled) back!!.colour else main(solid).colour
        val apart = solid.map { far(it, from) }.filter { it > 40 }.sorted()
        if (filled && apart.size < n * n * 0.01) return null
        val most = if (apart.isEmpty()) 0.0 else max(60.0, apart[(apart.size * 0.75).toInt()])
        val whole = from.min() > 200
        return IntArray(n * n) { k ->
            val c = px[k]
            val d = if (most > 0) min(1.0, max(0.0, far(c, from) / most - 0.12) / 0.8) else 0.0
            val light = if (whole) 1.0 else min(1.0, max(0.0, (minOf(r(c), g(c), b(c)) - 150) / 70.0))
            (alpha(c) * (if (filled) d else 1 - d * max(0.45, light))).toInt().coerceIn(0, 255)
        }
    }

    /* The part of it that is drawn on, as a square: x, y, side. */
    fun drawnOn(ink: IntArray, n: Int): FloatArray? {
        var x0 = n; var y0 = n; var x1 = -1; var y1 = -1
        for (y in 0 until n) for (x in 0 until n) if (ink[y * n + x] > 40) {
            x0 = min(x0, x); x1 = max(x1, x); y0 = min(y0, y); y1 = max(y1, y)
        }
        if (x1 < 0) return null
        val side = max(x1 - x0, y1 - y0) + 1
        return floatArrayOf((x0 + x1 + 1 - side) / 2f, (y0 + y1 + 1 - side) / 2f, side.toFloat())
    }
}
