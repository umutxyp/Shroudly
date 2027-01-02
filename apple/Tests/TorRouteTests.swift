import XCTest

/* The last way out (Tunnel/TorRoute.swift): the bridges taken from the Tor
 * Project's bundle, Snowflake's rendezvous read off its line, and the engine
 * told only when nothing else carries everything already. */
final class TorRouteTests: XCTestCase {
    func testBridgesWellFormedLinesOnly() {
        let json = #"{"bridges":{"snowflake":["snowflake 192.0.2.3:80 2B28 url=https://x.example/ fronts=a.example,b.example ice=stun:s.example:3478","bad\nline"],"meek":["meek_lite 192.0.2.20:80 url=https://m.example front=f.example"],"evil":["x y"]}}"#
        let b = TorRoute.bridgesOf(Data(json.utf8))
        XCTAssertEqual(Set(b.keys), ["snowflake", "meek"])
        XCTAssertEqual(b["snowflake"]?.count, 1)
        XCTAssertEqual(TorRoute.param(b["snowflake"]![0], "url"), "https://x.example/")
        XCTAssertEqual(TorRoute.param(b["snowflake"]![0], "fronts"), "a.example,b.example")
        XCTAssertEqual(TorRoute.param(b["snowflake"]![0], "ice"), "stun:s.example:3478")
        XCTAssertNil(TorRoute.param(b["snowflake"]![0], "missing"))
    }

    func testTheBundlesListIsInTheTunnel() throws {
        // Fetched with the libraries (apple/scripts/fetch-tor.js); a build
        // without it has no last way out, and says so by `available`.
        guard let url = Bundle(for: Self.self).url(forResource: "tor-bridges", withExtension: "json")
                ?? Bundle.main.url(forResource: "tor-bridges", withExtension: "json") else { throw XCTSkip("no tor-bridges.json in this build") }
        let b = TorRoute.bridgesOf(try Data(contentsOf: url))
        XCTAssertFalse(b["snowflake"]?.isEmpty ?? true, "the bundle's Snowflake bridges")
    }

    func testEngineToldOnlyWithoutOwnServer() {
        XCTAssertFalse(AppSettings().torLastResort, "off until the user allows it (owner, 2026-11-23)")
        var s = AppSettings()
        s.torLastResort = true
        let a = EngineArgs.make(port: 1, dohPort: 2, settings: s, authFile: nil, blockIps: [], fallbackFile: "/tmp/fb")
        XCTAssertEqual(Array(a.suffix(2)), ["--fallback-file", "/tmp/fb"])
        let own = EngineArgs.make(port: 1, dohPort: 2, settings: s, authFile: nil, blockIps: [], upstreamFile: "/tmp/up", fallbackFile: "/tmp/fb")
        XCTAssertFalse(own.contains("--fallback-file"), "the user's own server carries everything")
        XCTAssertTrue(own.contains("--upstream-file"))
    }

    func testSettingKeptAndPartOfTheTunnel() {
        let d = UserDefaults(suiteName: "TorRouteTests")!
        d.removePersistentDomain(forName: "TorRouteTests")
        let store = SettingsStore(defaults: d)
        XCTAssertFalse(store.load().torLastResort, "nothing stored: off")
        // Nothing stored but Tor allowed before (a Shroudly up to 2.6.89 whose
        // user said yes): it stays on.
        d.set(true, forKey: "torApproved")
        XCTAssertTrue(store.load().torLastResort, "allowed before: on")
        d.set(false, forKey: "torApproved")
        var s = store.load()
        s.torLastResort = true
        store.save(s)
        XCTAssertTrue(store.load().torLastResort)
        XCTAssertFalse(s.sameTunnel(as: AppSettings()), "a change restarts the tunnel")
        s.torLastResort = false
        store.save(s)
        XCTAssertFalse(store.load().torLastResort)
    }

    func testOnlyOnTheMac() {
        #if os(macOS)
        // The libraries are there in a build that fetched them.
        _ = TorRoute.available
        #else
        XCTAssertFalse(TorRoute.available, "an iPhone's or Apple TV's tunnel has no room for Tor")
        #endif
    }

