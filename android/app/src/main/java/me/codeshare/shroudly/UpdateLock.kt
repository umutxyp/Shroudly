package me.codeshare.shroudly

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent

/*
 * A version that is no longer to be used (the remote settings' updateBelow,
 * the desktop's electron/remote-config.js): nothing in Shroudly works until
 * it has been updated. The window shows the update's box, which cannot be
 * closed (MainActivity.popups), and protection runs only as far as the
 * update itself needs it:
 *   - while the APK is downloaded: on a network that blocks GitHub it comes
 *     through Shroudly;
 *   - for FETCH_MS after this version was told so, and after the user pressed
 *     a button of the box, which may need it as well (Google Play too).
 * Otherwise it is stopped, with a notice, and cannot be started: not from
 * the window, the tile, the widget, an automation app nor at the phone's
 * start. That it was on is kept (KeepOn): the new version starts with it.
 *
 * Not locked: a copy for which there is no newer version (GitHub or Google
 * Play was asked, and has none), nor a phone whose own setting lets nothing
 * through without the VPN (lockdown): it could not even fetch the update.
 * electron/update-lock.js and apple/Shared/UpdateLock.swift do the same.
 */
object UpdateLock {
    const val FETCH_MS = 15 * 60 * 1000L
    const val LOOK_MS = 60 * 1000L
    private const val PREFS = "update"
    private const val NOTICE_ID = 7304

    // ── the rules, pure ───────────────────────────────────────────────────

    fun needs(mine: String, below: String?): String? = below?.takeIf { RemoteConfig.cmpVersion(mine, it) < 0 }

    /* Asked, and nothing newer for this copy (noneFor: the version it was
     * asked for): true until a later answer says otherwise. It does not run
     * out by itself: a phone whose store has no update would lose its
     * protection while Shroudly's window stays closed. */
    fun nothingNewer(needs: String, noneFor: String?): Boolean = noneFor == needs

    fun mayRun(fetching: Boolean, lockdown: Boolean, now: Long, until: Long): Boolean =
        fetching || lockdown || until - now in 1..FETCH_MS

    // ── this phone ────────────────────────────────────────────────────────

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /* The version this copy needs at least, or null: it may be used. */
    fun locked(ctx: Context): String? {
        val v = needs(BuildConfig.VERSION_NAME, try { RemoteConfig.updateBelow(RemoteConfig.settings(ctx)) } catch (_: Exception) { null }) ?: return null
        val p = prefs(ctx)
        return if (nothingNewer(v, p.getString("lockNoneFor", null))) null else v
    }

    /* What GitHub or Google Play answered about a newer version. */
    fun found(ctx: Context, any: Boolean) {
        val v = needs(BuildConfig.VERSION_NAME, try { RemoteConfig.updateBelow(RemoteConfig.settings(ctx)) } catch (_: Exception) { null }) ?: return
        if (any) prefs(ctx).edit().remove("lockNoneFor").apply()
        else prefs(ctx).edit().putString("lockNoneFor", v).apply()
    }

    /* Whether protection may run (or start) now. */
    fun mayRun(ctx: Context, lockdown: Boolean = false): Boolean {
        val v = locked(ctx) ?: return true
        val p = prefs(ctx)
        // Told for the first time: time to fetch the update.
        if (p.getString("lockFor", null) != v) pressed(ctx, v)
        return mayRun(ApkUpdates.now?.stage == ApkUpdates.Stage.DOWNLOADING, lockdown, System.currentTimeMillis(), p.getLong("lockUntil", 0))
    }

    /* The user pressed a button that fetches the update. */
    fun pressed(ctx: Context, needs: String? = locked(ctx)) {
        if (needs != null) prefs(ctx).edit().putString("lockFor", needs).putLong("lockUntil", System.currentTimeMillis() + FETCH_MS).apply()
    }

    /* Why protection is not on: tapped, it opens the box. */
    fun notice(ctx: Context) {
        ShroudlyVpnService.log("This version of Shroudly can no longer be used: protection is off until it is updated")
        if (Protection.windowVisible) return
        try {
            ShroudlyVpnService.channels(ctx)
            val open = PendingIntent.getActivity(ctx, NOTICE_ID, Intent(ctx, HomeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            val body = ctx.text(R.string.updateRequired, "version" to (locked(ctx) ?: ""))
            val n = Notification.Builder(ctx, ShroudlyVpnService.ALERT_CHANNEL)
                .setSmallIcon(R.drawable.ic_download)
                .setContentTitle(ctx.getString(R.string.appleUpdateTitle))
                .setContentText(body)
                .setStyle(Notification.BigTextStyle().bigText(body))
                .setContentIntent(open)
                .setAutoCancel(true)
                .setColor(Accent.swatch(ctx))
                .build()
            ctx.getSystemService(NotificationManager::class.java)?.notify(NOTICE_ID, n)
        } catch (e: Exception) {
            ShroudlyVpnService.log("Could not post the notice: ${e.message}")
        }
    }

    fun clear(ctx: Context) { try { ctx.getSystemService(NotificationManager::class.java)?.cancel(NOTICE_ID) } catch (_: Exception) {} }
}
