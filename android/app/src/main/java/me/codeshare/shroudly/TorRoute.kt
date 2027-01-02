package me.codeshare.shroudly

import android.content.Context
import android.content.SharedPreferences
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/*
 * The last way out (Settings, "When nothing else works: the Tor network"; on
 * unless the user turns it off), as on the desktop (electron/tor-route.js):
 * Tor, reached through Snowflake, for a connection that nothing else got
 * through. The engine tries every technique first; only a site none of them
 * opened, or whose addresses do not answer at all, goes through Tor
 * (core/src/engine.c, "the last way out", --fallback-file).
 *
 * Tor and lyrebird are the Tor Project's own Android builds (Tor Expert
 * Bundle), put in the app's native library folder at build time
 * (scripts/fetch-tor.js --android) as libtor.so and liblyrebird.so: the one
 * place Android lets an app run programs from. They run as this app, which
 * is left out of its own VPN, so their connections go straight out.
 *
 * Tor starts only when the engine first needs it and stops after IDLE_MS
 * without carrying anything (an idle Tor keeps a volunteer's Snowflake proxy
 * busy for nothing), and with protection.
 */
class TorRoute(private val ctx: Context, private val log: (String) -> Unit, private val onChange: () -> Unit = {}) {
    companion object {
        private const val STALL_MS = 90_000L
        private const val IDLE_MS = 15 * 60_000L
        /* Protection off: Tor is kept this long, so a quick Stop and Start
         * goes on with the Tor that took minutes to get through (an Iranian
         * report: a restart put it back at 10%). */
        const val LINGER_MS = 5 * 60_000L

        /* One Tor for the app, whichever service runs protection (the VPN
         * or proxy only), and kept past a service that stopped (linger). */
        @Volatile private var one: TorRoute? = null
        fun shared(ctx: Context): TorRoute = synchronized(this) {
            one ?: TorRoute(ctx.applicationContext, { ShroudlyVpnService.log(it) }) { Protection.changed() }.also { one = it }
        }
        /* The bridge store has new bridges (BridgeStore.update). */
        fun storeChanged() { one?.storeChangedLocal() }
        /* The scan found bridges that answer here (BridgeScan.scan). */
        fun scanned() { one?.scannedLocal() }
        // Snowflake not through by then: the bridges are scanned.
        private const val SCAN_AFTER_MS = 15_000L
        private const val RETRY_MS = 10 * 60_000L
        private const val PIN_WAIT_MS = 5_000L
        private const val FILE = "tor-route.txt"
        private val TRANSPORTS = listOf("snowflake", "meek", "obfs4", "webtunnel")
        private val LINE = Regex("^[a-z_0-9]+ [^\\r\\n]+$")

        /* The bundle's bridges by transport, well-formed lines only. */
        fun bridgesOf(json: String): Map<String, List<String>> {
            val out = LinkedHashMap<String, List<String>>()
            val o = try { org.json.JSONObject(json).optJSONObject("bridges") } catch (_: Exception) { null } ?: return out
            for (k in TRANSPORTS) {
                val a = o.optJSONArray(k) ?: continue
                val lines = (0 until a.length()).mapNotNull { a.optString(it, null) }.filter { LINE.matches(it) && it.length < 2000 }
                if (lines.isNotEmpty()) out[k] = lines
            }
            return out
        }

        /* One Snowflake volunteer kept ready beside the one in use (max=2,
         * issue #73), as on the desktop (electron/tor-route.js withPeers). */
        const val SNOWFLAKE_PEERS = 2
        fun withPeers(line: String): String =
            if (line.startsWith("snowflake ") && !Regex(" max=\\d+").containsMatchIn(line)) "$line max=$SNOWFLAKE_PEERS" else line

        /* The country's bridges (the Tor Project's circumvention settings,
         * through shroudly.codeshare.me/v1/bridges) first, then the
         * bundle's: as the desktop (tor-route.js mergeBridges). Pure. */
        private val COUNTRY_ORDER = listOf("webtunnel", "obfs4", "snowflake", "meek")
        fun mergeBridges(country: Map<String, List<String>>?, bundled: Map<String, List<String>>): Map<String, List<String>> {
            val out = LinkedHashMap<String, List<String>>()
            for (k in COUNTRY_ORDER) {
                val theirs = (country?.get(k) ?: emptyList()).filter { it.startsWith("$k ") && it.length < 2000 && !it.contains('\n') && !it.contains('\r') }.take(8)
                val all = (theirs + (bundled[k] ?: emptyList())).distinct()
                if (all.isNotEmpty()) out[k] = all
            }
            return out
        }

        /* {"country": "RU", "bridges": {"webtunnel": [...], ...}}: the bridges. */
        fun countryBridgesOf(json: String): Map<String, List<String>> = try {
            val b = org.json.JSONObject(json).optJSONObject("bridges")
            val out = HashMap<String, List<String>>()
            if (b != null) for (k in COUNTRY_ORDER) {
                val a = b.optJSONArray(k) ?: continue
                out[k] = (0 until a.length()).map { a.optString(it) }.filter { it.isNotEmpty() }
            }
            out
        } catch (_: Exception) { emptyMap() }

        /* A webtunnel bridge is reached by the name in its url=, which
         * lyrebird looks up with the network's own DNS: in Iran that gave
         * the block page's address (10.10.34.35), so no webtunnel bridge was
         * reached (a December 2026 report). addr= names the address to dial
         * instead, the TLS name staying the url's: looked up over encrypted
         * DNS first (pin). As the desktop (tor-route.js pinWebtunnel). Pure. */
        fun webtunnelHost(line: String): Pair<String, Int>? {
            if (!line.startsWith("webtunnel ") || line.contains(" addr=")) return null
            val m = Regex(" url=(https?)://(\\[[^\\]]+\\]|[^/:\\s]+)(?::(\\d+))?").find(line) ?: return null
            val host = m.groupValues[2]
            if (host.startsWith("[") || Regex("^[0-9.]+$").matches(host)) return null
            return host.lowercase() to (m.groupValues[3].toIntOrNull() ?: if (m.groupValues[1] == "https") 443 else 80)
        }
        fun pinWebtunnel(line: String, pins: Map<String, String>): String {
            val w = webtunnelHost(line) ?: return line
            val ip = pins[w.first] ?: return line
            return "$line addr=${if (ip.contains(':')) "[$ip]" else ip}:${w.second}"
        }
        /* Only an address on the internet: never a private, loopback or
         * block-page range. IPv4 (what the lookup asks for). */
        fun publicAddr(a: String): Boolean {
            val p = a.split('.').mapNotNull { it.toIntOrNull() }
            if (p.size != 4 || p.any { it !in 0..255 }) return false
            val (x, y) = p
            return !(x == 0 || x == 10 || x == 127 || x >= 224 || (x == 100 && y in 64..127) || (x == 169 && y == 254) ||
                (x == 172 && y in 16..31) || (x == 192 && y == 168) || (x == 198 && (y == 18 || y == 19)))
        }

        /* The user's own bridges (Settings, under the last way out; issue
         * #133), as on the desktop (tor-route.js parseOwnBridges): one a line,
         * "Bridge " in front or not, # comments skipped, "meek " read as
         * meek_lite, a plain "address:port [fingerprint]" kept too; anything
         * else is dropped (counted). At most OWN_MAX, no repeats. Pure. */
        val OWN_TRANSPORTS = listOf("obfs4", "webtunnel", "snowflake", "meek_lite")
        const val OWN_MAX = 32
        private val OWN_ADDR = "(\\d{1,3}(\\.\\d{1,3}){3}|\\[[0-9a-fA-F:]+\\]):\\d{1,5}"
        private val OWN_PLAIN = Regex("^$OWN_ADDR( [0-9A-Fa-f]{40})?$")
        private val OWN_WITH = Regex("^\\S+ $OWN_ADDR( |$)")
        private val OWN_CHARS = Regex("^[\\x21-\\x7e ]+$")
        fun parseOwnBridges(text: String): Pair<List<String>, Int> {
            val lines = ArrayList<String>()
            var dropped = 0
            for (raw in text.split(Regex("\\r?\\n"))) {
                var l = raw.trim().replace(Regex("\\s+"), " ")
                if (l.isEmpty() || l.startsWith("#") || l.startsWith("//")) continue
                l = l.replace(Regex("^bridge ", RegexOption.IGNORE_CASE), "")
                if (l.startsWith("meek ")) l = "meek_lite " + l.substring(5)
                val ok = l.length < 2000 && OWN_CHARS.matches(l) &&
                    (OWN_PLAIN.matches(l) || (l.substringBefore(' ') in OWN_TRANSPORTS && OWN_WITH.containsMatchIn(l)))
                if (!ok) { dropped++; continue }
                if (l !in lines && lines.size < OWN_MAX) lines.add(l)
            }
            return lines to dropped
        }
        fun ownBridges(ctx: Context): List<String> =
            parseOwnBridges(ctx.getSharedPreferences("settings", Context.MODE_PRIVATE).getString("torOwnBridges", "") ?: "").first
        /* Their switch: off, they stay saved and Tor's usual ones are used. */
        fun ownBridgesOn(ctx: Context): Boolean =
            !ctx.getSharedPreferences("settings", Context.MODE_PRIVATE).getBoolean("torOwnBridgesOff", false)
        /* Those Tor is started with. */
        private fun ownBridgesUsed(ctx: Context): List<String> = if (ownBridgesOn(ctx)) ownBridges(ctx) else emptyList()

        fun torrc(port: Int, dataDir: String, lyrebird: String, bridges: Map<String, List<String>>, stage: String, ownerPid: Int, pins: Map<String, String> = emptyMap(), own: List<String> = emptyList()): String {
            // vanilla: plain bridges (address, port, key) from the bridge store.
            val kinds = when (stage) { "snowflake" -> listOf("snowflake"); "country" -> COUNTRY_ORDER + "vanilla"; else -> TRANSPORTS + "vanilla" }
            // The user's own bridges: those alone, as they gave them.
            val lines = (if (stage == "own") own else kinds.flatMap { bridges[it] ?: emptyList() }).map(::withPeers).map { pinWebtunnel(it, pins) }
            // Plain bridges ("address:port") need no transport.
            val transports = lines.map { it.substringBefore(' ') }.filter { Regex("^[a-z_0-9]+$").matches(it) && !it[0].isDigit() }.distinct()
            return (listOf(
                "SocksPort 127.0.0.1:$port",
                "DataDirectory $dataDir",
                "Log notice stdout",
                "AvoidDiskWrites 1",
                "ClientOnly 1",
                "__OwningControllerProcess $ownerPid",
                "UseBridges 1",
            ) + (if (transports.isEmpty()) emptyList() else listOf("ClientTransportPlugin ${transports.joinToString(",")} exec $lyrebird")) +
                lines.map { "Bridge $it" }).joinToString("\n") + "\n"
        }

        /* Off until the user allows it (owner, 2026-11-23): with nothing
         * set, it is on only where Tor was allowed before (torApproved). */
        fun enabled(ctx: Context) = enabled(ctx.getSharedPreferences("settings", Context.MODE_PRIVATE))
        internal fun enabled(p: SharedPreferences) = p.getBoolean("torLastResort", p.getBoolean("torApproved", false))
        /* Turned on by hand in Settings: the user's yes to it too (issue
         * #77); off, it asks again once turned on. */
        fun setEnabled(ctx: Context, on: Boolean) = setEnabled(ctx.getSharedPreferences("settings", Context.MODE_PRIVATE), on)
        internal fun setEnabled(p: SharedPreferences, on: Boolean) = p.edit().putBoolean("torLastResort", on).putBoolean("torApproved", on).apply()

        /* The user said yes to Tor (TorAsk's card, or the toggle by hand):
         * until then a site that needs it asks instead of starting it. */
        fun approved(ctx: Context) = ctx.getSharedPreferences("settings", Context.MODE_PRIVATE).getBoolean("torApproved", false)
        /* The user's yes (the card's, or a site or an app sent through Tor by
         * hand): allowed and turned on. True where it was off, so the engine
         * has to start again with it. Looked at before the yes is kept: with
         * the setting never touched, allowed alone already reads as on, and
         * the engine went on without Tor until protection was started again. */
        fun allow(ctx: Context): Boolean = allow(ctx.getSharedPreferences("settings", Context.MODE_PRIVATE))
        internal fun allow(p: SharedPreferences): Boolean {
            val wasOff = !enabled(p)
            setEnabled(p, true)
            return wasOff
        }

        /* Tor is in this copy of the app (not in the lite APK). */
        fun bundled(ctx: Context): Boolean {
            val lib = File(ctx.applicationInfo.nativeLibraryDir)
            return File(lib, "libtor.so").exists() && File(lib, "liblyrebird.so").exists()
        }

        /* What the window shows: off, starting, ready, failed. */
        @Volatile var state = "off"
            private set
        @Volatile var progress = 0
            private set
    }

