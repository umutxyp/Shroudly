package me.codeshare.shroudly

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EngineEventTest {
    /* Every UDP flow the engine takes was in use (core/src/engine.c). */
    @Test
    fun udpFull() {
        val ev = EngineEvent.parse("""{"type":"udp_full","max":1024}""")
        assertEquals(EngineEvent.UdpFull(1024), ev)
        assertTrue((ev as EngineEvent.UdpFull).line.startsWith("UDP: 1024 flows at once"))
    }

    /* Datagrams nothing answered (core/src/engine.c). */
    @Test
    fun udpMute() {
        val ev = EngineEvent.parse("""{"type":"udp_mute","host":"192.0.2.7","port":50012,"sent":14,"secs":6,"server":0}""")
        assertEquals("UDP to 192.0.2.7:50012: 14 sent in 6 s and nothing came back (a game, a call)", (ev as EngineEvent.UdpMute).line)
        assertEquals("UDP to [2001:db8::7]:443 through your own server: 5 sent in 5 s and nothing came back (a game, a call)",
            (EngineEvent.parse("""{"type":"udp_mute","host":"2001:db8::7","port":443,"sent":5,"secs":5,"server":1}""") as EngineEvent.UdpMute).line)
    }

    /* A first question that needed asking anew (core/src/engine.c, udp_ask). */
    @Test
    fun udpAsk() {
        val ev = EngineEvent.parse("""{"type":"udp_ask","host":"192.0.2.7","port":3478,"way":1}""")
        assertEquals("UDP to 192.0.2.7:3478: answered once asked again from a new port (a game, a call); this network's next ones start that way", (ev as EngineEvent.UdpAsk).line)
    }

    @Test
    fun ready() {
        assertEquals(EngineEvent.Ready(41234, 27), EngineEvent.parse("""{"type":"ready","port":41234,"techniques":27}"""))
        // Newer engines also give their pid.
        assertEquals(EngineEvent.Ready(41234, 27, 9911), EngineEvent.parse("""{"type":"ready","port":41234,"techniques":27,"pid":9911}"""))
    }

    @Test
    fun stats() {
        val ev = EngineEvent.parse(
            """{"type":"stats","conns_total":12,"conns_active":3,"bytes_up":4096,"bytes_down":1048576,""" +
                """"desync":2,"tls":9,"http":1,"probe_ok":0,"probe_fail":0}""",
        )
        assertEquals(EngineEvent.Stats(12, 3, 4096, 1048576, 2, 9, 1, 0, 0), ev)
    }

    @Test
    fun hostEvents() {
        val b = EngineEvent.parse("""{"type":"bypass","host":"example.com","strategy":"split(sni)","attempts":2,"family":"ipv4"}""")
        assertEquals(EngineEvent.Host("bypass", "example.com", "split(sni)", 2, "ipv4", null, null, false, false), b)
        assertEquals("", (b as EngineEvent.Host).took)
        // how long the site took to open, where the engine says (2.6.83 and later)
        val timed = EngineEvent.parse("""{"type":"bypass","host":"a.example","strategy":"tlsrec-sni-mid","attempts":3,"family":"ipv4","ms":2437}""") as EngineEvent.Host
        assertEquals(2437L, timed.ms)
        assertEquals(", 2.4 s", timed.took)
        val c = EngineEvent.parse("""{"type":"cut","host":"a.example","strategy":"stall","attempts":64,"family":"ipv6","note":"site_ok"}""")
        assertEquals("site_ok", (c as EngineEvent.Host).note)
        assertEquals("ipv6", c.family)
        val u = EngineEvent.parse("""{"type":"unreachable","host":"gone.example","stage":"dns"}""") as EngineEvent.Host
        assertEquals("dns", u.stage)
        val bl = EngineEvent.parse("""{"type":"blocked","host":"x.example","attempts":9,"family":"ipv4","alert":true,"site_ok":true}""") as EngineEvent.Host
        assertTrue(bl.alert && bl.siteOk)
        // a stream that is not TLS or HTTP: marked, with its port
        val r = EngineEvent.parse("""{"type":"unreachable","host":"149.154.167.50","stage":"connect","ips":1,"raw":true,"port":443,"cport":50123}""") as EngineEvent.Host
        assertTrue(r.raw && r.port == 443 && r.host == "149.154.167.50")
        assertTrue(!bl.raw && bl.port == 0)
        // a technique kept for a site that opened it again: its age starts over
        assertEquals(EngineEvent.Kept("discord.com", "tlsrec-sni-mid"),
            EngineEvent.parse("""{"type":"kept","host":"discord.com","strategy":"tlsrec-sni-mid"}"""))
    }

    @Test
    fun errorsAndStop() {
        assertEquals(EngineEvent.Error("listen failed", -3), EngineEvent.parse("""{"type":"error","code":-3,"msg":"listen failed"}"""))
        assertEquals(EngineEvent.Error("code 7", 7), EngineEvent.parse("""{"type":"error","code":7}"""))
        assertEquals(EngineEvent.Stopped, EngineEvent.parse("""{"type":"stopped"}"""))
        assertEquals(EngineEvent.Other("raw_stats"), EngineEvent.parse("""{"type":"raw_stats","n":1}"""))
    }

    @Test
    fun notJson() {
        assertEquals(EngineEvent.Text("hello"), EngineEvent.parse("hello"))
        assertEquals(EngineEvent.Text("""{"type":"ready""""), EngineEvent.parse("""{"type":"ready""""))
        assertEquals(EngineEvent.Text("""{"port":1}"""), EngineEvent.parse("""{"port":1}"""))
        assertEquals(EngineEvent.Text("""{"type":"x"} trailing"""), EngineEvent.parse("""{"type":"x"} trailing"""))
    }

    @Test
    fun flatJsonValues() {
        val m = FlatJson.parse("""{ "s": "a\"b\\cé\n", "n": -12, "d": 1.5, "t": true, "f": false, "z": null, "e": {} }""")
        assertNull(m) // nested objects are not engine lines
        val ok = FlatJson.parse("""{ "s": "a\"b\\cé\n", "n": -12, "d": 1.5, "t": true, "f": false, "z": null }""")!!
        assertEquals("a\"b\\cé\n", ok["s"])
        assertEquals(-12L, ok["n"])
        assertEquals(1.5, ok["d"])
        assertEquals(true, ok["t"])
        assertEquals(false, ok["f"])
        assertTrue(ok.containsKey("z") && ok["z"] == null)
        assertEquals(emptyMap<String, Any?>(), FlatJson.parse("{}"))
    }

    @Test
    fun engineArgs() {
        assertEquals(
            listOf("--listen", "127.0.0.1", "--port", "4000", "--strategy", "split(sni)", "--auto", "--doh",
                "--doh-port", "5353", "--block-ip", "10.10.34.34", "--block-ip", "1.2.3.4"),
            Engine.args(4000, 5353, listOf("10.10.34.34", "1.2.3.4")),
        )
        assertEquals(listOf("--listen", "127.0.0.1", "--port", "4000", "--strategy", "split(sni)", "--auto", "--doh"), Engine.args(4000, 0, emptyList()))
    }

    @Test
    fun engineArgsWithTheStandInRange() {
        val a = Engine.args(4000, 0, listOf("1.2.3.4"), fakeNet = Engine.FAKE_NET)
        assertEquals("198.18.0.0/15", a[a.indexOf("--fake-net") + 1])
        assertTrue("--fake-net" !in Engine.args(4000, 0, emptyList()))
    }

    @Test
    fun theStandInRangeCoversTheTunnelsAddresses() {
        // 198.18.0.0/15 is 198.18.0.0 to 198.19.255.255.
        for (a in listOf(TunnelConfig.ADDRESS_V4, TunnelConfig.DNS_V4) + TunnelConfig.MAPPED_RANGES) {
            val first = a.split('.').map { it.toInt() }
            assertTrue(a, first[0] == 198 && first[1] in 18..19)
        }
    }

    /* A site connected where the network's own DNS says (issue #37): parsed,
     * and logged as the desktop logs it. */
    @Test
    fun netDns() {
        val e = EngineEvent.parse("{\"type\":\"netdns\",\"host\":\"googlevideo.com\",\"addr\":\"5.160.12.34\",\"stage\":\"try\"}")
        assertEquals(EngineEvent.NetDns("googlevideo.com", "5.160.12.34", "try"), e)
        assertEquals("googlevideo.com: the addresses encrypted DNS gives get nowhere here; trying the one this network's DNS gives (5.160.12.34)", NetDnsText.line(e as EngineEvent.NetDns))
        assertEquals("googlevideo.com: opened at the address this network's DNS gives (5.160.12.34)", NetDnsText.line(e.copy(stage = "ok")))
        assertEquals("googlevideo.com: the address this network's DNS gives (5.160.12.34) gets nowhere either", NetDnsText.line(e.copy(stage = "bad")))
        assertEquals("googlevideo.com: this network's DNS gives the same addresses (5.160.12.34); they get nowhere here", NetDnsText.line(e.copy(stage = "same")))
    }

    /* A name tried at another server of its site (a name blocked by its own
     * address, as Roblox Studio's pulsar.roblox.com on TTNet). */
    @Test
    fun netDnsAtTheSitesOtherServer() {
        val e = EngineEvent.parse("{\"type\":\"netdns\",\"host\":\"pulsar.roblox.com\",\"addr\":\"128.116.50.3\",\"stage\":\"try\",\"via\":\"kin\"}")
        assertEquals(EngineEvent.NetDns("pulsar.roblox.com", "128.116.50.3", "try", "kin"), e)
        assertEquals("pulsar.roblox.com: its addresses get nowhere here; trying another of its site's servers that answers here (128.116.50.3)", NetDnsText.line(e as EngineEvent.NetDns))
        assertEquals("pulsar.roblox.com: opened at another of its site's servers (128.116.50.3)", NetDnsText.line(e.copy(stage = "ok")))
        assertEquals("pulsar.roblox.com: another of its site's servers (128.116.50.3) gets nowhere either", NetDnsText.line(e.copy(stage = "bad")))
    }

    @Test
    fun theSameNetworkDnsLineOnceInTenMinutes() {
        val ev = EngineEvent.NetDns("googleapis.com", "2001:4188:2:600:10:10:34:36", "bad")
        val t = 5_000_000_000L
        assertTrue(NetDnsText.once(ev, t))
        assertFalse(NetDnsText.once(ev, t + 1_000))
        assertTrue(NetDnsText.once(EngineEvent.NetDns("googleapis.com", "2001:4188:2:600:10:10:34:36", "try"), t + 1_000))
        assertTrue(NetDnsText.once(ev, t + NetDnsText.AGAIN_MS))
    }

    @Test
    fun whatAServerCannotTakeIsKeptAndGivenBack() {
        val ev = EngineEvent.parse("""{"type":"refused","host":"clientsettingscdn.roblox.com","strategy":"tlsrec-sni-mid","next":"split-sni","avoid":1}""") as EngineEvent.Refused
        assertEquals("clientsettingscdn.roblox.com", ev.host)
        assertEquals("split-sni", ev.next)
        assertEquals(1, ev.avoid)
        val now = 2_000_000_000_000L
        var kept = Avoids.remember(null, ev.host, ev.avoid, now - 60_000)
        kept = Avoids.remember(kept, "bad host", 1, now)
        assertEquals(listOf("AVOID clientsettingscdn.roblox.com 1 60"), Avoids.commands(kept, now))
        assertTrue(Avoids.commands(kept, now + Avoids.TTL_MS).isEmpty())
    }
}
