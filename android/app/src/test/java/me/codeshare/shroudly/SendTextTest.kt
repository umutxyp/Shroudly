package me.codeshare.shroudly

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class SendTextTest {
    @Test
    fun aLongLogKeepsItsTopAndItsNewestLines() {
        val short = "a\nb"
        assertEquals(short, Diagnostics.toSend(short))
        val lines = (1..6000).map { "line $it ${"x".repeat(90)}" }
        val cut = Diagnostics.toSend("Shroudly 1.0\n" + lines.joinToString("\n"))
        assertTrue(cut.length <= Diagnostics.SEND_MAX + 100)
        assertTrue(cut.startsWith("Shroudly 1.0\nline 1 "))
        assertTrue(cut.endsWith(lines.last()))
        val left = Regex("\\.\\.\\. (\\d+) older lines left out \\.\\.\\.").find(cut)!!.groupValues[1].toInt()
        val kept = cut.lineSequence().filter { it.startsWith("line ") }.toList()
        assertTrue("whole lines", kept.all { it in lines.toSet() })
        assertEquals(6000, kept.size + left)
    }

    /* A view with a number made up as it goes keeps no state (Ids.kt). */
    @Test
    fun onlyIdsGivesViewsNumbersOfTheirOwn() {
        val src = File("src/main/java/me/codeshare/shroudly").listFiles()!!.filter { it.name != "Ids.kt" }
        assertTrue(src.size > 30)
        assertEquals(emptyList<String>(), src.filter { "generateViewId" in it.readText() }.map { it.name })
    }
}
