package me.codeshare.shroudly

import android.content.Context
import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.net.Uri
import android.net.VpnService
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.UserManager
import android.provider.Settings
import android.view.View
import android.view.WindowInsets
import android.widget.Button
import android.widget.ImageView
import android.widget.ScrollView
import android.widget.TextView
import java.text.NumberFormat

/* The one window: a switch, what it is doing, live counters, and About. */
/* Started as HomeActivity (see there): open, so that it can be. */
open class MainActivity : Activity() {
    companion object {
        private const val REQUEST_VPN = 1
        private const val REQUEST_NOTIFICATIONS = 2
        // Asked again from the notice that notifications are off.
        private const val REQUEST_NOTIFICATIONS_AGAIN = 3
        // When "Not now" was pressed on each notice ("ui" preferences).
        private const val KEY_BATTERY_LATER = "batteryLater"
        private const val KEY_NOTIFICATIONS_LATER = "notificationsLater"
        // How long the window has been up before a store card may show.
        private const val STORE_CARD_AFTER_MS = 3000L
        // Under this many dp a screen is too low for a message and the numbers above Stop (a TV has 540).
        private const val LOW_DP = 560
        /* Start protection as soon as the window is up (from the tile). */
        const val EXTRA_START = "start"
        /* Install the update Google Play has downloaded (PlayUpdates' notice). */
        const val EXTRA_INSTALL_UPDATE = "installUpdate"
        /* The notification's Stop under lockdown: asked here first (confirmStop). */
        const val EXTRA_CONFIRM_STOP = "confirmStop"
        /* The suggestion's notification (StoreCards.look): its card, shown. */
        const val EXTRA_STORE_CARD = "storeCard"
        /* The notification of an update found in the background (ApkUpdates):
         * it is downloaded and installed. */
        const val EXTRA_UPDATE = "update"
        // Networks' proxies on this phone found not running, told once a run (ProxyCheck).
        private val deadProxyTold = HashSet<String>()
    }

    private lateinit var toggle: View
    // The map behind the Protection page, and the card at its bottom.
    private lateinit var homeMap: WorldMap
    private lateinit var homePlace: TextView
    private lateinit var homeCardLabel: TextView
    private lateinit var status: TextView
    private lateinit var detail: TextView
    private lateinit var detailMore: TextView
    private lateinit var hintLabel: TextView
    // The state the phone last ticked for (render).
    private var lastFelt: Protection.State? = null
    // The desktop's frame (Chrome): the status pill on top, the tab shown.
    private lateinit var pill: TextView
    private var tab = Chrome.Tab.PROTECTION
        set(v) { field = v; backHome.follow(this, v != Chrome.Tab.PROTECTION) }
    // Back from another tab than Protection goes to Protection (onBackPressed
    // below; from Android 16 on a back gesture asks this callback instead).
    private val backHome = BackHome { onBackPressedHere() }
    private lateinit var connections: TextView
    private lateinit var connectionsTotal: TextView
    private lateinit var onlineCard: View
    private lateinit var statsHint: View
    private lateinit var onlineNow: TextView
    private lateinit var onlineOnMap: TextView
    private val logsPage by lazy { LogsPage(this, findViewById(R.id.logsB)) }
    // The Routes page (RoutesPage), put in the column after Protection.
    private val routesPage by lazy {
        RoutesPage(this).also { p ->
            val home = findViewById<View>(R.id.pageHome)
            val col = home.parent as android.view.ViewGroup
            col.addView(p.view, col.indexOfChild(home) + 1, android.widget.LinearLayout.LayoutParams(android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.WRAP_CONTENT))
        }
    }
    private lateinit var homeNet: TextView
    // The network's kind (Wi-Fi, mobile data, wired), for the card.
    private var netKind: String? = null
    private lateinit var rateUp: TextView
    private lateinit var rateDown: TextView
    private lateinit var sparkUp: Spark
    private lateinit var sparkDown: Spark
    private lateinit var bypassed: TextView
    private lateinit var transferred: TextView
    private lateinit var uptime: TextView
    // The last counters the speeds were worked out from.
    private var rateAt = 0L
    private var rateBytes = longArrayOf(-1, -1)
    private lateinit var update: View
    private lateinit var updateText: TextView
    private lateinit var releases: View
    private lateinit var releasesLabel: TextView
    private lateinit var releasesIcon: ImageView
    private lateinit var notice: View
    private lateinit var noticeIcon: ImageView
    private lateinit var noticeText: TextView
    private lateinit var noticeOpen: Button
    // The notice on screen (showNotice): R.string.androidBatterySettings for
    // the battery's, R.string.showNotifications for notifications', or 0.
    private var noticeShown = 0
    private lateinit var support: View
    private var supportDue = false
    // The card asking whether the user would like to help (HelpNudge).
    private lateinit var helpCard: View
    private var helpDue = false
    // What changed in this version, shown once after an update (WhatsNew).
    private lateinit var storeCard: View
    // The store card on screen (StoreCards.RATE), or null; what it goes by,
    // as of onStart; and when the window came (uptime): the other cards
    // have their say first.
    private var storeShown: String? = null
    // The card a tap on the suggestion's notification asked for.
    private var storeAsked: String? = null
    private var fromPlay = false
    private var playStore = false
    // The phone's country (Country), as of onStart: the store cards only
    // where the listing is there for it.
    private var country: String? = null
    private var installedAt = 0L
    private var workedDays = 0
    private var startedAt = 0L

    private val main = Handler(Looper.getMainLooper())
    private val onChange: () -> Unit = { render() }
    private val ticker = object : Runnable {
        override fun run() {
            render()
            // Proxy only: whether a network's proxy is set to it, now and then.
            if (++ticks % 3 == 0) checkProxyUse()
            // Where Shroudly is open now, on the map: every 15 s while seen,
            // so people coming and going show up by themselves.
            if (ticks % 15 == 2) readCrowd()
            main.postDelayed(this, 1000)
        }
    }
    @Volatile private var crowdAsking = false
    // How many the map shows now; null when it was not read.
    private var onMap: Int? = null
    /* The map's glow (OnlineCount.crowd): asked off the main thread, only
     * while this phone is counted; nothing shown otherwise. */
    private fun readCrowd() {
        if (Protection.state != Protection.State.ON) { homeMap.show(null as WorldMap.Crowd?); onMap = null; return }
        if (crowdAsking) return
        crowdAsking = true
        Thread({
            val c = try { OnlineCount.crowd() } finally { crowdAsking = false }
            runOnUiThread { if (!isFinishing && !isDestroyed) { homeMap.show(c); onMap = c?.total } }
        }, "shroudly-crowd").apply { isDaemon = true; start() }
    }
    private var updateUrl: String? = null
    private var updateVersion: String? = null
    // Asked for from the update's notification: started once the card is up.
    private var updateAsked = false
    private var vpnDenied = false
    // Android would not ask for the VPN at all (another app's always-on VPN,
    // or VPN changes not allowed on this phone): see onActivityResult.
    private var vpnBlocked = false
    // "Use VPN mode" pressed while Proxy only ran: started once it is off.
    private var vpnAfterProxy = false
    // The VPN's consent asked for (uptime), and whether its dialog took the
    // window's focus, as a dialog the user answers does.
    private var consentAskedAt = 0L
    private var consentSeen = false
    private var installUpdate = false
    // What protection covers in VPN mode (Coverage), as of onStart.
    private var coverage = ""
    // Proxy only: a network's proxy is set to its port (null: not known).
    private var proxySet: Boolean? = null
    private var proxyChecking = false
    private var ticks = 0

    /* The accent this window was made with; another one chosen in Settings
     * makes it again on return. */
    private var accentShown = ""
    private var langShown: String? = null
    private var lookShown = ""
    private var glassShown = false

    // In the language chosen in Settings (Lang; before Android 13).
    override fun attachBaseContext(base: Context) = super.attachBaseContext(Look.wrap(Lang.wrap(base)))

