package me.codeshare.shroudly

/*
 * The engine's stdout: one JSON object per line (core/src/main.c, engine.c).
 * Read here without org.json so the parser runs in plain JVM tests too.
 * The lines are flat (no nested objects or arrays); anything else is text.
 */

sealed class EngineEvent {
    /* pid: the engine's own process id; 0 from engines that do not say. */
    data class Ready(val port: Int, val techniques: Int, val pid: Int = 0) : EngineEvent()
    data class Stats(
        val connsTotal: Long,
        val connsActive: Long,
        val bytesUp: Long,
        val bytesDown: Long,
        val desync: Long,
        val tls: Long,
        val http: Long,
        val probeOk: Long,
        val probeFail: Long,
        /* Connections and lookups ended by "Block ads and trackers". */
        val blocked: Long = 0,
        /* Connections the last way out (Tor, TorRoute) carried. */
        val fallback: Long = 0,
    ) : EngineEvent()

    /* bypass, blocked, cut, unreachable, send_failed: something about one site. */
    data class Host(
        val kind: String,
        val host: String,
        val strategy: String,
        val attempts: Int,
        val family: String,
        val note: String?,
        val stage: String?,
        val alert: Boolean,
        val siteOk: Boolean,
        /* A stream that is neither TLS nor HTTP (an app's own protocol), and
         * the port it went to (core/src/engine.c, raw). */
        val raw: Boolean = false,
        val port: Int = 0,
        /* bypass: how long the site took to open, in ms (-1: an engine that does not say). */
        val ms: Long = -1,
    ) : EngineEvent() {
        /* ", 2.4 s" for the log line, or nothing (as the desktop says it). */
        val took: String get() = if (ms >= 0) ", " + String.format(java.util.Locale.ROOT, "%.1f", ms / 1000.0) + " s" else ""
    }

    /* A site whose addresses from encrypted DNS got nowhere, connected where
     * the network's own DNS says (core/src/engine.c, "the network's own
     * DNS"): stage "try", then "ok" or "bad". */
    data class NetDns(val host: String, val addr: String, val stage: String, val via: String = "netdns") : EngineEvent()

    /* Every UDP flow the engine takes at once is in use, and a new one was
     * refused (said at most once a minute; core/src/engine.c, udp_full). */
    data class UdpFull(val max: Int) : EngineEvent() {
        val line get() = "UDP: $max flows at once, the most the engine takes; a new one (a game, a call, an app's QUIC) was refused until others end"
    }

    /* A game's or a call's datagrams that nothing answered (core/src/engine.c,
     * udp_mute): the app itself only stays on its loading screen. */
    data class UdpMute(val host: String, val port: Int, val sent: Long, val secs: Long, val server: Boolean) : EngineEvent() {
        val line get() = "UDP to ${if (':' in host) "[$host]" else host}:$port${if (server) " through your own server" else ""}: $sent sent in $secs s and nothing came back (a game, a call)"
    }

    /* A call's or a game's first question, dropped by this network until it was
     * asked again from a new port behind decoys (core/src/engine.c, udp_ask). */
    data class UdpAsk(val host: String, val port: Int) : EngineEvent() {
        val line get() = "UDP to ${if (':' in host) "[$host]" else host}:$port: answered once asked again from a new port (a game, a call); this network's next ones start that way"
    }

    /* Whether the user's own server carries datagrams too (core/src/engine.c,
     * "upstream_udp"): said once a run; why "silent" when it took them and
     * never answered one. */
    data class UpstreamUdp(val ok: Boolean, val why: String) : EngineEvent() {
        val line get() = when {
            ok -> "Your own server: calls and games (UDP) go through it too"
            why == "silent" -> "Your own server: it took UDP but never answered; calls and games go straight, as before"
            else -> "Your own server: it does not carry UDP; calls and games go straight, as before"
        }
    }

