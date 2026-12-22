package me.codeshare.shroudly

import android.content.Context
import java.util.Locale

/* Strings come from the desktop's locales, with {name} placeholders (scripts/gen-strings.js). */
fun Context.text(id: Int, vararg values: Pair<String, Any>): String {
    var s = getString(id)
    for ((k, v) in values) s = s.replace("{$k}", v.toString())
    return s
}

object Format {
    fun bytes(n: Long, locale: Locale = Locale.getDefault()): String {
        if (n < 1024) return "$n B"
        val units = arrayOf("KB", "MB", "GB", "TB")
        var v = n / 1024.0
        var i = 0
        while (v >= 1024 && i < units.size - 1) { v /= 1024; i++ }
        return String.format(locale, if (v < 10) "%.1f %s" else "%.0f %s", v, units[i])
    }

    fun duration(ms: Long): String {
        val s = maxOf(0L, ms / 1000)
        val h = s / 3600
        val m = s % 3600 / 60
        val sec = s % 60
        return if (h > 0) String.format(Locale.ROOT, "%d:%02d:%02d", h, m, sec) else String.format(Locale.ROOT, "%d:%02d", m, sec)
    }

    /* "2 h 14 min", "9.9 s" in the user's language (the desktop's unit()):
     * short units; Turkish and Azerbaijani without the closing dot. */
    fun unit(n: Number, u: android.icu.util.MeasureUnit, locale: Locale): String {
        val f = android.icu.text.MeasureFormat.getInstance(locale, android.icu.text.MeasureFormat.FormatWidth.SHORT,
            android.icu.text.NumberFormat.getInstance(locale).apply { maximumFractionDigits = 1 })
        val s = try { f.format(android.icu.util.Measure(n, u)) } catch (_: Exception) { "$n" }
        return if (locale.language == "tr" || locale.language == "az") s.removeSuffix(".") else s
    }

    fun spoken(ms: Long, locale: Locale): String {
        val min = maxOf(0L, ms / 60_000)
        val h = min / 60
        val m = min % 60
        val mm = unit(m, android.icu.util.MeasureUnit.MINUTE, locale)
        return if (h > 0) "${unit(h, android.icu.util.MeasureUnit.HOUR, locale)} $mm" else mm
    }

    fun seconds(ms: Long, locale: Locale): String =
        if (ms >= 0) unit(Math.round(ms / 100.0) / 10.0, android.icu.util.MeasureUnit.SECOND, locale) else "—"
}