    override fun onCreate(savedInstanceState: Bundle?) {
        // It closed by itself as it opened, twice: what happened, instead.
        if (StartCrash.due(this)) {
            super.onCreate(savedInstanceState)
            startActivity(Intent(this, CrashActivity::class.java))
            finish()
            return
        }
        StartCrash.opening(this)
        if (BuildConfig.DEBUG && intent?.hasExtra("crash") == true) throw IllegalStateException("start crash test")
        Accent.apply(this)
        accentShown = Accent.id(this)
        langShown = Lang.chosen(this)
        lookShown = Look.chosen(this)
        glassShown = Glass.on(this)
        super.onCreate(savedInstanceState)
        ShroudlyVpnService.attachLog(this)
        setContentView(R.layout.activity_main)
        val (header, p) = Chrome.header(this)
        pill = p
        findViewById<android.widget.FrameLayout>(R.id.headerHost).apply {
            addView(header)
            // The B design: no bar over the pages, each page has its title.
            visibility = View.GONE
        }
        // Made anew (turned, unfolded, another look chosen): on the page it was on.
        tab = (savedInstanceState?.getString(Chrome.EXTRA_TAB) ?: intent?.getStringExtra(Chrome.EXTRA_TAB))?.let { n -> Chrome.Tab.values().firstOrNull { it.name == n } } ?: Chrome.Tab.PROTECTION
        homeMap = findViewById(R.id.homeMap)
        homeMap.gap = findViewById(R.id.homeSpace)
        homePlace = findViewById(R.id.homePlace)
        // Read the way the screen is: a flag or "Wi-Fi" in front made the whole line left to right.
        val rtl = resources.configuration.layoutDirection == View.LAYOUT_DIRECTION_RTL
        for (id in intArrayOf(R.id.homePlace, R.id.homeNet)) findViewById<View>(id).textDirection = if (rtl) View.TEXT_DIRECTION_RTL else View.TEXT_DIRECTION_LTR
        status = findViewById(R.id.status)
        detail = findViewById(R.id.detail)
        detailMore = findViewById(R.id.detailMore)
        toggle = findViewById(R.id.toggle)
        if (Wide.rail(this)) Wide.arrange(findViewById(R.id.frame), findViewById(R.id.bottomHost))
        if (Wide.sites(this)) wideHome()
        mapTouch()
        overMap()
        showTab(tab)
        if (!glassFrame()) edgeToEdge()
        Tv.rings(window)

        homeCardLabel = findViewById(R.id.homeCardLabel)
        hintLabel = findViewById(R.id.hintLabel)
        connections = findViewById(R.id.connections)
        // Connections by site, with blocking (issue #74).
        findViewById<View>(R.id.connectionsTile).setOnClickListener { startActivity(android.content.Intent(this, ConnectionsActivity::class.java)) }
        findViewById<View>(R.id.connsCard).setOnClickListener { startActivity(android.content.Intent(this, ConnectionsActivity::class.java)) }
        connectionsTotal = findViewById(R.id.connectionsTotal)
        onlineCard = findViewById(R.id.onlineCard)
        statsHint = findViewById(R.id.statsHint)
        onlineNow = findViewById(R.id.onlineNow)
        onlineOnMap = findViewById(R.id.onlineOnMap)
        rateUp = findViewById(R.id.rateUp)
        rateDown = findViewById(R.id.rateDown)
        sparkUp = findViewById(R.id.sparkUp)
        sparkDown = findViewById(R.id.sparkDown)
        sparkUp.color = getColor(R.color.text_dim)
        bypassed = findViewById(R.id.bypassed)
        transferred = findViewById(R.id.transferred)
        uptime = findViewById(R.id.uptime)
        homeNet = findViewById(R.id.homeNet)
        update = findViewById(R.id.update)
        updateText = findViewById(R.id.updateText)
        releases = findViewById(R.id.releases)
        releasesLabel = findViewById(R.id.releasesLabel)
        releasesIcon = findViewById(R.id.releasesIcon)
        notice = findViewById(R.id.notice)
        noticeIcon = findViewById(R.id.noticeIcon)
        noticeText = findViewById(R.id.noticeText)
        noticeOpen = findViewById(R.id.noticeOpen)
        support = findViewById(R.id.support)
        helpCard = findViewById(R.id.helpCard)
        storeCard = findViewById(R.id.storeCard)
        // The rows' ripples stay inside the card's rounded corners.
        findViewById<View>(R.id.about).clipToOutline = true
        // And the coloured band on top of the status card inside its corners.
        findViewById<View>(R.id.statusCard).clipToOutline = true
        Fit.apply(findViewById(R.id.root))

        // Start / Stop on the card at the bottom, the one control for on and off.
        toggle.setOnClickListener { onToggle() }
        findViewById<TextView>(R.id.version).text = text(R.string.versionLabel, "version" to BuildConfig.VERSION_NAME)
        findViewById<View>(R.id.notices).setOnClickListener { showNotices() }
        findViewById<View>(R.id.privacy).setOnClickListener { open(UpdateCheck.PRIVACY_URL) }
        findViewById<View>(R.id.website).setOnClickListener { open("https://codeshare.me") }
        findViewById<View>(R.id.shareLogs).setOnClickListener { shareLogs() }
        // Logs from About (not a tab: Chrome.tabs).
        val logsTab = Chrome.Tab.LOGS in Chrome.tabs(this)
        findViewById<View>(R.id.logsRow).apply {
            visibility = if (logsTab) View.GONE else View.VISIBLE
            setOnClickListener { showTab(Chrome.Tab.LOGS) }
        }
        findViewById<View>(R.id.logsRowDivider).visibility = if (logsTab) View.GONE else View.VISIBLE
        findViewById<View>(R.id.reportLink).setOnClickListener { startActivity(Intent(this, ReportActivity::class.java)) }
        findViewById<View>(R.id.helpOthers).setOnClickListener { showHelpOthers() }
        // Not where Tor itself is blocked: the user there needs the help.
        if (HelpNudge.torBlockedHere(this)) for (id in intArrayOf(R.id.helpOthers, R.id.helpOthersDivider)) findViewById<View>(id).visibility = View.GONE
        // "Share Shroudly": the APK to another phone, where there is one file to pass on.
        val apk = ApkShare.available(this)
        findViewById<View>(R.id.shareApp).apply { visibility = if (apk) View.VISIBLE else View.GONE; setOnClickListener { ApkShare.share(this@MainActivity) } }
        findViewById<View>(R.id.shareAppDivider).visibility = if (apk) View.VISIBLE else View.GONE
        // Settings: its tab at the bottom, and the row under About.
        logsButtons()
        noticeOpen.setOnClickListener {
            if (noticeShown == R.string.androidBatterySettings) openBatterySettings() else openNotificationSettings()
        }
        findViewById<View>(R.id.noticeLater).setOnClickListener {
            val key = if (noticeShown == R.string.androidBatterySettings) KEY_BATTERY_LATER else KEY_NOTIFICATIONS_LATER
            getSharedPreferences("ui", MODE_PRIVATE).edit().putLong(key, System.currentTimeMillis()).apply()
            noticeShown = 0
            notice.visibility = View.GONE
        }
        findViewById<View>(R.id.updateOpen).setOnClickListener { updateApk() }
        // A site needs Tor (TorAsk, issue #77): yes starts it and is kept; no
        // turns the last way out off (Settings turns it on again).
        findViewById<View>(R.id.torAskYes).setOnClickListener {
            TorAsk.clear(this)
            // Asked again with the last way out off (TorAsk.askAgain): on,
            // and the engine started again with it.
            Protector.tell(this, ShroudlyVpnService.ACTION_SETTINGS, if (TorRoute.allow(this)) "torLastResort" else "torYes")
            render()
        }
        findViewById<View>(R.id.torAskNo).setOnClickListener {
            TorRoute.setEnabled(this, false)
            TorAsk.rest(this)
            TorAsk.clear(this)
            Protector.tell(this, ShroudlyVpnService.ACTION_SETTINGS, "torLastResort")
            render()
        }
        // The lite APK: a site stayed shut that the full APK's Tor could
        // open (LiteOffer): the full APK installed over this one, or a rest.
        findViewById<View>(R.id.liteOfferGet).setOnClickListener {
            ApkUpdates.startFull(this)
            render()
        }
        findViewById<View>(R.id.liteOfferLater).setOnClickListener {
            LiteOffer.rest(this)
            render()
        }
        findViewById<View>(R.id.supportRow).setOnClickListener { openSupport() }
        findViewById<View>(R.id.followRow).setOnClickListener { startActivity(android.content.Intent(this, FollowActivity::class.java)) }
        findViewById<View>(R.id.supportOpen).setOnClickListener { openSupport() }
        findViewById<View>(R.id.supportLater).setOnClickListener {
            Support.rest(this)
            supportDue = false
            support.visibility = View.GONE
        }
        findViewById<View>(R.id.helpLater).setOnClickListener {
            HelpNudge.refused(this)
            helpDue = false
            helpCard.visibility = View.GONE
        }
        findViewById<View>(R.id.helpShow).setOnClickListener {
            HelpNudge.accepted(this)
            helpDue = false
            helpCard.visibility = View.GONE
            showHelpOthers()
        }
        detailMore.setOnClickListener { showDetail() }
        findViewById<View>(R.id.storeOpen).setOnClickListener {
            val key = storeShown ?: return@setOnClickListener
            // Done: never again.
            StoreCards.save(this, key, StoreCards.load(this, key).copy(done = true))
            hideStoreCard()
            Stores.openPlay(this)
        }
        // Counted as a "no" when it was shown; it only goes away here.
        findViewById<View>(R.id.storeLater).setOnClickListener { hideStoreCard() }
        // The channels' names follow the language, also after a per-app
        // language change (which recreates this window).
        ShroudlyVpnService.channels(this)
        if (savedInstanceState == null) handleAsked(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        intent.getStringExtra(Chrome.EXTRA_TAB)?.let { n -> Chrome.Tab.values().firstOrNull { it.name == n } }?.let { showTab(it) }
        handleAsked(intent)
    }

    /* What the window was opened to do, when Shroudly itself opened it
     * (Asked): any app can open it, none can have it do these. */
    private fun handleAsked(intent: Intent?) {
        if (!Asked.byUs(this, intent)) return
        handleStart(intent)
        handleInstall(intent)
        handleConfirmStop(intent)
        handleStoreCard(intent)
        handleUpdate(intent)
    }

    private fun handleUpdate(intent: Intent?) {
        if (intent?.getBooleanExtra(EXTRA_UPDATE, false) != true) return
        intent.removeExtra(EXTRA_UPDATE)
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        updateAsked = true
    }

    private fun handleStoreCard(intent: Intent?) {
        val key = intent?.getStringExtra(EXTRA_STORE_CARD) ?: return
        intent.removeExtra(EXTRA_STORE_CARD)
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        if (key == StoreCards.MOVE) storeAsked = key
    }

    /* The notification's Stop under lockdown (ShroudlyVpnService.goForeground). */
    private fun handleConfirmStop(intent: Intent?) {
        if (intent?.getBooleanExtra(EXTRA_CONFIRM_STOP, false) != true) return
        intent.removeExtra(EXTRA_CONFIRM_STOP)
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        if (Protection.state == Protection.State.ON) confirmStop()
    }

    private fun handleStart(intent: Intent?) {
        if (intent?.getBooleanExtra(EXTRA_START, false) != true) return
        intent.removeExtra(EXTRA_START)
        // Reopened from Recents (Android 8 to 11 hand back the tile's original
        // intent, extra included): the user did not ask to start again.
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        if (Protection.state == Protection.State.OFF) onToggle()
    }

    /* From PlayUpdates' notice: installed once the window is in front. */
    private fun handleInstall(intent: Intent?) {
        if (intent?.getBooleanExtra(EXTRA_INSTALL_UPDATE, false) != true) return
        intent.removeExtra(EXTRA_INSTALL_UPDATE)
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        installUpdate = true
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(Chrome.EXTRA_TAB, tab.name)
    }

    override fun onStart() {
        super.onStart()
        if (Accent.id(this) != accentShown || Lang.chosen(this) != langShown || Look.chosen(this) != lookShown || Glass.on(this) != glassShown) { recreate(); return }
        Protection.windowVisible = true
        ShroudlyVpnService.clearAlert(this)
        ShroudlyProxyService.clearAlert(this)
        Protection.listen(onChange)
        coverage = Coverage.text(this)
        proxySet = null
        checkProxyUse()
        main.post(ticker)
        Usage.windowSeen(this)
        showNotice()
        // Is Shroudly on Google Play (stores.json): asked now and then.
        Stores.refreshIfDue(this, Protection.socksPort, Protection.socksAuth)
        // The remote settings, every six hours (RemoteConfig).
        RemoteConfig.refreshIfDue(this, Protection.socksPort, Protection.socksAuth)
        SiteWhy.refreshIfDue(this)
        fromPlay = StoreCards.fromPlay(InstallSource.installer(this))
        playStore = !fromPlay && StoreCards.playStoreInstalled(this)
        country = Country.of(this)
        // Seen: the suggestion's notification, if any, has had its turn.
        StoreCards.clearNotice(this)
        installedAt = Usage.installedAt(this)
        workedDays = Usage.days(this)
        startedAt = SystemClock.uptimeMillis()
        checkNetworkProxy()
        val offered = Support.offered(this)
        findViewById<View>(R.id.supportRow).visibility = if (offered) View.VISIBLE else View.GONE
        findViewById<View>(R.id.supportDivider).visibility = if (offered) View.VISIBLE else View.GONE
        supportDue = try { Support.cardDue(this) } catch (_: Exception) { false }
        helpDue = try { HelpNudge.due(this) } catch (_: Exception) { false }
        // The APK from GitHub links its releases and looks for a newer one
        // there; a copy Google Play updates links the source code instead and
        // asks GitHub nothing (InstallSource).
        val github = InstallSource.githubUpdates(this)
        if (BuildConfig.DEBUG) ShroudlyVpnService.log("Updates: ${if (github) "GitHub" else "Google Play"}")
        releasesLabel.setText(if (github) R.string.linkReleases else R.string.linkSourceCode)
        releasesIcon.setImageResource(if (github) R.drawable.ic_file_text else R.drawable.ic_code)
        releases.setOnClickListener { open(if (github) UpdateCheck.RELEASES_URL else UpdateCheck.REPO_URL) }
        if (github) {
            showUpdate(UpdateCheck.remembered(this))
            if (updateAsked) { updateAsked = false; updateApk() }
            if (UpdateCheck.due(this) || (UpdateLock.locked(this) != null && updateVersion == null)) checkForUpdate()
        } else {
            // Google Play's own offer, if any, comes in onResume (PlayUpdates).
            showUpdate(null)
        }
        UpdateLock.clear(this)
        started = true
        popups(asked = true)
    }

    // Between onStart and onStop: only then may the box come up.
    private var started = false
    // GitHub is being asked for a newer version.
    @Volatile private var checking = false

    override fun onResume() {
        super.onResume()
        // Back from "install unknown apps": the update goes on if allowed.
        ApkUpdates.resume(this)
        if (installUpdate) { installUpdate = false; PlayUpdates.install(this); return }
        // A copy Google Play updates: Play's in-app update (PlayUpdates; the
        // APK's does nothing). Every time the window comes back, as Play asks,
        // so an update left half way is taken up again; Play's dialog not
        // while protection is starting or stopping.
        PlayUpdates.resume(this, mayAsk = {
            val st = Protection.state
            !isFinishing && (st == Protection.State.OFF || st == Protection.State.ON)
        }) { card ->
            runOnUiThread { if (!isFinishing && !isDestroyed) showPlayUpdate(card) }
        }
    }

    override fun onPause() {
        PlayUpdates.pause()
        super.onPause()
    }

    override fun onDestroy() {
        closePopup()
        super.onDestroy()
    }

    override fun onStop() {
        started = false
        StartCrash.opened(this)
        // Shown once in this run of the app; it does not come back with the window.
        if (storeShown != null) hideStoreCard()
        Protection.windowVisible = false
        Protection.unlisten(onChange)
        main.removeCallbacks(ticker)
        super.onStop()
    }

    /* Android 15 draws every window edge to edge; earlier ones are asked to,
     * from 11, and the content keeps clear of the bars either way. */
    private fun edgeToEdge() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            @Suppress("DEPRECATION")
            window.setDecorFitsSystemWindows(false)
        }
        val root = findViewById<View>(R.id.frame)
        root.setOnApplyWindowInsetsListener { v, insets ->
            val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
    }

