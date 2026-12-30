import XCTest

/* The Tor bridge store, as the desktop's (tests/net/bridge-store.test.js). */
final class BridgeStoreTests: XCTestCase {
    let fp = "2CF11CD4B8334A365952D7139BE356E55F2DEBC3"
    func obfs(_ i: Int) -> String { "obfs4 192.0.2.\(i):443 \(fp) cert=abc\(i) iat-mode=0" }
    func web(_ i: Int) -> String { "webtunnel [2001:db8::\(i)]:443 \(fp) url=https://w\(i).example/x ver=0.0.7" }
    func plain(_ i: Int) -> String { "198.51.100.\(i):9001 \(fp)" }

    func testOnlyBridgeLinesOfTheKind() {
        XCTAssertEqual(BridgeStore.line("obfs4", "Bridge obfs4  192.0.2.1:443 \(fp) cert=x iat-mode=0"), "obfs4 192.0.2.1:443 \(fp) cert=x iat-mode=0")
        XCTAssertEqual(BridgeStore.line("vanilla", plain(1)), plain(1))
        XCTAssertNil(BridgeStore.line("vanilla", "198.51.100.1:9001"))
        XCTAssertNil(BridgeStore.line("obfs4", web(1)))
        XCTAssertEqual(BridgeStore.line("webtunnel", web(1)), web(1))
        XCTAssertNotNil(BridgeStore.line("meek", "meek_lite 192.0.2.20:80 url=https://a front=b utls"))
        XCTAssertNil(BridgeStore.line("obfs4", "\(obfs(1))\nBridge evil"))
        XCTAssertNil(BridgeStore.line("obfs4", "obfs4 192.0.2.1:443 é"))
    }

    func testTheServersAnswerIsCleaned() {
        let json = #"{"country":"RU","bridges":{"obfs4":["\#(obfs(1))","\#(obfs(1))","junk"],"vanilla":["\#(plain(1))"],"nope":["x"]}}"#
        let b = BridgeStore.fromJSON(Data(json.utf8))
        XCTAssertEqual(b["obfs4"], [obfs(1)])
        XCTAssertEqual(b["vanilla"], [plain(1)])
        XCTAssertNil(b["nope"])
    }

    func testThoseThatAnswerHereAreTakenFirst() {
        let many = ["obfs4": (1...40).map { obfs($0) }]
        let n = { (l: String) in Int(l.components(separatedBy: "192.0.2.")[1].prefix { $0 != ":" })! }
        let size = BridgeStore.pickOf["obfs4"]!
        let p = BridgeStore.pick(many) { n($1) <= 20 ? true : n($1) <= 30 ? false : nil }["obfs4"]!
        XCTAssertEqual(p.filter { n($0) <= 20 }.count, size - 2)
        XCTAssertEqual(p.filter { n($0) > 30 }.count, 2)
        XCTAssertEqual(BridgeStore.pick(many) { n($1) <= 30 ? false : nil }["obfs4"]!.filter { n($0) > 30 }.count, size)
        XCTAssertEqual(BridgeStore.pick(many) { _, _ in false }["obfs4"]!.count, size)
    }

    func testTheScanDialsTheBridgeItselfAndOnlyTheInternet() {
        XCTAssertEqual(BridgeScan.target("obfs4", obfs(3)), .init(host: "192.0.2.3", port: 443, tls: false))
        XCTAssertEqual(BridgeScan.target("vanilla", plain(4)), .init(host: "198.51.100.4", port: 9001, tls: false))
        XCTAssertEqual(BridgeScan.target("vanilla", "[2001:4860::1]:9001 \(fp)"), .init(host: "2001:4860::1", port: 9001, tls: false))
        XCTAssertEqual(BridgeScan.target("webtunnel", web(1)), .init(host: "w1.example", port: 443, tls: true))
        XCTAssertEqual(BridgeScan.target("webtunnel", "webtunnel [2001:db8::1]:443 \(fp) url=https://h.example:8443/a")?.port, 8443)
        XCTAssertNil(BridgeScan.target("snowflake", "snowflake 192.0.2.3:80 X"))
        XCTAssertNil(BridgeScan.target("obfs4", "obfs4 name:443 x"))
        for a in ["192.168.1.1", "127.0.0.1", "10.10.34.35", "::1", "fd00::1", "fe80::1", "2001:db8::1", "x",
                  "192.0.0.8", "::7f00:1", "::ffff:127.0.0.1", "::ffff:192.168.1.1", "64:ff9b::7f00:1", "64:ff9b:1::1", "2002:7f00:1::"] { XCTAssertFalse(BridgeScan.publicAddr(a), a) }
        for a in ["1.1.1.1", "2606:4700::1111", "::ffff:8.8.8.8", "64:ff9b::808:808", "2002:808:808::1"] { XCTAssertTrue(BridgeScan.publicAddr(a), a) }
        XCTAssertEqual(RemoteConfig.bridgeSources(["bridgeSources": ["https://raw.githubusercontent.com/a/b/HEAD/{kind}.txt", "https://evil.example/{kind}"]]), ["https://raw.githubusercontent.com/a/b/HEAD/{kind}.txt"])
        XCTAssertEqual(RemoteConfig.bridgeScan(["bridgeScan": ["off": true, "atOnce": 500]]).atOnce, 0)
    }

    func testAStartGetsAFewOfEachKindTheStoresFirst() {
        let many = ["obfs4": (1...50).map { obfs($0) }, "webtunnel": (1...30).map { web($0) }, "vanilla": [plain(1)]]
        let p = BridgeStore.pick(many)
        XCTAssertEqual(p["obfs4"]?.count, BridgeStore.pickOf["obfs4"])
        XCTAssertEqual(p["webtunnel"]?.count, BridgeStore.pickOf["webtunnel"])
        XCTAssertEqual(Set(p["obfs4"] ?? []).count, p["obfs4"]?.count)
        let m = BridgeStore.withStore(["obfs4": [obfs(9)], "vanilla": [plain(2)]], ["obfs4": [obfs(1), obfs(9)], "snowflake": ["snowflake 192.0.2.3:80 X"]])
        XCTAssertEqual(m["obfs4"], [obfs(9), obfs(1)])
        XCTAssertEqual(m["vanilla"], [plain(2)])
        XCTAssertEqual(m["snowflake"]?.count, 1)
    }
}
