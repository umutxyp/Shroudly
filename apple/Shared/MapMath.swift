import CoreGraphics
import Foundation

/*
 * What the map works out before it draws (App/WorldMap.swift), the same as
 * the desktop's (components/WorldMap.js) and Android's (MapMath.kt): how far
 * it can be moved, which countries' names fit and where, and how strongly a
 * country is tinted. Plain numbers (Tests/MapMathTests.swift).
 */
enum MapMath {
    /* How far the view may go: until the whole world fits, whatever the
     * screen's shape (aspect: height over width), and 40 times closer. */
    static func limits(_ size: CGSize, aspect: CGFloat) -> ClosedRange<CGFloat> {
        (size.width / 40)...max(size.width, aspect > 0 ? size.height / aspect : size.width)
    }

    /* The view's middle may reach any point of the map, so that every edge
     * and corner can be brought clear of what lies over it. */
    static func keepOn(_ size: CGSize, _ lim: ClosedRange<CGFloat>, cx: CGFloat, cy: CGFloat, vw: CGFloat) -> (cx: CGFloat, cy: CGFloat, vw: CGFloat) {
        (min(max(cx, 0), size.width), min(max(cy, 0), size.height), min(max(vw, lim.lowerBound), lim.upperBound))
    }

    /* How many in each country have no city known. */
    private static func unplaced(_ countries: [String: Int], _ cities: [(cc: String, n: Int)]) -> [String: Int] {
        var rest = countries
        for c in cities where rest[c.cc] != nil { rest[c.cc]! -= c.n }
        return rest.filter { $0.value > 0 }
    }

    /* Those in countries too small for an outline of their own (Bahrain,
     * Singapore, Malta): there is nothing to tint, so they are a glow on the
     * country itself, which is as good as a point. */
    static func small(countries: [String: Int], cities: [(cc: String, n: Int)], wide: [String: CGSize]) -> [String: Int] {
        unplaced(countries, cities).filter { wide[$0.key] == nil }
    }

    /* The countries with some whose city is not known: how strong their
     * tint is, 0.25 to 0.7, by how many. (A point on the country's middle
     * would be a place nobody is at.) */
    static func tints(countries: [String: Int], cities: [(cc: String, n: Int)]) -> [String: Double] {
        let left = unplaced(countries, cities)
        let top = log1p(Double(left.values.max() ?? 1))
        return left.mapValues { 0.25 + 0.45 * log1p(Double($0)) / top }
    }

    /* From how close a country without an outline has its name (points per unit). */
    private static let tiny: CGFloat = 1.6

    /* A country's name on the map, and how many are open in it now after it. */
    struct Label: Equatable {
        let cc: String
        let name: String
        let count: String
        let rtl: Bool
        /* Its middle, on the map; */
        let at: CGPoint
        /* from there to where the name ends and the count begins, in points. */
        let cut: CGFloat
    }

    /* The names to write for this view: the user's own country first, then
     * those with some open now, then the largest; each only where it fits
     * its own land and touches no other name nor what lies over the map
     * (avoid, in points of the map). dp: how many points one unit of the map
     * is; box: what is seen, in units; measure: a text's width in points.
     * dot: the user's own place, in units; the name of their country stands
     * over or under it, not on it. */
    static func labels(places: [String: CGPoint], wide: [String: CGSize], dp: CGFloat, box: CGRect, home: String?,
                       avoid: [CGRect], counts: [String: Int], nameOf: (String) -> String?, countOf: (Int) -> String,
                       dot: CGPoint? = nil, measure: (String) -> CGFloat) -> [Label] {
        var out: [Label] = []
        var taken = avoid
        // Those without an outline too, where there is something to say.
        let small = Set(counts.keys).union([home].compactMap { $0 }).filter { wide[$0] == nil }
        let seen = (Array(wide.keys) + small).filter { cc in
            guard let at = places[cc] else { return false }
            return at.x >= box.minX && at.x <= box.maxX && at.y >= box.minY && at.y <= box.maxY
        }
        let order = seen.sorted { a, b in
            if (a == home) != (b == home) { return a == home }
            let na = counts[a] ?? 0, nb = counts[b] ?? 0
            if na != nb { return na > nb }
            let sa = wide[a].map { $0.width * $0.height } ?? 0, sb = wide[b].map { $0.width * $0.height } ?? 0
            return sa != sb ? sa > sb : a < b
        }
        for cc in order {
            guard let at = places[cc] else { continue }
            let land = wide[cc]
            let w = (land?.width ?? 0) * dp, h = (land?.height ?? 0) * dp
            let n = counts[cc].flatMap { $0 > 0 ? countOf($0) : nil } ?? ""
            let own = cc == home
            if !own, land == nil ? dp < tiny : n.isEmpty ? (w < 26 || h < 12) : w < 13 { continue }
            guard let name = nameOf(cc) else { continue }
            let nameLen = measure(name)
            let countLen = n.isEmpty ? 0 : 14 + measure(n)
            let len = nameLen + countLen
            if !own, land != nil, len > (n.isEmpty ? w * 1.15 + 10 : w * 2 + 60) { continue }
            var y = at.y * dp + (land == nil && !own ? 16 : 0)   // under its glow
            if own, let dot, abs(dot.x * dp - at.x * dp) < len / 2 + 12, abs(dot.y * dp - y) < 17 { y = dot.y * dp + (y < dot.y * dp ? -17 : 17) }
            let r = CGRect(x: at.x * dp - len / 2 - 5, y: y - 9, width: len + 10, height: 18)
            if taken.contains(where: { r.minX < $0.maxX && r.maxX > $0.minX && r.minY < $0.maxY && r.maxY > $0.minY }) { continue }
            taken.append(r)
            // A name read from the right has its count on its left.
            let rtl = name.unicodeScalars.contains { (0x0590...0x08FF).contains($0.value) }
            out.append(Label(cc: cc, name: name, count: n, rtl: rtl, at: CGPoint(x: at.x, y: y / dp), cut: (rtl ? countLen - nameLen : nameLen - countLen) / 2))
            if out.count >= 90 { break }
        }
        return out
    }

    /* The dot's radius in points: 3.2 to 5.5, by its country's size on screen. */
    static func dot(_ wide: CGSize?, dp: CGFloat) -> CGFloat {
        guard let wide else { return 4.5 }
        return min(5.5, max(3.2, sqrt(wide.width * wide.height) * dp * 0.028))
    }

    /* A glow's radius in points (weight 0 to 1), and how strong it is; a
     * small country is not all glow. */
    static func glow(_ weight: CGFloat, wide: CGSize?, dp: CGFloat, closer: CGFloat) -> CGFloat {
        let own = wide.map { sqrt($0.width * $0.height) * dp } ?? .greatestFiniteMagnitude
        return min((26 + 36 * weight) * closer, max(16, own * 0.36))
    }
    static func strength(_ weight: CGFloat) -> CGFloat { 0.34 + 0.6 * weight * weight }

    /* A glow's fall from its middle to its edge: a bright heart in a wide,
     * faint bell. */
    static let bellAt: [CGFloat] = [0, 0.06, 0.12, 0.2, 0.3, 0.45, 0.6, 0.75, 0.88, 1]
    static let bell: [CGFloat] = bellAt.map { r in
        let e = exp(-4.5)
        return max(0, 0.5 * ((exp(-4.5 * r * r) - e) / (1 - e)) + 0.5 * exp(-26 * r * r))
    }
}
