import XCTest

/* A site's own icon (Shared/SiteIconFinder.swift, IconInk.swift): who is
 * asked for it, what counts as one, and what it becomes in one colour. The
 * same cases as the desktop's tests/net/site-icons.test.js. */
final class SiteIconTests: XCTestCase {
    private let png = Data([0x89, 0x50, 0x4e, 0x47] + [UInt8](repeating: 0, count: 40))
    private actor Asked { var list = [String](); func add(_ s: String) { list.append(s) } }
    private let asked = Asked()

    private func ok(_ d: Data, _ type: String = "image/png") -> SiteIconFinder.Answer { .init(status: 200, type: type, body: d) }
    private func moved(_ to: String) -> SiteIconFinder.Answer { .init(status: 302, location: to) }

    private func find(_ host: String, _ sites: [String: SiteIconFinder.Answer], open: Set<String>? = nil) async -> Data? {
        let names = open ?? Set(sites.keys.map { String($0.prefix { $0 != "/" }) })
        let log = asked
        return await SiteIconFinder(open: { names.contains($0) }, ask: { url, _, _ in
            let k = url.absoluteString.replacingOccurrences(of: "https://", with: "")
            await log.add(k)
            return sites[k] ?? .init(status: 404)
        }).find(host)
    }

    func testTheUsualPlaceThenWhatThePageNames() async {
        let usual = await find("a.example.com", ["a.example.com/favicon.ico": ok(png)])
        XCTAssertEqual(usual, png)
        let page = "<html><head><link rel=\"stylesheet\" href=\"/a.css\"><link rel='icon' sizes='16x16' href='/16.png'><link rel=\"icon\" type=\"image/svg+xml\" href=\"/i.svg\"><link rel=\"shortcut icon\" sizes=\"64x64\" href=\"https://cdn.example.net/64.png?a=1&amp;b=2\"></head><body><link rel=icon href=/late.png></body></html>"
        let named = await find("b.example.com", ["b.example.com/": ok(Data(page.utf8), "text/html; charset=utf-8"), "cdn.example.net/64.png?a=1&b=2": ok(png)])
        XCTAssertEqual(named, png)
        let list = await asked.list
        XCTAssertEqual(Array(list.dropFirst()), ["b.example.com/favicon.ico", "b.example.com/", "cdn.example.net/64.png?a=1&b=2"])
    }

    func testOnlyNamesThatAreOpenAreAsked() async {
        let www = await find("c.example.com", ["c.example.com/favicon.ico": moved("https://www.c.example.com/i.png"), "www.c.example.com/i.png": ok(png)])
        XCTAssertNotNil(www)
        let sites = ["d.example.com/favicon.ico": moved("https://never.example.org/i.png"), "never.example.org/i.png": ok(png),
                     "d.example.com/": ok(Data("<head><link rel=icon href=https://never.example.org/i.png></head>".utf8), "text/html")]
        let none = await find("d.example.com", sites, open: ["d.example.com"])
        XCTAssertNil(none)
        for to in ["http://e.example.com/i.png", "https://e.example.com:8443/i.png", "https://a@e.example.com/i.png", "https://10.0.0.1/i.png", "ftp://x"] {
            let got = await find("e.example.com", ["e.example.com/favicon.ico": moved(to), "e.example.com/i.png": ok(png), "10.0.0.1/i.png": ok(png)])
            XCTAssertNil(got, to)
        }
        let circle = await find("f.example.com", ["f.example.com/favicon.ico": moved("/favicon.ico")])
        XCTAssertNil(circle)
        let list = await asked.list
        XCTAssertFalse(list.contains { $0.hasPrefix("never") })
        XCTAssertEqual(list.filter { $0 == "f.example.com/favicon.ico" }.count, 3)
        XCTAssertFalse(SiteIconFinder.isName("10.0.0.1") || SiteIconFinder.isName("localhost") || SiteIconFinder.isName("a b.com"))
    }

    func testOnlyAPictureCounts() async {
        let page = await find("g.example.com", ["g.example.com/favicon.ico": ok(Data("<html>not found, and so on</html>".utf8))])
        XCTAssertNil(page)
        XCTAssertTrue(SiteIconFinder.isPicture(Data([0, 0, 1, 0, 2, 0] + [UInt8](repeating: 0, count: 40))))
        XCTAssertFalse(SiteIconFinder.isPicture(Data(count: 40)))
        XCTAssertFalse(SiteIconFinder.isPicture(Data("<svg xmlns=\"http://www.w3.org/2000/svg\"/>".utf8)))
    }

    private let n = 32
    private func draw(_ at: (Int, Int) -> [UInt8]?) -> [UInt8] { (0..<n * n).flatMap { (at($0 % n, $0 / n) ?? [0, 0, 0]) + [at($0 % n, $0 / n) == nil ? 0 : 255] } }
    private func inner(_ x: Int, _ y: Int) -> Bool { (12...19).contains(x) && (12...19).contains(y) }
    private func round(_ x: Int, _ y: Int) -> Bool { pow(Double(x) - 15.5, 2) + pow(Double(y) - 15.5, 2) < 200 }

    func testInOneColour() throws {
        let red: [UInt8] = [220, 30, 30], white: [UInt8] = [255, 255, 255], blue: [UInt8] = [30, 60, 200], yellow: [UInt8] = [250, 210, 60]
        func at(_ ink: [UInt8], _ x: Int, _ y: Int) -> UInt8 { ink[y * n + x] }
        var ink = try XCTUnwrap(IconInk.of(draw { inner($0, $1) ? white : blue }, n))
        XCTAssertTrue(at(ink, 15, 15) > 240 && at(ink, 2, 2) < 15, "a white letter on a blue square: the letter alone")
        XCTAssertEqual(IconInk.drawnOn(ink, n)?.side, 8)
        ink = try XCTUnwrap(IconInk.of(draw { inner($0, $1) ? red : white }, n))
        XCTAssertTrue(at(ink, 15, 15) > 240 && at(ink, 2, 2) < 15, "a red letter on white")
        ink = try XCTUnwrap(IconInk.of(draw { !round($0, $1) ? nil : inner($0, $1) ? white : red }, n))
        XCTAssertTrue(at(ink, 15, 15) < 15 && at(ink, 5, 15) > 240 && at(ink, 0, 0) == 0, "a white letter in a red round: cut out")
        ink = try XCTUnwrap(IconInk.of(draw { !round($0, $1) ? nil : $0 < 16 ? blue : yellow }, n))
        XCTAssertTrue(at(ink, 8, 15) > 120 && at(ink, 24, 15) > 120, "two colours: both stay")
        XCTAssertNil(IconInk.of(draw { _, _ in nil }, n))
        XCTAssertNil(IconInk.of(draw { _, _ in blue }, n))
    }
}
