package me.codeshare.shroudly

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class StartCrashTest {
    @Test fun shownAfterTwoCrashedStarts() {
        assertFalse(StartCrash.shows(0, true))
        assertFalse(StartCrash.shows(1, true))
        assertTrue(StartCrash.shows(2, true))
        // Ended some other way (a forced stop, the phone going off).
        assertFalse(StartCrash.shows(5, false))
    }

    @Test fun readableTextOfABinaryRecord() {
        val b = byteArrayOf(1, 2) + "SIGSEGV".toByteArray() + byteArrayOf(0, 7) + "abc".toByteArray() + byteArrayOf(0) + "libart.so".toByteArray()
        assertEquals("SIGSEGV\nlibart.so\n", StartCrash.readable(b))
        assertEquals("", StartCrash.readable(ByteArray(0)))
    }

    /* Issue #165: what runs before a window has its context (attachBaseContext)
     * asks no system service; UiModeManager there closed the app as it
     * opened on Android 16 QPR2 and later. */
    @Test fun nothingAsksTheSystemWhileTheWindowIsAttached() {
        fun src(f: String) = File("src/main/java/me/codeshare/shroudly/$f").readText()
        val look = src("Look.kt")
        val lang = src("Lang.kt")
        val tv = src("Tv.kt")
        assertFalse(look.contains("getSystemService"))
        assertFalse(lang.substringAfter("fun wrap(").contains("getSystemService"))
        assertFalse(tv.contains("getSystemService"))
        assertTrue(tv.contains("ctx.resources.configuration.uiMode and Configuration.UI_MODE_TYPE_MASK"))
        // And whatever fails there never keeps the app from opening.
        assertTrue(look.contains("fun wrap(base: Context): Context = try { looked(base) } catch (_: Exception) { base }"))
        assertTrue(lang.contains("fun wrap(base: Context): Context = try { spoken(base) } catch (_: Exception) { base }"))
        for (f in listOf("MainActivity.kt", "ConnectionsActivity.kt", "FollowActivity.kt", "ReportActivity.kt")) {
            assertTrue(f, src(f).contains("super.attachBaseContext(Look.wrap(Lang.wrap(base)))"))
        }
    }
}
