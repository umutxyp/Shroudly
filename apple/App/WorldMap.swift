import SwiftUI

/*
 * The map behind the Protection page, as on the desktop and Android
 * (components/WorldMap.js, android WorldMap.kt): the countries in grey with
 * their borders, the one this device is in lit (green while protected,
 * amber with a problem, grey while off), a dot on it, and a line to the
 * user's own server's country while it carries the traffic. The shapes are
 * world-map.txt (made by scripts/world-map.js from Natural Earth, public
 * domain): one country a line, "CC x,y M.. l.. z" on a 4000 x 2832 plane.
 *
 * 2.7.16: the heat of where Shroudly is open now (crowd), drawn as the
 * desktop draws it (components/WorldMap.js drawHeat): soft spots added
 * where they overlap, the sum coloured from a cool blue to red.
 */
struct WorldMapData {
    let size: CGSize
    let places: [String: CGPoint]
    let shapes: [(cc: String, path: Path)]

    /* Read once for the whole app; nil if the file is missing. */
    static let shared: WorldMapData? = {
        guard let url = Bundle.main.url(forResource: "world-map", withExtension: "txt"),
              let text = try? String(contentsOf: url, encoding: .utf8) else { return nil }
        return parse(text)
    }()

    static func parse(_ text: String) -> WorldMapData? {
        var w: CGFloat = 4000, h: CGFloat = 2832
        var places: [String: CGPoint] = [:]
        var shapes: [(cc: String, path: Path)] = []
        for line in text.split(separator: "\n", omittingEmptySubsequences: true) {
            if line.hasPrefix("#") { continue }
            if line.hasPrefix("size ") {
                let p = line.split(separator: " ")
                if p.count >= 3, let a = Double(p[1]), let b = Double(p[2]) { w = a; h = b }
                continue
            }
            let parts = line.split(separator: " ", maxSplits: 2)
            guard parts.count >= 2 else { continue }
            let cc = String(parts[0])
            let pt = parts[1].split(separator: ",").compactMap { Double($0) }
            if pt.count == 2, cc != "XX", places[cc] == nil { places[cc] = CGPoint(x: pt[0], y: pt[1]) }
            if parts.count == 3, let p = path(parts[2]) { shapes.append((cc, p)) }
        }
        return shapes.isEmpty ? nil : WorldMapData(size: CGSize(width: w, height: h), places: places, shapes: shapes)
    }

    /* The file's paths: M x y (a ring's start), l dx dy … (relative lines),
     * z (closed). Nothing else is written there. */
    static func path(_ d: Substring) -> Path? {
        var p = Path()
        var any = false
        var cmd: Character = " "
        var x = 0.0, y = 0.0
        var nums: [Double] = []
        var token = ""
        func flush() {
            guard !token.isEmpty else { return }
            if let v = Double(token) { nums.append(v) }
            token = ""
            if nums.count == 2 {
                if cmd == "M" { x = nums[0]; y = nums[1]; p.move(to: CGPoint(x: x, y: y)); cmd = "l" }
                else { x += nums[0]; y += nums[1]; p.addLine(to: CGPoint(x: x, y: y)) }
                any = true
                nums.removeAll(keepingCapacity: true)
            }
        }
        for c in d {
            switch c {
            case "M", "l": flush(); cmd = c
            case "z", "Z": flush(); p.closeSubpath()
            case " ": flush()
            case "-": flush(); token.append(c)
            default: token.append(c)
            }
        }
        flush()
        return any ? p : nil
    }
}

struct WorldMap: View {
    enum Tone { case on, warn, off }
    /* The device's country (or nil), the own server's (or nil). */
    let home: String?
    let to: String?
    let tone: Tone
    /* How many times closer than the whole world. */
    var zoom: CGFloat = 4.2
    var crowd: Crowd? = nil

    /* How many are open in each country and city (counts only). */
    struct Crowd: Equatable {
        struct City: Equatable { let cc: String; let city: String; let lat: Double; let lon: Double; let n: Int }
        let countries: [String: Int]
        let cities: [City]

        init?(json: Data) {
            guard let o = try? JSONSerialization.jsonObject(with: json) as? [String: Any],
                  let cs = o["countries"] as? [String: Any] else { return nil }
            func code(_ s: String) -> Bool { s.count == 2 && s.allSatisfy { ("A"..."Z").contains($0) } }
            var c: [String: Int] = [:]
            for (k, v) in cs { if code(k), let n = (v as? NSNumber)?.intValue, n > 0 { c[k] = n } }
            var list: [City] = []
            for e in (o["cities"] as? [[String: Any]] ?? []).prefix(2000) {
                guard let cc = e["cc"] as? String, code(cc), let n = (e["n"] as? NSNumber)?.intValue, n > 0,
                      let lat = (e["lat"] as? NSNumber)?.doubleValue, let lon = (e["lon"] as? NSNumber)?.doubleValue,
                      abs(lat) <= 90, abs(lon) <= 180 else { continue }
                list.append(City(cc: cc, city: String((e["city"] as? String ?? "").prefix(60)), lat: lat, lon: lon, n: n))
            }
            countries = c; cities = list
        }
        init(countries: [String: Int], cities: [City]) { self.countries = countries; self.cities = cities }
    }

