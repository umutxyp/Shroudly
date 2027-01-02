import XCTest

/* What opened sites, kept across restarts and for each network (NetLearned). */
final class NetLearnedTests: XCTestCase {
    private var d: UserDefaults!
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    override func setUp() {
        UserDefaults.standard.removePersistentDomain(forName: "net-learned-tests")
        d = UserDefaults(suiteName: "net-learned-tests")
    }
    override func tearDown() { UserDefaults.standard.removePersistentDomain(forName: "net-learned-tests") }

    func testEachNetworkHasItsOwnAndAllOfThemOne() {
        let n = NetLearned(d)
        n.on(NetLearned.mark(kind: "wifi", gateways: ["192.168.1.1"]))
        n.remember("a.example", "split(sni)", now: now)
        n.on(NetLearned.mark(kind: "mobile", gateways: []))
        n.remember("a.example", "oob(1)", now: now.addingTimeInterval(1))
        n.save()
        let back = NetLearned(d)
        back.on(NetLearned.mark(kind: "wifi", gateways: ["192.168.1.1"]))
        let later = now.addingTimeInterval(61)
        XCTAssertEqual(back.commands(now: later), ["LEARN a.example oob(1) 60", "LEARN a.example split(sni) 61"], "this network's own last, so it is the one used")
        XCTAssertEqual(back.commands(moved: true, now: later), ["LEARN a.example split(sni) 61"])
        back.on(NetLearned.mark(kind: "wifi", gateways: ["10.0.0.1"]))
        XCTAssertEqual(back.commands(moved: true, now: later), [])
        XCTAssertEqual(back.commands(now: later), ["LEARN a.example oob(1) 60"])
        let text = String(data: d.data(forKey: NetLearned.key)!, encoding: .utf8)!
        XCTAssertFalse(text.contains("192.168"), "the network itself is not written down")
    }

    func testOnlySoManyAndOnlyWhatIsSound() {
        let n = NetLearned(d)
        for i in 0..<20 { n.on("wifi 10.0.0.\(i)"); n.remember("s\(i).example", "split(1)", now: now.addingTimeInterval(Double(i))) }
        n.on("wifi 10.0.0.0"); XCTAssertEqual(n.commands(moved: true, now: now), [])
        n.on("wifi 10.0.0.19")
        for i in 0..<400 { n.remember("x\(i).example", "split(1)", now: now.addingTimeInterval(100 + Double(i))) }
        let later = now.addingTimeInterval(1000)
        XCTAssertEqual(n.commands(moved: true, now: later).count, NetLearned.sites)
        XCTAssertEqual(n.commands(now: later).count, NetLearned.sites + NetLearned.sitesAll)
        n.remember("bad host", "split(1)"); n.remember("b.example", "rm;-rf"); n.remember("c.example", "raw-1")
        XCTAssertFalse(n.commands(now: later).contains { $0.contains("bad host") || $0.contains("rm;") || $0.contains("raw-") })
        XCTAssertEqual(n.commands(now: now.addingTimeInterval(NetLearned.ttl + 1000)), [], "a month old: forgotten")
        n.forget("x399.example")
        XCTAssertFalse(n.commands(now: later).contains { $0.contains("x399.example") })
    }

    func testANetworkIsToldByItsRouter() {
        let a = NetLearned.mark(kind: "wifi", gateways: ["fe80::1%en0", "192.168.1.1"])
        XCTAssertEqual(a, NetLearned.mark(kind: "wifi", gateways: ["192.168.1.1", "fe80::1%en1"]))
        XCTAssertEqual(a, NetLearned.mark(kind: "wifi", gateways: ["192.168.1.1"]), "the IPv6 router is heard of later: the same network")
        XCTAssertNotEqual(a, NetLearned.mark(kind: "wifi", gateways: ["192.168.1.254"]))
        XCTAssertEqual(NetLearned.mark(kind: "wifi", gateways: ["fe80::1%en0"]), "wifi fe80::1")
        XCTAssertEqual(NetLearned.mark(kind: "wifi", gateways: []), "")
    }

    func testNothingIsKeptForANetworkNotKnown() {
        let n = NetLearned(d)
        n.on("")
        n.remember("a.example", "split(1)", now: now)
        XCTAssertEqual(n.commands(moved: true, now: now), [])
        XCTAssertEqual(n.commands(now: now).count, 1)
    }

    func testADamagedStoreStartsAnew() {
        d.set(Data("{".utf8), forKey: NetLearned.key)
        let n = NetLearned(d)
        n.on("wifi x"); n.remember("a.example", "split(1)", now: now); n.save()
        XCTAssertEqual(NetLearned(d).commands(now: now).count, 1)
    }
}
