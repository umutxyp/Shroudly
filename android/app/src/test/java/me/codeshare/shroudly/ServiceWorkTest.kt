package me.codeshare.shroudly

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/* onDestroy waits for a stop under way on the main thread, and for nothing
 * planned for later (Play's "isn't responding": 8 s in onDestroy with the
 * service's thread idle). */
class ServiceWorkTest {
    @Test
    fun whatIsPlannedForLaterHoldsNothingUp() {
        val work = ServiceWork.make("test")
        val ran = AtomicInteger()
        work.schedule({ ran.incrementAndGet() }, 60, TimeUnit.SECONDS)
        work.scheduleWithFixedDelay({ ran.incrementAndGet() }, 60, 60, TimeUnit.SECONDS)
        val from = System.nanoTime()
        assertTrue(ServiceWork.end(work, 5_000))
        assertTrue("waited", System.nanoTime() - from < 2_000_000_000L)
        assertEquals(0, ran.get())
    }

    @Test
    fun aStopUnderWayAndOneQueuedAreDoneFirst() {
        val work = ServiceWork.make("test")
        val done = AtomicInteger()
        work.execute { Thread.sleep(150); done.incrementAndGet() }
        work.execute { done.incrementAndGet() }
        assertTrue(ServiceWork.end(work, 5_000))
        assertEquals(2, done.get())
    }

    @Test
    fun aStopThatHangsIsLeftBehind() {
        val work = ServiceWork.make("test")
        val go = CountDownLatch(1)
        work.execute { go.await() }
        assertFalse(ServiceWork.end(work, 100))
        go.countDown()
        // Under what Android allows the window to stand still.
        assertTrue(ServiceWork.END_WAIT_MS < 5_000)
    }
}
