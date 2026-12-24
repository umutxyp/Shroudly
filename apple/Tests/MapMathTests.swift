import XCTest

/* The map's numbers (Shared/MapMath.swift), as the desktop's test has them
 * (tests/net/map-design.test.js) and Android's (MapMathTest.kt). */
final class MapMathTests: XCTestCase {
    private let world = CGSize(width: 4000, height: 2832)

    func testEveryEdgeCanBeBroughtToTheMiddle() {
        // A phone held upright, and a wide window.
        for aspect in [2.17, 0.62] as [CGFloat] {
            let lim = MapMath.limits(world, aspect: aspect)
            for (x, y) in [(-500, -500), (9000, 9000), (0, 2832), (4000, 0)] as [(CGFloat, CGFloat)] {
                let v = MapMath.keepOn(world, lim, cx: x, cy: y, vw: 900)
                XCTAssertEqual(v.cx, min(max(x, 0), 4000)); XCTAssertEqual(v.cy, min(max(y, 0), 2832))
            }
            // Out until the whole world fits, in until 40 times.
            let out = MapMath.keepOn(world, lim, cx: 0, cy: 0, vw: 1e6).vw
            XCTAssertGreaterThanOrEqual(out, 4000); XCTAssertGreaterThanOrEqual(out * aspect, 2831)
            XCTAssertEqual(MapMath.keepOn(world, lim, cx: 0, cy: 0, vw: 1).vw, 100)
        }
    }

    func testTintOnlyForThoseWithoutACity() {
        let t = MapMath.tints(countries: ["TR": 10, "DE": 3, "VN": 1], cities: [("TR", 6), ("DE", 3)])
        XCTAssertEqual(Set(t.keys), ["TR", "VN"])
        XCTAssertEqual(t["TR"]!, 0.7, accuracy: 0.001)
        XCTAssertLessThan(t["VN"]!, t["TR"]!)
        XCTAssertTrue(MapMath.tints(countries: [:], cities: []).isEmpty)
    }

    /* Bahrain, Singapore, Malta: a place on the map, no land of its own there. */
    func testACountryWithoutAnOutlineIsThereToo() {
        XCTAssertEqual(MapMath.small(countries: ["BH": 2, "TR": 5], cities: [("TR", 3)], wide: ["TR": CGSize(width: 10, height: 10)]), ["BH": 2])
        func label(_ dp: CGFloat, _ home: String?, _ counts: [String: Int]) -> MapMath.Label? {
            MapMath.labels(places: ["BH": CGPoint(x: 2562, y: 1590)], wide: [:], dp: dp, box: CGRect(x: 0, y: 0, width: 4000, height: 2832), home: home,
                           avoid: [], counts: counts, nameOf: { _ in "Bahrain" }, countOf: { "\($0)" }, measure: { CGFloat($0.count) * 6.4 }).first
        }
        XCTAssertEqual(label(2, nil, ["BH": 2])?.count, "2")
        XCTAssertNil(label(0.5, nil, ["BH": 2]), "not from far away")
        XCTAssertNil(label(2, nil, [:]), "nothing to say about it")
        XCTAssertEqual(label(0.5, "BH", [:])?.name, "Bahrain", "the user's own always")
    }

    func testNames() {
        let places = ["TR": CGPoint(x: 100, y: 100), "DE": CGPoint(x: 100, y: 104), "FR": CGPoint(x: 400, y: 100), "LU": CGPoint(x: 300, y: 300), "IR": CGPoint(x: 600, y: 100)]
        let wide = ["TR": CGSize(width: 90, height: 60), "DE": CGSize(width: 120, height: 90), "FR": CGSize(width: 100, height: 90), "LU": CGSize(width: 4, height: 4), "IR": CGSize(width: 100, height: 90)]
        func run(_ avoid: [CGRect] = [], _ counts: [String: Int] = [:]) -> [MapMath.Label] {
            MapMath.labels(places: places, wide: wide, dp: 1, box: CGRect(x: 0, y: 0, width: 1000, height: 1000), home: "TR", avoid: avoid, counts: counts,
                           nameOf: { $0 == "IR" ? "ایران" : $0 }, countOf: { String($0) }, measure: { CGFloat($0.count) * 6 })
        }
        let plain = run()
        XCTAssertEqual(plain.first?.cc, "TR", "the user's own country first")
        XCTAssertFalse(plain.contains { $0.cc == "DE" }, "no name over another")
        XCTAssertFalse(plain.contains { $0.cc == "LU" }, "none where it does not fit")
        XCTAssertTrue(plain.contains { $0.cc == "FR" })
        XCTAssertFalse(run([CGRect(x: 380, y: 80, width: 60, height: 60)]).contains { $0.cc == "FR" }, "none under what lies over the map")
        let some = run([], ["FR": 12, "IR": 7])
        XCTAssertEqual(some.first { $0.cc == "FR" }?.count, "12")
        XCTAssertLessThan(some.first { $0.cc == "FR" }!.cut, 0, "the count is the longer half here")
        let ir = some.first { $0.cc == "IR" }!
        XCTAssertTrue(ir.rtl)
        XCTAssertEqual(ir.cut, (14 + 6 - 30) / 2)
    }

    func testTheUsersCountryIsNotWrittenOnTheirDot() {
        func at(_ dot: CGPoint?) -> CGFloat {
            MapMath.labels(places: ["TR": CGPoint(x: 100, y: 100)], wide: ["TR": CGSize(width: 90, height: 60)], dp: 2, box: CGRect(x: 0, y: 0, width: 500, height: 500),
                           home: "TR", avoid: [], counts: [:], nameOf: { $0 }, countOf: { String($0) }, dot: dot, measure: { CGFloat($0.count) * 6 })[0].at.y * 2
        }
        XCTAssertEqual(at(nil), 200)
        XCTAssertEqual(at(CGPoint(x: 101, y: 98)), 213, "under a dot over its middle")
        XCTAssertEqual(at(CGPoint(x: 101, y: 103)), 189, "over a dot under its middle")
        XCTAssertEqual(at(CGPoint(x: 160, y: 100)), 200, "beside it: as it was")
    }

    func testDotAndGlow() {
        XCTAssertEqual(MapMath.dot(nil, dp: 1), 4.5)
        XCTAssertEqual(MapMath.dot(CGSize(width: 1, height: 1), dp: 1), 3.2)
        XCTAssertEqual(MapMath.dot(CGSize(width: 4000, height: 4000), dp: 1), 5.5)
        XCTAssertEqual(MapMath.glow(1, wide: CGSize(width: 10, height: 10), dp: 1, closer: 1), 16)
        XCTAssertEqual(MapMath.glow(1, wide: nil, dp: 1, closer: 1), 62)
        XCTAssertEqual(MapMath.bell.first!, 1, accuracy: 0.001)
        XCTAssertEqual(MapMath.bell.last!, 0, accuracy: 0.001)
        for (a, b) in zip(MapMath.bell, MapMath.bell.dropFirst()) { XCTAssertGreaterThan(a, b) }
    }
}
