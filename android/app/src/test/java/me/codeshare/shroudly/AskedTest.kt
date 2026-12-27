package me.codeshare.shroudly

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/* The window opened with something to do (Asked): everything of Shroudly's
 * that does so signs its intent, and the window looks before it does it. */
class AskedTest {
    private val src = listOf(File("src"), File("app/src")).first { File(it, "main/AndroidManifest.xml").exists() }

    @Test
    fun everyCommandIsSigned() {
        val files = listOf("main/java", "play/kotlin", "apk/kotlin").flatMap { File(src, it).walk().filter { f -> f.extension == "kt" }.toList() }
        var found = 0
        for (f in files) {
            val lines = f.readLines()
            lines.forEachIndexed { i, l ->
                if (!Regex("putExtra\\(MainActivity\\.EXTRA_").containsMatchIn(l)) return@forEachIndexed
                found++
                assertTrue("${f.name}:${i + 1} opens the window with a command and does not sign it", lines.subList(maxOf(0, i - 3), i + 1).any { it.contains("Asked.window(") })
            }
        }
        assertEquals(7, found)
    }

    @Test
    fun theWindowLooksFirst() {
        val s = File(src, "main/java/me/codeshare/shroudly/MainActivity.kt").readText()
        val body = s.substringAfter("private fun handleAsked(intent: Intent?) {").substringBefore("\n    }\n")
        assertTrue(body.trim().startsWith("if (!Asked.byUs(this, intent)) return"))
        for (h in listOf("handleStart", "handleInstall", "handleConfirmStop", "handleStoreCard", "handleUpdate")) {
            assertTrue(h, body.contains("$h(intent)"))
            assertEquals("$h is reached through handleAsked alone", 2, Regex("\\b$h\\(").findAll(s).count())
        }
    }
}
