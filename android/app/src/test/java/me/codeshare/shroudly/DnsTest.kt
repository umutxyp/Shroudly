package me.codeshare.shroudly

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.IOException

class DnsTest {
    private fun hex(s: String) = s.replace(" ", "").chunked(2).map { it.toInt(16).toByte() }.toByteArray()

    // example.com A, id 0x1234, RD
    private val query = hex("1234 0100 0001 0000 0000 0000 07 6578616d706c65 03 636f6d 00 0001 0001")

    private fun answerFor(q: ByteArray, id: Int = 0xbeef): ByteArray {
        val a = q.copyOf()
        a[0] = (id shr 8).toByte(); a[1] = id.toByte()
        a[2] = 0x81.toByte(); a[3] = 0x80.toByte() // QR, RD, RA
        a[7] = 1                                    // ANCOUNT
        return a + hex("c00c 0001 0001 0000012c 0004 5db8d822")
    }

    @Test
    fun buildsTheQuery() {
        assertArrayEquals(query, Dns.buildQuery("example.com", Dns.TYPE_A, 0x1234))
        assertEquals("example.com" to 1, Dns.question(query))
    }

    @Test
    fun recognisesQueries() {
        assertTrue(Dns.isQuery(query))
        assertFalse(Dns.isQuery(answerFor(query)))              // a response
        assertFalse(Dns.isQuery(query.copyOf(15)))              // cut short
        val two = query.copyOf().also { it[5] = 2 }
        assertFalse(Dns.isQuery(two))                           // two questions
        val notify = query.copyOf().also { it[2] = 0x20 }
        assertFalse(Dns.isQuery(notify))                        // opcode 4
        val compressed = query.copyOf().also { it[12] = 0xc0.toByte() }
        assertFalse(Dns.isQuery(compressed))
        assertTrue(Dns.isQuery(query + ByteArray(20), query.size)) // length taken from the packet
    }

    @Test
    fun matchesTheAnswerAndRestoresTheId() {
        val got = Dns.matchAnswer(query, answerFor(query))
        assertNotNull(got)
        assertEquals(0x12, got!![0].toInt())
        assertEquals(0x34, got[1].toInt())
        // Name case may differ (0x20 encoding).
        val upper = answerFor(query).also { it[13] = 'E'.code.toByte() }
        assertNotNull(Dns.matchAnswer(query, upper))
    }

    @Test
    fun refusesOtherAnswers() {
        val other = Dns.buildQuery("example.org", Dns.TYPE_A, 0x1234)
        assertNull(Dns.matchAnswer(query, answerFor(other)))     // another name
        val aaaa = Dns.buildQuery("example.com", 28, 0x1234)
        assertNull(Dns.matchAnswer(query, answerFor(aaaa)))      // another type
        assertNull(Dns.matchAnswer(query, query))                // not a response
        assertNull(Dns.matchAnswer(query, ByteArray(5)))
    }

    @Test
    fun answersAServerFailure() {
        val q = Dns.buildQuery("bogus.example", Dns.TYPE_A, 0x1234)
        val f = Dns.failReply(q)!!
        assertTrue(Dns.serverFailed(f))
        assertEquals(q.size, f.size)                             // header and question only
        assertEquals(0x81, f[2].toInt() and 0xff)                // a response, RD kept
        assertEquals(0, (f[6].toInt() or f[7].toInt() or f[8].toInt() or f[9].toInt() or f[10].toInt() or f[11].toInt()))
        assertTrue(Dns.matchAnswer(q, f) != null)                // the engine takes it as the answer to q
        assertNull(Dns.failReply(byteArrayOf(1, 2, 3)))
        assertTrue(!Dns.serverFailed(answerFor(q)))
    }

