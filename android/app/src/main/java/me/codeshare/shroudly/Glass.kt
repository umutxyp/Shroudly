package me.codeshare.shroudly

import android.app.Activity
import android.content.Context

/*
 * Liquid glass, chosen under Settings → Appearance as on the desktop
 * ("surface": solid or glass) and the Apple apps: the cards and the tab bar
 * of clear, lightly frosted glass with a fine lit edge over the plain page.
 * The theme holds it (Surface.Glass over Theme.Shroudly), so every card
 * (drawable/card.xml) follows.
 */
object Glass {
    private const val PREFS = "settings"
    private const val KEY = "surface"

    fun on(ctx: Context): Boolean =
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "solid") == "glass"

    fun set(ctx: Context, on: Boolean) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, if (on) "glass" else "solid").apply()
    }

    /* Before setContentView, with the accent (Accent.apply). */
    fun apply(activity: Activity) {
        if (on(activity)) activity.theme.applyStyle(R.style.Surface_Glass, true)
    }
}
