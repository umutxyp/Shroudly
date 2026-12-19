package me.codeshare.shroudly

import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.res.Resources
import android.net.Uri
import android.telephony.TelephonyManager
import android.util.TypedValue
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.util.Locale

/*
 * Supporting Shroudly, as on the desktop (components/Support.js): the PayPal
 * campaign. The data is the desktop's (assets/donate.txt, made by
 * android/scripts/gen-donate.js).
 *
 * Only in the copy from GitHub: Google Play allows no way of paying the
 * developer other than its own billing (InstallSource). The card on the main
 * window shows while protection is on, first after a few days, and after
 * "Not now" (or a look at the window) not again for two months; never as a
 * notification, and not from countries where PayPal takes no donation.
 */
object Support {
    class Data(val paypal: String, val noPay: Set<String>) {
        fun canPayFrom(country: String?) = country.orEmpty().uppercase(Locale.ROOT) !in noPay
    }

    private const val DAY = 24L * 60 * 60 * 1000
    private const val WAIT_DAYS = 3
    private const val AGAIN_DAYS = 60
    private const val KEY_FIRST = "supportFirst"
    private const val KEY_LATER = "supportLater"

    /* assets/donate.txt: a "paypal" line and a "nopay" line; lines of any
     * other kind are passed over. */
    fun parse(text: String): Data {
        var paypal = ""
        var noPay = emptySet<String>()
        for (raw in text.lines()) {
            val line = raw.trim()
            if (line.isEmpty() || line.startsWith("#")) continue
            val rest = line.substringAfter(' ', "")
            when (line.substringBefore(' ')) {
                "paypal" -> paypal = rest
                "nopay" -> noPay = rest.split(' ').filter { it.isNotEmpty() }.toSet()
            }
        }
        return Data(paypal, noPay)
    }

    @Volatile private var cached: Data? = null

    fun data(ctx: Context): Data =
        cached ?: parse(ctx.assets.open("donate.txt").bufferedReader().use { it.readText() }).also { cached = it }

    /* Shown at all: the copy from GitHub. */
    fun offered(ctx: Context) = InstallSource.githubUpdates(ctx)

    /* Where the user most likely sends from: the SIM's country, else the
     * system's region (not the app's own language, which has none). */
    fun country(ctx: Context): String {
        try {
            val tm = ctx.getSystemService(TelephonyManager::class.java)
            val sim = tm?.simCountryIso.orEmpty()
            if (sim.length == 2) return sim.uppercase(Locale.ROOT)
        } catch (_: Exception) {}
        return Resources.getSystem().configuration.locales[0].country.uppercase(Locale.ROOT)
    }

    private fun prefs(ctx: Context) = ctx.getSharedPreferences("ui", Context.MODE_PRIVATE)

    /* The card: due, and from a country where giving works. */
    fun cardDue(ctx: Context, now: Long = System.currentTimeMillis()): Boolean {
        if (!offered(ctx)) return false
        val p = prefs(ctx)
        var first = p.getLong(KEY_FIRST, 0)
        if (first == 0L) { first = now; p.edit().putLong(KEY_FIRST, now).apply() }
        return due(first, p.getLong(KEY_LATER, 0), now) && data(ctx).canPayFrom(country(ctx))
    }

    fun due(first: Long, later: Long, now: Long) = now - first >= WAIT_DAYS * DAY && now - later >= AGAIN_DAYS * DAY

    fun rest(ctx: Context) = prefs(ctx).edit().putLong(KEY_LATER, System.currentTimeMillis()).apply()

    /* "Support Shroudly": the PayPal campaign. */
    fun show(a: Activity) {
        rest(a)
        val d = data(a)
        val dp = a.resources.displayMetrics.density
        fun px(v: Int) = (v * dp).toInt()

        val box = LinearLayout(a).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(px(22), px(4), px(22), px(8))
        }
        box.addView(TextView(a).apply {
            text = a.getString(R.string.supportDesc)
            setTextColor(a.getColor(R.color.text_dim))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            setLineSpacing(0f, 1.1f)
        })
        box.addView(Button(a).apply {
            text = a.getString(R.string.supportPaypal)
            background = a.getDrawable(R.drawable.button_accent)
            setTextColor(a.getColor(R.color.on_accent))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            isAllCaps = false
            stateListAnimator = null
            minHeight = px(48)
            setOnClickListener { open(a, d.paypal) }
        }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = px(16) })

        AlertDialog.Builder(a)
            .setTitle(R.string.supportTitle)
            .setView(ScrollView(a).apply { addView(box) })
            .setPositiveButton(android.R.string.ok, null)
            .show()
    }

    private fun open(ctx: Context, url: String) {
        try { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } catch (_: ActivityNotFoundException) {}
    }
}
