package me.codeshare.shroudly

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/*
 * Shown when the window closed by itself twice as it opened (StartCrash):
 * what happened, to share with us, and another try. Android's own look and
 * views made here, so that whatever broke the app's window is not used.
 */
class CrashActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val report = StartCrash.report(this)
        val pad = (20 * resources.displayMetrics.density).toInt()
        val page = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
        }
        page.addView(TextView(this).apply { text = "Shroudly: ${getString(R.string.logError)}"; textSize = 22f })
        page.addView(Button(this).apply {
            setText(R.string.androidShareLogs)
            setOnClickListener {
                val send = Intent(Intent.ACTION_SEND).setType("text/plain")
                    .putExtra(Intent.EXTRA_SUBJECT, "Shroudly ${BuildConfig.VERSION_NAME} crash")
                    .putExtra(Intent.EXTRA_TEXT, Diagnostics.toSend(report))
                try { startActivity(Intent.createChooser(send, getString(R.string.androidShareLogs))) } catch (_: Exception) {}
            }
        })
        page.addView(Button(this).apply {
            setText(R.string.discordTryAgain)
            setOnClickListener {
                StartCrash.opened(this@CrashActivity)
                startActivity(Intent(this@CrashActivity, HomeActivity::class.java))
                finish()
            }
        })
        page.addView(TextView(this).apply { text = report; textSize = 12f; setTextIsSelectable(true); textDirection = View.TEXT_DIRECTION_LTR })
        setContentView(ScrollView(this).apply { fitsSystemWindows = true; addView(page) })
    }
}
