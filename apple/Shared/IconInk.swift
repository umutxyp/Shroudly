import Foundation

/* A site's icon in one colour, as the logos beside it: from its pixels, how
 * much of the text's colour each one gets. The same as the desktop's
 * components/icon-ink.js, which says how and why; a change goes to both, and
 * to Android's IconInk.kt. Pure, for the tests. */
enum IconInk {
    private static func far(_ p: ArraySlice<UInt8>, _ c: [Double]) -> Double {
        let i = p.startIndex
        let x = Double(p[i]) - c[0], y = Double(p[i + 1]) - c[1], z = Double(p[i + 2]) - c[2]
        return (x * x + y * y + z * z).squareRoot()
    }

    /* The commonest colour among the pixels at these places, and what part
     * of them is near it. */
    private static func main(_ px: [UInt8], _ at: [Int]) -> (colour: [Double], near: Double) {
        var bins = [Int: [Double]]()
        for i in at {
            let k = Int(px[i] >> 5) << 6 | Int(px[i + 1] >> 5) << 3 | Int(px[i + 2] >> 5)
            var b = bins[k] ?? [0, 0, 0, 0]
            b[0] += 1; b[1] += Double(px[i]); b[2] += Double(px[i + 1]); b[3] += Double(px[i + 2])
            bins[k] = b
        }
        // The same one every time where two are as common.
        let top = bins.max { ($0.value[0], -$0.key) < ($1.value[0], -$1.key) }!.value
        let c = [top[1] / top[0], top[2] / top[0], top[3] / top[0]]
        return (c, Double(at.filter { far(px[$0..<$0 + 3], c) < 60 }.count) / Double(at.count))
    }

    /* px: the RGBA (not premultiplied) of an n×n picture. nil when there is
     * nothing to see in it. */
    static func of(_ px: [UInt8], _ n: Int) -> [UInt8]? {
        var solid = [Int](), edge = [Int](), edges = 0
        for y in 0..<n {
            for x in 0..<n {
                let i = (y * n + x) * 4
                let rim = x == 0 || y == 0 || x == n - 1 || y == n - 1
                if rim { edges += 1 }
                if px[i + 3] < 128 { continue }
                solid.append(i)
                if rim { edge.append(i) }
            }
        }
        let area = Double(n * n)
        guard Double(solid.count) >= area * 0.02 else { return nil }
        let back = Double(edge.count) > Double(edges) * 0.9 ? main(px, edge) : nil
        let filled = (back?.near ?? 0) > 0.8
        let from = filled ? back!.colour : main(px, solid).colour
        let apart = solid.map { far(px[$0..<$0 + 3], from) }.filter { $0 > 40 }.sorted()
        if filled && Double(apart.count) < area * 0.01 { return nil }
        let most = apart.isEmpty ? 0 : max(60, apart[Int(Double(apart.count) * 0.75)])
        let whole = from.min()! > 200
        return (0..<n * n).map { k in
            let i = k * 4
            let d = most > 0 ? min(1, max(0, far(px[i..<i + 3], from) / most - 0.12) / 0.8) : 0
            let light = whole ? 1 : min(1, max(0, (Double(min(px[i], px[i + 1], px[i + 2])) - 150) / 70))
            return UInt8(max(0, min(255, Double(px[i + 3]) * (filled ? d : 1 - d * max(0.45, light)))))
        }
    }

    /* The part of it that is drawn on, as a square. */
    static func drawnOn(_ ink: [UInt8], _ n: Int) -> (x: Double, y: Double, side: Double)? {
        var x0 = n, y0 = n, x1 = -1, y1 = -1
        for y in 0..<n { for x in 0..<n where ink[y * n + x] > 40 { x0 = min(x0, x); x1 = max(x1, x); y0 = min(y0, y); y1 = max(y1, y) } }
        guard x1 >= 0 else { return nil }
        let side = max(x1 - x0, y1 - y0) + 1
        return (Double(x0 + x1 + 1 - side) / 2, Double(y0 + y1 + 1 - side) / 2, Double(side))
    }
}
