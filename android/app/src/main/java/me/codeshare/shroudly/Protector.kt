package me.codeshare.shroudly

import android.content.Context
import android.content.Intent

/*
 * On and off for the window, the tile and the phone's start, in the mode
 * chosen in Settings: the VPN (ShroudlyVpnService, which needs the user's
 * VPN consent) or proxy only (ShroudlyProxyService, which never touches the
 * VPN and needs none).
 */
object Protector {
    /* The VPN's consent is asked for before a start (MainActivity). */
    fun needsVpnConsent(ctx: Context) = !AppSettings.proxyOnly(ctx)

    /* False: not started (the VPN is not allowed yet). */
    fun start(ctx: Context): Boolean {
        // A version that must be updated first (UpdateLock). True: the VPN is
        // not what is missing, and protection stays wanted for the new one.
        if (!UpdateLock.mayRun(ctx, Usage.lockdown(ctx))) { UpdateLock.notice(ctx); return true }
        if (AppSettings.proxyOnly(ctx)) {
            ShroudlyProxyService.start(ctx)
            return true
        }
        return ShroudlyVpnService.start(ctx)
    }

    /* The VPN's consent came back refused. Android itself refuses without a
     * word while another app is the always-on VPN, or where the phone does
     * not allow VPN changes (restricted): its dialog finishes at once,
     * before it is ever on screen. A user who says no saw it (it took the
     * window's focus) and took a moment. */
    const val REFUSED_AT_ONCE_MS = 3000L

    fun refusedByAndroid(dialogSeen: Boolean, ms: Long, restricted: Boolean): Boolean =
        restricted || (!dialogSeen && ms in 0 until REFUSED_AT_ONCE_MS)

    /* Stops whichever is running. by: where the stop came from, said in the
     * log ("the window", "the quick settings tile"): a report that says
     * protection went off then shows whether someone asked for it. */
    fun stop(ctx: Context, by: String = "the app") {
        if (Protection.proxyOnly) ShroudlyProxyService.stop(ctx, by) else ShroudlyVpnService.stop(ctx, by)
    }

    /* Another mode chosen in Settings while protection is on: the running
     * one stops, and once it is off the chosen one starts (the VPN only where
     * it is allowed; Settings asks first where it is not). */
    fun restart(ctx: Context) {
        val app = ctx.applicationContext
        val once = object : () -> Unit {
            override fun invoke() {
                if (Protection.state != Protection.State.OFF) return
                Protection.unlisten(this)
                try { start(app) } catch (e: Exception) { ShroudlyVpnService.log("Could not start in the new mode: $e") }
            }
        }
        Protection.listen(once)
        stop(app)
    }

    /* A setting for the running protection (ShroudlyVpnService.ACTION_ADBLOCK,
     * ACTION_SETTINGS): to whichever runs it. Nothing while off. */
    fun tell(ctx: Context, action: String, what: String? = null) {
        if (Protection.state == Protection.State.OFF) return
        val cls = if (Protection.proxyOnly) ShroudlyProxyService::class.java else ShroudlyVpnService::class.java
        try {
            ctx.startService(Intent(ctx, cls).setAction(action).apply { if (what != null) putExtra("what", what) })
        } catch (_: Exception) {
        }
    }
}
