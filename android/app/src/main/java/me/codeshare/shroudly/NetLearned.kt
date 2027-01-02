package me.codeshare.shroudly

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.telephony.TelephonyManager
import java.net.Inet4Address
import java.security.MessageDigest
import java.security.SecureRandom

/*
 * What opened sites on each network (as net-memory.js does on the desktop).
 * What gets through at home may not at work or on mobile data: with one
 * memory for all of them, each move made the first connections search again.
 * Each network the phone is on has its own, given to the engine over the last
 * one's when the phone comes back to it.
 *
 * A network is told by what the phone says of it without asking for a
 * permission: its router's address, DNS servers and name suffix, or the
 * mobile operator. That is kept only as a hash with a salt of this phone's,
 * and never leaves it.
 *
 * Stored as text: "# <salt>", then for each network "@ <hash>" and its lines
 * as Learned writes them. Not thread safe; NetTechniques is.
 */
class NetLearned(text: String?) {
    companion object {
        const val NETWORKS = 12
        const val SITES = 150
        private val KEY = Regex("^[0-9a-f]{16}$")
        private val SALT = Regex("^[0-9a-f]{32}$")
    }

    private var salt = ""
    private val nets = LinkedHashMap<String, Learned>()
    private var key = ""

    init {
        var at = ""
        val lines = StringBuilder()
        fun end() { if (at.isNotEmpty()) Learned(lines.toString(), SITES).takeIf { !it.isEmpty }?.let { nets[at] = it }; lines.clear() }
        (text ?: "").lineSequence().forEach { l ->
            when {
                l.startsWith("# ") -> l.drop(2).trim().takeIf { SALT.matches(it) }?.let { salt = it }
                l.startsWith("@ ") -> { end(); at = l.drop(2).trim().takeIf { KEY.matches(it) } ?: "" }
                else -> lines.append(l).append('\n')
            }
        }
        end()
        if (salt.isEmpty()) salt = hex(ByteArray(16).also { SecureRandom().nextBytes(it) })
    }

    private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }

    /* On this network from now on ("": not known, so nothing is kept for it). */
    fun on(mark: String) {
        key = if (mark.isEmpty()) "" else hex(MessageDigest.getInstance("SHA-256").digest("$salt $mark".toByteArray())).take(16)
    }

    /* The engine's LEARN commands for the network this is. */
    fun commands(now: Long): List<String> = nets[key]?.commands(now) ?: emptyList()

    fun remember(host: String, technique: String, now: Long): Boolean {
        if (key.isEmpty()) return false
        val l = nets.remove(key) ?: Learned(null, SITES)
        l.remember(host, technique, now)
        // The network last learned on is the last one; the longest without make way.
        nets[key] = l
        while (nets.size > NETWORKS) nets.remove(nets.keys.first())
        return true
    }

    fun encode(): String = "# $salt\n" + nets.entries.joinToString("\n") { "@ ${it.key}\n${it.value.encode()}" }
}

/* The same, kept in the app's settings and fed by the network the phone is
 * on; for both modes. */
class NetTechniques(private val ctx: Context) {
    companion object {
        const val KEY = "learnedNets"

        /* What tells this network from others, or "" (another VPN app's, or
         * nothing to tell it by). */
        fun mark(ctx: Context, net: Network?): String = try {
            val cm = ctx.getSystemService(ConnectivityManager::class.java)
            val caps = net?.let { cm.getNetworkCapabilities(it) }
            val lp = net?.let { cm.getLinkProperties(it) }
            when {
                caps == null || lp == null || caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> ""
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ->
                    ctx.getSystemService(TelephonyManager::class.java)?.networkOperator.orEmpty().let { if (it.isEmpty()) "" else "mobile $it" }
                else -> mark(
                    if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) "wifi" else "wired",
                    lp.routes.filter { it.isDefaultRoute }.mapNotNull { it.gateway?.hostAddress }.filter { it != "0.0.0.0" && it != "::" },
                    lp.dnsServers.filterIsInstance<Inet4Address>().mapNotNull { it.hostAddress },
                    lp.domains.orEmpty(),
                )
            }
        } catch (_: Exception) { "" }

        fun mark(kind: String, gateways: List<String>, dns: List<String>, domains: String): String {
            // By its IPv4 router where there is one: the IPv6 one is heard of
            // seconds later, or not at all, and the network is the same. (The
            // interface's name after an IPv6 address, "%wlan0", may change.)
            val all = gateways.map { it.substringBefore('%') }.distinct().sorted()
            val g = all.filter { ':' !in it }.ifEmpty { all }
            return if (g.isEmpty()) "" else "$kind ${g.joinToString(",")} ${dns.distinct().sorted().joinToString(",")} $domains".trim()
        }
    }

    private val prefs = ctx.getSharedPreferences("engine", Context.MODE_PRIVATE)
    private val store = NetLearned(Saver.shared.get(prefs, KEY))

    /* The phone is on this network now: what opened sites on it before. */
    @Synchronized
    fun on(net: Network?): List<String> {
        store.on(mark(ctx, net))
        return store.commands(System.currentTimeMillis())
    }

    @Synchronized
    fun remember(host: String, technique: String) {
        if (host.isNotEmpty() && store.remember(host, technique, System.currentTimeMillis())) Saver.shared.put(prefs, KEY, store.encode())
    }
}
