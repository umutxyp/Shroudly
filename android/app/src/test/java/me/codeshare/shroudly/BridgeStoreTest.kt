package me.codeshare.shroudly

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/* The Tor bridge store, as the desktop's (tests/net/bridge-store.test.js). */
class BridgeStoreTest {
    private val fp = "2CF11CD4B8334A365952D7139BE356E55F2DEBC3"
    private fun obfs(i: Int) = "obfs4 192.0.2.$i:443 $fp cert=abc$i iat-mode=0"
    private fun web(i: Int) = "webtunnel [2001:db8::$i]:443 $fp url=https://w$i.example/x ver=0.0.7"
    private fun plain(i: Int) = "198.51.100.$i:9001 $fp"

    @Test
    fun onlyBridgeLinesOfTheKindAreKept() {
        assertEquals("obfs4 192.0.2.1:443 $fp cert=x iat-mode=0", BridgeStore.line("obfs4", "Bridge obfs4  192.0.2.1:443 $fp cert=x iat-mode=0"))
        assertEquals(plain(1), BridgeStore.line("vanilla", plain(1)))
        assertNull(BridgeStore.line("vanilla", "198.51.100.1:9001"))
        assertNull(BridgeStore.line("obfs4", web(1)))
        assertEquals(web(1), BridgeStore.line("webtunnel", web(1)))
        assertTrue(BridgeStore.line("meek", "meek_lite 192.0.2.20:80 url=https://a front=b utls") != null)
        assertNull(BridgeStore.line("obfs4", "${obfs(1)}\nBridge evil"))
        assertNull(BridgeStore.line("obfs4", "obfs4 192.0.2.1:443 é"))
        assertNull(BridgeStore.line("obfs4", null))
    }

    @Test
    fun theServersAnswerIsCleaned() {
        val json = """{"country":"RU","at":1,"bridges":{"obfs4":["${obfs(1)}","${obfs(1)}","junk"],"vanilla":["${plain(1)}"],"nope":["x"]}}"""
        val b = BridgeStore.fromJson(json)
        assertEquals(listOf(obfs(1)), b["obfs4"])
        assertEquals(listOf(plain(1)), b["vanilla"])
        assertFalse(b.containsKey("nope"))
        assertTrue(BridgeStore.fromJson("not json").isEmpty())
    }

    @Test
    fun aStartGetsAFewOfEachKind() {
        val many = mapOf("obfs4" to (1..50).map { obfs(it) }, "webtunnel" to (1..30).map { web(it) }, "vanilla" to listOf(plain(1)))
        val p = BridgeStore.pick(many, java.util.Random(7))
        assertEquals(BridgeStore.PICK["obfs4"], p["obfs4"]!!.size)
        assertEquals(BridgeStore.PICK["webtunnel"], p["webtunnel"]!!.size)
        assertEquals(1, p["vanilla"]!!.size)
        assertEquals(p["obfs4"]!!.size, p["obfs4"]!!.toSet().size)
        assertTrue(many.getValue("obfs4").containsAll(p["obfs4"]!!))
    }

    @Test
    fun thoseThatAnswerHereAreTakenFirst() {
        val many = mapOf("obfs4" to (1..40).map { obfs(it) })
        fun n(l: String) = l.substringAfter("192.0.2.").substringBefore(':').toInt()
        val size = BridgeStore.PICK.getValue("obfs4")
        val p = BridgeStore.pick(many) { _, l -> if (n(l) <= 20) true else if (n(l) <= 30) false else null }.getValue("obfs4")
        assertEquals(size, p.size)
        assertEquals(size - 2, p.count { n(it) <= 20 })
        assertEquals(2, p.count { n(it) > 30 })
        val q = BridgeStore.pick(many) { _, l -> if (n(l) <= 30) false else null }.getValue("obfs4")
        assertEquals(size, q.count { n(it) > 30 })
        assertEquals(size, BridgeStore.pick(many) { _, _ -> false }.getValue("obfs4").size)
    }

    @Test
    fun theScanDialsTheBridgeItselfAndOnlyTheInternet() {
        assertEquals("192.0.2.3", BridgeScan.target("obfs4", obfs(3))!!.host)
        assertEquals(9001, BridgeScan.target("vanilla", plain(4))!!.port)
        val w = BridgeScan.target("webtunnel", web(1))!!
        assertTrue(w.host == "w1.example" && w.port == 443 && w.tls)
        assertEquals("2001:4860::1", BridgeScan.target("vanilla", "[2001:4860::1]:9001 $fp")!!.host)
        assertNull(BridgeScan.target("snowflake", "snowflake 192.0.2.3:80 X"))
        assertNull(BridgeScan.target("obfs4", "obfs4 name:443 x"))
        for (a in listOf("192.168.1.1", "127.0.0.1", "10.10.34.35", "::1", "fd00::1", "fe80::1", "2001:db8::1",
            "192.0.0.8", "::7f00:1", "::ffff:127.0.0.1", "64:ff9b::7f00:1", "64:ff9b::a00:5", "64:ff9b:1::1", "2002:7f00:1::", "2002:c0a8:101::1")) assertFalse(a, BridgeScan.publicAddr(java.net.InetAddress.getByName(a)))
        for (a in listOf("1.1.1.1", "2606:4700::1111", "192.0.1.1", "64:ff9b::808:808", "2002:808:808::1")) assertTrue(a, BridgeScan.publicAddr(java.net.InetAddress.getByName(a)))
    }

    @Test
    fun theStoresComeFirstAndNothingOfTheBundleIsLost() {
        val m = BridgeStore.withStore(mapOf("obfs4" to listOf(obfs(9)), "vanilla" to listOf(plain(2))),
            mapOf("obfs4" to listOf(obfs(1), obfs(9)), "snowflake" to listOf("snowflake 192.0.2.3:80 X")))
        assertEquals(listOf(obfs(9), obfs(1)), m["obfs4"])
        assertEquals(1, m["snowflake"]!!.size)
        assertEquals(listOf(plain(2)), m["vanilla"])
    }

    @Test
    fun plainBridgesAreWrittenInTheFullStageWithoutATransport() {
        val rc = TorRoute.torrc(9, "/d", "/lib/lyrebird", mapOf("vanilla" to listOf(plain(3)), "obfs4" to listOf(obfs(3))), "all", 1)
        assertTrue(rc.contains("Bridge ${plain(3)}"))
        assertTrue(rc.contains("ClientTransportPlugin obfs4 exec /lib/lyrebird"))
        val sf = TorRoute.torrc(9, "/d", "/lib/lyrebird", mapOf("vanilla" to listOf(plain(3)), "snowflake" to listOf("snowflake 192.0.2.3:80 X")), "snowflake", 1)
        assertFalse(sf.contains(plain(3)))
    }
}