    /* ── on and off ────────────────────────────────────────────────────── */

    private fun onToggle() {
        when (Protection.state) {
            Protection.State.ON -> if (Protection.lockdown && !Protection.proxyOnly) confirmStop() else Protector.stop(this, "the window")
            Protection.State.OFF -> {
                vpnDenied = false
                vpnBlocked = false
                Protection.clearError()
                ShroudlyVpnService.clearAlert(this)
                ShroudlyProxyService.clearAlert(this)
                askNotificationsThenStart()
            }
            else -> {}
        }
    }

    /* The notification is how the user sees protection is on and stops it
     * from anywhere; asked for once, and starting does not wait on the answer. */
    private fun askNotificationsThenStart() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
            !getSharedPreferences("ui", MODE_PRIVATE).getBoolean("askedNotifications", false)
        ) {
            getSharedPreferences("ui", MODE_PRIVATE).edit().putBoolean("askedNotifications", true).apply()
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST_NOTIFICATIONS)
            return
        }
        startWithConsent()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQUEST_NOTIFICATIONS) startWithConsent()
        if (requestCode == REQUEST_NOTIFICATIONS_AGAIN) showNotice()
    }

    private fun startWithConsent() {
        // Proxy only: no VPN, so no consent to ask for (asking would end
        // another VPN app's connection).
        if (!Protector.needsVpnConsent(this)) { startService(); return }
        val consent = try {
            VpnService.prepare(this)
        } catch (e: Exception) {
            null
        }
        if (consent == null) {
            startService()
            return
        }
        // Another VPN app is on: Android ends it once Shroudly's VPN is
        // allowed, and its own dialog does not say so. Said first, with the
        // way to keep it (NA-5).
        if (otherVpnOn()) {
            try {
                AlertDialog.Builder(this)
                    .setMessage(R.string.androidOtherVpn)
                    .setPositiveButton(R.string.androidContinue) { _, _ -> askConsent(consent) }
                    .setNeutralButton(R.string.androidUseProxyOnly) { _, _ -> useProxyOnly() }
                    .setNegativeButton(android.R.string.cancel, null)
                    .show()
                return
            } catch (_: Exception) {}
        }
        askConsent(consent)
    }

    private fun askConsent(consent: Intent) {
        try {
            consentAskedAt = SystemClock.elapsedRealtime()
            consentSeen = false
            @Suppress("DEPRECATION")
            startActivityForResult(consent, REQUEST_VPN)
        } catch (e: ActivityNotFoundException) {
            // No dialog to ask with on this phone: Android's refusal too.
            consentAskedAt = 0
            vpnBlocked = true
            render()
            showVpnBlocked()
        }
    }

    /* The VPN's dialog took the focus: the user saw it. */
    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus && consentAskedAt > 0) consentSeen = true
    }

    @Deprecated("Activity result API of the framework")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQUEST_VPN) return
        val ms = SystemClock.elapsedRealtime() - consentAskedAt
        consentAskedAt = 0
        if (resultCode == RESULT_OK) {
            startService()
            return
        }
        val restricted = try { getSystemService(UserManager::class.java)?.hasUserRestriction(UserManager.DISALLOW_CONFIG_VPN) == true } catch (_: Exception) { false }
        if (Protector.refusedByAndroid(consentSeen, ms, restricted)) {
            ShroudlyVpnService.log("Android did not ask for the VPN (${ms}ms, ${if (restricted) "VPN changes not allowed on this phone" else "another app's always-on VPN, most likely"})")
            vpnBlocked = true
            render()
            showVpnBlocked()
        } else {
            vpnDenied = true
            render()
        }
    }

    /* What is said in the box in the middle of the screen (Popup), one at a
     * time, the first that has something to say, as on the desktop
     * (components/Popups.js):
     *   - an update that is required (UpdateLock), which nothing goes past,
     *     or a newer APK, with a "Later" for a day (Google Play asks for its
     *     own updates itself, PlayUpdates);
     *   - a note from Shroudly's makers (RemoteConfig.notice: signed, plain
     *     text, a link only to Shroudly's own pages or its store listings),
     *     until it is closed;
     *   - after an update, once, what changed (WhatsNew).
     * asked: the window has just opened; otherwise only the update's box is
     * looked at, so that nothing comes up over what the user is doing. */
    private var popup: Popup? = null
    private var playCard: PlayUpdatePolicy.Card? = null
    private var lockLookAt = 0L
    private fun popups(asked: Boolean) {
        if (isFinishing || isDestroyed || !started) return
        lockLookAt = SystemClock.uptimeMillis()
        val needs = UpdateLock.locked(this)
        if (needs != null) { box("lock", required(needs)); return }
        // It is not required any more, or its update was taken up.
        if (popup?.key == "lock") closePopup()
        val v = updateVersion
        if (v != null && ApkUpdates.available(this) && ApkUpdates.now?.version != v && !boxHeld(v)) {
            if (popup == null && asked) box("update", Popup.Content(R.drawable.ic_download, getString(R.string.appleUpdateTitle), text(R.string.updAvailable, "version" to v),
                actions = listOf(Popup.Action(getString(R.string.updDownload), true) { holdBox(v); closePopup(); updateApk() }, Popup.Action(getString(R.string.updLater)) { holdBox(v); closePopup() }),
                close = { holdBox(v); popup = null }))
            if (popup != null) return
        }
        if (!asked || popup != null) return
        val n = try { RemoteConfig.notice(this) } catch (_: Exception) { null }
        if (n != null) {
            val done = { RemoteConfig.closeNotice(this, n.id); closePopup() }
            val close = Popup.Action(getString(R.string.noticeClose), n.link == null) { done() }
            box("note", Popup.Content(R.drawable.ic_info, getString(R.string.app_name), n.text,
                actions = if (n.link == null) listOf(close) else listOf(Popup.Action(getString(R.string.noticeOpen), true) { done(); open(n.link) }, close),
                close = { RemoteConfig.closeNotice(this, n.id); popup = null }))
            return
        }
        val news = try { WhatsNew.pending(this) } catch (_: Exception) { null } ?: return
        box("news", Popup.Content(R.drawable.ic_star, text(R.string.whatsNewTitle, "version" to news), WhatsNew.lines(getString(R.string.whatsNewAndroid)),
            actions = listOf(Popup.Action(getString(R.string.whatsNewOk), true) { WhatsNew.seen(this); closePopup() }),
            close = { WhatsNew.seen(this); popup = null }))
    }

    /* The update nothing goes past, as it stands. */
    private fun required(needs: String): Popup.Content {
        val card = playCard; val now = ApkUpdates.now
        val v = updateVersion ?: card?.version ?: needs
        val play = InstallSource.playUpdates(this)
        val listing = Popup.Action(getString(R.string.updOpenDownload)) { UpdateLock.pressed(this, needs); if (play) Stores.openPlay(this) else open(updateUrl ?: UpdateCheck.RELEASES_URL) }
        fun go(label: Int, run: () -> Unit) = Popup.Action(getString(label), true) { UpdateLock.pressed(this, needs); run() }
        fun say(text: CharSequence, detail: CharSequence? = null, percent: Int? = null, vararg actions: Popup.Action) =
            Popup.Content(R.drawable.ic_download, getString(R.string.appleUpdateTitle), text, text(R.string.updateRequired, "version" to v), detail, percent, actions.toList())
        if (play) return when (card?.stage) {
            PlayUpdatePolicy.Stage.DOWNLOADING -> say(text(R.string.updDownloading, "version" to v, "percent" to card.percent), percent = card.percent)
            PlayUpdatePolicy.Stage.READY -> say(text(R.string.updReady, "version" to v), actions = arrayOf(go(R.string.updRestartNow) { PlayUpdates.install(this) }))
            else -> say(text(R.string.updAvailable, "version" to v), actions = arrayOf(go(R.string.appleUpdateOpen) { PlayUpdates.offer(this) { Stores.openPlay(this) } }, listing))
        }
        return when {
            now?.stage == ApkUpdates.Stage.DOWNLOADING -> say(text(R.string.updDownloading, "version" to v, "percent" to now.percent), percent = now.percent)
            now?.stage == ApkUpdates.Stage.FAILED -> say(getString(now.failed), actions = arrayOf(go(R.string.updTryAgain) { updateApk(again = true) }, listing))
            now?.stage == ApkUpdates.Stage.WAITING -> say(text(R.string.updReady, "version" to v), actions = arrayOf(go(R.string.updDownload) { updateApk(again = true) }))
            updateVersion != null -> say(text(R.string.updAvailable, "version" to v), actions = arrayOf(go(R.string.updDownload) { updateApk() }, listing))
            checking -> say(getString(R.string.updChecking), percent = -1)
            else -> say(getString(R.string.updError), actions = arrayOf(go(R.string.updTryAgain) { checkForUpdate() }, listing))
        }
    }

    private fun box(key: String, c: Popup.Content) {
        try {
            val p = popup?.takeIf { it.key == key && it.open } ?: Popup(this, key).also { popup?.dismiss(); popup = it }
            p.show(c)
        } catch (e: Exception) { popup = null; ShroudlyVpnService.log("The box could not be shown: ${e.message}") }
    }
    private fun closePopup() { val p = popup; popup = null; p?.dismiss() }

    /* "Later": this version is not said in the box again for a day (its card
     * in the window stays). */
    private fun boxHeld(v: String): Boolean {
        val (of, at) = (getSharedPreferences("update", MODE_PRIVATE).getString("boxLater", "") ?: "").split('|').let { it[0] to (it.getOrNull(1)?.toLongOrNull() ?: 0L) }
        return of == v && System.currentTimeMillis() - at in 0 until 24L * 60 * 60 * 1000
    }
    private fun holdBox(v: String) = getSharedPreferences("update", MODE_PRIVATE).edit().putString("boxLater", "$v|${System.currentTimeMillis()}").apply()

    /* "Help people in censored countries": the apps made for it (HelpOthers). */
    private fun showHelpOthers() {
        try {
            val b = AlertDialog.Builder(this)
                .setTitle(R.string.helpOthers)
                .setMessage(R.string.helpOthersBody)
                .setPositiveButton(R.string.helpOthersConduit) { _, _ -> open(HelpOthers.conduitUrl(resources.configuration.locales[0].language)) }
                .setNegativeButton(android.R.string.cancel, null)
            // Orbot is Tor's: not offered in the lite APK, which has nothing
            // of Tor's (issue #75); Psiphon's Conduit stays.
            if (BuildConfig.APK_VARIANT != "lite") b.setNeutralButton(R.string.helpOthersOrbot) { _, _ -> open(HelpOthers.orbotUrl()) }
            b.show()
        } catch (_: Exception) {}
    }

    /* Android would not ask for the VPN: why, and the two ways on (NA-4). */
    private fun showVpnBlocked() {
        try {
            AlertDialog.Builder(this)
                .setMessage(R.string.androidVpnBlocked)
                .setPositiveButton(R.string.androidVpnSettings) { _, _ -> openVpnSettings() }
                .setNeutralButton(R.string.androidUseProxyOnly) { _, _ -> useProxyOnly() }
                .setNegativeButton(android.R.string.cancel, null)
                .show()
        } catch (_: Exception) {}
    }

    /* Another VPN app's VPN is up (Shroudly's own is off here). */
    @Suppress("DEPRECATION")
    private fun otherVpnOn(): Boolean = try {
        val cm = getSystemService(android.net.ConnectivityManager::class.java)
        cm.allNetworks.any { cm.getNetworkCapabilities(it)?.hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN) == true }
    } catch (_: Exception) {
        false
    }

    /* Proxy only from now on, and on: the other VPN stays as it is. */
    private fun useProxyOnly() {
        AppSettings.setProxyOnly(this, true)
        ShroudlyVpnService.log("Proxy only chosen in the window, so the other VPN app keeps the VPN")
        vpnBlocked = false
        vpnDenied = false
        if (Protection.state == Protection.State.OFF) startService()
    }

    /* From Proxy only to VPN mode: every app through Shroudly; Android asks
     * for the VPN (and ends another VPN app's) as at any VPN start. */
    private fun useVpnMode() {
        AppSettings.setProxyOnly(this, false)
        ShroudlyVpnService.log("VPN mode chosen in the window: every app goes through Shroudly")
        if (Protection.state == Protection.State.OFF) { startWithConsent(); return }
        vpnAfterProxy = true
        Protector.stop(this, "the window")
    }

    private fun openVpnSettings() {
        for (action in listOf(Settings.ACTION_VPN_SETTINGS, Settings.ACTION_WIRELESS_SETTINGS, Settings.ACTION_SETTINGS)) {
            try { startActivity(Intent(action)); return } catch (_: ActivityNotFoundException) {}
        }
    }

    /* Under "Block connections without VPN", off means no internet at all
     * for every app: asked once more (NA-8). */
    private fun confirmStop() {
        try {
            AlertDialog.Builder(this)
                .setMessage(R.string.androidLockdownStop)
                .setPositiveButton(R.string.stop) { _, _ -> if (Protection.state == Protection.State.ON) Protector.stop(this, "the window") }
                .setNegativeButton(android.R.string.cancel, null)
                .show()
        } catch (_: Exception) {
            Protector.stop(this, "the window")
        }
    }

    /* The service starts only once the VPN is allowed (see ShroudlyVpnService.start). */
    private fun startService() {
        if (!Protector.start(this)) {
            vpnDenied = true
            render()
        }
    }

    /* ── what is shown ─────────────────────────────────────────────────── */

    @SuppressLint("SetTextI18n")
    private fun render() {
        findViewById<View>(R.id.reportLink).visibility = if (Report.offered(this)) View.VISIBLE else View.GONE
        if (vpnAfterProxy && Protection.state == Protection.State.OFF) { vpnAfterProxy = false; startWithConsent() }
        val st = Protection.state
        val on = st == Protection.State.ON
        val busy = st == Protection.State.STARTING || st == Protection.State.STOPPING
        // Proxy only on, and no network's proxy set to it: only apps with a
        // proxy setting of their own go through it, so not "Protected".
        val proxyIdle = on && Protection.proxyOnly && proxySet == false
        // A site needs Tor and the user has not said yes yet (TorAsk, issue
        // #77): the question stays here until it is answered.
        val torAsk = if (on && Protection.ownServerDown == null) Protection.torAsk else null
        findViewById<View>(R.id.torAskCard).visibility = if (torAsk != null) View.VISIBLE else View.GONE
        if (torAsk != null) {
            val h = torAsk.ifEmpty { "…" }
            findViewById<TextView>(R.id.torAskTitle).text = text(R.string.torAskTitle, "host" to h)
            // Why it stays shut, where that is known (SiteWhy).
            val why = SiteWhy.line(this, Protection.torAskRaw, h)
            val ask = text(R.string.torAskCard, "host" to h)
            findViewById<TextView>(R.id.torAskText).text = if (why != null) "$why\n\n$ask" else ask
        }
        // The lite APK's offer of the full one (LiteOffer), and how its
        // download stands once asked for (ApkUpdates, this same version).
        val lite = if (on && torAsk == null) Protection.liteOffer else null
        findViewById<View>(R.id.liteOfferCard).visibility = if (lite != null) View.VISIBLE else View.GONE
        if (lite != null) {
            val v = BuildConfig.VERSION_NAME
            val now = ApkUpdates.now?.takeIf { it.version == v }
            findViewById<TextView>(R.id.liteOfferTitle).text = text(R.string.liteOfferTitle, "host" to lite)
            findViewById<TextView>(R.id.liteOfferText).text = when (now?.stage) {
                ApkUpdates.Stage.DOWNLOADING -> text(R.string.updDownloading, "version" to v, "percent" to now.percent)
                ApkUpdates.Stage.WAITING -> text(R.string.updReady, "version" to v)
                ApkUpdates.Stage.FAILED -> getString(now.failed)
                null -> text(R.string.liteOfferCard, "host" to lite).let { c -> SiteWhy.line(this, lite, lite)?.let { "$it\n\n$c" } ?: c }
            }
            val busy = now?.stage == ApkUpdates.Stage.DOWNLOADING || now?.stage == ApkUpdates.Stage.WAITING
            findViewById<View>(R.id.liteOfferGet).visibility = if (busy) View.GONE else View.VISIBLE
        }

        val statusText = getString(
            when (st) {
                Protection.State.ON -> if (proxyIdle) R.string.androidProxyOnlyRunning
                    else if (Protection.ownServerDown != null) R.string.ownServerDown
                    else if (Protection.national != null) R.string.nationalOnlyTitle else R.string.protected_
                Protection.State.STARTING -> R.string.starting
                Protection.State.STOPPING -> R.string.stopping
                Protection.State.OFF -> R.string.notProtected
            },
        )
        toggle.isActivated = on
        toggle.isEnabled = !busy
        toggle.contentDescription = getString(
            when (st) {
                Protection.State.ON -> R.string.stop
                Protection.State.STARTING -> R.string.starting
                Protection.State.STOPPING -> R.string.stopping
                Protection.State.OFF -> R.string.start
            },
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && toggle.stateDescription?.toString() != statusText) {
            toggle.stateDescription = statusText
        }
        support.visibility = if (supportDue && on) View.VISIBLE else View.GONE
        // Only while protection works, and never beside another card.
        val working = on && !proxyIdle && Protection.troubleRes == 0 && Protection.ownServerDown == null && Protection.national == null
        helpCard.visibility = if (helpDue && working && storeShown == null && listOf(notice, update, support).none { it.visibility == View.VISIBLE }) View.VISIBLE else View.GONE
        showStoreCard(on && !proxyIdle && Protection.troubleRes == 0)
        if (update.visibility == View.VISIBLE && updateVersion != null && ApkUpdates.now != null) showApkUpdate()
        // The update nothing goes past: as it stands now, or just asked for.
        if (popup?.key == "lock" || SystemClock.uptimeMillis() - lockLookAt >= UpdateLock.LOOK_MS) popups(asked = false)

        // Set only when it changes: status and detail are live regions, and
        // TalkBack reads every change out.
        status.show(if (strip != null && netKind != null) "$statusText · $netKind" else statusText)
        // The card's band (the map design): green while protected, amber
        // with a problem or while off, the shield before the words.
        val problem = on && (proxyIdle || Protection.troubleRes != 0 || Protection.ownServerDown != null || Protection.national != null)
        val look = if (busy) 0 else if (on && !problem) 1 else 2
        if (status.tag != look) {
            status.tag = look
            val c = when (look) { 1 -> getColor(R.color.ok); 2 -> getColor(R.color.warn); else -> getColor(R.color.text_dim) }
            status.setTextColor(c)
            findViewById<View>(R.id.statusBand).setBackgroundColor(if (strip != null) 0 else when (look) { 1 -> getColor(R.color.ok_soft); 2 -> getColor(R.color.warn_soft); else -> 0 })
            val icon = getDrawable(R.drawable.ic_shield)?.mutate()?.apply {
                val px = (18 * resources.displayMetrics.density).toInt()
                setBounds(0, 0, px, px)
                setTint(c)
            }
            status.setCompoundDrawablesRelative(if (busy) null else icon, null, null, null)
        }

        val error = Protection.errorRes
        val off = st == Protection.State.OFF
        // The link under the line: what more there is to it.
        var more = 0
        when {
            vpnBlocked && off -> {
                detail.show(getString(R.string.androidVpnBlocked))
                detail.setTextColor(getColor(R.color.warn))
                more = R.string.androidVpnSettings
            }
            vpnDenied && off -> {
                detail.show(getString(R.string.androidVpnDeniedHere))
                detail.setTextColor(getColor(R.color.warn))
            }
            // The user's own server (Settings, Advanced) is not carrying
            // connections: said first, it is why nothing opens.
            on && Protection.ownServerDown != null -> {
                val (server, why) = Protection.ownServerDown ?: ("" to "")
                val path = listOf(R.string.navSettings, R.string.androidAdvanced, R.string.ownServer).joinToString(
                    if (resources.configuration.layoutDirection == View.LAYOUT_DIRECTION_RTL) " ← " else " → ",
                ) { getString(it) }
                detail.show(text(R.string.ownServerDownBody, "server" to server, "why" to getString(OwnServer.whyRes(why)), "path" to path))
                detail.setTextColor(getColor(R.color.warn))
            }
            // Only the country's own network answers: a shutdown, which no
            // app gets past; where to read what can still help.
            on && Protection.national != null -> {
                detail.show(getString(R.string.nationalOnlyBody))
                detail.setTextColor(getColor(R.color.warn))
                more = R.string.nationalOnlyHelp
            }
            on && Protection.troubleRes != 0 -> {
                detail.show(getString(Protection.troubleRes))
                detail.setTextColor(getColor(R.color.warn))
            }
            // Proxy only and no network sent to it: no app but one set up by
            // hand goes through, so a user who only knows the big button got
            // nothing (an Iranian report: "how do I open YouTube with it?").
            // Said plainly, with VPN mode a tap away.
            proxyIdle -> {
                detail.show(text(R.string.androidProxyIdleVpn, "port" to Protection.socksPort))
                detail.setTextColor(getColor(R.color.warn))
                more = R.string.androidUseVpnMode
            }
            error != 0 && off -> {
                // In the user's language, as the window says it (no "open
                // Shroudly" here); the technical words behind "Details".
                detail.show(getString(here(error)))
                detail.setTextColor(getColor(R.color.warn))
                if (Protection.errorDetail != null) more = R.string.androidDetails
            }
            // Turned off under "Block connections without VPN": no app has
            // internet now, which is not what "off" means anywhere else.
            off && Usage.lockdown(this) && !AppSettings.proxyOnly(this) -> {
                detail.show(getString(R.string.androidLockdownStop))
                detail.setTextColor(getColor(R.color.warn))
            }
            // Working through the user's own server: the address sites see
            // (issue #66), so no site has to be opened to check.
            on && !proxyIdle && Protection.ownServerExit != null -> {
                detail.show(text(R.string.ownServerExit, "ip" to OwnServer.withPlace(Protection.ownServerExit ?: "", Protection.ownServerExitCc, resources.configuration.locales[0])))
                detail.setTextColor(getColor(R.color.text_dim))
            }
            // Apps' lookups go around the tunnel (DnsNotice): what to turn off.
            on && !proxyIdle && !Protection.proxyOnly && Protection.dnsAround -> {
                detail.show(getString(R.string.dnsAroundAndroid))
                detail.setTextColor(getColor(R.color.warn))
            }
            // Just started: an app that was open before may hold its old
            // connections; said for the first two minutes.
            on && !proxyIdle && !Protection.proxyOnly && Protection.startedAt > 0 &&
                android.os.SystemClock.elapsedRealtime() - Protection.startedAt < 120_000 -> {
                detail.show(getString(R.string.reopenAppsHint))
                detail.setTextColor(getColor(R.color.text_dim))
            }
            // The last way out (TorRoute) at work: connecting, carrying sites
            // nothing else opened, or not getting through.
            on && !proxyIdle && !Protection.proxyOnly && TorRoute.state != "off" -> {
                detail.show(when (TorRoute.state) {
                    "ready" -> getString(R.string.lastResortReady)
                    "failed" -> getString(R.string.lastResortFailed)
                    else -> text(R.string.lastResortStarting, "progress" to TorRoute.progress)
                })
                detail.setTextColor(getColor(if (TorRoute.state == "failed") R.color.warn else R.color.text_dim))
            }
            else -> {
                detail.show(when {
                    // Starting or stopping: nothing that says otherwise.
                    busy -> ""
                    !on -> getString(R.string.androidOffHint)
                    // Proxy only: where apps are to be pointed.
                    Protection.proxyOnly -> ProxyPort.onText(this, Protection.socksPort)
                    // What VPN mode covers, when that is not simply every app
                    // (only some, some skipped, the work profile, the
                    // technique off); the numbers are in the tiles under it.
                    else -> coverage.takeIf { it != getString(R.string.androidAllApps) } ?: ""
                })
                detail.setTextColor(getColor(R.color.text_dim))
            }
        }
        detail.visibility = if (detail.text.isNullOrEmpty()) View.GONE else View.VISIBLE
        detailMore.visibility = if (more != 0) View.VISIBLE else View.GONE
        if (more != 0 && detailMore.tag != more) {
            detailMore.tag = more
            detailMore.setText(more)
            detailMore.setOnClickListener {
                when (more) {
                    R.string.androidVpnSettings -> openVpnSettings()
                    R.string.androidWifiSettings -> openWifiSettings(this)
                    R.string.androidUseVpnMode -> useVpnMode()
                    R.string.nationalOnlyHelp -> open(NationalNet.guideUrl(resources.configuration.locales[0].language))
                    else -> showDetail()
                }
            }
        }

        val tv = Tv.isTv(this)
        // On a low screen (a TV) a message takes the numbers' place, or Stop went under the bar; Stats has them.
        val room = detail.visibility != View.VISIBLE || resources.configuration.screenHeightDp >= LOW_DP
        renderTiles(on && !proxyIdle && !busy && room)
        renderNet()
        renderHome(on, busy, on && !problem)
        renderChips()
        if (!tv && lastFelt != null && lastFelt != Protection.state && (on || Protection.state == Protection.State.OFF)) {
            toggle.performHapticFeedback(
                if (android.os.Build.VERSION.SDK_INT >= 30) {
                    if (on) android.view.HapticFeedbackConstants.CONFIRM else android.view.HapticFeedbackConstants.REJECT
                } else android.view.HapticFeedbackConstants.VIRTUAL_KEY,
            )
        }
        lastFelt = Protection.state
        // Start filled in the accent, Stop quieter once on (as the desktop).
        hintLabel.show(getString(when (st) {
            Protection.State.STARTING -> R.string.starting
            Protection.State.STOPPING -> R.string.stopping
            Protection.State.ON -> R.string.powerStop
            Protection.State.OFF -> R.string.powerStart
        }))
        if (toggle.tag != on) {
            toggle.tag = on
            // Straight over the map (a tablet) the quiet one is a pane too.
            if (on && strip != null && Glass.on(this)) toggle.background = Glass.pane(this, 11f)
            else toggle.setBackgroundResource(if (on) R.drawable.button_ghost else R.drawable.button_accent)
            val onButton = getColor(if (on) R.color.text else R.color.on_accent)
            hintLabel.setTextColor(onButton)
            findViewById<android.widget.ImageView>(R.id.hintIcon).imageTintList = android.content.res.ColorStateList.valueOf(onButton)
        }
        toggle.alpha = if (busy) 0.6f else 1f
        Chrome.updatePill(this, pill)
        if (tab == Chrome.Tab.LOGS) renderLogs()
        if (tab == Chrome.Tab.ROUTES) routesPage.render()

        val s = Protection.stats
        if (on && s != null) {
            val n = NumberFormat.getIntegerInstance()
            // Active now, and the session's total under it.
            connections.show(n.format(s.connsActive))
            val total = text(R.string.totalCount, "count" to n.format(s.connsTotal))
            connectionsTotal.show(total)
            // With "Block ads and trackers": its own row, as on the desktop.
            findViewById<View>(R.id.adsTile).visibility = if (s.blocked > 0) View.VISIBLE else View.GONE
            if (s.blocked > 0) findViewById<TextView>(R.id.adsBlocked).show(n.format(s.blocked))
            bypassed.show(n.format(s.desync))
            transferred.show(Format.bytes(s.bytesUp + s.bytesDown))
            uptime.show(Format.duration(android.os.SystemClock.elapsedRealtime() - Protection.startedAt))
            // The speeds: what the counters grew by since the last look.
            val now = android.os.SystemClock.elapsedRealtime()
            if (rateBytes[0] < 0) {
                rateBytes = longArrayOf(s.bytesDown, s.bytesUp)
                rateAt = now
                rateDown.show("0 B/s")
                rateUp.show("0 B/s")
            } else if (now - rateAt >= 900) {
                val dt = (now - rateAt) / 1000f
                val down = maxOf(0L, s.bytesDown - rateBytes[0]) / dt
                val up = maxOf(0L, s.bytesUp - rateBytes[1]) / dt
                rateBytes = longArrayOf(s.bytesDown, s.bytesUp)
                rateAt = now
                rateDown.show("${Format.bytes(down.toLong())}/s")
                rateUp.show("${Format.bytes(up.toLong())}/s")
                sparkDown.push(down)
                sparkUp.push(up)
            }
            statsHint.visibility = View.GONE
            // The live total this phone is counted in ("Count me in", Settings).
            val online = OnlineCount.online()
            if (online != null) onlineNow.show(n.format(online))
            // The map has only those whose copy says its country (2.7.16 and
            // later): fewer than the total, and said so under it.
            val shown = onMap
            val fewer = online != null && shown != null && shown < online
            if (fewer) onlineOnMap.show(text(R.string.onlineOnMap, "count" to n.format(shown)))
            onlineOnMap.visibility = if (fewer) View.VISIBLE else View.GONE
            onlineCard.visibility = if (online != null) View.VISIBLE else View.GONE
        } else {
            // Set only when it changes: the window redraws every second, and a
            // text set again is announced to accessibility services again.
            for (v in listOf(connections, bypassed, transferred, uptime)) v.show("–")
            rateDown.show("0 B/s")
            rateUp.show("0 B/s")
            if (rateBytes[0] >= 0) {
                rateBytes = longArrayOf(-1, -1)
                sparkDown.clear()
                sparkUp.clear()
            }
            onlineCard.visibility = View.GONE
            connectionsTotal.show(text(R.string.totalCount, "count" to "–"))
            // "Start protection to see live traffic": while it is off, not
            // while it starts or stops.
            statsHint.visibility = if (off) View.VISIBLE else View.GONE
        }
        renderWide(on && !problem)
        renderSpeed()
    }

    /* ── a tablet's Protection page (Wide) ─────────────────────────────── */

    private var strip: StatusStrip? = null
    private var sites: SitesPanel? = null

    /* As the desktop's wide window: the sites at the side, over the map the
     * place, the state and the one button, how it is going along the bottom.
     * The views are the phone's own, put elsewhere: what fills them stays. */
    private fun wideHome() {
        val d = resources.displayMetrics.density
        fun dp(v: Float) = (v * d).toInt()
        val match = android.view.ViewGroup.LayoutParams.MATCH_PARENT
        val wrap = android.view.ViewGroup.LayoutParams.WRAP_CONTENT
        val page = findViewById<View>(R.id.pageHost)
        val around = page.parent as android.widget.LinearLayout
        val at = around.indexOfChild(page)
        val size = page.layoutParams
        around.removeView(page)
        val row = android.widget.LinearLayout(this).apply { orientation = android.widget.LinearLayout.HORIZONTAL }
        val panel = SitesPanel(this)
        sites = panel
        row.addView(panel, android.widget.LinearLayout.LayoutParams(dp(300f), match))
        row.addView(page, android.widget.LinearLayout.LayoutParams(0, match, 1f))
        around.addView(row, at, size)

        val home = findViewById<android.widget.LinearLayout>(R.id.pageHome)
        // The cards that have something to say: not as wide as the map.
        for (i in 0 until home.childCount) home.getChildAt(i).let { if (it.id != R.id.homeSpace) it.layoutParams = it.layoutParams.apply { width = dp(520f) } }
        for (id in intArrayOf(R.id.statusCard, R.id.homeCard)) findViewById<View>(id).visibility = View.GONE
        val head = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            gravity = android.view.Gravity.CENTER_HORIZONTAL
        }
        for (v in listOf(homePlace, status, detail, detailMore, toggle)) (v.parent as android.view.ViewGroup).removeView(v)
        homePlace.textSize = 22f
        homePlace.gravity = android.view.Gravity.CENTER
        status.setPadding(0, dp(6f), 0, dp(6f))
        status.textSize = 14f
        toggle.minimumHeight = dp(48f)
        toggle.setPadding(dp(26f), 0, dp(26f), 0)
        for (v in listOf(homePlace, status, detail, detailMore, toggle)) head.addView(v, android.widget.LinearLayout.LayoutParams(wrap, wrap).apply { if (v === toggle) topMargin = dp(6f) })
        home.addView(head, 0, android.widget.LinearLayout.LayoutParams(dp(520f), wrap))
        strip = StatusStrip(this).also { it.visibility = View.GONE; home.addView(it, android.widget.LinearLayout.LayoutParams(match, wrap)) }
        homeMap.zoom = 3.4f
    }

    /* The glass look (Glass.kt): the map under the whole window, the page
     * and what is around it floating over it. */
    private fun glassFrame(): Boolean {
        val rail = Wide.rail(this)
        val bottom = findViewById<View>(R.id.bottomHost)
        val done = Glass.float(this, findViewById(R.id.frame), findViewById(R.id.root), if (rail) null else bottom, listOfNotNull(if (rail) bottom else null, sites))
        if (!done) return false
        if (!rail) {
            val page = findViewById<ScrollView>(R.id.root)
            page.setOnScrollChangeListener { _, _, _, _, _ -> shadeBar() }
            val laid = View.OnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> shadeBar() }
            page.addOnLayoutChangeListener(laid)
            page.getChildAt(0).addOnLayoutChangeListener(laid)
        }
        (homeMap.parent as android.view.ViewGroup).removeView(homeMap)
        val all = findViewById<View>(R.id.frame).parent as android.view.ViewGroup
        all.addView(homeMap, 0, android.view.ViewGroup.LayoutParams(android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.MATCH_PARENT))
        // The middle of what is free is the map's middle.
        homeMap.free = findViewById(R.id.pageHost)
        return true
    }

    /* What lies over the map: the countries' names keep clear of it. */
    private fun overMap() {
        homeMap.over = listOfNotNull<View>(
            findViewById(R.id.statusCard), findViewById(R.id.homeCard), findViewById(R.id.homeChips), findViewById(R.id.notice), findViewById(R.id.torAskCard),
            findViewById(R.id.liteOfferCard), findViewById(R.id.update), findViewById(R.id.support), findViewById(R.id.helpCard), findViewById(R.id.storeCard), findViewById(R.id.bottomHost),
            homePlace, status, detail, toggle, strip, sites,
        )
    }

    private fun renderWide(working: Boolean) {
        val strip = strip ?: return
        if (tab == Chrome.Tab.PROTECTION) sites?.render()
        strip.visibility = if (working) View.VISIBLE else View.GONE
        if (!working) return
        val loc = resources.configuration.locales[0]
        val s = Protection.stats
        strip.show(
            if (Protection.startedAt > 0) Format.spoken(SystemClock.elapsedRealtime() - Protection.startedAt, loc) else "–",
            NumberFormat.getIntegerInstance(loc).format(Protection.openedCount),
            Protection.ownServerExit ?: getString(R.string.yourOwnIp),
            Protection.lastOpened?.technique?.takeIf { it.isNotEmpty() } ?: "—",
            Format.bytes((s?.bytesUp ?: 0L) + (s?.bytesDown ?: 0L), loc),
            rateDown.text, rateUp.text,
        )
    }

    /* The page lies over the map and took every touch: one that starts
     * beside the cards and buttons moves the map instead, where the whole
     * page fits the screen (else it scrolls the page, as before). */
    private var mapHeld = false
    @android.annotation.SuppressLint("ClickableViewAccessibility")
    private fun mapTouch() {
        val page = findViewById<ScrollView>(R.id.root)
        page.setOnTouchListener { _, ev ->
            if (ev.actionMasked == android.view.MotionEvent.ACTION_DOWN)
                // (canScrollVertically leaves the page's padding out: under the glass look's
                // bar there was a button to scroll to, and the map moved instead.)
                mapHeld = tab == Chrome.Tab.PROTECTION && page.scrollY == 0 &&
                    page.getChildAt(0).height <= page.height - page.paddingTop - page.paddingBottom
            if (!mapHeld) return@setOnTouchListener false
            // In the map's own coordinates (under the whole window in the glass look).
            val a = IntArray(2); val b = IntArray(2)
            page.getLocationInWindow(a); homeMap.getLocationInWindow(b)
            val own = android.view.MotionEvent.obtain(ev)
            own.offsetLocation((a[0] - b[0]).toFloat(), (a[1] - b[1]).toFloat())
            homeMap.onTouchEvent(own).also { own.recycle() }
        }
    }

    /* While it works, three numbers that move, as on the desktop: blocked
     * sites opened, how long it has been on, the traffic it carried. */
    private val tileValues = arrayOfNulls<TextView>(3)
    private fun renderTiles(working: Boolean) {
        val box = findViewById<android.widget.LinearLayout>(R.id.homeTiles)
        box.visibility = if (working) View.VISIBLE else View.GONE
        if (!working) return
        if (box.childCount == 0) {
            listOf(R.string.homeSitesOpened, R.string.uptime, R.string.dataTransferred).forEachIndexed { i, label ->
                val col = android.widget.LinearLayout(this).apply {
                    orientation = android.widget.LinearLayout.VERTICAL
                    gravity = android.view.Gravity.CENTER_HORIZONTAL
                }
                val v = TextView(this).apply {
                    textSize = 17f; maxLines = 1; gravity = android.view.Gravity.CENTER
                    typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
                    setTextColor(getColor(R.color.text)); textDirection = View.TEXT_DIRECTION_FIRST_STRONG
                }
                val l = TextView(this).apply {
                    textSize = 12f; gravity = android.view.Gravity.CENTER
                    setTextColor(getColor(R.color.text_dim)); setText(label)
                    setPadding(0, (3 * resources.displayMetrics.density).toInt(), 0, 0)
                }
                col.addView(v); col.addView(l)
                box.addView(col, android.widget.LinearLayout.LayoutParams(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                tileValues[i] = v
            }
        }
        val loc = resources.configuration.locales[0]
        val s = Protection.stats
        tileValues[0]?.show(NumberFormat.getIntegerInstance(loc).format(Protection.openedCount))
        tileValues[1]?.show(if (Protection.startedAt > 0) Format.spoken(SystemClock.elapsedRealtime() - Protection.startedAt, loc) else "–")
        tileValues[2]?.show(Format.bytes((s?.bytesUp ?: 0L) + (s?.bytesDown ?: 0L), loc))
    }

    /* Under them how fast it goes now, as Stats says it (the wide page has
     * it in its strip). Each arrow is part of its text: beside the number
     * however wide the half it stands in. */
    private fun renderSpeed() {
        val box = findViewById<View>(R.id.homeSpeed)
        box.visibility = findViewById<View>(R.id.homeTiles).visibility
        if (box.visibility != View.VISIBLE) return
        fun put(id: Int, arrow: String, color: Int, name: Int, rate: CharSequence) {
            val v = findViewById<TextView>(id)
            // (Isolated, left to right: the arrow stays before "1.2 MB/s" in every language.)
            val s = "\u2066$arrow $rate\u2069"
            if (v.text.toString() == s) return
            v.text = android.text.SpannableString(s).apply {
                setSpan(android.text.style.ForegroundColorSpan(color), 1, 1 + arrow.length, android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
            v.contentDescription = "${getString(name)}: $rate"
        }
        put(R.id.homeDown, "↓", Accent.color(this, R.attr.accentLight), R.string.download, rateDown.text)
        put(R.id.homeUp, "↑", getColor(R.color.ok), R.string.upload, rateUp.text)
    }

    /* The network on top of the page: Wi-Fi, mobile data or wired. */
    private fun renderNet() {
        val kind = try {
            val cm = getSystemService(android.net.ConnectivityManager::class.java)
            val caps = cm?.getNetworkCapabilities(cm.activeNetwork)
            when {
                caps == null -> null
                caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI) -> "Wi-Fi"
                caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_CELLULAR) -> getString(R.string.netMobile)
                caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET) -> getString(R.string.netWired)
                else -> null
            }
        } catch (_: Exception) { null }
        netKind = kind
    }

    /* The card at the bottom and the map behind (the map design): where
     * sites open from (the phone's country, or the own server's while it
     * carries the traffic), the network, the technique and the time on. */
    private fun renderHome(on: Boolean, busy: Boolean, working: Boolean) {
        val loc = resources.configuration.locales[0]
        val here = Country.here(this)
        val exitCc = if (working) Protection.ownServerExitCc?.takeIf { it.length == 2 } else null
        val exitIp = if (working) Protection.ownServerExit else null
        val from = exitCc ?: here
        homeCardLabel.show(getString(if (on) R.string.sitesOpenFrom else R.string.youAreIn))
        val name = Country.name(from, loc) ?: getString(R.string.unknownPlace)
        val people = homeMap.countIn(from)
        val where = Country.flag(from)?.let { "$it  $name" } ?: name
        val key = "$where $people"
        // How many are open there now, in green beside the country.
        if (homePlace.tag != key) {
            homePlace.tag = key
            homePlace.text = if (people == null) where else android.text.SpannableStringBuilder(where).append("  ").also {
                val at = it.length
                it.append(NumberFormat.getIntegerInstance(loc).format(people))
                it.setSpan(CountBadge(getColor(R.color.ok), getColor(R.color.ok_soft), resources.displayMetrics.density), at, it.length, android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
        }
        val technique = if (working && exitIp == null) Protection.lastOpened?.technique?.takeIf { it.isNotEmpty() } else null
        val time = if (working && Protection.startedAt > 0) Format.spoken(SystemClock.elapsedRealtime() - Protection.startedAt, loc) else null
        // (Marked right to left between the parts there: "tlsrec · 42" was read as one.)
        val dot = if (resources.configuration.layoutDirection == View.LAYOUT_DIRECTION_RTL) "\u200F · \u200F" else " · "
        homeNet.show(listOfNotNull(exitIp, netKind, technique, time).joinToString(dot))
        homeNet.visibility = if (homeNet.text.isNullOrEmpty()) View.GONE else View.VISIBLE
        val tone = if (working) WorldMap.Tone.ON else if (on && !busy) WorldMap.Tone.WARN else WorldMap.Tone.OFF
        homeMap.show(here, OnlineCount.place(this), exitCc, tone, here?.let { text(R.string.mapAria, "country" to (Country.name(it, loc) ?: it)) } ?: getString(R.string.mapAriaWorld))
    }

    /* The quick switches under the cards, as the desktop's chips: ads and
     * trackers (the copy from GitHub, AdBlock.offered) and the last way out
     * (not in the lite APK, which has no Tor: TorRoute.bundled). */
    private fun renderChips() {
        val box = findViewById<android.widget.LinearLayout>(R.id.homeChips)
        // On a tablet's rail (Rail) instead.
        val want = if (Wide.rail(this)) emptyList() else QuickModes.list(this)
        box.visibility = if (want.isEmpty()) View.GONE else View.VISIBLE
        val key = want.joinToString { "${it.id}${it.on}" }
        if (box.tag == key) return
        box.tag = key
        box.removeAllViews()
        val dp = resources.displayMetrics.density
        for (m in want) {
            val chipOn = m.on
            val c = if (chipOn) Accent.color(this, R.attr.accentLight) else getColor(R.color.text_dim)
            box.addView(TextView(this).apply {
                setText(m.label)
                textSize = 13f
                typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
                setTextColor(c)
                gravity = android.view.Gravity.CENTER
                minHeight = (40 * dp).toInt()
                setPadding((14 * dp).toInt(), 0, (14 * dp).toInt(), 0)
                // Over the map: a whole card (or a pane) under the wash.
                background = Glass.pane(this@MainActivity, 100f, if (chipOn) (c and 0x00FFFFFF) or 0x24000000 else 0,
                    if (chipOn) (c and 0x00FFFFFF) or 0x55000000 else if (Glass.on(this@MainActivity)) 0 else getColor(R.color.line_strong))
                val icon = getDrawable(m.icon)?.mutate()?.apply {
                    val px = (15 * dp).toInt(); setBounds(0, 0, px, px); setTint(c)
                }
                setCompoundDrawablesRelative(icon, null, null, null)
                compoundDrawablePadding = (6 * dp).toInt()
                isClickable = true
                isFocusable = true
                QuickModes.asSwitch(this, chipOn)
                setOnClickListener { QuickModes.flip(this@MainActivity, m); render() }
            }, android.widget.LinearLayout.LayoutParams(android.view.ViewGroup.LayoutParams.WRAP_CONTENT, android.view.ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                marginStart = (4 * dp).toInt(); marginEnd = (4 * dp).toInt()
            })
        }
    }

    /* The store card (StoreCards), once a run at most: only after the other
     * cards have had their say, and never beside one of them. */
    private fun showStoreCard(working: Boolean) {
        if (storeShown != null) return
        // Asked for from the suggestion's notification: already counted then.
        storeAsked?.let { storeAsked = null; putStoreCard(it); return }
        if (StoreCards.promptedThisRun || !working) return
        if (SystemClock.uptimeMillis() - startedAt < STORE_CARD_AFTER_MS) return
        if (listOf(notice, update, support, helpCard).any { it.visibility == View.VISIBLE }) return
        val now = System.currentTimeMillis()
        val live = Stores.playHere(this, now, country)
        val rate = StoreCards.load(this, StoreCards.RATE, now)
        val move = StoreCards.load(this, StoreCards.MOVE, now)
        when {
            StoreCards.rateDue(fromPlay, live, working, installedAt, workedDays, rate, now) -> {
                StoreCards.save(this, StoreCards.RATE, StoreCards.rateShown(rate, now))
                ShroudlyVpnService.log("Asking for a rating on Google Play (${rate.shown + 1}. time)")
                putStoreCard(StoreCards.RATE)
            }
            StoreCards.moveDue(fromPlay, live, playStore, working, AdBlock.enabled(this), installedAt, workedDays, move, now) -> {
                StoreCards.save(this, StoreCards.MOVE, StoreCards.moveShown(move, now))
                ShroudlyVpnService.log("Suggesting the copy from Google Play (${move.shown + 1}. time)")
                putStoreCard(StoreCards.MOVE)
            }
            else -> return
        }
        StoreCards.promptedThisRun = true
    }

    private fun putStoreCard(key: String) {
        val rate = key == StoreCards.RATE
        storeShown = key
        findViewById<ImageView>(R.id.storeIcon).setImageResource(if (rate) R.drawable.ic_star else R.drawable.ic_download)
        findViewById<TextView>(R.id.storeTitle).setText(if (rate) R.string.androidRateTitle else R.string.androidMoveTitle)
        findViewById<TextView>(R.id.storeText).setText(if (rate) R.string.androidRateBody else R.string.androidMoveBody)
        findViewById<Button>(R.id.storeOpen).setText(if (rate) R.string.androidRateOpen else R.string.androidMoveOpen)
        storeCard.visibility = View.VISIBLE
    }

    private fun hideStoreCard() {
        storeShown = null
        storeCard.visibility = View.GONE
    }

    /* A reason as the window says it: the notice's own words tell the user
     * to open Shroudly, where they already are. */
    private fun here(res: Int) = when (res) {
        R.string.androidProtectionLost -> R.string.androidProtectionLostHere
        R.string.androidProxyOnlyLost -> R.string.androidProxyOnlyLostHere
        R.string.androidNoInternet -> R.string.androidNoInternetHere
        R.string.androidVpnDenied -> R.string.androidVpnDeniedHere
        else -> res
    }

    /* Proxy only: whether a network's proxy is set to its port, off the main
     * thread (ProxyCheck asks Android about every network). */
    private fun checkProxyUse() {
        if (Protection.state != Protection.State.ON || !Protection.proxyOnly) {
            proxySet = null
            return
        }
        if (proxyChecking) return
        val port = Protection.socksPort
        proxyChecking = true
        Thread({
            val set = try { ProxyCheck.pointsAt(this, port) != null } catch (_: Exception) { null }
            main.post {
                proxyChecking = false
                if (set != proxySet) { proxySet = set; render() }
            }
        }, "proxy-use").apply { isDaemon = true }.start()
    }

    /* ── about and updates ─────────────────────────────────────────────── */

    private fun checkForUpdate() {
        if (checking) return
        checking = true
        val port = Protection.socksPort
        val auth = Protection.socksAuth
        Thread({
            val offer = try {
                UpdateCheck.check(applicationContext, port, auth)
            } catch (e: Exception) {
                ShroudlyVpnService.log("Update check failed: ${e.message}")
                checking = false
                main.post { popups(asked = false) }
                return@Thread
            }
            checking = false
            main.post { if (!isDestroyed) { showUpdate(offer); popups(asked = true) } }
        }, "update-check").apply { isDaemon = true }.start()
    }

    private fun showUpdate(offer: UpdateCheck.Offer?) {
        if (offer == null) {
            update.visibility = View.GONE
            return
        }
        updateUrl = offer.url
        updateVersion = offer.version
        // Seen here: no notification for it as well (ApkUpdates.look).
        ApkUpdates.seen(this, offer.version)
        showApkUpdate()
        update.visibility = View.VISIBLE
    }

    /* The APK from GitHub: downloaded and installed here (ApkUpdates), or
     * where this build cannot, its page opened. */
    private fun updateApk(again: Boolean = false) {
        val url = updateUrl ?: return
        val version = updateVersion ?: return
        if (again && ApkUpdates.available(this)) ApkUpdates.start(this, version, url)
        else if (ApkUpdates.available(this) && ApkUpdates.now?.let { it.version == version && it.stage == ApkUpdates.Stage.FAILED } != true) {
            ApkUpdates.start(this, version, url)
        } else {
            open(if (ApkUpdates.now?.stage == ApkUpdates.Stage.FAILED) UpdateCheck.RELEASES_URL else url)
        }
        showApkUpdate()
    }

    /* The card as the APK's own update stands: offered, downloading, with
     * Android's installer, or failed (then the release page, by hand). */
    private fun showApkUpdate() {
        val version = updateVersion ?: return
        val button = findViewById<Button>(R.id.updateOpen)
        val now = ApkUpdates.now?.takeIf { it.version == version }
        when (now?.stage) {
            ApkUpdates.Stage.DOWNLOADING -> updateText.show(text(R.string.updDownloading, "version" to version, "percent" to now.percent))
            ApkUpdates.Stage.WAITING -> updateText.show(text(R.string.updReady, "version" to version))
            ApkUpdates.Stage.FAILED -> updateText.show(getString(now.failed))
            null -> updateText.show(text(R.string.updAvailable, "version" to version))
        }
        val label = if (now?.stage == ApkUpdates.Stage.FAILED || !ApkUpdates.available(this)) R.string.androidDownloadApk else R.string.updDownload
        if (button.tag != label) { button.tag = label; button.setText(label) }
        button.visibility = if (now?.stage == ApkUpdates.Stage.DOWNLOADING || now?.stage == ApkUpdates.Stage.WAITING) View.GONE else View.VISIBLE
    }

    /* A copy Google Play updates: the APK's card, with Play behind its button. */
    private fun showPlayUpdate(card: PlayUpdatePolicy.Card?) {
        playCard = card
        popups(asked = false)
        if (card == null) { update.visibility = View.GONE; return }
        val button = findViewById<Button>(R.id.updateOpen)
        when (card.stage) {
            PlayUpdatePolicy.Stage.AVAILABLE -> {
                updateText.show(text(if (card.urgent) R.string.androidUpdateImportant else R.string.updAvailable, "version" to card.version))
                button.setText(R.string.updDownload)
                button.setOnClickListener { PlayUpdates.offer(this) }
            }
            PlayUpdatePolicy.Stage.DOWNLOADING ->
                updateText.show(text(R.string.updDownloading, "version" to card.version, "percent" to card.percent))
            PlayUpdatePolicy.Stage.READY -> {
                updateText.show(text(R.string.updReady, "version" to card.version))
                button.setText(R.string.updRestartNow)
                button.setOnClickListener { PlayUpdates.install(this) }
            }
        }
        button.visibility = if (card.stage == PlayUpdatePolicy.Stage.DOWNLOADING) View.GONE else View.VISIBLE
        update.visibility = View.VISIBLE
    }

    /* ── battery and logs ──────────────────────────────────────────────── */

    /* Asked each time the window comes back: the user may just have changed
     * the setting. */
    /* A network's proxy pointing at a proxy on this phone where nothing runs
     * (ProxyCheck): told once a run, with the way to the Wi-Fi settings,
     * where only the user may change it. Where it is Shroudly's own port in
     * Proxy only (ProxyPort), set there for it, the proxy is no leftover:
     * while Shroudly is off (the phone restarted, Android ended it), turning
     * it on is what makes those apps work again; while it is on another
     * port (the one it asked for was held), that port is the one to set. */
    private fun checkNetworkProxy() {
        Thread({
            val dead = try { ProxyCheck.deadLocal(this) } catch (_: Exception) { null } ?: return@Thread
            main.post {
                if (isFinishing || isDestroyed || !deadProxyTold.add(dead)) return@post
                val ours = AppSettings.proxyOnly(this) && ProxyPort.ours(this, dead.substringAfterLast(':').toIntOrNull() ?: 0)
                val st = Protection.state
                // Starting or stopping, or the VPN still on (Proxy only is
                // chosen for the next start): looked at again next time.
                if (ours && st != Protection.State.OFF && !(st == Protection.State.ON && Protection.proxyOnly)) { deadProxyTold.remove(dead); return@post }
                try {
                    val d = AlertDialog.Builder(this)
                    when {
                        ours && st == Protection.State.OFF -> {
                            ShroudlyVpnService.log("A network's proxy points at $dead, Shroudly's own port, while Proxy only is off; apps that use it cannot connect")
                            d.setTitle(R.string.notProtected)
                                .setMessage(text(R.string.androidWifiProxyShroudlyOff, "addr" to dead))
                                .setPositiveButton(R.string.start) { _, _ -> if (Protection.state == Protection.State.OFF) onToggle() }
                                .setNeutralButton(R.string.androidWifiSettings) { _, _ -> openWifiSettings(this) }
                                .setNegativeButton(R.string.updLater, null)
                        }
                        ours -> {
                            ShroudlyVpnService.log("A network's proxy points at $dead, where Shroudly listened before; it is on 127.0.0.1:${Protection.socksPort} now")
                            d.setTitle(R.string.androidWifiProxyDeadTitle)
                                .setMessage(text(R.string.androidWifiProxyOtherPort, "addr" to dead, "port" to Protection.socksPort))
                                .setPositiveButton(R.string.androidWifiSettings) { _, _ -> openWifiSettings(this) }
                                .setNegativeButton(R.string.updLater, null)
                        }
                        else -> {
                            ShroudlyVpnService.log("A network's proxy points at $dead on this phone, where nothing is running; apps that use it cannot connect")
                            d.setTitle(R.string.androidWifiProxyDeadTitle)
                                .setMessage(text(R.string.androidWifiProxyDead, "addr" to dead))
                                .setPositiveButton(R.string.androidWifiSettings) { _, _ -> openWifiSettings(this) }
                                .setNegativeButton(R.string.updLater, null)
                        }
                    }
                    d.show()
                } catch (_: Exception) {}
            }
        }, "proxy-check").apply { isDaemon = true }.start()
    }

    /* One notice at most, the one that matters most: battery settings that
     * may stop protection in the background (Diagnostics.batteryDue), else
     * notifications turned off, so that protection stopping is never said
     * (notificationsDue). Each with its one way to fix it and "Not now";
     * neither on a new install's first screen. */
    @SuppressLint("SetTextI18n")
    private fun showNotice() {
        val now = System.currentTimeMillis()
        val ui = getSharedPreferences("ui", MODE_PRIVATE)
        val days = Usage.days(this)
        val b = Diagnostics.battery(this)
        val endedAt = Usage.endedByAndroidAt(this)
        val lately = Diagnostics.endedLately(endedAt, now)
        val battery = Diagnostics.batteryDue(Diagnostics.batteryHint(b, Build.MANUFACTURER, Build.BRAND, lately),
            days, ui.getLong(KEY_BATTERY_LATER, 0), endedAt, now)
        val notifications = Diagnostics.notificationsDue(notificationsEnabled(), days, ui.getLong(KEY_NOTIFICATIONS_LATER, 0), now)
        noticeShown = when {
            battery -> R.string.androidBatterySettings
            notifications -> R.string.showNotifications
            else -> 0
        }
        notice.visibility = if (noticeShown != 0) View.VISIBLE else View.GONE
        if (noticeShown == 0) return
        if (battery) {
            // The steps for the screen it opens, where the setting is not
            // the first thing in sight.
            // Android's own setting already right: the maker's manager ended
            // it anyway; its own setting, for this maker.
            noticeText.text = if (b.unrestricted && !b.backgroundRestricted) {
                getString(R.string.androidMakerKills) + "\n" + getString(when (Diagnostics.makerFamily(Build.MANUFACTURER, Build.BRAND)) {
                    "vivo" -> R.string.androidMakerVivo
                    "xiaomi" -> R.string.androidMakerXiaomi
                    "huawei" -> R.string.androidMakerHuawei
                    "samsung" -> R.string.androidMakerSamsung
                    "oppo" -> R.string.androidMakerOppo
                    else -> R.string.androidMakerOther
                })
            } else getString(R.string.androidBatteryHint) + "\n" + getString(R.string.androidBatterySteps)
            noticeIcon.setImageResource(R.drawable.ic_battery)
        } else {
            noticeText.setText(R.string.androidNotificationsOff)
            noticeIcon.setImageResource(R.drawable.ic_bell_off)
        }
        noticeOpen.setText(noticeShown)
    }

    private fun notificationsEnabled(): Boolean =
        try { getSystemService(android.app.NotificationManager::class.java)?.areNotificationsEnabled() != false } catch (_: Exception) { true }

    /* Android 13+ asks again while it still may (it lets an app ask twice);
     * after that, and before 13, Shroudly's page in Android's notification
     * settings. */
    private fun openNotificationSettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
            shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)
        ) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST_NOTIFICATIONS_AGAIN)
            return
        }
        val page = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
        try {
            startActivity(page)
        } catch (_: ActivityNotFoundException) {
            try { startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null))) } catch (_: ActivityNotFoundException) {}
        }
    }

    /* The app's own page in Settings: every Android version and every phone
     * maker has its battery setting there ("Battery", "App battery usage",
     * "Battery saver"), where the user can choose no restrictions; the
     * notice says where to look. No permission is needed for it, unlike
     * asking Android to exempt the app directly. */
    private fun openBatterySettings() {
        val details = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null))
        try {
            startActivity(details)
        } catch (_: ActivityNotFoundException) {
            try { startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) } catch (_: ActivityNotFoundException) {}
        }
    }

    /* The recent log and the phone's details, as text the user sends where
     * they choose (Diagnostics). First who to send it to, and that it names
     * the sites Shroudly handled, with the choice to leave them out: a bare
     * share sheet said neither, and a log with someone's browsing could end
     * up in a public issue. */
    /* A tab of the bottom bar: Protection, Stats, Logs and About are pages
     * here; Settings and Follow are screens of their own (Chrome.go). */
    // A sideways swipe goes to the tab beside it (Chrome.Swipe).
    private val swipe by lazy { Chrome.Swipe(this, { tab }) { if (!mapHeld) showTab(it) } }

    /* Back from About goes to Settings, where its row is; from another
     * tab's page to Protection; from Protection, out as usual. */
    // Android 16+ never calls this for a back gesture: BackHome's callback,
    // registered while another tab is shown, does the same there.
    @Deprecated("Activity's own; the window has no AndroidX dispatcher")
    @Suppress("DEPRECATION", "GestureBackNavigation")
    override fun onBackPressed() {
        if (tab == Chrome.Tab.PROTECTION) super.onBackPressed() else onBackPressedHere()
    }

    private fun onBackPressedHere() {
        when (tab) {
            Chrome.Tab.ABOUT -> if (Wide.rail(this)) showTab(Chrome.Tab.PROTECTION) else Chrome.go(this, Chrome.Tab.SETTINGS)
            Chrome.Tab.PROTECTION -> Unit
            else -> showTab(Chrome.Tab.PROTECTION)
        }
    }

    override fun dispatchTouchEvent(ev: android.view.MotionEvent): Boolean {
        if (ev.actionMasked == android.view.MotionEvent.ACTION_DOWN) mapHeld = false
        swipe.feed(ev)
        return super.dispatchTouchEvent(ev)
    }

    /* Behind the tab bar of the glass look the page fades out. Not over
     * Protection's map, unless the page is longer than the screen and passes
     * under the bar (a small phone with a card open): its words met the line
     * below the bar. The map clears again as the page's end comes up. */
    private fun shadeBar() {
        val shade = findViewById<View>(R.id.bottomHost).background ?: return
        if (Wide.rail(this) || !Glass.on(this)) return
        val page = findViewById<ScrollView>(R.id.root)
        val below = page.getChildAt(0).height + page.paddingTop + page.paddingBottom - page.height - page.scrollY
        shade.alpha = if (tab != Chrome.Tab.PROTECTION) 255 else (below * 255f / (24 * resources.displayMetrics.density)).toInt().coerceIn(0, 255)
    }

    private fun showTab(t: Chrome.Tab) {
        if (t == Chrome.Tab.SETTINGS || t == Chrome.Tab.FOLLOW) { Chrome.go(this, t); return }
        // The new page slides in a little from the side it is on.
        val from = Chrome.Tab.values().indexOf(tab)
        val to = Chrome.Tab.values().indexOf(t)
        val page = findViewById<View>(R.id.root)
        if (from != to && android.animation.ValueAnimator.areAnimatorsEnabled()) {
            val rtl = resources.configuration.layoutDirection == View.LAYOUT_DIRECTION_RTL
            val side = (if (to > from) 1 else -1) * (if (rtl) -1 else 1)
            page.translationX = side * 28 * resources.displayMetrics.density
            page.alpha = 0.5f
            page.animate().translationX(0f).alpha(1f).setDuration(200).start()
        }
        tab = t
        findViewById<View>(R.id.pageHome).visibility = if (t == Chrome.Tab.PROTECTION) View.VISIBLE else View.GONE
        // The map behind Protection only; the other pages on the plain background.
        homeMap.visibility = if (t == Chrome.Tab.PROTECTION) View.VISIBLE else View.GONE
        routesPage.view.visibility = if (t == Chrome.Tab.ROUTES) View.VISIBLE else View.GONE
        findViewById<View>(R.id.pageStats).visibility = if (t == Chrome.Tab.STATS) View.VISIBLE else View.GONE
        findViewById<View>(R.id.pageLogs).visibility = if (t == Chrome.Tab.LOGS) View.VISIBLE else View.GONE
        findViewById<View>(R.id.pageAbout).visibility = if (t == Chrome.Tab.ABOUT) View.VISIBLE else View.GONE
        val host = findViewById<android.widget.FrameLayout>(R.id.bottomHost)
        host.removeAllViews()
        if (Wide.rail(this)) host.addView(Rail(this, t) { showTab(it) }, android.widget.FrameLayout.LayoutParams(android.view.ViewGroup.LayoutParams.WRAP_CONTENT, android.view.ViewGroup.LayoutParams.MATCH_PARENT))
        else host.addView(Chrome.bottomBar(this, t) { showTab(it) })
        // In the glass look the page fades out behind the bar (shadeBar).
        if (!Wide.rail(this) && Glass.on(this)) { host.background = Glass.fade(this, top = false); shadeBar() }
        // A tablet's Protection page: the whole width, the sites beside it.
        sites?.visibility = if (t == Chrome.Tab.PROTECTION) View.VISIBLE else View.GONE
        (findViewById<View>(R.id.pageHome).parent as Column).maxWidth = if (strip != null && t == Chrome.Tab.PROTECTION) Int.MAX_VALUE
            else resources.getDimensionPixelSize(R.dimen.content_max_width)
        findViewById<ScrollView>(R.id.root).scrollTo(0, 0)
        if (t == Chrome.Tab.ROUTES) routesPage.render()
        if (t == Chrome.Tab.LOGS) {
            renderLogs()
        }
    }

    /* The Logs page: the app's own log, the last 400 lines, as cards (LogsPage). */
    private fun renderLogs() {
        val lines = AppLog.snapshot(sites = true).takeLast(400)
        logsPage.set(lines)
        findViewById<TextView>(R.id.logsCount).show(text(R.string.logEntries, "count" to lines.size))
    }

    /* Copy and Share, at the top of the Logs page. Both give the same text:
     * which phone, which version, how things stand, then the log. */
    private fun logsButtons() {
        val row = ButtonRow(this)
        val copy = row.label(R.drawable.ic_copy, R.string.copyLogs)
        val done = row.label(R.drawable.ic_check, R.string.logsCopied)
        lateinit var b: Button
        val back = Runnable { b.text = copy }
        b = row.add(copy, true) {
            val text = try { Diagnostics.report(this) } catch (e: Exception) { "Shroudly ${BuildConfig.VERSION_NAME}: no report ($e)" }
            try {
                getSystemService(android.content.ClipboardManager::class.java)
                    ?.setPrimaryClip(android.content.ClipData.newPlainText("Shroudly", Diagnostics.toSend(text)))
                b.text = done
                main.removeCallbacks(back)
                main.postDelayed(back, 2500)
            } catch (e: Exception) { ShroudlyVpnService.log("The log could not be copied: ${e.message}") }
        }
        // As wide as the longer of its two words: nothing moves as it changes.
        val any = View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
        b.minWidth = listOf(done, copy).maxOf { b.text = it; b.measure(any, any); b.measuredWidth }
        b.accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        row.add(row.label(R.drawable.ic_share_accent, R.string.androidShareLogs), false) { shareLogs() }
        findViewById<android.view.ViewGroup>(R.id.logsTop).addView(row)
    }

    private fun shareLogs() {
        try {
            AlertDialog.Builder(this)
                .setTitle(R.string.androidShareLogs)
                .setMessage(R.string.androidShareLogsWho)
                .setPositiveButton(R.string.androidShareLogs) { _, _ -> sendLogs(sites = true) }
                .setNeutralButton(R.string.androidShareLogsNoSites) { _, _ -> sendLogs(sites = false) }
                .setNegativeButton(android.R.string.cancel, null)
                .show()
        } catch (_: Exception) {
            sendLogs(sites = true)
        }
    }

    private fun sendLogs(sites: Boolean) {
        val text = try { Diagnostics.report(this, sites) } catch (e: Exception) { "Shroudly ${BuildConfig.VERSION_NAME}: no report ($e)" }
        val send = Intent(Intent.ACTION_SEND)
            .setType("text/plain")
            .putExtra(Intent.EXTRA_SUBJECT, "Shroudly ${BuildConfig.VERSION_NAME} log")
            .putExtra(Intent.EXTRA_TEXT, Diagnostics.toSend(text))
        try {
            startActivity(Intent.createChooser(send, getString(R.string.androidShareLogs)))
        } catch (_: ActivityNotFoundException) {
        }
    }

    private fun TextView.show(s: CharSequence) {
        if (text.toString() != s.toString()) text = s
    }

    /* What went wrong, in the engine's and Android's own words (English). */
    private fun showDetail() {
        val more = Protection.errorDetail ?: return
        val body = TextView(this).apply {
            text = more
            setTextColor(getColor(R.color.text_dim))
            textSize = 13f
            typeface = Typeface.MONOSPACE
            textDirection = View.TEXT_DIRECTION_LTR
            setTextIsSelectable(true)
            val pad = (20 * resources.displayMetrics.density).toInt()
            setPadding(pad, pad / 2, pad, pad)
        }
        AlertDialog.Builder(this)
            .setTitle(R.string.androidDetails)
            .setView(ScrollView(this).apply { addView(body) })
            .setPositiveButton(android.R.string.ok, null)
            .show()
    }

    @SuppressLint("SetTextI18n")
    private fun showNotices() {
        val notices = resources.openRawResource(R.raw.notices).bufferedReader().use { it.readText() }
        val body = TextView(this).apply {
            text = getString(R.string.openSourceDesc) + "\n\n" + notices
            setTextColor(getColor(R.color.text_dim))
            textSize = 12f
            typeface = Typeface.MONOSPACE
            setTextIsSelectable(true)
            val pad = (20 * resources.displayMetrics.density).toInt()
            setPadding(pad, pad / 2, pad, pad)
        }
        AlertDialog.Builder(this)
            .setTitle(R.string.openSourceTitle)
            .setView(ScrollView(this).apply { addView(body) })
            .setPositiveButton(android.R.string.ok, null)
            .show()
    }

    private fun openSupport() {
        supportDue = false
        support.visibility = View.GONE
        try { Support.show(this) } catch (_: Exception) {}
    }

    private fun open(url: String) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
        } catch (_: ActivityNotFoundException) {
        }
    }
}

