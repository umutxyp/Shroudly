package me.codeshare.shroudly

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/* The map as on the desktop (tests/net/online-map.test.js): moved to every
 * edge, names in the user's language with how many are open, a tint for the
 * people whose city is not known. */
class MapMathTest {
    private val w = 4000f
    private val h = 2832f

    @Test
    fun everyCornerComesToTheMiddle() {
        for (aspect in floatArrayOf(2.1f, 0.45f, 1f)) {
            val lim = MapMath.limits(w, h, aspect)
            assertEquals(listOf(0f, 0f), MapMath.keepOn(w, h, lim, -1e6f, -1e6f, 900f).take(2))
            assertEquals(listOf(w, h), MapMath.keepOn(w, h, lim, 1e6f, 1e6f, 900f).take(2))
            // Out until the whole world fits, across and down.
            val vw = MapMath.keepOn(w, h, lim, 0f, 0f, 1e9f)[2]
            assertTrue("$aspect", vw >= w && vw * aspect >= minOf(h, w * aspect))
            assertEquals(w / 40, MapMath.keepOn(w, h, lim, 0f, 0f, 1f)[2], 0.01f)
        }
        val wide = MapMath.limits(w, h, 0.45f)
        assertTrue(wide[1] * 0.45f >= h - 1)
    }

    @Test
    fun aCountryIsTintedForThoseWithoutACity() {
        val crowd = WorldMap.Crowd(mapOf("TR" to 5, "DE" to 2, "US" to 4), listOf(WorldMap.City("US", "New York", 40.7, -74.0, 4), WorldMap.City("TR", "İstanbul", 41.0, 28.9, 3)))
        val t = MapMath.tints(crowd)
        assertEquals(setOf("TR", "DE"), t.keys)
        assertEquals(0.7f, t.getValue("TR"), 0.001f)
        assertTrue(MapMath.tints(WorldMap.Crowd(mapOf("TR" to 50, "DE" to 1), emptyList())).let { it.getValue("DE") < it.getValue("TR") })
        assertTrue(MapMath.tints(null).isEmpty())
    }

    private val places = mapOf("VN" to floatArrayOf(3180f, 1700f), "TH" to floatArrayOf(3120f, 1740f), "DE" to floatArrayOf(2110f, 1290f), "IR" to floatArrayOf(2600f, 1530f))
    private val wide = mapOf("VN" to floatArrayOf(90f, 180f), "TH" to floatArrayOf(95f, 170f), "DE" to floatArrayOf(100f, 110f), "IR" to floatArrayOf(210f, 190f))
    private val names = mapOf("VN" to "Vietnam", "TH" to "Tayland", "DE" to "Almanya", "IR" to "\u0627\u06cc\u0631\u0627\u0646")
    private fun labels(dp: Float, home: String?, counts: Map<String, Int> = emptyMap(), avoid: List<FloatArray> = emptyList(), box: FloatArray = floatArrayOf(0f, 0f, w, h)) =
        MapMath.labels(places, wide, dp, box, home, avoid, counts, { names[it] }, { it.toString() }, { it.length * 6.4f })

    @Test
    fun namesWhereTheyFit() {
        val far = labels(0.3f, "VN", mapOf("DE" to 12))
        assertEquals("VN", far[0].cc)
        assertEquals("12", far.first { it.cc == "DE" }.count)
        assertEquals("", far[0].count)
        assertFalse("a name too wide for its land waits until the map is closer", labels(0.2f, null).any { it.cc == "TH" })
        assertEquals(4, labels(2f, "VN").size)
        // Not outside what is seen, nor under what lies over the map.
        assertEquals(listOf("DE"), labels(2f, null, box = floatArrayOf(2000f, 1200f, 2300f, 1400f)).map { it.cc })
        val at = places.getValue("VN")
        assertNull(labels(0.3f, "VN", avoid = listOf(floatArrayOf(at[0] * 0.3f - 20, at[1] * 0.3f - 20, at[0] * 0.3f + 20, at[1] * 0.3f + 20))).find { it.cc == "VN" })
    }

