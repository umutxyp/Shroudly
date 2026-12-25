package me.codeshare.shroudly

import android.app.Activity
import android.content.Context
import android.util.TypedValue

/*
 * The accent colour, chosen under Settings → Appearance: the desktop's nine
 * (components/Appearance.js ACCENTS), sky by default as there. The theme holds it (res/values/attrs.xml, Accent.* in
 * themes.xml), so every view and drawable follows; the greys, the status
 * colours and the logo itself stay as they are.
 */
object Accent {
    private const val PREFS = "settings"
    private const val KEY = "accent"

    /* id, the swatch shown in Settings, and the style laid over the theme. */
    data class Option(val id: String, val swatch: Int, val style: Int)

    val OPTIONS = listOf(
        Option("sky", 0xFF5B93FF.toInt(), R.style.Accent_Sky),
        Option("teal", 0xFF2DD4BF.toInt(), R.style.Accent_Teal),
        Option("emerald", 0xFF34D399.toInt(), R.style.Accent_Emerald),
        Option("lime", 0xFFA3E635.toInt(), R.style.Accent_Lime),
        Option("amber", 0xFFFBBF24.toInt(), R.style.Accent_Amber),
        Option("rose", 0xFFFB7185.toInt(), R.style.Accent_Rose),
        Option("pink", 0xFFF472B6.toInt(), R.style.Accent_Pink),
        Option("violet", 0xFFA78BFA.toInt(), R.style.Accent_Violet),
        Option("indigo", 0xFF818CF8.toInt(), R.style.Accent_Indigo),
    )

    private const val KEY_FOLLOW = "accentFollowsLogo"

    /* The accent each logo matches, for "Colour follows the icon": the one
     * nearest the logo's main colour (components/Appearance.js LOGO_ACCENT,
     * apple Accent.swift: the same table). */
    val LOGO_ACCENT = mapOf(
        "classic" to "sky", "flat" to "sky", "line" to "sky", "paper" to "sky", "key" to "amber", "veil" to "violet",
        "terminal" to "emerald", "night" to "teal", "coral" to "rose",
        "newyear" to "emerald", "halloween" to "amber", "valentine" to "rose", "spring" to "emerald", "ramadan" to "amber", "winter" to "sky",
        "tr" to "rose", "ir" to "rose", "ru" to "sky", "cn" to "rose", "pk" to "emerald", "az" to "rose", "kz" to "teal", "eg" to "rose", "vn" to "rose",
    )

    fun followsLogo(ctx: Context): Boolean =
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_FOLLOW, false)

    fun setFollowsLogo(ctx: Context, on: Boolean) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_FOLLOW, on).apply()
    }

    /* The accent in use: the logo's while "Colour follows the icon" is on
     * (the one picked kept for when it is off), else the one picked. */
    fun id(ctx: Context): String {
        if (followsLogo(ctx)) return LOGO_ACCENT[Logos.id(ctx)] ?: OPTIONS[0].id
        val id = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)
        // Unknown or missing (the logo's blue, chosen before 2.6.63): sky.
        return OPTIONS.firstOrNull { it.id == id }?.id ?: OPTIONS[0].id
    }

    fun set(ctx: Context, id: String) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, id).apply()
    }

    /* Before setContentView: the chosen accent over the app's theme. */
    fun apply(activity: Activity) {
        val style = OPTIONS.first { it.id == id(activity) }.style
        if (style != 0) activity.theme.applyStyle(style, true)
        Glass.apply(activity)
    }

    /* A colour of the accent as the context's theme has it (R.attr.accent…). */
    fun color(ctx: Context, attr: Int): Int {
        val v = TypedValue()
        return if (ctx.theme.resolveAttribute(attr, v, true)) v.data else ctx.getColor(R.color.accent)
    }

    /* The notification's colour: no window theme there, so the swatch. */
    fun swatch(ctx: Context): Int = OPTIONS.first { it.id == id(ctx) }.swatch
}
