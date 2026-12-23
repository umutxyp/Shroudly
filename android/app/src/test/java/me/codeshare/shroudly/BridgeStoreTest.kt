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
