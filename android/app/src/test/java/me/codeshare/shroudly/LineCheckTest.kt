package me.codeshare.shroudly

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress

/* "Check my connection" (LineCheck): ping's output, the numbers made of it,
 * the one sentence, and UDP against a server of this test's own. The same
 * cases as tests/net/line-check.test.js. */
class LineCheckTest {
    private val fine = LineCheck.Trip(2.0, 1.0, 0)
    private val net = LineCheck.Trip(30.0, 3.0, 0)
    private val sites = listOf("Discord" to "helped", "YouTube" to "open")

    @Test
    fun pingIsRead() {
        val out = "64 bytes from 1.1.1.1: icmp_seq=1 ttl=57 time=12.3 ms\n64 bytes from 1.1.1.1: icmp_seq=2 ttl=57 time=9 ms\nFrom 10.0.0.1: icmp_seq=3 Destination Host Unreachable\n\n--- 1.1.1.1 ping statistics ---\n3 packets transmitted, 2 received, 33% packet loss, time 501ms\nrtt min/avg/max/mdev = 9.0/10.6/12.3/1.6 ms"
        assertEquals(listOf(12.3, 9.0), LineCheck.parsePing(out))
        assertEquals(LineCheck.Trip(12.0, 3.3, 33), LineCheck.sum(LineCheck.parsePing(out), 3))
        assertNull(LineCheck.sum(emptyList(), 5))
    }

    @Test
    fun theOneSentence() {
        fun v(m: LineCheck.Trip? = fine, n: LineCheck.Trip? = net, u: Long? = 30, s: List<Pair<String, String>> = sites) = LineCheck.verdict(m, n, u, s)
        assertEquals("good", v()); assertEquals("good", v(m = null))
        assertEquals("modem", v(m = fine.copy(loss = 20), n = net.copy(loss = 20)))
        assertEquals("line", v(n = net.copy(jitter = 80.0))); assertEquals("line", v(n = net.copy(loss = 10)))
        assertEquals("good", v(n = net.copy(ms = 210.0)))
        assertEquals("voice", v(u = null)); assertEquals("good", v(n = null))
        assertEquals("offline", v(n = null, u = null, s = listOf("Discord" to "down")))
    }

    @Test
    fun aSiteIsTriedBothWays() {
        assertEquals("open", LineCheck.state({ true }, { true }))
        var n = 0
        assertEquals("one connection lost is no block", "open", LineCheck.state({ ++n == 2 }, { true }))
        assertEquals("helped", LineCheck.state({ false }, { true }))
        assertEquals("down", LineCheck.state({ false }, { false }))
        assertEquals("blocked", LineCheck.state({ false }, null))
    }

    @Test
    fun udpGetsOutAndBack() {
        DatagramSocket(0, InetAddress.getByName("127.0.0.1")).use { srv ->
            Thread {
                val b = ByteArray(100); var n = 0
                try {
                    while (true) {
                        val p = DatagramPacket(b, b.size); srv.receive(p)
                        if (++n == 1) continue   // the first one is lost
                        val a = b.copyOf(20); a[0] = 1; a[1] = 1
                        srv.send(DatagramPacket(a, 20, p.socketAddress))
                    }
                } catch (_: Exception) {}
            }.apply { isDaemon = true }.start()
            assertTrue(LineCheck.voice(listOf("127.0.0.1" to srv.localPort))!! >= 0)
        }
        assertNull(LineCheck.voice(emptyList(), 300))
    }
}
