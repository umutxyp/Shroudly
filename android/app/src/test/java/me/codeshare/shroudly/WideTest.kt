package me.codeshare.shroudly

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/* A tablet's window (Wide): which screens get the rail, and what the list
 * beside the map shows. */
class WideTest {
    @Test fun onlyATabletGetsTheRail() {
        assertTrue("a tablet upright", Wide.rail(800, 800, false))
        assertTrue("a tablet on its side", Wide.rail(1280, 800, false))
        assertFalse("a phone on its side is as wide, not as tall", Wide.rail(915, 412, false))
        assertFalse("a small tablet upright", Wide.rail(600, 600, false))
        assertFalse("a tablet's narrow half", Wide.rail(480, 480, false))
        assertFalse("a television has its own bar", Wide.rail(960, 960, true))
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
}
