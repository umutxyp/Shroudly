package me.codeshare.shroudly

import android.annotation.SuppressLint
import android.app.ActivityManager
import android.app.Application
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/* The app's process: a crash leaves its trace (StartCrash). */
class ShroudlyApp : Application() {
    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(base)
        StartCrash.install(this)
    }
}

/*
 * What a crash was (issue #165: on some phones the app closed as it opened,
 * so nobody could reach "Share logs", and a copy that is not from Google Play
 * sends Google nothing). The trace of the last crash is kept in the app's own
 * storage, and is part of what "Share logs" sends. When the window closed by
 * itself twice in a row as it opened, the next start shows CrashActivity
 * instead, a bare screen that uses nothing of the app's own look, to share it
 * from. Nothing is sent by the app itself.
 */
object StartCrash {
    private const val PREFS = "start"
    private const val KEY_TRIES = "tries"
    private const val KEY_AT = "at"
    private const val FILE = "last-crash.txt"
    private const val MAX = 20000
    // Up for this long: the start went well.
    private const val ALIVE_MS = 10_000L
    const val TRIES = 2

    private val main by lazy { Handler(Looper.getMainLooper()) }

    fun install(app: Application) {
        val before = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e ->
            try { file(app).writeText((head() + "Thread: ${t.name}\n" + e.stackTraceToString()).take(MAX)) } catch (_: Throwable) {}
            before?.uncaughtException(t, e)
        }
    }

    private fun file(ctx: Context) = File(ctx.filesDir, FILE)
    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun head() = "Shroudly ${BuildConfig.VERSION_NAME} (${BuildConfig.APK_VARIANT}), Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT}), " +
        "${Build.MANUFACTURER} ${Build.MODEL}, ${Build.SUPPORTED_ABIS.firstOrNull()}\n" +
        "Crashed: ${SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.ROOT).format(Date())}\n"

    /* This many starts in a row ended while the window was opening, and the
     * last one by a crash: not a forced stop, or the phone going off. */
    fun shows(tries: Int, crashed: Boolean) = tries >= TRIES && crashed

    fun due(ctx: Context): Boolean = try {
        val p = prefs(ctx)
        val tries = p.getInt(KEY_TRIES, 0)
        tries >= TRIES && shows(tries, crashedSince(ctx, p.getLong(KEY_AT, 0)))
    } catch (_: Exception) { false }

    // native() is null before Android 11.
    @SuppressLint("NewApi")
    private fun crashedSince(ctx: Context, at: Long): Boolean {
        val f = file(ctx)
        // The file's time may be kept in whole seconds.
        if (f.isFile && f.lastModified() >= at - 1000) return true
        return (native(ctx)?.timestamp ?: 0) >= at
    }

    /* The window is opening; and it is up, or the user left it. */
    fun opening(ctx: Context) {
        val p = prefs(ctx)
        // Written before anything else happens: the process may not live on.
        p.edit().putInt(KEY_TRIES, p.getInt(KEY_TRIES, 0) + 1).putLong(KEY_AT, System.currentTimeMillis()).commit()
        val app = ctx.applicationContext
        main.postDelayed({ opened(app) }, ALIVE_MS)
    }

    fun opened(ctx: Context) {
        val p = prefs(ctx)
        if (p.getInt(KEY_TRIES, 0) != 0) p.edit().putInt(KEY_TRIES, 0).apply()
    }

    /* The last end of the app inside native code, as Android 11 and later
     * keep it: no handler of ours sees those. */
    private fun native(ctx: Context): ApplicationExitInfo? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
        val am = ctx.getSystemService(ActivityManager::class.java) ?: return null
        return am.getHistoricalProcessExitReasons(null, 0, 5).firstOrNull { it.reason == ApplicationExitInfo.REASON_CRASH_NATIVE }
    }

    /* The readable text in a crash record Android keeps in a binary form
     * (Android 12 and later): the signal, the libraries and functions. */
    fun readable(bytes: ByteArray, min: Int = 5): String {
        val out = StringBuilder()
        val run = StringBuilder()
        fun end() { if (run.length >= min) out.append(run).append('\n'); run.setLength(0) }
        for (b in bytes) {
            val c = b.toInt()
            if (c in 32..126) run.append(c.toChar()) else end()
        }
        end()
        return out.toString()
    }

    /* The last crash, or null: for "Share logs" and CrashActivity. */
    @SuppressLint("NewApi")
    fun text(ctx: Context): String? {
        val java = try { file(ctx).takeIf { it.isFile }?.readText() } catch (_: Exception) { null }
        val native = try {
            native(ctx)?.let { x ->
                val trace = try { if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) x.traceInputStream?.use { readable(it.readBytes()) } else null } catch (_: Exception) { null }
                "Native crash: ${Date(x.timestamp)}, ${x.description ?: "no description"}, status ${x.status}\n${trace.orEmpty()}".take(MAX)
            }
        } catch (_: Exception) { null }
        return listOfNotNull(java, native).joinToString("\n").takeIf { it.isNotBlank() }
    }

    fun report(ctx: Context) = "Shroudly closed as it opened\n" + head().substringBefore('\n') + "\n\n" + (text(ctx) ?: "no trace")
}
