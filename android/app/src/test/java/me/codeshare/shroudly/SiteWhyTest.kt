package me.codeshare.shroudly

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/* The same cases as the desktop's (tests/net/site-why.test.js). */
class SiteWhyTest {
    private val now = java.time.Instant.parse("2027-01-01T12:00:00Z").toEpochMilli()
    private val hour = 3_600_000L
    private val tr = "Europe/Istanbul"
    private fun file(more: String = "") = """{"v":1,"generated":"2027-01-01T11:00:00.000Z","zones":{"tr":"Europe/Istanbul Asia/Istanbul","ir":"Asia/Tehran"},
        "net":{"ir":{"level":"cut","since":"2026-12-31T20:00:00.000Z"}},"down":[{"name":"Discord","domains":["discord.com","discord.gg"],"since":null}],
        "since":{"tr":{"audiomack.com":"2026-12-17"}},"blocked":{"tr":"audiomack.com roblox.com","ir":"x.com"}$more}"""

    @Test fun blocked_here_and_since_when() {
        val f = SiteWhy.parse(file())
        assertEquals(SiteWhy.Why.Blocked("2026-12-17"), SiteWhy.why(f, "www.audiomack.com", tr, now))
        assertEquals(SiteWhy.Why.Blocked(null), SiteWhy.why(f, "api.roblox.com", tr, now))
        for (h in listOf("notroblox.com", "com", "x.com", "", "Telegram", "2001:db8::1")) assertNull(h, SiteWhy.why(f, h, tr, now))
    }

    /* An app told by its name alone, or by one of its servers' addresses (#208). */
    @Test fun an_app_by_its_own_site() {
        val a = RawApps(listOf("Telegram 149.154.160.0/20", "Telegram .telegram.org", "Telegram .t.me", "WhatsApp .whatsapp.net"))
        for ((h, s) in listOf("telegram" to "telegram.org", "149.154.167.51" to "telegram.org", "t.me" to "t.me", "WhatsApp" to "whatsapp.net", "roblox.com" to "roblox.com", "8.8.8.8" to "8.8.8.8", "" to "")) assertEquals(h, s, a.siteOf(h))
    }

    @Test fun the_country_is_the_time_zones() {
        val f = SiteWhy.parse(file())
        assertEquals(SiteWhy.Why.Blocked(null), SiteWhy.why(f, "x.com", "Asia/Tehran", now))
        assertNull(SiteWhy.why(f, "x.com", "Asia/Qatar", now))
        assertNull(SiteWhy.why(f, "x.com", "", now))
    }

    @Test fun down_and_cut_off_only_while_fresh() {
        val f = SiteWhy.parse(file())
        assertEquals(SiteWhy.Why.IsDown("Discord"), SiteWhy.why(f, "gateway.discord.gg", tr, now))
        assertNull(SiteWhy.why(f, "gateway.discord.gg", tr, now + 4 * hour))
        assertNull(SiteWhy.why(f, "x.com", "Asia/Tehran", now + 21 * 24 * hour))
        assertEquals("net-ir-2026-12-31", SiteWhy.net(f, "Asia/Tehran", now))
        assertNull(SiteWhy.net(f, tr, now))
        assertNull(SiteWhy.net(f, "Asia/Tehran", now + 4 * hour))
    }

    @Test fun a_file_of_another_form_is_not_used() {
        for (t in listOf("x", "{}", file().replace("\"v\":1", "\"v\":2"), file().replace("2027-01-01T11:00:00.000Z", "x"), """{"v":1,"generated":"2027-01-01T11:00:00Z","zones":{},"blocked":[]}""")) assertNull(t, SiteWhy.parse(t))
        val odd = SiteWhy.parse("""{"v":1,"generated":"2027-01-01T11:00:00Z","zones":{"tr":"Europe/Istanbul"},"down":[{"name":5},null,{"name":"A","domains":"x"}],"since":{"tr":{"audiomack.com":"<b>"}},"net":{"tr":{"level":"x"}},"blocked":{"tr":"audiomack.com","TR2":"a.com"}}""")
        assertNotNull(odd)
        assertTrue(odd!!.down.isEmpty() && odd.net.isEmpty())
        assertEquals(SiteWhy.Why.Blocked(null), SiteWhy.why(odd, "audiomack.com", tr, now))
    }
}
