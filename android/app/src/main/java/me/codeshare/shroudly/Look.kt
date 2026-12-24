package me.codeshare.shroudly

import android.content.Context
import android.content.res.Configuration

/*
 * Light or dark, as on the desktop (components/Appearance.js THEMES): the
 * phone's own look by default, or one of them always, picked under
 * Settings → Appearance. The colours are resources (values = light,
 * values-night = dark), so a window made in a context with the night bit
 * set as chosen is entirely in that look. A TV has no light or dark setting
 * of its own and is watched in the dark: there "System" is dark.
 */
object Look {
    private const val PREFS = "settings"
    private const val KEY = "theme"
    val OPTIONS = listOf("system", "light", "dark")

    fun chosen(ctx: Context): String {
        val v = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)
        return if (v in OPTIONS) v!! else "system"
    }

    fun set(ctx: Context, id: String) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, if (id in OPTIONS) id else "system").apply()
    }

    /* The night bit the window should have: null keeps the system's. */
    private fun night(ctx: Context): Int? = when (chosen(ctx)) {
        "light" -> Configuration.UI_MODE_NIGHT_NO
        "dark" -> Configuration.UI_MODE_NIGHT_YES
        else -> if (Tv.isTv(ctx)) Configuration.UI_MODE_NIGHT_YES else null
    }

    /* For attachBaseContext, after Lang.wrap: base in the chosen look. The
     * window has no context yet, so no system service may be asked here
     * (Tv.isTv), and whatever fails leaves the system's look: a colour is
     * never a reason not to open. */
    fun wrap(base: Context): Context = try { looked(base) } catch (_: Exception) { base }

    private fun looked(base: Context): Context {
        val want = night(base) ?: return base
        val conf = Configuration(base.resources.configuration)
        if (conf.uiMode and Configuration.UI_MODE_NIGHT_MASK == want) return base
        conf.uiMode = (conf.uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or want
        return base.createConfigurationContext(conf)
    }
}
