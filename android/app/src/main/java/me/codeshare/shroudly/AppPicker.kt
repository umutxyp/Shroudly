package me.codeshare.shroudly

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.drawable.Drawable
import android.os.Build
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.view.ViewGroup
import android.widget.BaseAdapter
import android.widget.CheckBox
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.TextView

/*
 * The list of this device's apps to check some of: which ones skip Shroudly
 * or are the only ones in it (Settings, Apps), and which ones always go
 * through Tor (tor(), from Settings and from the Connections page).
 */
object AppPicker {
    class App(val pkg: String, val label: String, val icon: Drawable?)

    private var loading = false

    /* The apps' names and icons are read off the main thread: with a few
     * hundred apps that took seconds, and up to 2.6.93 the tap on the row was
     * answered with "Shroudly isn't responding" (an ANR in Android vitals). */
    fun load(a: Activity, then: (List<App>) -> Unit) {
        if (loading) return
        loading = true
        Thread({
            val all = try { installed(a) } catch (_: Exception) { emptyList() }
            a.runOnUiThread {
                loading = false
                if (!a.isFinishing && !a.isDestroyed) then(all)
            }
        }, "pick-apps").apply { isDaemon = true }.start()
    }

    /* The apps that can be opened (their launcher entries), by name. */
    private fun installed(ctx: Context): List<App> {
        val pm = ctx.packageManager
        // A TV's apps are in its own launcher (LEANBACK_LAUNCHER); some have no other entry.
        val infos = listOf(Intent.CATEGORY_LAUNCHER, Intent.CATEGORY_LEANBACK_LAUNCHER).flatMap { category ->
            val launcher = Intent(Intent.ACTION_MAIN).addCategory(category)
            if (Build.VERSION.SDK_INT >= 33) pm.queryIntentActivities(launcher, PackageManager.ResolveInfoFlags.of(0))
            else @Suppress("DEPRECATION") pm.queryIntentActivities(launcher, 0)
        }
        return infos.map { it.activityInfo.packageName }.distinct().filter { it != ctx.packageName }.map { pkg ->
            val ai = try { pm.getApplicationInfo(pkg, 0) } catch (_: PackageManager.NameNotFoundException) { null }
            App(pkg, ai?.let { pm.getApplicationLabel(it).toString() } ?: pkg, ai?.let { pm.getApplicationIcon(it) })
        }.sortedBy { it.label.lowercase() }
    }

    /* The search stays at the top; `head` scrolls away with the apps, and the
     * list takes all the room the dialog has. chosen: the set being changed. */
    class Picker(a: Activity, all: List<App>, head: View, private val chosen: () -> MutableSet<String>) {
        private val density = a.resources.displayMetrics.density
        private var shown = all

        private val adapter = object : BaseAdapter() {
            override fun getCount() = shown.size
            override fun getItem(position: Int) = shown[position]
            override fun getItemId(position: Int) = position.toLong()
            override fun getView(position: Int, convertView: View?, parent: ViewGroup?): View {
                val row = (convertView as? LinearLayout) ?: LinearLayout(a).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = android.view.Gravity.CENTER_VERTICAL
                    val pad = (10 * density).toInt()
                    val iconSize = (32 * density).toInt()
                    setPadding(pad, pad / 2, pad, pad / 2)
                    addView(ImageView(context).apply { layoutParams = LinearLayout.LayoutParams(iconSize, iconSize); importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO })
                    addView(TextView(context).apply {
                        layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = (12 * density).toInt() }
                        textSize = 15f
                        setTextColor(context.getColor(R.color.text))
                        textAlignment = View.TEXT_ALIGNMENT_VIEW_START
                    })
                    addView(CheckBox(context).apply { isClickable = false; isFocusable = false })
                }
                val app = shown[position]
                (row.getChildAt(0) as ImageView).setImageDrawable(app.icon)
                (row.getChildAt(1) as TextView).text = app.label
                (row.getChildAt(2) as CheckBox).isChecked = app.pkg in chosen()
                row.contentDescription = app.label
                return row
            }
        }

        val view: View

        init {
            val list = ListView(a)
            list.setOnItemClickListener { _, row, position, _ ->
                // What is above the apps is the list's header.
                val app = shown.getOrNull(position - list.headerViewsCount) ?: return@setOnItemClickListener
                if (!chosen().remove(app.pkg)) chosen().add(app.pkg)
                ((row as LinearLayout).getChildAt(2) as CheckBox).isChecked = app.pkg in chosen()
            }
            list.addHeaderView(head, null, false)
            list.adapter = adapter
            val search = EditText(a).apply {
                hint = a.getString(R.string.searchApps)
                setSingleLine()
                addTextChangedListener(object : TextWatcher {
                    override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                    override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
                    override fun afterTextChanged(s: Editable?) {
                        val q = s?.toString()?.trim()?.lowercase().orEmpty()
                        shown = if (q.isEmpty()) all else all.filter { q in it.label.lowercase() || q in it.pkg.lowercase() }
                        adapter.notifyDataSetChanged()
                    }
                })
            }
            val pad = (16 * density).toInt()
            view = LinearLayout(a).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(pad, pad / 2, pad, 0)
                addView(search)
                addView(list, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
            }
        }

        fun refresh() = adapter.notifyDataSetChanged()
    }

    /* "Apps always through Tor": any app of this device. The ones picked
     * already come first. */
    fun tor(a: Activity, done: () -> Unit) = load(a) { all ->
        val picked = Conns.torPackages(a).toMutableSet()
        val head = TextView(a).apply {
            text = torText(a)
            setTextColor(a.getColor(R.color.text_dim))
            textSize = 13f
            textAlignment = View.TEXT_ALIGNMENT_VIEW_START
        }
        val first = picked.toSet()
        val picker = Picker(a, all.sortedBy { it.pkg !in first }, head) { picked }
        AlertDialog.Builder(a)
            .setTitle(R.string.connsTorApps)
            .setView(picker.view)
            .setPositiveButton(android.R.string.ok) { _, _ -> Conns.setTorPackages(a, picked); done() }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    fun torText(ctx: Context): String = ctx.getString(R.string.connsTorAppsDesc) + " " + ctx.getString(R.string.torAnyAppNote)

    /* The names picked, a few of them; none: what it is for. */
    fun torSummary(ctx: Context): String {
        val names = Conns.torPackages(ctx).mapNotNull { pkg ->
            try { ctx.packageManager.getApplicationLabel(ctx.packageManager.getApplicationInfo(pkg, 0)).toString() } catch (_: PackageManager.NameNotFoundException) { null }
        }.sortedBy { it.lowercase() }
        if (names.isEmpty()) return ctx.getString(R.string.torAnyAppNone)
        return names.take(3).joinToString(", ") + if (names.size > 3) " +${names.size - 3}" else ""
    }
}
