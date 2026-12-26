package me.codeshare.shroudly

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/* A version that must be updated before it can be used again (UpdateLock). */
class UpdateLockTest {
    private val now = 1_800_000_000_000L

    @Test fun onlyAnOlderVersionIsLocked() {
        assertEquals("2.7.20", UpdateLock.needs("2.7.19", "2.7.20"))
        assertNull(UpdateLock.needs("2.7.20", "2.7.20"))
        assertNull(UpdateLock.needs("2.8.0", "2.7.20"))
        assertNull(UpdateLock.needs("2.7.19", null))
    }

    @Test fun theKeyIsAPlainVersionOnly() {
        assertEquals("2.7.20", RemoteConfig.updateBelow(JSONObject("""{"updateBelow":"2.7.20"}""")))
        for (bad in listOf("""{}""", """{"updateBelow":3}""", """{"updateBelow":"2.7"}""", """{"updateBelow":"2.7.20-x"}""", """{"updateBelow":["2.7.20"]}"""))
            assertNull(bad, RemoteConfig.updateBelow(JSONObject(bad)))
    }

    @Test fun noNewerVersionNoLock() {
        assertTrue(UpdateLock.nothingNewer("2.7.20", "2.7.20"))
        assertFalse("asked for another version", UpdateLock.nothingNewer("2.7.21", "2.7.20"))
        assertFalse("never asked", UpdateLock.nothingNewer("2.7.20", null))
    }

    @Test fun protectionOnlyToFetchIt() {
        assertTrue("just told", UpdateLock.mayRun(false, false, now, now + UpdateLock.FETCH_MS))
        assertFalse("time is up", UpdateLock.mayRun(false, false, now, now))
        assertTrue("still downloading", UpdateLock.mayRun(true, false, now, 0))
        assertTrue("nothing goes through without the VPN", UpdateLock.mayRun(false, true, now, 0))
        assertFalse("a clock set back gives no more time", UpdateLock.mayRun(false, false, now - 86_400_000, now + UpdateLock.FETCH_MS))
    }

    /* Every way in is behind it, and its box has no way out. */
    @Test fun everyWayInIsBehindIt() {
        val dir = File("src/main/java/me/codeshare/shroudly")
        fun src(f: String) = File(dir, f).readText()
        assertTrue(src("Protector.kt").contains("if (!UpdateLock.mayRun(ctx, Usage.lockdown(ctx))) { UpdateLock.notice(ctx); return true }"))
        for (f in listOf("ShroudlyVpnService.kt", "ShroudlyProxyService.kt")) {
            assertEquals("$f: at its start and while it runs", 2, Regex("UpdateLock\\.mayRun\\(this").findAll(src(f)).count())
            assertTrue("$f: protection stays wanted", src(f).contains("wantedAgain = true"))
        }
        // Nothing else starts a service by itself.
        val starts = dir.listFiles()!!.filter { it.readText().contains("startForegroundService(") }.map { it.name }.sorted()
        assertEquals(listOf("ShroudlyProxyService.kt", "ShroudlyVpnService.kt"), starts)
        val main = src("MainActivity.kt")
        val required = main.substring(main.indexOf("private fun required("), main.indexOf("private fun box("))
        assertFalse("no Later, no way to close it", required.contains("updLater") || required.contains("close ="))
        assertTrue(main.contains("if (needs != null) { box(\"lock\", required(needs)); return }"))
    }
}
