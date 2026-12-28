package me.codeshare.shroudly

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/* What the Connections list and Settings may send to the engine: blocks,
 * sites through Tor, the only-listed-sites list and its mode; nothing else. */
class ConnsTest {
    @Test fun theListsCommandsPass() {
        for (c in listOf("CONNS", "BLOCK a.example", "UNBLOCK a.example", "TOR chatgpt.com", "UNTOR chatgpt.com",
            "ONLY youtube.com", "ONLY-CLEAR", "ONLY-MODE 1", "ONLY-MODE 0")) assertTrue(c, Conns.COMMAND.matches(c))
    }

    @Test fun nothingElsePasses() {
        for (c in listOf("STOP", "TOR a.example\nSTOP", "TOR-CLEAR", "ONLY-MODE 2", "TOR ", "TOR A B", "ADBLOCK OFF", "LEARN x 1 2"))
            assertFalse(c, Conns.COMMAND.matches(c))
    }

    @Test fun aNameIsCleaned() {
        assertEquals("build.nvidia.com", Conns.clean(" Build.NVIDIA.com. "))
        assertNull(Conns.clean("bad name;rm"))
    }

    /* Apps always through Tor: a picked app's names and ranges, what changes
     * when one is put back, and the range commands let through. */
    @Test fun appsThroughTor() {
        for (c in listOf("TOR 149.154.160.0/20", "UNTOR 2001:67c:4e8::/48")) assertTrue(c, Conns.COMMAND.matches(c))
        for (c in listOf("TOR 1.2.3.4/x", "TOR a/b/c", "TOR 10.0.0.0/8\nSTOP")) assertFalse(c, Conns.COMMAND.matches(c))
        val tg = Conns.appEntries(setOf("telegram"))
        assertTrue("t.me" in tg && "149.154.160.0/20" in tg && "2001:67c:4e8::/48" in tg)
        assertTrue(Conns.appEntries(setOf("nosuch")).isEmpty())
        val ig = Conns.appCommands(emptySet(), emptySet(), setOf("instagram"))
        assertTrue("TOR instagram.com" in ig && "TOR fbcdn.net" in ig && ig.none { it.startsWith("UNTOR") })
        // Instagram put back while Facebook stays: fbcdn.net is Facebook's too.
        val back = Conns.appCommands(emptySet(), setOf("instagram", "facebook"), setOf("facebook"))
        assertTrue("UNTOR instagram.com" in back && "UNTOR fbcdn.net" !in back && back.none { it.startsWith("TOR ") })
        // A site typed by hand that an app also has stays when the app goes.
        assertTrue("UNTOR x.com" !in Conns.appCommands(setOf("x.com"), setOf("x"), emptySet()))
        // Every command a pick makes passes the filter the service applies.
        for (c in Conns.appCommands(emptySet(), emptySet(), TorAppsList.apps.map { it.id }.toSet())) assertTrue(c, Conns.COMMAND.matches(c))
    }

    /* Any app of the device through Tor: the engine knows it by its user id. */
    @Test fun anyAppThroughTor() {
        assertEquals(listOf("APP-UNTOR 10100", "APP-TOR 10300"), Conns.ownerCommands(setOf(10100, 10200), setOf(10200, 10300)))
        for (c in Conns.ownerCommands(setOf(1), setOf(2, 1010123))) assertTrue(c, Conns.COMMAND.matches(c))
        for (c in listOf("APP-TOR ", "APP-TOR com.example", "APP-TOR 1\nSTOP", "APP-TOR-CLEAR", "APPS", "APP-SELF 1")) assertFalse(c, Conns.COMMAND.matches(c))
    }

    /* It goes through Shroudly too, and one left out of Shroudly later is no
     * longer for Tor. */
    @Test fun anAppForTorIsInShroudly() {
        val pick = setOf("a")
        assertEquals(setOf("z") to setOf("b"), Conns.letIn(false, setOf("z"), setOf("a", "b"), pick))
        assertEquals(setOf("z", "a") to setOf("a"), Conns.letIn(true, setOf("z"), setOf("a"), pick))
        // "Only these" with none chosen is every app: adding one would leave the rest out.
        assertEquals(emptySet<String>() to setOf("a"), Conns.letIn(true, emptySet(), setOf("a"), pick))
        assertEquals(setOf("c"), Conns.stillIn(false, setOf("a"), setOf("a"), setOf("a", "c")))
        assertEquals(setOf("a"), Conns.stillIn(true, setOf("a"), setOf("a"), setOf("a", "c")))
        assertEquals(setOf("a", "c"), Conns.stillIn(true, emptySet(), setOf("a"), setOf("a", "c")))
    }

    /* The tunnel's note, read back into what Android is asked. */
    @Test fun theTunnelsNote() {
        val b = ByteArray(40)
        b[0] = 6; b[1] = 'S'.code.toByte(); b[2] = 6; b[3] = 4
        b[4] = 0xA0.toByte(); b[5] = 0x28; b[6] = 1; b[7] = 0xBB.toByte()
        byteArrayOf(10, 9, 0, 2).copyInto(b, 8); byteArrayOf(198.toByte(), 18, 0, 7).copyInto(b, 24)
        val f = AppOwners.flow(b)!!
        assertEquals(6, f.protocol)
        assertEquals("10.9.0.2:41000", "${f.local.address.hostAddress}:${f.local.port}")
        assertEquals("198.18.0.7:443", "${f.remote.address.hostAddress}:${f.remote.port}")
        b[2] = 17; b[3] = 6; b[8] = 0x20; b[9] = 1
        val six = AppOwners.flow(b)!!
        assertEquals(17, six.protocol)
        assertTrue(six.local.address is java.net.Inet6Address && six.local.address.address[0] == 0x20.toByte())
        for ((at, v) in listOf(0 to 5, 1 to 0, 2 to 1, 3 to 9)) assertNull(AppOwners.flow(b.copyOf().also { it[at] = v.toByte() }))
        assertNull(AppOwners.flow(ByteArray(39)))
    }
}
