package me.codeshare.shroudly

import android.annotation.SuppressLint
import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.os.SystemClock
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/*
 * Why protection went away without a word. Where Android ends the app and
 * starts it again itself, the services say so (START_STICKY); a phone whose
 * battery manager keeps it from coming back leaves nothing: a report (a game
 * open, the battery saver on) had three starts with no end before them, and
 * nobody could say whether the phone ended the app or it crashed. When
 * protection came on is kept until it is turned off; found still there by a
 * new process, it is said in the log, with the reason Android 11 and later
 * keep, and counts for the battery card when it was the phone's doing.
 */
object LastEnd {
    private const val PREFS = "settings"
    private const val KEY_SINCE = "protectionOnSince"
    private var looked = false

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun on(ctx: Context) = prefs(ctx).edit().putLong(KEY_SINCE, System.currentTimeMillis()).apply()

    /* Turned off, or ended in a way that is said already. */
    fun off(ctx: Context) {
        if (prefs(ctx).contains(KEY_SINCE)) prefs(ctx).edit().remove(KEY_SINCE).apply()
    }

    /* The phone's doing (memory, a battery manager, a cleaner, a forced
     * stop), not a crash, an update or the app's own end. A reason that is
     * not known (null: before Android 11, or none kept) is the phone's: a
     * crash leaves one. The numbers are ApplicationExitInfo.REASON_*. */
    fun byPhone(reason: Int?): Boolean = when (reason) {
        1, 4, 5, 6, 7, 8, 12, 15, 16 -> false
        else -> true
    }

    fun words(reason: Int?): String = when (reason) {
        null -> "Android kept no reason"
        1 -> "the app ended itself"
        2 -> "ended by a signal"
        3 -> "the phone was low on memory"
        4 -> "a crash"
        5 -> "a crash in native code"
        6 -> "it did not answer"
        7 -> "it did not start in time"
        8 -> "a permission was changed"
        9 -> "it used too much of the phone's resources"
        10 -> "stopped by the user or the phone's battery manager"
        11 -> "the phone's user was signed out"
        12 -> "something it needs ended"
        14 -> "frozen by the phone"
        15, 16 -> "the app was changed or updated"
        else -> "ended by the phone"
    }

    /* The phone restarted, or the app was updated, since: those are said
     * where they are handled (KeepOn.booted, KeepOn.updated). */
    fun explained(since: Long, bootedAt: Long, updatedAt: Long): Boolean = bootedAt > since || updatedAt > since

    fun line(since: String, ended: String?, reason: Int?, detail: String?): String =
        "Protection, on since $since, ended without being turned off${if (ended != null) " at $ended" else ""}: ${words(reason)}" +
            (detail?.replace('\n', ' ')?.trim()?.takeIf { it.isNotEmpty() }?.let { " (${it.take(160)})" } ?: "")

    /* Once in each process, when its log is opened (attachLog), before
     * protection can come on in it. */
    @SuppressLint("NewApi")
    @Synchronized
    fun look(ctx: Context) {
        if (looked) return
        looked = true
        try {
            val since = prefs(ctx).getLong(KEY_SINCE, 0)
            if (since <= 0) return
            off(ctx)
            val updated = ctx.packageManager.getPackageInfo(ctx.packageName, 0).lastUpdateTime
            if (explained(since, System.currentTimeMillis() - SystemClock.elapsedRealtime(), updated)) return
            val exit: ApplicationExitInfo? = if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) null
                else ctx.getSystemService(ActivityManager::class.java)?.getHistoricalProcessExitReasons(null, 0, 5)
                    ?.filter { it.timestamp >= since }?.maxByOrNull { it.timestamp }
            val at = SimpleDateFormat("MM-dd HH:mm:ss", Locale.ROOT)
            ShroudlyVpnService.log(line(at.format(Date(since)), exit?.let { at.format(Date(it.timestamp)) }, exit?.reason, exit?.description))
            if (byPhone(exit?.reason)) Usage.endedByAndroid(ctx)
        } catch (e: Exception) {
            ShroudlyVpnService.log("Could not see why the app ended: ${e.message}")
        }
    }
}