    /* A point on the plane from latitude and longitude (scripts/world-map.js:
     * Mercator, 85°N to 60°S). */
    static func project(_ size: CGSize, lat: Double, lon: Double) -> CGPoint {
        func merc(_ l: Double) -> Double { log(tan(Double.pi / 4 + l * Double.pi / 360)) }
        let y0 = merc(85), y1 = merc(-60)
        let la = max(-60, min(85, lat))
        return CGPoint(x: (lon + 180) / 360 * size.width, y: (y0 - merc(la)) / (y0 - y1) * size.height)
    }

    /* Each glow: on a city, and on a country's middle for the rest; the
     * biggest last. */
    static func spots(_ m: WorldMapData, _ crowd: Crowd?) -> [(p: CGPoint, n: Int)] {
        guard let crowd else { return [] }
        var out: [(p: CGPoint, n: Int)] = []
        var inCities: [String: Int] = [:]
        for c in crowd.cities {
            out.append((project(m.size, lat: c.lat, lon: c.lon), c.n))
            inCities[c.cc, default: 0] += c.n
        }
        for (cc, n) in crowd.countries {
            let rest = n - (inCities[cc] ?? 0)
            if rest > 0, let at = m.places[cc] { out.append((at, rest)) }
        }
        return out.sorted { $0.n < $1.n }
    }
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30, paused: tone == .off || home == nil || reduceMotion)) { tl in
            Canvas { ctx, size in
                guard let m = WorldMapData.shared, size.width > 0, size.height > 0 else { return }
                draw(ctx, size, m, pulse: tone == .off || reduceMotion ? 0 : tl.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 2.4) / 2.4)
            }
        }
        .background(Theme.mapSea)
        .accessibilityElement()
        .accessibilityLabel(label)
    }

    private var label: String {
        guard let h = home else { return tr("mapAriaWorld") }
        return tr("mapAria", ["country": Self.name(h) ?? h])
    }

    static func name(_ cc: String?) -> String? {
        guard let cc, cc.count == 2 else { return nil }
        let lang = Bundle.main.preferredLocalizations.first ?? "en"
        return Locale(identifier: lang).localizedString(forRegionCode: cc)
    }

    static func flag(_ cc: String?) -> String? {
        guard let cc, cc.count == 2, cc.allSatisfy({ $0.isASCII && $0.isLetter }) else { return nil }
        return String(String.UnicodeScalarView(cc.uppercased().unicodeScalars.compactMap { Unicode.Scalar(0x1F1E6 + $0.value - 65) }))
    }

    /* The part of the plane shown: centred on home (the whole world without
     * it), wide enough for the own server's country too; then cut to the
     * view's shape, filling it. */
    private func box(_ m: WorldMapData, _ size: CGSize, _ at: CGPoint?, _ far: CGPoint?) -> CGRect {
        var cx = at?.x ?? m.size.width / 2
        var cy = at?.y ?? m.size.height * 0.46
        var vw = at != nil ? m.size.width / zoom : m.size.width
        if let at, let far {
            cx = (at.x + far.x) / 2; cy = (at.y + far.y) / 2
            vw = max(vw, abs(far.x - at.x) * 1.5, abs(far.y - at.y) * 2.4)
        }
        vw = min(vw, m.size.width)
        let aspect = size.height / size.width
        var vh = vw * aspect
        if vh > m.size.height { vh = m.size.height; vw = vh / aspect }
        cx = max(vw / 2, min(m.size.width - vw / 2, cx))
        cy = max(vh / 2, min(m.size.height - vh / 2, cy))
        return CGRect(x: cx - vw / 2, y: cy - vh / 2, width: vw, height: vh)
    }

    private func draw(_ ctx: GraphicsContext, _ size: CGSize, _ m: WorldMapData, pulse: Double) {
        let at = home.flatMap { m.places[$0] }
        let far = to.flatMap { $0 == home ? nil : m.places[$0] }
        let b = box(m, size, at, far)
        let s = size.width / b.width
        var c = ctx
        c.translateBy(x: -b.minX * s, y: -b.minY * s)
        c.scaleBy(x: s, y: s)
        let px = 1 / s
        let lit: Color = tone == .on ? Theme.mapHomeOn : tone == .warn ? Theme.mapHomeWarn : Theme.mapHomeOff
        let border = StrokeStyle(lineWidth: 1.1 * px, lineJoin: .round)
        for shape in m.shapes {
            c.fill(shape.path, with: .color(shape.cc == home ? lit : Theme.mapLand))
            c.stroke(shape.path, with: .color(Theme.mapSea), style: border)
        }
        if let img = HeatCache.shared.image(m, crowd, b, size) {
            c.draw(Image(decorative: img, scale: 1), in: b)
        }
        let mark: Color = tone == .on ? Theme.ok : tone == .warn ? Theme.warn : Theme.faintText
        func circle(_ p: CGPoint, _ r: CGFloat) -> Path { Path(ellipseIn: CGRect(x: p.x - r, y: p.y - r, width: 2 * r, height: 2 * r)) }
        if let at, let far {
            var arc = Path()
            arc.move(to: at)
            let lift = hypot(far.x - at.x, far.y - at.y) * 0.28
            arc.addQuadCurve(to: far, control: CGPoint(x: (at.x + far.x) / 2, y: (at.y + far.y) / 2 - lift))
            c.stroke(arc, with: .color(Theme.accent), style: StrokeStyle(lineWidth: 2.2 * px, lineCap: .round))
            c.fill(circle(far, 5 * px), with: .color(Theme.mapSea))
            c.stroke(circle(far, 5 * px), with: .color(Theme.accent), lineWidth: 2.2 * px)
        }
        if let at {
            c.fill(circle(at, 34 * px), with: .color(mark.opacity(0.12)))
            if pulse > 0 {
                c.stroke(circle(at, (10 + 28 * pulse) * px), with: .color(mark.opacity(0.8 * (1 - pulse))), lineWidth: 2 * px)
            }
            c.fill(circle(at, 10 * px), with: .color(Theme.mapSea))
            c.fill(circle(at, 7 * px), with: .color(mark))
        }
    }
}