    @Test
    fun theUsersCountryIsNotWrittenOnTheirDot() {
        fun at(dot: FloatArray?) =
            MapMath.labels(places, wide, 2f, floatArrayOf(0f, 0f, w, h), "VN", emptyList(), emptyMap(), { names[it] }, { it.toString() }, { it.length * 6.4f }, dot)[0].y * 2
        assertEquals(3400f, at(null), 0.01f)
        assertEquals("under a dot over its middle", 1698f * 2 + 17, at(floatArrayOf(3181f, 1698f)), 0.01f)
        assertEquals("over a dot under its middle", 1703f * 2 - 17, at(floatArrayOf(3181f, 1703f)), 0.01f)
        assertEquals("beside it: as it was", 3400f, at(floatArrayOf(3250f, 1700f)), 0.01f)
    }

    /* Bahrain, Singapore, Malta: a place on the map, no land of its own there. */
    @Test
    fun aCountryWithoutAnOutlineIsThereToo() {
        val crowd = WorldMap.Crowd(mapOf("BH" to 2, "TR" to 5), emptyList())
        assertEquals(mapOf("BH" to 2), MapMath.small(crowd, mapOf("TR" to floatArrayOf(10f, 10f))))
        assertTrue(MapMath.small(null, wide).isEmpty())
        val with = places + ("BH" to floatArrayOf(2562f, 1590f))
        fun of(dp: Float, home: String?, counts: Map<String, Int>) =
            MapMath.labels(with, wide, dp, floatArrayOf(0f, 0f, w, h), home, emptyList(), counts, { names[it] ?: "Bahreyn" }, { it.toString() }, { it.length * 6.4f }).find { it.cc == "BH" }
        assertEquals("2", of(2f, null, mapOf("BH" to 2))!!.count)
        assertNull("not from far away", of(0.5f, null, mapOf("BH" to 2)))
        assertNull("nothing to say about it", of(2f, null, emptyMap()))
        assertEquals("the user's own always", "Bahreyn", of(0.5f, "BH", emptyMap())!!.name)
    }

    @Test
    fun aNameReadFromTheRightHasItsCountOnItsLeft() {
        val fa = labels(2f, null, mapOf("IR" to 3)).first { it.cc == "IR" }
        assertTrue(fa.rtl && fa.cut < 0)
        val de = labels(2f, null, mapOf("DE" to 3)).first { it.cc == "DE" }
        assertTrue(!de.rtl && de.cut > 0)
    }

    @Test
    fun theDotGoesByItsCountry() {
        assertEquals(3.2f, MapMath.dot(floatArrayOf(10f, 10f), 0.4f), 0.001f)
        assertEquals(5.5f, MapMath.dot(floatArrayOf(1500f, 800f), 0.4f), 0.001f)
        assertTrue(MapMath.glow(1f, floatArrayOf(20f, 20f), 1f, 1f) < MapMath.glow(1f, null, 1f, 1f))
        assertEquals(1f, MapMath.BELL.first(), 0.001f)
        assertEquals(0f, MapMath.BELL.last(), 0.001f)
    }

    @Test
    fun theCountrySeenUntilTheMobileNetworkIsInAnother() {
        assertEquals("VN", Country.seen("VN", null, null))
        assertEquals("VN", Country.seen("VN", "VN", "VN"))
        assertEquals("the network says TR while seen in VN (roaming home): kept while it says the same", "VN", Country.seen("VN", "TR", "TR"))
        assertNull(Country.seen("VN", "VN", "TR"))
        assertNull(Country.seen(null, null, "TR"))
        assertNull(Country.seen("nope", null, null))
    }

    @Test
    fun aMovedPictureLiesWhereTheMapIs() {
        // A point drawn in the old view lands where the new view has it.
        val old = floatArrayOf(1000f, 500f, 900f); val new = floatArrayOf(1040f, 480f, 800f); val view = 1080f
        val (k, x, y) = MapMath.carry(old[0], old[1], old[2], new[0], new[1], new[2], view)!!
        for (p in listOf(floatArrayOf(1100f, 700f), floatArrayOf(1700f, 900f))) {
            val before = floatArrayOf((p[0] - old[0]) * view / old[2], (p[1] - old[1]) * view / old[2])
            assertEquals((p[0] - new[0]) * view / new[2], before[0] * k + x, 0.01f)
            assertEquals((p[1] - new[1]) * view / new[2], before[1] * k + y, 0.01f)
        }
        assertNull("much closer: drawn anew", MapMath.carry(0f, 0f, 900f, 0f, 0f, 400f, view))
        assertNull(MapMath.carry(0f, 0f, 0f, 0f, 0f, 400f, view))
        assertTrue(MapMath.slow(6, 24)); assertFalse(MapMath.slow(5, 24)); assertFalse(MapMath.slow(0, 0))
    }
}
