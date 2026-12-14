package me.codeshare.shroudly

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/* The Tor configuration, as the desktop's (tests/net/tor-route.test.js). */
class TorRouteTest {
    @Test
    fun thisCountrysBridgesComeFirstWhenTheBundlesAreBlocked() {
        // As shroudly.codeshare.me/v1/bridges answers for Russia (read with
        // Android's org.json, which these JVM tests do not have).
        val c = mapOf(
            "webtunnel" to listOf("webtunnel [2001:db8::1]:443 FFFF url=https://w.example/x ver=0.0.1", "bad\nline"),
            "obfs4" to listOf("obfs4 198.51.100.7:4444 BBBB cert=y iat-mode=0"),
            "other" to listOf("x"),
        )
        val bundled = mapOf("obfs4" to listOf("obfs4 203.0.113.1:443 A cert=x iat-mode=0"), "snowflake" to listOf("snowflake 192.0.2.3:80 X"))
        val m = TorRoute.mergeBridges(c, bundled)
        assertEquals(listOf("webtunnel", "obfs4", "snowflake"), m.keys.toList())
        assertEquals(listOf("obfs4 198.51.100.7:4444 BBBB cert=y iat-mode=0", "obfs4 203.0.113.1:443 A cert=x iat-mode=0"), m["obfs4"])
        assertTrue(m["webtunnel"]!!.none { it.contains("bad") })
        val rc = TorRoute.torrc(9050, "/d", "/l", m, "country", 1)
        assertTrue(rc, rc.contains("ClientTransportPlugin webtunnel,obfs4,snowflake exec /l"))
        assertTrue(rc.indexOf("Bridge webtunnel") < rc.indexOf("Bridge obfs4 198.51.100.7"))
        assertTrue(rc.indexOf("Bridge obfs4 198.51.100.7") < rc.indexOf("Bridge obfs4 203.0.113.1"))
        assertTrue(TorRoute.mergeBridges(null, emptyMap()).isEmpty())
    }
}

/* Webtunnel bridges dialled at the address encrypted DNS gives (addr=), not
 * the one lyrebird's own lookup gets from the network: Iran's DNS answered
 * with its block page, 10.10.34.35 (a December 2026 report). */
class WebtunnelPinTest {
    @org.junit.Test
    fun addrFromTheLookedUpAddress() {
        val pins = mapOf("w.example" to "198.51.100.9")
        org.junit.Assert.assertEquals("webtunnel [2001:db8::1]:443 FFFF url=https://w.example/x ver=0.0.1 addr=198.51.100.9:443",
            TorRoute.pinWebtunnel("webtunnel [2001:db8::1]:443 FFFF url=https://w.example/x ver=0.0.1", pins))
        org.junit.Assert.assertTrue(TorRoute.pinWebtunnel("webtunnel [2001:db8::1]:443 F url=https://w.example:8443/x", pins).endsWith(" addr=198.51.100.9:8443"))
        val own = "webtunnel [2001:db8::1]:443 F url=https://w.example/x addr=192.0.2.1:443"
        org.junit.Assert.assertEquals(own, TorRoute.pinWebtunnel(own, pins))
        val other = "webtunnel [2001:db8::1]:443 F url=https://other.example/x"
        org.junit.Assert.assertEquals(other, TorRoute.pinWebtunnel(other, pins))
        org.junit.Assert.assertEquals("obfs4 203.0.113.1:443 A cert=x", TorRoute.pinWebtunnel("obfs4 203.0.113.1:443 A cert=x", pins))
        val rc = TorRoute.torrc(9050, "/d", "/l", mapOf("webtunnel" to listOf("webtunnel [2001:db8::1]:443 FFFF url=https://w.example/x ver=0.0.1")), "country", 1, pins)
        org.junit.Assert.assertTrue(rc.contains("Bridge webtunnel [2001:db8::1]:443 FFFF url=https://w.example/x ver=0.0.1 addr=198.51.100.9:443\n"))
    }

    @org.junit.Test
    fun onlyAddressesOnTheInternet() {
        for (a in listOf("10.10.34.35", "127.0.0.1", "192.168.1.1", "198.18.0.2", "172.16.0.1", "0.0.0.0", "nonsense")) org.junit.Assert.assertFalse(a, TorRoute.publicAddr(a))
        org.junit.Assert.assertTrue(TorRoute.publicAddr("198.51.100.9"))
    }
}

/* The user's own bridges (issue #133), read as the desktop reads them
 * (tests/net/tor-route.test.js, own bridges). */
class OwnBridgesTest {
    @Test
    fun linesKeptAndDropped() {
        val (lines, dropped) = TorRoute.parseOwnBridges(
            "# from the bot\r\n" +
            "Bridge obfs4 203.0.113.5:443 AAAA cert=x iat-mode=0\n" +
            "obfs4  203.0.113.5:443   AAAA cert=x iat-mode=0\n" +
            "meek 192.0.2.10:80 url=https://m.example/ front=f.example\n" +
            "webtunnel [2001:db8::5]:443 BBBB url=https://w.example/p ver=0.0.1\n" +
            "198.51.100.20:9001 0123456789ABCDEF0123456789ABCDEF01234567\n" +
            "hello world\n" +
            "vmess://abc\n" +
            "\n")
        assertEquals(listOf(
            "obfs4 203.0.113.5:443 AAAA cert=x iat-mode=0",
            "meek_lite 192.0.2.10:80 url=https://m.example/ front=f.example",
            "webtunnel [2001:db8::5]:443 BBBB url=https://w.example/p ver=0.0.1",
            "198.51.100.20:9001 0123456789ABCDEF0123456789ABCDEF01234567"), lines)
        assertEquals(2, dropped)
        val many = (1..40).joinToString("\n") { "obfs4 203.0.113.$it:443 A cert=x iat-mode=0" }
        assertEquals(TorRoute.OWN_MAX, TorRoute.parseOwnBridges(many).first.size)
    }

    @Test
    fun theOwnStageUsesThemAlone() {
        val own = listOf("obfs4 203.0.113.5:443 AAAA cert=x iat-mode=0", "198.51.100.20:9001")
        val bundled = mapOf("snowflake" to listOf("snowflake 192.0.2.3:80 X"))
        val rc = TorRoute.torrc(9050, "/d", "/l", bundled, "own", 1, emptyMap(), own)
        assertTrue(rc, rc.contains("ClientTransportPlugin obfs4 exec /l"))
        assertTrue(rc.contains("Bridge obfs4 203.0.113.5:443") && rc.contains("Bridge 198.51.100.20:9001"))
        assertTrue(!rc.contains("snowflake"))
        // Plain bridges alone: no transport line at all.
        val plain = TorRoute.torrc(9050, "/d", "/l", bundled, "own", 1, emptyMap(), listOf("198.51.100.20:9001"))
        assertTrue(plain, !plain.contains("ClientTransportPlugin"))
        // Other stages are as before.
        assertTrue(TorRoute.torrc(9050, "/d", "/l", bundled, "snowflake", 1).contains("Bridge snowflake 192.0.2.3:80"))
    }
}
