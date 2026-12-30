package me.codeshare.shroudly

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LastEndTest {
    @Test
    fun thePhoneEndedItOrTheAppDid() {
        // Low on memory, a signal, too much used, a battery manager's or a user's stop, frozen, other, not known.
        for (r in listOf(null, 0, 2, 3, 9, 10, 13, 14)) assertTrue("$r", LastEnd.byPhone(r))
        // Itself, crashes, no answer, a start that failed, a permission, something it needs, changed, updated.
        for (r in listOf(1, 4, 5, 6, 7, 8, 12, 15, 16)) assertFalse("$r", LastEnd.byPhone(r))
    }

    @Test
    fun aRestartOrAnUpdateIsNotAnEnd() {
        assertTrue(LastEnd.explained(since = 1000, bootedAt = 2000, updatedAt = 0))
        assertTrue(LastEnd.explained(since = 1000, bootedAt = 0, updatedAt = 2000))
        assertFalse(LastEnd.explained(since = 1000, bootedAt = 500, updatedAt = 900))
    }

    @Test
    fun theLineSaysWhenAndWhy() {
        assertEquals("Protection, on since 12-30 16:17:57, ended without being turned off at 12-30 16:55:00: the phone was low on memory (too many cached)",
            LastEnd.line("12-30 16:17:57", "12-30 16:55:00", 3, "too many\ncached "))
        assertEquals("Protection, on since 12-30 16:17:57, ended without being turned off: Android kept no reason", LastEnd.line("12-30 16:17:57", null, null, null))
    }
}