    data class Error(val message: String, val code: Int?) : EngineEvent()
    /* The user's own server would not carry a connection (--upstream-file;
     * said at most every half minute): why, as the engine words it. */
    data class Upstream(val ok: Boolean, val why: String) : EngineEvent()
    /* The last way out (--fallback-file, TorRoute): a name it carried (ok,
     * once while it keeps carrying it), or nothing listening there (not ok:
     * Tor is started for the next connection). */
    data class Fallback(val ok: Boolean, val host: String, val why: String, val chosen: Boolean = false) : EngineEvent() {
        /* A site or app the user sends through Tor: nothing else was tried,
         * so it is not said that nothing else opened it. */
        val line get() = if (chosen) "$host: goes through Tor, as you chose" else "$host: no technique got through; opened through the last way out (Tor)"
        val need get() = if (chosen) "$host: goes through Tor, as you chose; Tor is starting" else "$host: no technique got through; the last way out (Tor) is needed for it"
    }
    /* The last way out did not reach a name twice (core/src/engine.c, fbmiss):
     * it goes the usual way at once for `min` minutes instead of waiting on Tor. */
    data class FallbackSkip(val host: String, val min: Int) : EngineEvent() {
        val line get() = "$host: the last way out (Tor) did not reach it; it goes the usual way for ${if (min > 0) min else 10} minutes instead of waiting on Tor"
    }
    /* The app turned down the handshake a technique produced (the server sent
     * another certificate, #68): the next connection uses `next`; `avoid`, the
     * kinds now left out for the name (Avoids). */
    data class Refused(val host: String, val strategy: String, val next: String, val avoid: Int) : EngineEvent()
    /* Apps' lookups go around the tunnel (a Private DNS server, a DNS app):
     * their connections keep coming by address, none by name (dns_way in
     * core/src/engine.c). Once a run. */
    /* A name the last way out carried is reached without it again (engine.c,
     * bg_search): by `strategy`, or, empty, as it is. */
    data class Direct(val host: String, val strategy: String) : EngineEvent() {
        val line: String get() = if (strategy.isNotEmpty()) "$host: $strategy opens it after all; it no longer goes through the last way out (Tor)"
            else "$host: reached without the last way out (Tor) again"
    }
    data class DnsAround(val host: String) : EngineEvent()
    /* A technique kept for a site opened it again (core/src/engine.c,
     * hs_keep): its age starts over in Learned, so the next start does not
     * race the untouched request against it. At most every ten minutes a site. */
    data class Kept(val host: String, val strategy: String) : EngineEvent()
    /* What became of the ad and tracker list (ADBLOCK, --adblock), and the
     * engine's verdict on a fetched one (ADBLOCK-CHECK). Never a path. */
    data class Adblock(val on: Boolean, val entries: Long, val error: String?) : EngineEvent()
    data class AdblockCheck(val ok: Boolean, val entries: Long, val error: String?) : EngineEvent()
    /* The Connections list (CONNS, core/src/conns.c): one row per name, then the end. */
    data class Conn(val row: Conns.Row) : EngineEvent()
    data class ConnsEnd(val n: Int) : EngineEvent()
    /* A name the ad and tracker list stopped (CONNS lists the last ones). */
    data class Ad(val row: Conns.AdRow) : EngineEvent()
    object Stopped : EngineEvent()
    data class Other(val type: String) : EngineEvent()
    data class Text(val line: String) : EngineEvent()

    companion object {
        private val HOST_KINDS = setOf("bypass", "blocked", "cut", "unreachable", "send_failed")

        fun parse(line: String): EngineEvent {
            val m = FlatJson.parse(line) ?: return Text(line)
            fun str(k: String) = m[k] as? String
            fun num(k: String) = (m[k] as? Number)?.toLong() ?: 0L
            fun bool(k: String) = m[k] == true
            val type = str("type") ?: return Text(line)
            return when (type) {
                "ready" -> Ready(num("port").toInt(), num("techniques").toInt(), num("pid").toInt())
                "stats" -> Stats(
                    num("conns_total"), num("conns_active"), num("bytes_up"), num("bytes_down"),
                    num("desync"), num("tls"), num("http"), num("probe_ok"), num("probe_fail"),
                    num("blocked"), num("fallback"),
                )
                "adblock" -> Adblock(bool("on"), num("entries"), str("error"))
                "adblock_check" -> AdblockCheck(bool("ok"), num("entries"), str("error"))
                in HOST_KINDS -> Host(
                    kind = type,
                    host = str("host") ?: "",
                    strategy = str("strategy") ?: "",
                    attempts = num("attempts").toInt(),
                    family = str("family") ?: "",
                    note = str("note"),
                    stage = str("stage"),
                    alert = bool("alert"),
                    siteOk = bool("site_ok"),
                    raw = bool("raw"),
                    port = num("port").toInt(),
                    ms = if (m.containsKey("ms")) num("ms") else -1L,
                )
                "netdns" -> NetDns(str("host") ?: "", str("addr") ?: "", str("stage") ?: "", str("via") ?: "netdns")
                "udp_full" -> UdpFull(num("max").toInt())
                "udp_mute" -> UdpMute(str("host") ?: "", num("port").toInt(), num("sent"), num("secs"), num("server") != 0L)
                "udp_ask" -> UdpAsk(str("host") ?: "", num("port").toInt())
                "error" -> Error(str("msg") ?: "code ${num("code")}", (m["code"] as? Number)?.toInt())
                "upstream" -> Upstream(num("ok") != 0L, str("why") ?: "")
                "upstream_udp" -> UpstreamUdp(num("ok") != 0L, str("why") ?: "")
                "fallback_skip" -> FallbackSkip(str("host") ?: "", num("min").toInt())
                "fallback" -> Fallback(num("ok") != 0L, str("host") ?: "", str("why") ?: "", num("chosen") != 0L)
                "refused" -> Refused(str("host") ?: "", str("strategy") ?: "", str("next") ?: "", num("avoid").toInt())
                "direct" -> Direct(str("host") ?: "", str("strategy") ?: "")
                "dns_around" -> DnsAround(str("host") ?: "")
                "kept" -> Kept(str("host") ?: "", str("strategy") ?: "")
                "conn" -> Conn(Conns.Row(str("host") ?: "", num("active").toInt(), num("conns"), num("up"), num("down"),
                    str("route") ?: "direct", num("blocked") != 0L, num("refused"), if (m.containsKey("ago")) num("ago") else -1L))
                "conns_end" -> ConnsEnd(num("n").toInt())
                "ad" -> Ad(Conns.AdRow(str("host") ?: "", num("count"), num("ago")))
                "stopped" -> Stopped
                else -> Other(type)
            }
        }
    }
}

