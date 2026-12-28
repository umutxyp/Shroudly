package me.codeshare.shroudly

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/* A tablet's window (Wide): which screens get the rail, and what the list
 * beside the map shows. */
class WideTest {
    /* The width goes by resource folders (wide.xml in each), so that Android
     * makes the window anew when a fold or a resize crosses one: the one
     * Android takes for this width and smallest side, here from the files. */
    private fun wide(name: String, width: Int, smallest: Int): Boolean {
        val res = listOf("src/main/res", "app/src/main/res", "android/app/src/main/res").map(::File).first { it.isDirectory }
        val fits = res.listFiles()!!.filter { File(it, "wide.xml").exists() }.map { dir ->
            fun least(q: String) = Regex("-$q(\\d+)dp").find(dir.name)?.groupValues?.get(1)?.toInt() ?: 0
            Triple(least("sw"), least("w"), File(dir, "wide.xml").readText())
        }.filter { smallest >= it.first && width >= it.second }
        val text = fits.maxWith(compareBy({ it.first }, { it.second })).third
        return Regex("name=\"$name\">(true|false)<").find(text)!!.groupValues[1] == "true"
    }

    @Test fun onlyATabletGetsTheRail() {
        assertTrue("a tablet upright", wide("wide_rail", 800, 800))
        assertTrue("a tablet on its side", wide("wide_rail", 1280, 800))
        assertFalse("a phone on its side is as wide, not as tall", wide("wide_rail", 915, 412))
        assertFalse("a small tablet upright", wide("wide_rail", 600, 600))
        assertFalse("a tablet's narrow half", wide("wide_rail", 480, 480))
        assertTrue("the sites beside the map with the room for them", wide("wide_sites", 1280, 800))
        assertFalse(wide("wide_sites", 979, 800))
        assertFalse(wide("wide_sites", 1280, 412))
    }

    private fun row(host: String, route: String, down: Long = 10, blocked: Boolean = false) =
        Conns.Row(host, 0, 1, 0, down, route, blocked, 0, 0)

    @Test fun theListShowsWhatWasOpened() {
        val rows = listOf(row("discord.com", "technique"), row("wikipedia.org", "direct"), row("x.com", "tor"),
            row("ads.example", "direct", blocked = true), row("dns.google", "direct"), row("never.example", "direct", down = 0))
        fun hosts(filter: String, query: String = "") = SitesPanel.pick(rows, filter, query) { it == "dns.google" }.map { it.host }
        assertEquals(listOf("discord.com", "wikipedia.org", "x.com"), hosts("all"))
        assertEquals(listOf("discord.com", "x.com"), hosts("bypassed"))
        assertEquals(listOf("x.com"), hosts("tor"))
        assertEquals(listOf("wikipedia.org"), hosts("all", "wiki"))
    }

    @Test fun aSwitchSaysWhatItDid() {
        assertEquals("Ads are off" to null, ModeNotice.words("Ads are off", null))
        assertEquals("On" to "What it does.", ModeNotice.words("On\nWhat it does.", null))
        assertEquals("On" to "What it does. Later.", ModeNotice.words("On\nWhat it does.", "Later."))
    }
}
