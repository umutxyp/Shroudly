package me.codeshare.shroudly

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/* What opened sites on each network (NetLearned). */
class NetLearnedTest {
    private val now = 1_800_000_000_000L

    @Test
    fun eachNetworkHasItsOwn() {
        val n = NetLearned(null)
        assertFalse("no network known yet", n.remember("a.example", "split(sni)", now))
        n.on("wifi 192.168.1.1"); n.remember("a.example", "split(sni)", now); n.remember("b.example", "tlsrec(sni)", now)
        n.on("mobile 28601"); n.remember("a.example", "oob(1)", now)
        assertEquals(listOf("LEARN a.example oob(1) 60"), n.commands(now + 60_000))
        // Written and read back, as at the next start.
        val text = n.encode()
        assertFalse("the network itself is not written down", text.contains("192.168") || text.contains("28601"))
        val back = NetLearned(text)
        back.on("wifi 192.168.1.1")
        assertEquals(listOf("LEARN a.example split(sni) 60", "LEARN b.example tlsrec(sni) 60"), back.commands(now + 60_000))
        back.on("wifi 10.0.0.1"); assertTrue(back.commands(now).isEmpty())
        back.on(""); assertTrue(back.commands(now).isEmpty())
    }

    @Test
    fun onlySoManyAndOnlyWhatIsSound() {
        val n = NetLearned(null)
        for (i in 1..20) { n.on("wifi 10.0.0.$i"); n.remember("s$i.example", "split(1)", now + i) }
        n.on("wifi 10.0.0.1"); assertTrue("the longest without anything learned made way", n.commands(now).isEmpty())
        n.on("wifi 10.0.0.20"); assertEquals(1, n.commands(now + 30).size)
        for (i in 1..200) n.remember("x$i.example", "split(1)", now + 100 + i)
        assertEquals(NetLearned.SITES, n.commands(now + 1000).size)
        val odd = NetLearned("# not a salt\n@ zz\na.example split(1) $now\n@ 0123456789abcdef\nbad host split(1) 1\nb.example rm;-rf $now")
        odd.on("wifi 10.0.0.1"); assertTrue(odd.remember("a.example", "split(1)", now))
        assertEquals(1, odd.encode().lines().count { it.startsWith("@ ") })
    }

    @Test
    fun aNetworkIsToldByItsRouter() {
        val a = NetTechniques.mark("wifi", listOf("fe80::1%wlan0", "192.168.1.1"), listOf("192.168.1.1", "1.1.1.1"), "home")
        assertEquals("in any order, whatever the interface is called", a, NetTechniques.mark("wifi", listOf("192.168.1.1", "fe80::1%wlan1"), listOf("1.1.1.1", "192.168.1.1"), "home"))
        assertEquals("the IPv6 router is heard of later: the same network", a, NetTechniques.mark("wifi", listOf("192.168.1.1"), listOf("192.168.1.1", "1.1.1.1"), "home"))
        assertFalse(a == NetTechniques.mark("wifi", listOf("192.168.1.254"), listOf("192.168.1.1", "1.1.1.1"), "home"))
        assertFalse(a == NetTechniques.mark("wifi", listOf("192.168.1.1"), listOf("192.168.1.1"), "home"))
        assertEquals("wifi fe80::1", NetTechniques.mark("wifi", listOf("fe80::1%wlan0"), emptyList(), ""))
        assertEquals("", NetTechniques.mark("wifi", emptyList(), listOf("1.1.1.1"), ""))
    }
}