/* The heat as an image for one view: made at half the view's points, kept
 * until the places or the view change (the pulse redraws 30 times a second). */
final class HeatCache {
    static let shared = HeatCache()
    private var key = ""
    private var last: CGImage?
    private lazy var palette: [UInt32] = {
        // A cool blue (a few) to red (the most), as the desktop's.
        let stops: [(Double, (Double, Double, Double))] = [
            (0, (0x2F, 0x6B, 0xFF)), (0.35, (0x1F, 0xC7, 0xD4)), (0.55, (0x3D, 0xDC, 0x84)),
            (0.72, (0xFF, 0xD4, 0x3B)), (0.86, (0xFF, 0x92, 0x2B)), (1, (0xF0, 0x3E, 0x3E)),
        ]
        return (0..<256).map { i in
            let t = Double(i) / 255
            let j = max(1, stops.firstIndex { $0.0 >= t } ?? stops.count - 1)
            let (t0, a) = stops[j - 1], (t1, b) = stops[j]
            let f = t1 > t0 ? (t - t0) / (t1 - t0) : 0
            let r = UInt32(a.0 + (b.0 - a.0) * f), g = UInt32(a.1 + (b.1 - a.1) * f), bl = UInt32(a.2 + (b.2 - a.2) * f)
            return r | (g << 8) | (bl << 16)
        }
    }()

    func image(_ m: WorldMapData, _ crowd: WorldMap.Crowd?, _ b: CGRect, _ size: CGSize) -> CGImage? {
        let spots = WorldMap.spots(m, crowd)
        guard !spots.isEmpty else { return nil }
        let w = max(1, Int(size.width / 2)), h = max(1, Int(size.height / 2))
        let k = "\(Int(b.minX)),\(Int(b.minY)),\(Int(b.width)),\(w),\(h),\(spots.map { "\(Int($0.p.x)):\(Int($0.p.y)):\($0.n)" }.joined(separator: ","))"
        if k == key, let last { return last }
        guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                  space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
              let grad = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: [CGColor(red: 0, green: 0, blue: 0, alpha: 1), CGColor(red: 0, green: 0, blue: 0, alpha: 0)] as CFArray, locations: [0, 1])
        else { return nil }
        // Top-left origin, as the plane.
        ctx.translateBy(x: 0, y: CGFloat(h)); ctx.scaleBy(x: 1, y: -1)
        let scale = CGFloat(w) / b.width
        let closer = min(2.2, max(1, sqrt(4000 / 4.2 / b.width)))
        let top = Double(spots.map(\.n).max() ?? 1)
        for s in spots {
            let x = (s.p.x - b.minX) * scale, y = (s.p.y - b.minY) * scale
            let r = (9 + 17 * CGFloat(sqrt(Double(s.n) / top))) * closer / 2 * 2
            if x < -r || y < -r || x > CGFloat(w) + r || y > CGFloat(h) + r { continue }
            ctx.setAlpha(CGFloat(0.22 + 0.78 * (log1p(Double(s.n)) / log1p(top))))
            ctx.drawRadialGradient(grad, startCenter: CGPoint(x: x, y: y), startRadius: 0, endCenter: CGPoint(x: x, y: y), endRadius: r, options: [])
        }
        guard let data = ctx.data else { return nil }
        let px = data.bindMemory(to: UInt32.self, capacity: w * h)
        for i in 0..<(w * h) {
            let a = Int(px[i] >> 24)
            if a == 0 { continue }
            let out = UInt32(min(235, Double(a) * 1.6))
            // Premultiplied: each colour scaled by the alpha.
            let c = palette[a]
            let r = (c & 0xFF) * out / 255, g = ((c >> 8) & 0xFF) * out / 255, bl = ((c >> 16) & 0xFF) * out / 255
            px[i] = r | (g << 8) | (bl << 16) | (out << 24)
        }
        last = ctx.makeImage()
        key = k
        return last
    }
}
