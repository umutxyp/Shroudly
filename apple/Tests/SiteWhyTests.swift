import XCTest

/* The same cases as the desktop's (tests/net/site-why.test.js). */
final class SiteWhyTests: XCTestCase {
    let now = SiteWhy.time("2027-01-01T12:00:00Z")!
    let hour: TimeInterval = 3600
    let tr = "Europe/Istanbul"
    let file = """
    {"v":1,"generated":"2027-01-01T11:00:00.000Z","zones":{"tr":"Europe/Istanbul Asia/Istanbul","ir":"Asia/Tehran"},
    "net":{"ir":{"level":"cut","since":"2026-12-31T20:00:00.000Z"}},"down":[{"name":"Discord","domains":["discord.com","discord.gg"],"since":null}],
    "since":{"tr":{"audiomack.com":"2026-12-17"}},"blocked":{"tr":"audiomack.com roblox.com","ir":"x.com"}}
    """
    func parse(_ s: String) -> SiteWhy.File? { SiteWhy.parse(Data(s.utf8)) }

    func testBlockedHereAndSinceWhen() {
        let f = parse(file)
        XCTAssertEqual(SiteWhy.why(f, host: "www.audiomack.com", zone: tr, now: now), .blocked(since: "2026-12-17"))
        XCTAssertEqual(SiteWhy.why(f, host: "api.roblox.com", zone: tr, now: now), .blocked(since: nil))
        XCTAssertNil(SiteWhy.why(f, host: "api.roblox.com", zone: tr, now: now, own: true))
        XCTAssertEqual(SiteWhy.why(f, host: "www.roblox.com", zone: tr, now: now, own: true), .blocked(since: nil))
        for h in ["notroblox.com", "com", "x.com", "", "Telegram", "2001:db8::1"] { XCTAssertNil(SiteWhy.why(f, host: h, zone: tr, now: now), h) }
    }

    func testTheCountryIsTheTimeZones() {
        let f = parse(file)
        XCTAssertEqual(SiteWhy.why(f, host: "x.com", zone: "Asia/Tehran", now: now), .blocked(since: nil))
        XCTAssertNil(SiteWhy.why(f, host: "x.com", zone: "Asia/Qatar", now: now))
        XCTAssertNil(SiteWhy.why(f, host: "x.com", zone: "", now: now))
    }

    func testDownAndCutOffOnlyWhileFresh() {
        let f = parse(file)
        XCTAssertEqual(SiteWhy.why(f, host: "gateway.discord.gg", zone: tr, now: now), .down("Discord"))
        XCTAssertNil(SiteWhy.why(f, host: "gateway.discord.gg", zone: tr, now: now + 4 * hour))
        XCTAssertNil(SiteWhy.why(f, host: "x.com", zone: "Asia/Tehran", now: now + 21 * 24 * hour))
        XCTAssertEqual(SiteWhy.net(f, zone: "Asia/Tehran", now: now), "net-ir-2026-12-31")
        XCTAssertNil(SiteWhy.net(f, zone: tr, now: now))
        XCTAssertNil(SiteWhy.net(f, zone: "Asia/Tehran", now: now + 4 * hour))
    }

    func testAFileOfAnotherFormIsNotUsed() {
        for t in ["x", "{}", file.replacingOccurrences(of: "\"v\":1", with: "\"v\":2"), file.replacingOccurrences(of: "2027-01-01T11:00:00.000Z", with: "x")] { XCTAssertNil(parse(t), t) }
        let odd = parse(#"{"v":1,"generated":"2027-01-01T11:00:00Z","zones":{"tr":"Europe/Istanbul"},"down":[{"name":5},null,{"name":"A","domains":"x"}],"since":{"tr":{"audiomack.com":"<b>"}},"net":{"tr":{"level":"x"}},"blocked":{"tr":"audiomack.com","TR2":"a.com"}}"#)
        XCTAssertNotNil(odd)
        XCTAssertTrue(odd!.down.isEmpty && odd!.net.isEmpty)
        XCTAssertEqual(SiteWhy.why(odd, host: "audiomack.com", zone: tr, now: now), .blocked(since: nil))
    }

    func testTheDayIsTheDayItself() {
        XCTAssertNotNil(SiteWhy.day("2026-12-17"))
        XCTAssertTrue(SiteWhy.day("2026-12-17")!.contains("17"))
        XCTAssertNil(SiteWhy.day(nil))
    }
}