/* The log line for a NetDns event, as the desktop writes it (engine-manager.js). */
object NetDnsText {
    /* The same name, address and outcome again (each of a page's
     * connections asks): said once in AGAIN_MS, as on the desktop. */
    const val AGAIN_MS = 10 * 60 * 1000L
    private val said = HashMap<String, Long>()

    @Synchronized
    fun once(ev: EngineEvent.NetDns, now: Long): Boolean {
        val k = "${ev.stage} ${ev.host} ${ev.addr}"
        val at = said[k]
        if (at != null && now - at in 0 until AGAIN_MS) return false
        if (said.size > 500) said.clear()
        said[k] = now
        return true
    }

    fun line(ev: EngineEvent.NetDns): String = if (ev.via == "front") when (ev.stage) {
        // At another of Google's front ends, which answers for its names too.
        "try" -> "${ev.host}: its addresses get nowhere here; trying another of Google's servers that answers here (${ev.addr})"
        "ok" -> "${ev.host}: opened at another of Google's servers (${ev.addr})"
        else -> "${ev.host}: another of Google's servers (${ev.addr}) gets nowhere either"
    } else if (ev.via == "kin") when (ev.stage) {
        // At another server of the same site, in the same network as its own.
        "try" -> "${ev.host}: its addresses get nowhere here; trying another of its site's servers that answers here (${ev.addr})"
        "ok" -> "${ev.host}: opened at another of its site's servers (${ev.addr})"
        else -> "${ev.host}: another of its site's servers (${ev.addr}) gets nowhere either"
    } else when (ev.stage) {
        "try" -> "${ev.host}: the addresses encrypted DNS gives get nowhere here; trying the one this network's DNS gives (${ev.addr})"
        "ok" -> "${ev.host}: opened at the address this network's DNS gives (${ev.addr})"
        "same" -> "${ev.host}: this network's DNS gives the same addresses (${ev.addr}); they get nowhere here"
        else -> "${ev.host}: the address this network's DNS gives (${ev.addr}) gets nowhere either"
    }
}

/* A JSON object of strings, numbers, booleans and nulls. null for anything else. */
object FlatJson {
    fun parse(s: String): Map<String, Any?>? {
        val p = Parser(s.trim())
        return try {
            val m = p.obj()
            if (p.i != p.s.length) null else m
        } catch (_: IllegalArgumentException) {
            null
        }
    }

    private class Parser(val s: String) {
        var i = 0

        fun fail(): Nothing = throw IllegalArgumentException("bad json at $i")

        fun ws() { while (i < s.length && s[i].isWhitespace()) i++ }

        fun expect(c: Char) { ws(); if (i >= s.length || s[i] != c) fail(); i++ }

        fun obj(): Map<String, Any?> {
            val out = LinkedHashMap<String, Any?>()
            expect('{')
            ws()
            if (i < s.length && s[i] == '}') { i++; return out }
            while (true) {
                ws()
                val k = string()
                expect(':')
                out[k] = value()
                ws()
                if (i >= s.length) fail()
                when (s[i++]) {
                    ',' -> continue
                    '}' -> return out
                    else -> fail()
                }
            }
        }

        fun value(): Any? {
            ws()
            if (i >= s.length) fail()
            return when (s[i]) {
                '"' -> string()
                't' -> word("true", true)
                'f' -> word("false", false)
                'n' -> word("null", null)
                else -> number()
            }
        }

        fun word(w: String, v: Any?): Any? {
            if (!s.startsWith(w, i)) fail()
            i += w.length
            return v
        }

        fun number(): Number {
            val start = i
            if (i < s.length && s[i] == '-') i++
            while (i < s.length && (s[i].isDigit() || s[i] in ".eE+-")) i++
            val t = s.substring(start, i)
            if (t.isEmpty() || t == "-") fail()
            return t.toLongOrNull() ?: t.toDoubleOrNull() ?: fail()
        }

        fun string(): String {
            if (i >= s.length || s[i] != '"') fail()
            i++
            val b = StringBuilder()
            while (true) {
                if (i >= s.length) fail()
                val c = s[i++]
                when (c) {
                    '"' -> return b.toString()
                    '\\' -> {
                        if (i >= s.length) fail()
                        when (val e = s[i++]) {
                            '"', '\\', '/' -> b.append(e)
                            'b' -> b.append('\b')
                            'f' -> b.append('\u000c')
                            'n' -> b.append('\n')
                            'r' -> b.append('\r')
                            't' -> b.append('\t')
                            'u' -> {
                                if (i + 4 > s.length) fail()
                                b.append(s.substring(i, i + 4).toIntOrNull(16)?.toChar() ?: fail())
                                i += 4
                            }
                            else -> fail()
                        }
                    }
                    else -> b.append(c)
                }
            }
        }
    }
}
