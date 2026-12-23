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
