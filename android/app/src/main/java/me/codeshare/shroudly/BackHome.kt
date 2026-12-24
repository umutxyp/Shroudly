package me.codeshare.shroudly

import android.app.Activity
import android.os.Build
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher

/* Back to the Protection tab with the system's back callback (Android 13+;
 * from Android 16 on, the only way a back gesture reaches an app). Held only
 * while another tab is shown, so back on Protection leaves as usual. */
class BackHome(private val go: () -> Unit) {
    private var cb: Any? = null

    fun follow(a: Activity, want: Boolean) {
        if (Build.VERSION.SDK_INT < 33) return
        if (want == (cb != null)) return
        if (want) cb = Api33.register(a, go) else { Api33.unregister(a, cb); cb = null }
    }

    @android.annotation.TargetApi(33)
    private object Api33 {
        fun register(a: Activity, go: () -> Unit): Any {
            val c = OnBackInvokedCallback { go() }
            a.onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, c)
            return c
        }

        fun unregister(a: Activity, c: Any?) {
            (c as? OnBackInvokedCallback)?.let { a.onBackInvokedDispatcher.unregisterOnBackInvokedCallback(it) }
        }
    }
}
