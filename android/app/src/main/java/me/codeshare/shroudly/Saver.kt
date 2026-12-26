package me.codeshare.shroudly

import android.content.SharedPreferences
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/*
 * What the engine tells while pages load (the technique that opened a site,
 * the kinds to leave out), kept a moment later and off the main thread.
 *
 * SharedPreferences.apply() writes the whole file for each change, and
 * Android makes the main thread wait for those writes each time a service is
 * started or stopped: on phones with slow storage the window froze until
 * Android said "isn't responding" (Play's reports: fsync under
 * QueuedWork.waitToFinish). commit() on a thread of its own is not waited
 * for, and changes a moment apart are one write.
 *
 * Only for what may be lost when the process is ended within DELAY_MS of it.
 */
class Saver(private val delayMs: Long = DELAY_MS) {
    companion object {
        const val DELAY_MS = 2_000L
        val shared by lazy { Saver() }
    }

    private data class Slot(val prefs: SharedPreferences, val key: String)

    private val disk = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "saver").apply { isDaemon = true } }
    private val waiting = LinkedHashMap<Slot, String>()
    private var planned = false
    private val writing = Any()

    fun put(prefs: SharedPreferences, key: String, value: String) {
        synchronized(waiting) {
            waiting[Slot(prefs, key)] = value
            if (planned) return
            planned = true
        }
        disk.schedule({ write() }, delayMs, TimeUnit.MILLISECONDS)
    }

    /* The newest value, written already or not. */
    fun get(prefs: SharedPreferences, key: String): String? =
        synchronized(waiting) { waiting[Slot(prefs, key)] } ?: prefs.getString(key, null)

    /* Writes what waits now, on the caller's thread: not the main one. */
    fun write() = synchronized(writing) {
        val now = synchronized(waiting) { planned = false; waiting.toMap() }
        for ((prefs, slots) in now.entries.groupBy { it.key.prefs }) {
            val e = prefs.edit()
            for ((slot, value) in slots) e.putString(slot.key, value)
            e.commit()
        }
        // Until it is written, get() gives it from here; a newer value stays.
        synchronized(waiting) { for ((slot, value) in now) if (waiting[slot] === value) waiting.remove(slot) }
    }
}