    func testThisCountrysBridgesFirstAndRemembered() {
        // As shroudly.codeshare.me/v1/bridges answers (tests/net/tor-route.test.js, TorRouteTest.kt).
        let json = #"{"country":"ru","bridges":{"webtunnel":["webtunnel [2001:db8::1]:443 FFFF url=https://w.example/x ver=0.0.1","bad\nline"],"obfs4":["obfs4 198.51.100.7:4444 BBBB cert=y iat-mode=0"],"other":["x"]}}"#
        let c = TorRoute.countryBridgesOf(Data(json.utf8))
        XCTAssertNotNil(c)
        let bundled = ["obfs4": ["obfs4 203.0.113.1:443 A cert=x iat-mode=0"], "snowflake": ["snowflake 192.0.2.3:80 X"]]
        let m = TorRoute.mergeBridges(c, bundled)
        XCTAssertEqual(Set(m.keys), ["webtunnel", "obfs4", "snowflake"])
        XCTAssertEqual(m["obfs4"], ["obfs4 198.51.100.7:4444 BBBB cert=y iat-mode=0", "obfs4 203.0.113.1:443 A cert=x iat-mode=0"])
        XCTAssertEqual(m["webtunnel"]?.count, 1, "a line with a newline is dropped")
        let lines = TorRoute.countryLines(m)
        XCTAssertTrue(lines[0].hasPrefix("webtunnel "))
        XCTAssertEqual(lines.last, "snowflake 192.0.2.3:80 X")
        XCTAssertTrue(TorRoute.mergeBridges(nil, [:]).isEmpty)
        XCTAssertNil(TorRoute.countryBridgesOf(Data("<html>".utf8)))

        let d = UserDefaults(suiteName: "TorRouteCountry")!
        d.removePersistentDomain(forName: "TorRouteCountry")
        XCTAssertNil(TorRoute.remembered(d))
        let now = Date()
        TorRoute.remember(c, d, now: now)
        XCTAssertEqual(TorRoute.remembered(d, now: now.addingTimeInterval(60))?["obfs4"], c?["obfs4"])
        XCTAssertNil(TorRoute.remembered(d, now: now.addingTimeInterval(TorRoute.countryKeep + 1)), "not after a day")
        TorRoute.remember(nil, d)
        XCTAssertNil(TorRoute.remembered(d), "forgotten when they no longer get through")
    }

    /* What the Tor question names (an Iran Telegram report: a bare IPv6
     * address, never answered, Telegram stayed shut). */
    func testTheQuestionNamesTheApp() {
        var q = TorNotice.label(had: nil, hadRank: -1, host: "2001:4188:2:600:10:10:34:35")
        XCTAssertEqual(q.0, "2001:4188:2:600:10:10:34:35"); XCTAssertEqual(q.1, 0)
        q = TorNotice.label(had: q.0, hadRank: q.1, host: "t.me")
        XCTAssertEqual(q.0, "Telegram"); XCTAssertEqual(q.1, 2)
        for h in ["2001:b28:f23d:f001::a", "example.com", ""] {
            XCTAssertEqual(TorNotice.label(had: q.0, hadRank: q.1, host: h).0, "Telegram", "kept over \(h)")
        }
        XCTAssertEqual(TorNotice.label(had: nil, hadRank: -1, host: "[2001:67c:4e8:f004::a]").0, "Telegram")
        XCTAssertEqual(TorNotice.label(had: nil, hadRank: -1, host: "149.154.167.92").0, "Telegram")
        // Looked up by the app's own site (why it stays shut, SiteWhy).
        for (h, site) in ["149.154.167.92": "telegram.org", "[2001:67c:4e8:f004::a]": "telegram.org", "t.me": "t.me", "roblox.com": "roblox.com", "8.8.8.8": "8.8.8.8", "": ""] {
            XCTAssertEqual(TorNotice.siteOf(h), site)
        }
        let site = TorNotice.label(had: nil, hadRank: -1, host: "www.example.org")
        XCTAssertEqual(site.1, 1)
        XCTAssertEqual(TorNotice.label(had: site.0, hadRank: site.1, host: "172.217.117.4").0, "www.example.org")
        // One of an app's many names: the app, not the name (X's files
        // come from abs.twimg.com, which says nothing to the user).
        let x = TorNotice.label(had: site.0, hadRank: site.1, host: "abs.twimg.com")
        XCTAssertEqual(x.0, "X (Twitter)"); XCTAssertEqual(x.1, 2)
        XCTAssertEqual(TorNotice.label(had: nil, hadRank: -1, host: "www.youtube.com").0, "YouTube")
        XCTAssertNil(TorNotice.appOf("notyoutube.com"))
        XCTAssertEqual(TorNotice.label(had: "192.0.2.1", hadRank: 0, host: "x.example").0, "x.example")
        XCTAssertNil(TorNotice.appOf("149.154.176.1"))
        XCTAssertNil(TorNotice.appOf("nottelegram.org"))
        XCTAssertEqual(TorNotice.label(had: nil, hadRank: -1, host: "").0, "")
    }

