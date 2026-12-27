package me.codeshare.shroudly

import java.util.concurrent.atomic.AtomicLong

/*
 * The app is done sending on a connection through the user's own server, and
 * what the server still sends is waited for: as long as something comes, and
 * this long after the last of it. A server gone without a word (the phone went
 * from Wi-Fi to mobile data) never closes anything, and its connection, with
 * two threads and two sockets, stayed until the app ended.
 */
object Linger {
    const val QUIET_MS = 60_000L

    fun join(back: Thread, moved: AtomicLong, quietMs: Long = QUIET_MS) {
        // From now on, however long ago the server spoke last.
        val from = System.nanoTime()
        while (back.isAlive) {
            val left = quietMs - (System.nanoTime() - maxOf(from, moved.get())) / 1_000_000
            if (left <= 0) return
            back.join(left)
        }
    }
}
