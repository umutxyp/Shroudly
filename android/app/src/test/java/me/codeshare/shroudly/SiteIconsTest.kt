package me.codeshare.shroudly

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.util.zip.GZIPOutputStream

/* A site's own icon (SiteIcons.kt, IconInk.kt): who is asked for it, what
 * counts as one, and what it becomes in one colour. The same cases as the
 * desktop's tests/net/site-icons.test.js. */
class SiteIconsTest {
    private val png = byteArrayOf(0x89.toByte(), 'P'.code.toByte(), 'N'.code.toByte(), 'G'.code.toByte()) + ByteArray(40)
    private val asked = ArrayList<String>()

    private fun ok(body: ByteArray, type: String = "image/png") = Http1.Response(200, mapOf("content-type" to type), body)
    private fun moved(to: String) = Http1.Response(302, mapOf("location" to to), ByteArray(0))

    private fun find(host: String, sites: Map<String, Http1.Response>, open: Set<String> = sites.keys.map { it.substringBefore('/') }.toSet()): ByteArray? =
        SiteIconFinder({ it in open }) { h, path, _, _ -> asked.add(h + path); sites[h + path] ?: Http1.Response(404, emptyMap(), ByteArray(0)) }.find(host)

    @Test fun theUsualPlaceThenWhatThePageNames() {
        assertArrayEquals(png, find("a.example.com", mapOf("a.example.com/favicon.ico" to ok(png))))
        val page = "<html><head><link rel=\"stylesheet\" href=\"/a.css\"><link rel='icon' sizes='16x16' href='/16.png'>" +
            "<link rel=\"icon\" type=\"image/svg+xml\" href=\"/i.svg\"><link rel=\"shortcut icon\" sizes=\"64x64\" href=\"https://cdn.example.net/64.png?a=1&amp;b=2\"></head><body><link rel=icon href=/late.png></body></html>"
        asked.clear()
        assertNotNull(find("b.example.com", mapOf("b.example.com/" to ok(page.toByteArray(), "text/html; charset=utf-8"), "cdn.example.net/64.png?a=1&b=2" to ok(png))))
        assertEquals(listOf("b.example.com/favicon.ico", "b.example.com/", "cdn.example.net/64.png?a=1&b=2"), asked)
    }

    @Test fun onlyNamesThatAreOpenAreAsked() {
        assertNotNull(find("c.example.com", mapOf("c.example.com/favicon.ico" to moved("https://www.c.example.com/i.png"), "www.c.example.com/i.png" to ok(png))))
        asked.clear()
        val sites = mapOf("d.example.com/favicon.ico" to moved("https://never.example.org/i.png"), "never.example.org/i.png" to ok(png),
            "d.example.com/" to ok("<head><link rel=icon href=https://never.example.org/i.png></head>".toByteArray(), "text/html"))
        assertNull(find("d.example.com", sites, setOf("d.example.com")))
        assertFalse(asked.any { it.startsWith("never") })
        for (to in listOf("http://e.example.com/i.png", "https://e.example.com:8443/i.png", "https://a@e.example.com/i.png", "https://10.0.0.1/i.png", "ftp://x"))
            assertNull(to, find("e.example.com", mapOf("e.example.com/favicon.ico" to moved(to), "e.example.com/i.png" to ok(png), "10.0.0.1/i.png" to ok(png))))
        asked.clear()
        assertNull("a redirect in circles ends", find("f.example.com", mapOf("f.example.com/favicon.ico" to moved("/favicon.ico"))))
        assertEquals(3, asked.count { it == "f.example.com/favicon.ico" })
        assertFalse(SiteIconFinder.isName("10.0.0.1") || SiteIconFinder.isName("localhost") || SiteIconFinder.isName("a b.com"))
    }

    @Test fun onlyAPictureCounts() {
        assertNull(find("g.example.com", mapOf("g.example.com/favicon.ico" to ok("<html>not found, and so on</html>".toByteArray()))))
        assertTrue(SiteIconFinder.isPicture(byteArrayOf(0, 0, 1, 0, 2, 0) + ByteArray(40)))
        assertFalse(SiteIconFinder.isPicture(ByteArray(40)) || SiteIconFinder.isPicture("<svg xmlns=\"http://www.w3.org/2000/svg\"/>".toByteArray()))
    }

    @Test fun theAnswerIsReadUpToItsLimit() {
        fun answer(body: ByteArray, more: String = "") = ("HTTP/1.1 200 OK\r\nContent-Length: ${body.size}\r\n$more\r\n").toByteArray() + body
        assertEquals(500, SiteIconFinder.read(answer(ByteArray(500)).inputStream(), 1000, false).body.size)
        assertEquals(1000, SiteIconFinder.read(answer(ByteArray(5000)).inputStream(), 1000, true).body.size)
        assertTrue("an icon that large is none", runCatching { SiteIconFinder.read(answer(ByteArray(5000)).inputStream(), 1000, false) }.isFailure)
        val gz = ByteArrayOutputStream().also { o -> GZIPOutputStream(o).use { it.write(ByteArray(100_000)) } }.toByteArray()
        assertEquals("not more when unpacked either", 1000, SiteIconFinder.read(answer(gz, "Content-Encoding: gzip\r\n").inputStream(), 1000, true).body.size)
    }

    private val n = 32
    private val red = 0xffdc1e1e.toInt(); private val white = -1; private val blue = 0xff1e3cc8.toInt(); private val yellow = 0xfffad23c.toInt()
    private fun draw(at: (Int, Int) -> Int) = IntArray(n * n) { at(it % n, it / n) }
    private fun inner(x: Int, y: Int) = x in 12..19 && y in 12..19
    private fun round(x: Int, y: Int) = (x - 15.5) * (x - 15.5) + (y - 15.5) * (y - 15.5) < 200
    private operator fun IntArray.get(x: Int, y: Int) = this[y * n + x]

    @Test fun inOneColour() {
        var ink = IconInk.of(draw { x, y -> if (inner(x, y)) white else blue }, n)!!
        assertTrue("a white letter on a blue square: the letter alone", ink[15, 15] > 240 && ink[2, 2] < 15)
        assertEquals(8f, IconInk.drawnOn(ink, n)!![2])
        ink = IconInk.of(draw { x, y -> if (inner(x, y)) red else white }, n)!!
        assertTrue("a red letter on white", ink[15, 15] > 240 && ink[2, 2] < 15)
        ink = IconInk.of(draw { x, y -> if (!round(x, y)) 0 else if (inner(x, y)) white else red }, n)!!
        assertTrue("a white letter in a red round: cut out", ink[15, 15] < 15 && ink[5, 15] > 240 && ink[0, 0] == 0)
        ink = IconInk.of(draw { x, y -> if (!round(x, y)) 0 else if (x < 16) blue else yellow }, n)!!
        assertTrue("two colours: both stay", ink[8, 15] > 120 && ink[24, 15] > 120)
        assertNull(IconInk.of(draw { _, _ -> 0 }, n))
        assertNull(IconInk.of(draw { _, _ -> blue }, n))
    }
}