/* Android's Wi-Fi settings (any network settings where a phone has none). */
fun openWifiSettings(ctx: android.content.Context) {
    for (action in listOf(Settings.ACTION_WIFI_SETTINGS, Settings.ACTION_WIRELESS_SETTINGS, Settings.ACTION_SETTINGS)) {
        try { ctx.startActivity(Intent(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); return } catch (_: ActivityNotFoundException) {}
    }
}

/* "● 1.840" in a green pill, in a line of text. */
class CountBadge(private val color: Int, private val soft: Int, private val d: Float) : android.text.style.ReplacementSpan() {
    private fun small(p: android.graphics.Paint) = android.graphics.Paint(p).apply {
        textSize = p.textSize * 0.72f
        color = this@CountBadge.color
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        isAntiAlias = true
    }
    override fun getSize(paint: android.graphics.Paint, text: CharSequence, start: Int, end: Int, fm: android.graphics.Paint.FontMetricsInt?): Int {
        // The line's own height is the paint's.
        if (fm != null) paint.getFontMetricsInt(fm)
        return (small(paint).measureText(text, start, end) + 28 * d).toInt()
    }
    override fun draw(c: android.graphics.Canvas, text: CharSequence, start: Int, end: Int, x: Float, top: Int, y: Int, bottom: Int, paint: android.graphics.Paint) {
        val p = small(paint)
        val w = p.measureText(text, start, end)
        val mid = y + (paint.ascent() + paint.descent()) / 2
        val h = (p.descent() - p.ascent()) / 2 + 3 * d
        val fill = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply { color = soft }
        c.drawRoundRect(x, mid - h, x + w + 26 * d, mid + h, h, h, fill)
        fill.color = color
        c.drawCircle(x + 11 * d, mid, 3 * d, fill)
        c.drawText(text, start, end, x + 18 * d, mid - (p.ascent() + p.descent()) / 2, p)
    }
}
