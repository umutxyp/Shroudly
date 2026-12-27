package me.codeshare.shroudly

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.atomic.AtomicLong

/* A connection whose app is done sending: waited for while the server still
 * sends, given up once it has been quiet for long (it may be gone). */
class LingerTest {
    private fun ms(from: Long) = (System.nanoTime() - from) / 1_000_000

    @Test fun aSilentServerIsNotWaitedForForEver() {
        val back = Thread { try { Thread.sleep(20_000) } catch (_: InterruptedException) {} }.apply { isDaemon = true; start() }
        // It spoke last long ago: the wait counts from the app's end.
        val moved = AtomicLong(System.nanoTime() - 3_600_000_000_000L)
        val t = System.nanoTime()
        Linger.join(back, moved, 300)
        val took = ms(t)
        assertTrue("$took ms", took in 280..3000)
        assertTrue(back.isAlive)
        back.interrupt()
    }

    @Test fun aLongDownloadIsLeftToFinish() {
        val moved = AtomicLong(System.nanoTime())
        val back = Thread { repeat(8) { Thread.sleep(100); moved.set(System.nanoTime()) } }.apply { isDaemon = true; start() }
        Linger.join(back, moved, 400)
        assertFalse(back.isAlive)
    }
}