    private val lib = File(ctx.applicationInfo.nativeLibraryDir)
    private val tor = File(lib, "libtor.so")
    private val lyrebird = File(lib, "liblyrebird.so")
    private val timers = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "tor-route").apply { isDaemon = true } }
    private val lock = Any()
    private var proc: Process? = null
    private var gen = 0
    private var port = 0
    private var stage = "snowflake"
    /* The bridges the Tor Project gives out for this country: the bundle's
     * are all blocked in Russia, where Tor never got through; Tor Browser
     * gets these there. Asked once the bundle's did not get through (kept
     * six hours); once they have, the next start goes to them at once. */
    private var country: Map<String, List<String>>? = null
    private var countryAt = 0L
    private var countryWorked = false
    private var failedAt = 0L
    private var used = 0L
    private var usedAt = 0L
    private var stall: ScheduledFuture<*>? = null
    private var idle: ScheduledFuture<*>? = null
    private var linger: ScheduledFuture<*>? = null

    fun available() = tor.exists() && lyrebird.exists()

    /* A name's IPv4 address over encrypted DNS (the service's forwarder),
     * or null; set while protection runs. */
    @Volatile var resolver: ((String) -> String?)? = null
    private val pins = java.util.concurrent.ConcurrentHashMap<String, Pair<String, Long>>()
    private fun pinMap(): Map<String, String> = pins.mapValues { it.value.first }
    private fun unpinned(bridges: Map<String, List<String>>): List<String> {
        if (resolver == null) return emptyList()
        val now = System.currentTimeMillis()
        return (bridges["webtunnel"] ?: emptyList()).mapNotNull { webtunnelHost(it)?.first }.distinct()
            .filter { h -> pins[h]?.let { now - it.second < 30 * 60 * 1000L } != true }
    }
    /* The webtunnel bridges' names looked up (kept half an hour), at most
     * PIN_WAIT_MS for all; off the lock, it waits on the network. */
    private fun pin(bridges: Map<String, List<String>>) {
        val r = resolver ?: return
        val hosts = unpinned(bridges)
        if (hosts.isEmpty()) return
        val got = java.util.concurrent.atomic.AtomicInteger()
        val ts = hosts.map { h -> Thread({ try { r(h)?.takeIf(::publicAddr)?.let { pins[h] = it to System.currentTimeMillis(); got.incrementAndGet() } } catch (_: Exception) {} }, "tor-pin").apply { isDaemon = true; start() } }
        val end = System.currentTimeMillis() + PIN_WAIT_MS
        for (t in ts) { val left = end - System.currentTimeMillis(); if (left > 0) try { t.join(left) } catch (_: InterruptedException) { break } }
        if (got.get() > 0) log("The last way out: ${got.get()} webtunnel bridge address${if (got.get() == 1) "" else "es"} looked up over encrypted DNS, not the network's")
    }

    /* Before each engine start: the file naming Tor's port to the engine;
     * Tor starts later, when first needed. null where this build has none. */
    fun portFile(): File? {
        if (!available()) return null
        // A Tor kept from a moment ago goes on, on the same port.
        synchronized(lock) { linger?.cancel(false); linger = null; if (port == 0) port = Engine.freePort() }
        return File(ctx.filesDir, FILE).also { it.writeText("socks5://127.0.0.1:$port\n") }
    }

    /* The engine had a connection for it and nothing was listening. */
    fun need() = synchronized(lock) {
        if (proc != null || port == 0 || !available()) return@synchronized
        // Turned off by the remote settings (a Tor that fails everywhere, say).
        if (RemoteConfig.settings(ctx).optBoolean("torAllowed", true) == false) {
            if (!remoteOffSaid) { remoteOffSaid = true; log("The last way out is turned off for now by the remote settings") }
            return@synchronized
        }
        remoteOffSaid = false
        if (state == "failed" && System.currentTimeMillis() - failedAt < RETRY_MS) return@synchronized
        val own = ownBridgesUsed(ctx)
        val first = if (own.isNotEmpty()) "own" else if (countryWorked && country != null) "country" else "snowflake"
        val theirs = if (first == "own") mapOf("webtunnel" to own.filter { it.startsWith("webtunnel ") }) else mergeBridges(country, emptyMap())
        if ((first == "country" || first == "own") && unpinned(theirs).isNotEmpty()) {
            Thread({ pin(theirs); synchronized(lock) { if (proc == null && port != 0) start(first) } }, "tor-pin").apply { isDaemon = true }.start()
            return@synchronized
        }
        start(first)
    }

    private fun start(s: String) {
        kill()
        val g = ++gen
        val bundled = try { bridgesOf(ctx.assets.open("tor/pt_config.json").bufferedReader().use { it.readText() }) } catch (_: Exception) { emptyMap() }
        val base = if (s == "country") mergeBridges(country, bundled) else bundled
        // Bridges the remote settings name come first (RemoteConfig).
        val known = mergeBridges(RemoteConfig.torBridges(RemoteConfig.settings(ctx)), base)
        val own = if (s == "own") ownBridgesUsed(ctx) else emptyList()
        stage = if (s == "own" && own.isEmpty()) "snowflake" else s
        // The bridge store's (BridgeStore), fresh every day, before all of
        // them; picked once and kept until the store changes, so the names
        // looked up while Snowflake is tried are those of the next stage.
        val mine = if (stage == "own") emptyMap() else (picked ?: try { BridgeStore.sample(ctx) } catch (_: Exception) { emptyMap() }).also { picked = it }
        val bridges = BridgeStore.withStore(if (stage == "snowflake") mine.filterKeys { it == "snowflake" } else mine, known)
        if (stage == "snowflake" && bridges["snowflake"] == null) stage = "all"
        // While Snowflake is tried, the names of the bridges tried after it
        // are looked up, so the next stage has their addresses.
        val next = BridgeStore.withStore(mine, known)
        if (stage == "snowflake" && unpinned(next).isNotEmpty()) Thread({ pin(next) }, "tor-pin").apply { isDaemon = true }.start()
        val data = File(ctx.filesDir, "tor").apply { mkdirs(); setReadable(false, false); setReadable(true, true); setExecutable(false, false); setExecutable(true, true); setWritable(false, false); setWritable(true, true) }
        val rc = File(ctx.filesDir, "torrc").apply { writeText(torrc(port, data.path, lyrebird.path, bridges, stage, android.os.Process.myPid(), pinMap(), own)) }
        val none = File(ctx.filesDir, "torrc-defaults-none").apply { writeText("") }
        val p = try {
            ProcessBuilder(tor.path, "-f", rc.path, "--defaults-torrc", none.path)
                .directory(lib).redirectErrorStream(true)
                .apply { environment()["TOR_PT_STATE_LOCATION"] = File(data, "pt_state").path; environment()["HOME"] = ctx.filesDir.path }
                .start()
        } catch (e: Exception) { fail("Tor could not start: ${e.message}"); return }
        proc = p
        said = 0
        state = "starting"; progress = 0
        log(when (stage) {
            "own" -> "The last way out: starting Tor through your own bridges (${own.size}: ${own.map { it.substringBefore(' ').let { k -> if (k[0].isDigit() || k[0] == '[') "plain" else k } }.distinct().joinToString(", ")})"
            "snowflake" -> "The last way out: starting Tor through Snowflake, for sites nothing else opened"
            "country" -> "The last way out: Tor through the bridges the Tor Project gives for this country (${bridges.keys.joinToString(", ")})"
            else -> "The last way out: Snowflake did not get through; trying Tor's other ways (meek, obfs4) with it"
        })
        onChange()
        Thread({
            try { p.inputStream.bufferedReader().forEachLine { line(it, g) } } catch (_: Exception) {}
            val code = try { p.waitFor() } catch (_: Exception) { -1 }
            synchronized(lock) { if (g == gen && state != "off") { proc = null; fail("Tor ended ($code)") } }
        }, "tor-out").apply { isDaemon = true }.start()
        armStall(g)
        // The next stage is given the bridges that answer on this network.
        scan?.cancel(false)
        if (stage != "own") scan = timers.schedule({
            if (synchronized(lock) { g == gen && state == "starting" }) { BridgeScan.resolver = resolver; BridgeScan.need(ctx) }
        }, if (stage == "snowflake") SCAN_AFTER_MS else 0L, TimeUnit.MILLISECONDS)
    }
    private var scan: ScheduledFuture<*>? = null

    // Tor's own warnings and errors said in the log, a few a start: "Tor
    // ended (1)" alone said nothing of why (2.6.80, Tor 16.0.1 on phones).
    private var said = 0
    private var remoteOffSaid = false

    private fun line(l: String, g: Int) = synchronized(lock) {
        if (g != gen) return@synchronized
        if ((l.contains("[err]") || l.contains("[warn]")) && said < 8) {
            said++
            log("Tor: " + l.substringAfter("] ").take(240))
        }
        val m = Regex("Bootstrapped (\\d+)%").find(l)
        if (m != null) {
            val pct = m.groupValues[1].toInt()
            if (pct > progress) {
                progress = pct
                armStall(g)
                if (pct >= 100 && state != "ready") {
                    state = "ready"
                    stall?.cancel(false)
                    usedAt = System.currentTimeMillis()
                    armIdle()
                    if (stage == "country") countryWorked = true
                    log("The last way out is ready: Tor through ${when (stage) { "own" -> "your own bridges"; "snowflake" -> "Snowflake"; "country" -> "this country's bridges"; else -> "its bridges" }}")
                    // What the user sends through Tor and opened while it
                    // started: connected again, through it (a browser keeps a
                    // connection made the usual way for minutes).
                    if (Conns.torAgain(ctx).isNotEmpty()) Protector.tell(ctx, ShroudlyVpnService.ACTION_CONNS, Conns.TOR_AGAIN)
                }
                onChange()
            }
        } else if (l.contains("Could not bind to") || l.contains("Failed to bind one of the listener ports")) {
            port = 0
            fail("Tor could not open its port")
        }
    }

    private fun armStall(g: Int) {
        stall?.cancel(false)
        stall = timers.schedule({
            synchronized(lock) {
                if (g != gen || state != "starting") return@synchronized
                when (stage) {
                    "own" -> { log("The last way out: your own bridges did not get through; trying Snowflake and Tor's other ways"); start("snowflake") }
                    "snowflake" -> start("all")
                    "all" -> tryCountry(g)
                    else -> { countryWorked = false; fail("Tor did not get through ($progress%)") }
                }
            }
        }, STALL_MS, TimeUnit.MILLISECONDS)
    }

    /* The bundle's bridges did not get through: the country's, asked now
     * through the engine (off the lock: it is a request), and Tor again with
     * them. None to be had: failed as before. */
    private fun tryCountry(g: Int) {
        val pct = progress
        val fresh = country != null && System.currentTimeMillis() - countryAt < 6 * 3600 * 1000L
        Thread({
            if (!fresh) {
                val got = try {
                    val req = ("GET /v1/bridges HTTP/1.1\r\nHost: ${OnlineHttp.HOST}\r\nConnection: close\r\n" +
                        "User-Agent: Shroudly/${BuildConfig.VERSION_NAME} (Android)\r\nAccept-Encoding: identity\r\n\r\n").toByteArray(Charsets.ISO_8859_1)
                    OnlineHttp.post(Protection.socksPort, Protection.socksAuth, req, 20_000)?.let { countryBridgesOf(it) }
                } catch (_: Exception) { null }
                synchronized(lock) { if (got != null && got.isNotEmpty()) { country = got; countryAt = System.currentTimeMillis() } }
            }
            pin(mergeBridges(synchronized(lock) { country }, emptyMap()))
            synchronized(lock) {
                if (g != gen || state != "starting") return@synchronized
                if (mergeBridges(country, emptyMap()).isEmpty()) fail("Tor did not get through ($pct%)") else start("country")
            }
        }, "tor-country").apply { isDaemon = true }.start()
    }

    /* The engine's count of connections it carried (its stats line). */
    fun noteUse(count: Long) = synchronized(lock) {
        if (count > used) { used = count; usedAt = System.currentTimeMillis() } else if (count < used) used = count
    }

    private fun armIdle() {
        idle?.cancel(false)
        idle = timers.scheduleWithFixedDelay({
            synchronized(lock) {
                if (state == "ready" && System.currentTimeMillis() - usedAt >= IDLE_MS) {
                    log("The last way out: nothing has needed Tor for a while; stopped until a site needs it again")
                    stopLocked()
                }
            }
        }, 60, 60, TimeUnit.SECONDS)
    }

    private fun fail(why: String) {
        kill()
        state = "failed"
        failedAt = System.currentTimeMillis()
        log("The last way out: $why; tried again when a site needs it, in ${RETRY_MS / 60000} minutes at the earliest")
        onChange()
    }

    private fun kill() {
        gen++
        stall?.cancel(false)
        idle?.cancel(false)
        val p = proc
        proc = null
        p?.destroy()
    }

    private fun stopLocked() {
        val was = state != "off"
        kill()
        state = "off"; progress = 0; used = 0
        if (was) onChange()
    }

    /* The user changed their own bridges: a Tor that failed may try again
     * at once, and a running one is left as it is (the next start uses them). */
    /* Another network, and apps' connections over the old one ended: Tor's
     * bridge connection went with them (a Snowflake's WebRTC session, an
     * obfs4 or webtunnel connection), and Tor finds that out only minutes
     * later, while every site that needs it waits ("after the network
     * reconnects, the bypass and Tor stop": a report from Russia, 2.7.6).
     * Started again at once, the same way and on the same port, over the
     * new network; its cached directory makes that quick. */
    fun networkChanged() = synchronized(lock) {
        BridgeScan.networkChanged(ctx)
        if (proc == null || (state != "ready" && state != "starting")) return@synchronized
        log("The last way out: the network changed; Tor starts again over the new one")
        start(stage)
    }

    private var picked: Map<String, List<String>>? = null
    fun storeChangedLocal() = synchronized(lock) {
        picked = null
        if (state == "failed") { state = "off"; failedAt = 0L; onChange() }
    }

    /* As the desktop's scanned(): the next stage has those that answer, its
     * webtunnel names looked up while Snowflake is still tried. */
    fun scannedLocal() {
        storeChangedLocal()
        val next = synchronized(lock) {
            if (state != "starting" || stage != "snowflake") return
            BridgeStore.sample(ctx).also { picked = it }
        }
        pin(next)
    }

    fun ownChanged() = synchronized(lock) {
        if (state == "failed") { state = "off"; failedAt = 0L; onChange() }
    }

    /* As the desktop's ownSwitched(): a Tor that runs the other way starts
     * again with what was just chosen. */
    fun ownSwitched() = synchronized(lock) {
        ownChanged()
        val own = ownBridgesUsed(ctx).isNotEmpty()
        if (proc == null || (state != "ready" && state != "starting") || (stage == "own") == own) return@synchronized
        log(if (own) "The last way out: Tor starts again with your own bridges" else "The last way out: Tor starts again with its usual bridges, not your own")
        kill()
        state = "off"; progress = 0
        onChange()
        need()
    }

    /* With protection: Tor too. The port is kept for the next start. */
    fun stop() = synchronized(lock) { linger?.cancel(false); linger = null; stopLocked() }

    /* Protection off: Tor stopped in LINGER_MS unless protection starts
     * again first (portFile). One not running, or failed, stops at once. */
    fun linger() = synchronized(lock) {
        if (proc == null || state == "off" || state == "failed") { stopLocked(); return@synchronized }
        linger?.cancel(false)
        linger = timers.schedule({
            synchronized(lock) {
                linger = null
                if (proc != null) log("The last way out: protection stayed off; Tor stopped")
                stopLocked()
            }
        }, LINGER_MS, TimeUnit.MILLISECONDS)
    }

    /* The service is gone: Tor lingers a moment (one Tor for the app). */
    fun close() = linger()
}
