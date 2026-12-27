package me.codeshare.shroudly

import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

/*
 * The one thread a service's starts, stops and restarts run on, in order, and
 * its end in onDestroy.
 *
 * onDestroy runs on the main thread, and waits there for a stop still under
 * way. Until 2.7.19 it waited for whatever was planned for later as well (a
 * restart in 4 s, a count set back in 120 s): with the thread idle, the
 * window was frozen for the whole 8 s, and Android says "isn't responding"
 * after 5 (Play's reports). What is planned for later has no service left to
 * run in: it is dropped, and the wait stays under Android's 5 s.
 */
object ServiceWork {
    const val END_WAIT_MS = 3_500L

    fun make(name: String): ScheduledExecutorService = ScheduledThreadPoolExecutor(1) { r ->
        Thread(r, name).apply { isDaemon = true }
    }.apply {
        executeExistingDelayedTasksAfterShutdownPolicy = false
        continueExistingPeriodicTasksAfterShutdownPolicy = false
        removeOnCancelPolicy = true
    }

    /* What runs now, or waits to run now, is waited for; true: all of it is
     * done. Not done in time, it goes on without the service. */
    fun end(work: ScheduledExecutorService, waitMs: Long = END_WAIT_MS): Boolean {
        work.shutdown()
        return try { work.awaitTermination(waitMs, TimeUnit.MILLISECONDS) } catch (_: InterruptedException) { false }
    }
}
