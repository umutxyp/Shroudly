package me.codeshare.shroudly

import android.content.Context
import android.content.Intent
import java.security.MessageDigest
import java.security.SecureRandom

/*
 * The window opened with something to do: start protection (the tile, the
 * widget), ask before stopping, install an update, show a card (the notices).
 * The launcher has to be able to open that window, so any app on the device
 * can; what it is to do is taken only from Shroudly itself: such an intent
 * carries a word only this copy knows, made once and kept in its own settings
 * (a notice may be tapped long after the app that posted it ended).
 */
object Asked {
    private const val PREFS = "settings"
    private const val KEY = "askedWord"
    private const val EXTRA = "asked"

    private fun word(ctx: Context): String {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        p.getString(KEY, null)?.takeIf { it.length == 32 }?.let { return it }
        val made = ByteArray(16).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
        p.edit().putString(KEY, made).apply()
        return made
    }

    /* The window's intent, with the word in it. */
    fun window(ctx: Context): Intent = Intent(ctx, HomeActivity::class.java).putExtra(EXTRA, word(ctx))

    /* Shroudly's own. An intent with something in it that cannot even be
     * read (a class of another app's) is not. */
    fun byUs(ctx: Context, intent: Intent?): Boolean = try {
        val given = intent?.getStringExtra(EXTRA)
        given != null && MessageDigest.isEqual(given.toByteArray(), word(ctx).toByteArray())
    } catch (_: RuntimeException) { false }
}
