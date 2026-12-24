package me.codeshare.shroudly

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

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
}