    /* "No route": byte for byte what the desktop's forwarder sends
     * (tests/net/doh.test.js holds the same bytes), which the engine tells
     * apart from a server failure (core/test/test_bogon.c). */
    @Test
    fun answersNoRoute() {
        val q = Dns.buildQuery("example.com", Dns.TYPE_A, 0x53cb)
        val r = Dns.noRouteReply(q)!!
        val hex = r.joinToString("") { "%02x".format(it.toInt() and 0xff) }
        assertEquals("53cb81850001000000000001076578616d706c6503636f6d000001000100002904d0000000000004fde90000", hex)
        assertTrue(!Dns.serverFailed(r))                         // never taken for a DNSSEC failure
        assertTrue(Dns.matchAnswer(q, r) != null)                // a reply to q
        assertNull(Dns.noRouteReply(byteArrayOf(1, 2, 3)))
    }

    @Test
    fun readsHttpResponses() {
        val body = byteArrayOf(1, 2, 3, 4)
        val plain = "HTTP/1.1 200 OK\r\nContent-Type: application/dns-message\r\nContent-Length: 4\r\n\r\n".toByteArray() + body
        val r = Http1.read(ByteArrayInputStream(plain))
        assertEquals(200, r.status)
        assertArrayEquals(body, r.body)
        assertEquals("application/dns-message", r.headers["content-type"])

        val chunked = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n".toByteArray() + byteArrayOf(1, 2) +
            "\r\n2;x=y\r\n".toByteArray() + byteArrayOf(3, 4) + "\r\n0\r\n\r\n".toByteArray()
        assertArrayEquals(body, Http1.read(ByteArrayInputStream(chunked)).body)

        val toEnd = "HTTP/1.0 503 Busy\r\n\r\n".toByteArray() + body
        val e = Http1.read(ByteArrayInputStream(toEnd))
        assertEquals(503, e.status)
        assertArrayEquals(body, e.body)

        // The answer to a HEAD: the length of what a GET would get, and nothing after it.
        val head = Http1.read(ByteArrayInputStream("HTTP/1.1 200 OK\r\nContent-Length: 1282290\r\n\r\n".toByteArray()), bodyless = true)
        assertEquals(200, head.status)
        assertEquals(0, head.body.size)
        assertEquals("1282290", head.headers["content-length"])
    }

    /* A length no body has: refused before any memory is asked for. */
    @Test
    fun refusesChunksPastTheLimit() {
        for (size in listOf("7fffffff", "7ffffffe", "-2", "80000000", "10001")) {
            val b = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nab\r\n$size\r\nxx".toByteArray()
            assertThrows(size, IOException::class.java) { Http1.read(ByteArrayInputStream(b), 65536) }
        }
    }

    @Test(expected = IOException::class)
    fun refusesHttp2Garbage() {
        Http1.read(ByteArrayInputStream("PRI * HTTP/2.0\r\n\r\n".toByteArray()))
    }

    @Test(expected = IOException::class)
    fun refusesShortBodies() {
        Http1.read(ByteArrayInputStream("HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nabc".toByteArray()))
    }

    /* An answer whose headers never end is not read on. */
    @Test
    fun headersHaveAnEnd() {
        val many = "HTTP/1.1 200 OK\r\n" + (1..5000).joinToString("") { "X-$it: y\r\n" } + "Content-Length: 0\r\n\r\n"
        val large = "HTTP/1.1 200 OK\r\n" + (1..20).joinToString("") { "X-$it: ${"y".repeat(8000)}\r\n" } + "\r\n"
        for (t in listOf(many, large)) {
            var said: Exception? = null
            try { Http1.read(t.byteInputStream()) } catch (e: java.io.IOException) { said = e }
            org.junit.Assert.assertTrue("$said", said?.message == "too many headers")
        }
        val usual = "HTTP/1.1 200 OK\r\n" + (1..60).joinToString("") { "X-$it: y\r\n" } + "Content-Length: 2\r\n\r\nok"
        org.junit.Assert.assertEquals("ok", String(Http1.read(usual.byteInputStream()).body))
    }
}