    // Webtunnel bridges dialled at the address encrypted DNS gave (Iran's DNS
    // answered their names with the block page, 10.10.34.35).
    func testWebtunnelHost() {
        let l = "webtunnel [2001:db8::1]:443 ABCD url=https://Bridge.Example.com/path ver=0.0.1"
        XCTAssertEqual(TorRoute.webtunnelHost(l)?.host, "bridge.example.com")
        XCTAssertEqual(TorRoute.webtunnelHost(l)?.port, 443)
        XCTAssertEqual(TorRoute.webtunnelHost("webtunnel 192.0.2.1:80 AB url=https://b.example:8443/x")?.port, 8443)
        XCTAssertEqual(TorRoute.webtunnelHost("webtunnel 192.0.2.1:80 AB url=http://b.example/x")?.port, 80)
        XCTAssertNil(TorRoute.webtunnelHost(l + " addr=203.0.113.5:443"), "a line with its own addr= stays")
        XCTAssertNil(TorRoute.webtunnelHost("webtunnel 192.0.2.1:80 AB url=https://203.0.113.5/x"), "an address needs no lookup")
        XCTAssertNil(TorRoute.webtunnelHost("webtunnel 192.0.2.1:80 AB url=https://[2001:db8::5]/x"))
        XCTAssertNil(TorRoute.webtunnelHost("obfs4 192.0.2.1:80 AB url=https://b.example/"))
        XCTAssertNil(TorRoute.webtunnelHost("webtunnel 192.0.2.1:80 AB"))
    }

    func testPublicAddr() {
        for a in ["203.0.113.5", "8.8.8.8", "2606:4700::1111"] { XCTAssertTrue(TorRoute.publicAddr(a), a) }
        for a in ["10.10.34.35", "127.0.0.1", "192.168.1.1", "172.16.0.1", "100.64.0.1", "169.254.1.1", "0.0.0.0", "224.0.0.1",
                  "198.18.0.1", "::1", "::", "fd00::1", "fe80::1", "ff02::1", "2001:db8::1", "bridge.example", ""] {
            XCTAssertFalse(TorRoute.publicAddr(a), a)
        }
        XCTAssertEqual(TorRoute.pick(["10.10.34.35", "2606:4700::1", "203.0.113.5"]), "203.0.113.5", "IPv4 first, never the block page")
        XCTAssertEqual(TorRoute.pick(["2606:4700::1"]), "2606:4700::1")
        XCTAssertNil(TorRoute.pick(["10.10.34.35"]))
    }

    func testPinWebtunnel() {
        let l = "webtunnel [2001:db8::1]:443 ABCD url=https://bridge.example.com/p ver=0.0.1"
        XCTAssertEqual(TorRoute.pinWebtunnel(l, ["bridge.example.com": "203.0.113.5"]), l + " addr=203.0.113.5:443")
        XCTAssertEqual(TorRoute.pinWebtunnel(l, ["bridge.example.com": "2606:4700::1"]), l + " addr=[2606:4700::1]:443")
        XCTAssertEqual(TorRoute.pinWebtunnel(l, [:]), l, "a name not looked up: dialled as before")
        let o = "obfs4 192.0.2.1:80 AB cert=x iat-mode=0"
        XCTAssertEqual(TorRoute.pinWebtunnel(o, ["bridge.example.com": "203.0.113.5"]), o)
    }
}
