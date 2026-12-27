import CoreText
import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/*
 * The map behind the Protection page, as on the desktop and Android
 * (components/WorldMap.js, android WorldMap.kt): the countries in grey with
 * their borders and their names in the user's language, the one this device
 * is in lit (green while protected, amber with a problem, grey while off), a
 * dot on the user's own city, and a line to the user's own server's country
 * while it carries the traffic. The shapes are world-map.txt (made by
 * scripts/world-map.js from Natural Earth, public domain): one country a
 * line, "CC x,y M.. l.. z" on a 4000 x 2832 Mercator plane.
 *
 * It moves as a map does (MapTouch, MapMover): a finger drags it, every edge
 * and corner to the middle, two pinch it, a double tap puts it back. Where
 * Shroudly is open now (crowd): a glow on each city, kept inside its
 * country's borders, how many after the country's name, and a tint on a
 * country for those whose city is not known.
 *
 * Drawn only when something in it changes: the ring going out from the dot
 * is a view of its own over it. While it is moved each frame draws only the
 * countries in view; the names are chosen anew ten times a second and drawn
 * from pictures made once (NameTags), and the heat keeps its picture.
 */
struct WorldMapData {
    let size: CGSize
    let places: [String: CGPoint]
    /* box: what of the plane it covers, so what is out of view is not drawn. */
    let shapes: [(cc: String, path: Path, box: CGRect)]
    /* Each country's largest piece of land, its width and height (France's
     * own, not French Guiana's): whether its name fits on it. */
    let wide: [String: CGSize]

    /* Read once for the whole app; nil if the file is missing. */
    static let shared: WorldMapData? = {
        guard let url = Bundle.main.url(forResource: "world-map", withExtension: "txt"), let d = try? Data(contentsOf: url) else { return nil }
        return parse([UInt8](d))
    }()

    static func parse(_ text: [UInt8]) -> WorldMapData? {
        var w: CGFloat = 4000, h: CGFloat = 2832
        var places: [String: CGPoint] = [:]
        var shapes: [(cc: String, path: Path, box: CGRect)] = []
        var wide: [String: CGSize] = [:]
        for line in text.split(separator: 10) {
            if line.first == 35 { continue }                                  // "#"
            let parts = line.split(separator: 32, maxSplits: 2)               // " "
            guard parts.count >= 2 else { continue }
            let cc = String(decoding: parts[0], as: UTF8.self)
            if cc == "size" {
                let n = numbers(line.dropFirst(5))
                if n.count >= 2 { w = n[0]; h = n[1] }
                continue
            }
            let pt = numbers(parts[1])
            if pt.count == 2, cc != "XX", places[cc] == nil { places[cc] = CGPoint(x: pt[0], y: pt[1]) }
            guard parts.count == 3 else { continue }
            let p = path(parts[2]) { ring in
                guard cc != "XX" else { return }
                if let o = wide[cc], o.width * o.height >= ring.width * ring.height { return }
                wide[cc] = ring
            }
            if let p { shapes.append((cc, p, p.boundingRect)) }
        }
        return shapes.isEmpty ? nil : WorldMapData(size: CGSize(width: w, height: h), places: places, shapes: shapes, wide: wide)
    }

    /* A number at i (-12, 3.5), i after it; nil when there is none. */
    private static func number(_ b: UnsafeBufferPointer<UInt8>, _ i: inout Int) -> CGFloat? {
        var v: CGFloat = 0, sign: CGFloat = 1, any = false
        if i < b.count, b[i] == 45 { sign = -1; i += 1 }
        while i < b.count, b[i] >= 48, b[i] <= 57 { v = v * 10 + CGFloat(b[i] - 48); any = true; i += 1 }
        if i < b.count, b[i] == 46 {
            i += 1
            var part: CGFloat = 0.1
            while i < b.count, b[i] >= 48, b[i] <= 57 { v += CGFloat(b[i] - 48) * part; part /= 10; any = true; i += 1 }
        }
        return any ? v * sign : nil
    }
    private static func numbers(_ d: ArraySlice<UInt8>) -> [CGFloat] {
        d.withUnsafeBufferPointer { b in
            var out: [CGFloat] = [], i = 0
            while i < b.count { if let v = number(b, &i) { out.append(v) } else { i += 1 } }
            return out
        }
    }

    /* The file's paths: M x y (a ring's start), l dx dy … (relative lines),
     * z (closed). Nothing else is written there. ring: each ring's width and
     * height. Read byte by byte: it is done as the app opens. */
    static func path(_ d: ArraySlice<UInt8>, ring: (CGSize) -> Void = { _ in }) -> Path? {
        let p = CGMutablePath()
        d.withUnsafeBufferPointer { b in
            var i = 0, starts = false
            var x: CGFloat = 0, y: CGFloat = 0
            var x0: CGFloat = 0, x1: CGFloat = 0, y0: CGFloat = 0, y1: CGFloat = 0
            while i < b.count {
                switch b[i] {
                case 77: starts = true; i += 1                                // M
                case 122, 90: p.closeSubpath(); ring(CGSize(width: x1 - x0, height: y1 - y0)); i += 1   // z
                case 45, 48...57:
                    guard let a = number(b, &i) else { return }
                    while i < b.count, b[i] == 32 || b[i] == 44 { i += 1 }
                    guard let c = number(b, &i) else { return }
                    if starts {
                        x = a; y = c; x0 = x; x1 = x; y0 = y; y1 = y
                        p.move(to: CGPoint(x: x, y: y)); starts = false
                    } else if !p.isEmpty {
                        x += a; y += c; p.addLine(to: CGPoint(x: x, y: y))
                        x0 = min(x0, x); x1 = max(x1, x); y0 = min(y0, y); y1 = max(y1, y)
                    }
                default: i += 1                                               // l, a space
                }
            }
        }
        return p.isEmpty ? nil : Path(p)
    }

    /* A point on the plane from latitude and longitude (scripts/world-map.js:
     * Mercator, 85°N to 60°S). */
    func project(lat: Double, lon: Double) -> CGPoint {
        func merc(_ l: Double) -> Double { log(tan(Double.pi / 4 + l * Double.pi / 360)) }
        let y0 = merc(85), y1 = merc(-60)
        let la = max(-60, min(85, lat))
        return CGPoint(x: (lon + 180) / 360 * size.width, y: (y0 - merc(la)) / (y0 - y1) * size.height)
    }
}

/*
 * Where the user moved the map, and the view worked out from it: the part of
 * the plane shown (box), centred on the user's city or country in what is
 * free of cards. MapTouch moves it; WorldMap draws it.
 */
@MainActor
final class MapMover: ObservableObject {
    struct Frame: Equatable {
        var size = CGSize.zero
        /* What it starts from (plane units): its middle and width. */
        var base = CGPoint.zero
        var baseW: CGFloat = 1
        var lim: ClosedRange<CGFloat> = 1...1
        /* The middle now and the width shown. */
        var middle = CGPoint.zero
        var width: CGFloat = 1
        var box = CGRect(x: 0, y: 0, width: 1, height: 1)
        /* Points per plane unit. */
        var scale: CGFloat { size.width / max(box.width, 0.001) }
        func on(_ p: CGPoint) -> CGPoint { CGPoint(x: (p.x - box.minX) * scale, y: (p.y - box.minY) * scale) }
    }
    private struct Start: Equatable { var at: CGPoint?; var far: CGPoint?; var zoom: CGFloat = 1 }

    @Published private var moveX: CGFloat = 0
    @Published private var moveY: CGFloat = 0
    @Published private var moveK: CGFloat = 1
    /* While it moves the heat stays as it was, on its place; worked out
     * again once it rests. */
    @Published private(set) var moving = false
    /* What lies over the map (no name goes under it) and the part free of
     * it (its middle is the map's), in the window's coordinates. */
    @Published var over: [CGRect] = []
    @Published var free: CGRect?
    /* The map's own place in the window. */
    var origin = CGPoint.zero
    private(set) var frame = Frame()
    private var start = Start()

    /* The view for this size, from the user's place, the own server's
     * (both on screen) and how far it was moved. */
    func work(_ plane: CGSize, _ size: CGSize, at: CGPoint?, far: CGPoint?, zoom: CGFloat) -> Frame {
        let next = Start(at: at, far: far, zoom: zoom)
        if next != start {
            start = next
            // A new place starts it over (after this drawing, not in it).
            if moveX != 0 || moveY != 0 || moveK != 1 { Task { @MainActor in self.reset() } }
        }
        var f = Frame()
        f.size = size
        let aspect = size.height / max(size.width, 1)
        f.base = at ?? CGPoint(x: plane.width / 2, y: plane.height * 0.46)
        f.baseW = at != nil ? plane.width / zoom : min(plane.width, plane.height / aspect)
        if let at, let far {
            f.base = CGPoint(x: (at.x + far.x) / 2, y: (at.y + far.y) / 2)
            f.baseW = max(f.baseW, abs(far.x - at.x) * 1.5, abs(far.y - at.y) * 2.4)
        }
        f.baseW = min(f.baseW, plane.width)
        f.lim = MapMath.limits(plane, aspect: aspect)
        let v = MapMath.keepOn(plane, f.lim, cx: f.base.x + moveX, cy: f.base.y + moveY, vw: f.baseW / moveK)
        f.middle = CGPoint(x: v.cx, y: v.cy); f.width = v.vw
        let u = v.vw / max(size.width, 1)
        var mid = CGPoint(x: size.width / 2, y: size.height / 2)
        if let free, free.width > 0 { mid = CGPoint(x: free.midX - origin.x, y: free.midY - origin.y) }
        f.box = CGRect(x: v.cx - mid.x * u, y: v.cy - mid.y * u, width: v.vw, height: v.vw * aspect)
        frame = f
        return f
    }

    private func show(_ middle: CGPoint, _ width: CGFloat) {
        let f = frame
        guard let plane = WorldMapData.shared?.size else { return }
        // A drag past the edge is not kept: dragging back moves it at once.
        let v = MapMath.keepOn(plane, f.lim, cx: middle.x, cy: middle.y, vw: width)
        moveX = v.cx - f.base.x; moveY = v.cy - f.base.y; moveK = f.baseW / v.vw
        // Several touches may come before the next drawing.
        frame.middle = CGPoint(x: v.cx, y: v.cy)
        let u = v.vw / f.box.width
        frame.box = CGRect(x: v.cx - (f.middle.x - f.box.minX) * u, y: v.cy - (f.middle.y - f.box.minY) * u, width: f.box.width * u, height: f.box.height * u)
        frame.width = v.vw
    }

    /* The map follows the finger by this many points. */
    func pan(_ dx: CGFloat, _ dy: CGFloat) {
        moves()
        let u = 1 / frame.scale
        show(CGPoint(x: frame.middle.x - dx * u, y: frame.middle.y - dy * u), frame.width)
    }

    /* Closer (f > 1) or farther around a point of the window: it stays
     * under the fingers, at the last zoom too. */
    func zoom(_ f: CGFloat, at p: CGPoint? = nil) {
        guard f > 0, f.isFinite else { return }
        moves()
        let v = frame
        let w = min(max(v.width / f, v.lim.lowerBound), v.lim.upperBound)
        let g = v.width / w
        let on: CGPoint
        if let p {
            on = CGPoint(x: v.box.minX + (p.x - origin.x) / v.scale, y: v.box.minY + (p.y - origin.y) / v.scale)
        } else { on = v.middle }
        show(CGPoint(x: on.x - (on.x - v.middle.x) / g, y: on.y - (on.y - v.middle.y) / g), w)
    }

    /* A step of the arrow keys. */
    func step(_ x: CGFloat, _ y: CGFloat) { pan(-x * frame.size.width * 0.12, -y * frame.size.width * 0.12) }

    func reset() { moveX = 0; moveY = 0; moveK = 1 }

    private var resting: Task<Void, Never>?
    private func moves() {
        resting?.cancel()
        if !moving { moving = true }
        resting = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 120_000_000)
            guard !Task.isCancelled else { return }
            self?.moving = false
        }
    }
}

/* What lies over the map, told by the cards themselves. */
struct OverMap: PreferenceKey {
    static let defaultValue: [CGRect] = []
    static func reduce(value: inout [CGRect], nextValue: () -> [CGRect]) { value += nextValue() }
}
struct FreeOfMap: PreferenceKey {
    static let defaultValue: CGRect? = nil
    static func reduce(value: inout CGRect?, nextValue: () -> CGRect?) { value = nextValue() ?? value }
}
extension View {
    /* A card over the map: no country's name is written under it. */
    func overMap() -> some View {
        background(GeometryReader { g in Color.clear.preference(key: OverMap.self, value: [g.frame(in: .global)]) })
    }
    /* The room between the cards: its middle is the map's. */
    func freeOfMap() -> some View {
        background(GeometryReader { g in Color.clear.preference(key: FreeOfMap.self, value: g.frame(in: .global)) })
    }
    /* The page whose cards say so. */
    func followsMap(_ mover: MapMover) -> some View {
        onPreferenceChange(OverMap.self) { v in
            let r = v.map { CGRect(x: $0.minX.rounded(), y: $0.minY.rounded(), width: $0.width.rounded(), height: $0.height.rounded()) }.filter { $0.width > 0 && $0.height > 0 }
            Task { @MainActor in if mover.over != r { mover.over = r } }
        }
        .onPreferenceChange(FreeOfMap.self) { v in
            let r = v.map { CGRect(x: $0.minX.rounded(), y: $0.minY.rounded(), width: $0.width.rounded(), height: $0.height.rounded()) }
            Task { @MainActor in if mover.free != r { mover.free = r } }
        }
    }
}

struct WorldMap: View, Equatable {
    enum Tone { case on, warn, off }
    /* The device's country (or nil), its city there, the own server's
     * country (or nil). */
    let home: String?
    let place: OnlineCount.Place?
    let to: String?
    let tone: Tone
    /* How many times closer than the whole world. */
    var zoom: CGFloat = 4.2
    var crowd: Crowd? = nil
    @ObservedObject var mover: MapMover

    nonisolated static func == (a: WorldMap, b: WorldMap) -> Bool {
        a.home == b.home && a.place == b.place && a.to == b.to && a.tone == b.tone && a.zoom == b.zoom && a.crowd == b.crowd
    }

    /* How many are open in each country and city (counts only). */
    struct Crowd: Equatable {
        struct City: Equatable { let cc: String; let city: String; let lat: Double; let lon: Double; let n: Int }
        let countries: [String: Int]
        let cities: [City]
        /* Everyone the map shows (Stats says it under the live total). */
        var total: Int { countries.values.reduce(0, +) }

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

        #if DEBUG
        /* Screenshots of a debug build (-ShroudlyScreen on). */
        static let sample: Crowd = {
            let list: [(String, String, Double, Double, Int)] = [
                ("TR", "Istanbul", 41.01, 28.98, 128), ("TR", "Ankara", 39.93, 32.86, 46), ("TR", "İzmir", 38.42, 27.14, 31), ("TR", "Adana", 37.0, 35.32, 14),
                ("TR", "Trabzon", 41.0, 39.72, 6), ("RU", "Moscow", 55.75, 37.62, 142), ("RU", "Saint Petersburg", 59.93, 30.34, 61), ("RU", "Kazan", 55.8, 49.1, 18),
                ("RU", "Yekaterinburg", 56.84, 60.6, 21), ("IR", "Tehran", 35.69, 51.39, 74), ("IR", "Isfahan", 32.65, 51.67, 19), ("DE", "Berlin", 52.52, 13.4, 22),
                ("DE", "Frankfurt", 50.11, 8.68, 17), ("FR", "Paris", 48.85, 2.35, 12), ("NL", "Amsterdam", 52.37, 4.9, 9), ("GB", "London", 51.5, -0.13, 11),
                ("UA", "Kyiv", 50.45, 30.52, 8), ("EG", "Cairo", 30.04, 31.24, 27), ("SA", "Riyadh", 24.71, 46.68, 9), ("AZ", "Baku", 40.41, 49.87, 12),
                ("IN", "Mumbai", 19.08, 72.88, 24), ("IN", "Delhi", 28.61, 77.21, 33), ("VN", "Da Nang", 16.05, 108.2, 7), ("VN", "Ho Chi Minh City", 10.82, 106.63, 16),
                ("ID", "Jakarta", -6.2, 106.85, 38), ("BR", "São Paulo", -23.55, -46.63, 13), ("US", "New York", 40.71, -74.0, 14), ("PK", "Karachi", 24.86, 67.0, 11),
                ("IT", "Milan", 45.46, 9.19, 6), ("ES", "Madrid", 40.42, -3.7, 5), ("PL", "Warsaw", 52.23, 21.01, 7), ("KZ", "Almaty", 43.24, 76.89, 9),
            ]
            var all: [String: Int] = ["GR": 4, "BG": 3, "RO": 5, "IQ": 8, "SY": 3, "BY": 6]
            for c in list { all[c.0, default: 0] += c.4 }
            return Crowd(countries: all, cities: list.map { City(cc: $0.0, city: $0.1, lat: $0.2, lon: $0.3, n: $0.4) })
        }()
        #endif

        /* How many are open in this country now, or nil. */
        func count(in cc: String?) -> Int? { cc.flatMap { countries[$0] }.flatMap { $0 > 0 ? $0 : nil } }
    }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var heat = HeatCache()
    @State private var tags = NameTags()
    @Environment(\.colorScheme) private var scheme
    @Environment(\.displayScale) private var density

    /* Read from the couch on Apple TV: everything written on it larger. */
    private static let ui: CGFloat = Theme.isTV ? 1.9 : 1

    var body: some View {
        GeometryReader { g in
            if let m = WorldMapData.shared, g.size.width > 0, g.size.height > 0 {
                let _ = (mover.origin = g.frame(in: .global).origin)
                // The city's own place; without one no dot (the country is
                // lit), but for a country too small for an outline: there is
                // nothing else to light.
                let dot = home != nil && place?.cc == home ? place.map { m.project(lat: $0.lat, lon: $0.lon) }
                    : home.flatMap { m.wide[$0] == nil ? m.places[$0] : nil }
                let at = dot ?? home.flatMap { m.places[$0] }
                let far = to.flatMap { $0 == home ? nil : m.places[$0] }
                let f = mover.work(m.size, g.size, at: at, far: far, zoom: zoom)
                let over = mover.over, moving = mover.moving
                ZStack {
                    Canvas { ctx, _ in draw(ctx, m, f, at: at, dot: dot, far: far, over: over, moving: moving) }
                    if let dot {
                        let r = MapMath.dot(home.flatMap { m.wide[$0] }, dp: f.scale / Self.ui) * Self.ui
                        Dot(r: r, color: mark, beats: tone != .off && !reduceMotion && scenePhase == .active)
                            .position(f.on(dot))
                    }
                }
            }
        }
        // A map is the same way round in every language.
        .environment(\.layoutDirection, .leftToRight)
        .background(Theme.mapSea)
        .clipped()
        .accessibilityElement()
        .accessibilityLabel(label)
    }

    private var mark: Color { tone == .on ? Theme.ok : tone == .warn ? Theme.warn : Theme.faintText }

    private var label: String {
        guard let h = home else { return tr("mapAriaWorld") }
        return tr("mapAria", ["country": Self.name(h) ?? h])
    }

    private static let locale = Locale(identifier: Bundle.main.preferredLocalizations.first ?? "en")
    private static var names: [String: String] = [:]
    static func name(_ cc: String?) -> String? {
        guard let cc, cc.count == 2 else { return nil }
        if let n = names[cc] { return n }
        let n = locale.localizedString(forRegionCode: cc)
        names[cc] = n
        return n
    }

    static func flag(_ cc: String?) -> String? {
        guard let cc, cc.count == 2, cc.allSatisfy({ $0.isASCII && $0.isLetter }) else { return nil }
        return String(String.UnicodeScalarView(cc.uppercased().unicodeScalars.compactMap { Unicode.Scalar(0x1F1E6 + $0.value - 65) }))
    }

    /* The land in view. */
    static func land(_ c: GraphicsContext, _ m: WorldMapData, _ px: CGFloat, in view: CGRect, home: String? = nil, lit: Color = Theme.mapLand, tints: [String: Double] = [:]) {
        let border = StrokeStyle(lineWidth: 1.1 * px, lineJoin: .round)
        let near = view.insetBy(dx: -2 * px, dy: -2 * px)
        for shape in m.shapes where shape.box.intersects(near) {
            c.fill(shape.path, with: .color(shape.cc == home ? lit : Theme.mapLand))
            if shape.cc != home, let t = tints[shape.cc] { c.fill(shape.path, with: .color(Theme.mapLit.opacity(t))) }
            c.stroke(shape.path, with: .color(Theme.mapSea), style: border)
        }
    }

    private func draw(_ ctx: GraphicsContext, _ m: WorldMapData, _ f: MapMover.Frame, at: CGPoint?, dot: CGPoint?, far: CGPoint?, over: [CGRect], moving: Bool) {
        let s = f.scale, b = f.box
        var c = ctx
        c.scaleBy(x: s, y: s)
        c.translateBy(x: -b.minX, y: -b.minY)
        // Sizes in points, whatever the zoom.
        let px = Self.ui / s
        let lit: Color = tone == .on ? Theme.mapHomeOn : tone == .warn ? Theme.mapHomeWarn : Theme.mapHomeOff
        Self.land(c, m, px, in: b, home: home, lit: lit, tints: heat.tints(crowd))
        if let h = heat.image(m, crowd, f, ui: Self.ui, moving: moving) {
            c.draw(Image(decorative: h.image, scale: 1), in: h.box)
        }
        if let home, let edge = heat.land(m, home) {
            c.stroke(Path(edge), with: .color(mark.opacity(0.55)), style: StrokeStyle(lineWidth: 1.4 * px, lineJoin: .round))
        }
        if let at, let far {
            var arc = Path()
            arc.move(to: at)
            let lift = hypot(far.x - at.x, far.y - at.y) * 0.28
            arc.addQuadCurve(to: far, control: CGPoint(x: (at.x + far.x) / 2, y: (at.y + far.y) / 2 - lift))
            c.stroke(arc, with: .color(Theme.accent), style: StrokeStyle(lineWidth: 2.2 * px, lineCap: .round))
            let end = Path(ellipseIn: CGRect(x: far.x - 5 * px, y: far.y - 5 * px, width: 10 * px, height: 10 * px))
            c.fill(end, with: .color(Theme.mapSea))
            c.stroke(end, with: .color(Theme.accent), lineWidth: 2.2 * px)
        }
        write(ctx, m, f, over, dot, moving)
    }

    /* The names, and how many are open there in green. */
    private func write(_ ctx: GraphicsContext, _ m: WorldMapData, _ f: MapMover.Frame, _ over: [CGRect], _ dot: CGPoint?, _ moving: Bool) {
        let ui = Self.ui
        let labels = tags.labels(.init(box: f.box, size: f.size, origin: mover.origin, over: over, home: home, dot: dot, crowd: crowd), moving: moving) {
            let dp = f.scale / ui
            let ox = f.box.minX * dp - mover.origin.x / ui, oy = f.box.minY * dp - mover.origin.y / ui
            return MapMath.labels(
                places: m.places, wide: m.wide, dp: dp, box: f.box, home: home,
                avoid: over.map { CGRect(x: $0.minX / ui + ox, y: $0.minY / ui + oy, width: $0.width / ui, height: $0.height / ui) },
                counts: crowd?.countries ?? [:], nameOf: { Self.name($0) }, countOf: { $0.formatted(.number) }, dot: dot, measure: { NameTags.width($0) })
        }
        for t in labels {
            guard let tag = tags.tag(t, own: t.cc == home, ui: ui, density: density, dark: scheme == .dark) else { continue }
            let p = f.on(t.at)
            // On whole pixels while it rests: the letters stay sharp.
            var at = CGPoint(x: p.x - tag.size.width / 2, y: p.y - tag.size.height / 2)
            if !moving { at = CGPoint(x: (at.x * density).rounded() / density, y: (at.y * density).rounded() / density) }
            ctx.draw(Image(decorative: tag.image, scale: density), in: CGRect(origin: at, size: tag.size))
        }
    }

    /* The user's own place: a soft glow, the dot with a light edge, and a
     * ring going out from it while protected. */
    private struct Dot: View {
        let r: CGFloat
        let color: Color
        let beats: Bool

        var body: some View {
            ZStack {
                Circle().fill(color.opacity(0.18)).frame(width: r * 6.4, height: r * 6.4)
                if beats { Ring(r: r, color: color).frame(width: r * 3.6, height: r * 3.6) }
                Circle().fill(.white).frame(width: r * 2.44, height: r * 2.44)
                Circle().fill(color).frame(width: r * 1.6, height: r * 1.6)
            }
            .allowsHitTesting(false)
        }
    }
    /* The land alone, still: what the glass look's other pages lie over. */
    struct Still: View, Equatable {
        let home: String?

        var body: some View {
            Canvas { ctx, size in
                guard let m = WorldMapData.shared, size.width > 0, size.height > 0 else { return }
                let at = home.flatMap { m.places[$0] } ?? CGPoint(x: m.size.width / 2, y: m.size.height * 0.46)
                // Closer than the pages' own map on a phone, all of a region on a large screen.
                let w = m.size.width / (size.width < 700 ? 4.2 : 3.4)
                let s = size.width / w
                var c = ctx
                c.scaleBy(x: s, y: s)
                c.translateBy(x: w / 2 - at.x, y: w * size.height / size.width / 2 - at.y)
                // Faint and without borders: no title or line of text over it is hard to
                // read. (One layer: the edges, in the land's own colour, add nothing up.)
                c.opacity = 0.45
                c.drawLayer { l in
                    let view = CGRect(x: at.x - w / 2, y: at.y - w * size.height / size.width / 2, width: w, height: w * size.height / size.width)
                    for p in m.shapes where p.box.intersects(view) {
                        l.fill(p.path, with: .color(Theme.mapLand))
                        l.stroke(p.path, with: .color(Theme.mapLand), lineWidth: 1 / s)
                    }
                }
            }
            .background(Theme.mapSea)
            .accessibilityHidden(true)
            .allowsHitTesting(false)
        }
    }
}

/* The ring going out from the dot. The system's own animation server runs it
 * (Core Animation), not the app: as a SwiftUI animation it was worked out
 * anew for every frame, for as long as the page was open. */
private struct Ring {
    let r: CGFloat
    let color: Color

    final class Beat: CAShapeLayer {
        func show(_ r: CGFloat, _ c: CGColor) {
            let d = r * 3.6
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            bounds = CGRect(x: 0, y: 0, width: d, height: d)
            position = CGPoint(x: d / 2, y: d / 2)
            path = CGPath(ellipseIn: bounds, transform: nil)
            fillColor = nil; strokeColor = c; lineWidth = 2; opacity = 0
            CATransaction.commit()
            beat()
        }
        /* Taken off by the system when the view leaves its window. */
        func beat() {
            guard animation(forKey: "beat") == nil else { return }
            let grow = CABasicAnimation(keyPath: "transform.scale"); grow.fromValue = 0.6; grow.toValue = 2.6
            let fade = CABasicAnimation(keyPath: "opacity"); fade.fromValue = 0.7; fade.toValue = 0
            let both = CAAnimationGroup()
            both.animations = [grow, fade]
            both.duration = 2.6
            both.repeatCount = .infinity
            both.timingFunction = CAMediaTimingFunction(name: .easeOut)
            both.isRemovedOnCompletion = false
            add(both, forKey: "beat")
        }
    }
}
#if os(macOS)
extension Ring: NSViewRepresentable {
    final class Place: NSView {
        let ring = Beat()
        override init(frame: NSRect) { super.init(frame: frame); wantsLayer = true; layer?.masksToBounds = false; layer?.addSublayer(ring) }
        required init?(coder: NSCoder) { nil }
        override func viewDidMoveToWindow() { super.viewDidMoveToWindow(); if window != nil { ring.beat() } }
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
    }
    func makeNSView(context: Context) -> Place { Place() }
    func updateNSView(_ v: Place, context: Context) { v.ring.show(r, Theme.cg(color, dark: context.environment.colorScheme == .dark)) }
}
#else
extension Ring: UIViewRepresentable {
    final class Place: UIView {
        let ring = Beat()
        override init(frame: CGRect) { super.init(frame: frame); isUserInteractionEnabled = false; layer.addSublayer(ring) }
        required init?(coder: NSCoder) { nil }
        override func didMoveToWindow() { super.didMoveToWindow(); if window != nil { ring.beat() } }
    }
    func makeUIView(context: Context) -> Place { Place() }
    func updateUIView(_ v: Place, context: Context) { v.ring.show(r, Theme.cg(color, dark: context.environment.colorScheme == .dark)) }
}
#endif

/* The heat as an image for one view: soft glows added where they overlap,
 * each inside its own country, the sum coloured from a cool blue (a few) to
 * red (the most), as the desktop draws it (components/WorldMap.js drawHeat).
 * Made at half the view's points, kept until the places or the view change. */
final class HeatCache {
    private struct Key: Equatable { let box: CGRect; let size: CGSize; let crowd: WorldMap.Crowd }
    private var key: Key?
    private var last: (image: CGImage, box: CGRect)?
    private var lands: [String: CGPath] = [:]

    /* A country's borders as one path. */
    func land(_ m: WorldMapData, _ cc: String) -> CGPath? {
        if let p = lands[cc] { return p }
        let all = CGMutablePath()
        for s in m.shapes where s.cc == cc { all.addPath(s.path.cgPath) }
        if all.isEmpty { return nil }
        lands[cc] = all
        return all
    }

    /* How strongly each country is tinted, worked out once for a crowd. */
    private var tinted: (of: WorldMap.Crowd?, tints: [String: Double]) = (nil, [:])
    func tints(_ crowd: WorldMap.Crowd?) -> [String: Double] {
        if tinted.of != crowd {
            tinted = (crowd, crowd.map { MapMath.tints(countries: $0.countries, cities: $0.cities.map { ($0.cc, $0.n) }) } ?? [:])
        }
        return tinted.tints
    }

    private static let stops: [(Double, (Double, Double, Double))] = [
        (0, (0x2F, 0x6B, 0xFF)), (0.35, (0x1F, 0xC7, 0xD4)), (0.55, (0x3D, 0xDC, 0x84)),
        (0.72, (0xFF, 0xD4, 0x3B)), (0.86, (0xFF, 0x92, 0x2B)), (1, (0xF0, 0x3E, 0x3E)),
    ]
    /* For each strength its colour, premultiplied: fades in from nothing at
     * the rim, never quite covers the land. */
    private static let shade: [UInt32] = (0..<256).map { i in
        guard i > 0 else { return 0 }
        let t = Double(i) / 255
        let j = max(1, stops.firstIndex { $0.0 >= t } ?? stops.count - 1)
        let (t0, a) = stops[j - 1], (t1, b) = stops[j]
        let f = t1 > t0 ? (t - t0) / (t1 - t0) : 0
        let alpha = min(235, 255 * (1 - exp(-Double(i) / 80)))
        func part(_ x: Double, _ y: Double) -> UInt32 { UInt32((x + (y - x) * f) * alpha / 255) }
        return part(a.0, b.0) | (part(a.1, b.1) << 8) | (part(a.2, b.2) << 16) | (UInt32(alpha) << 24)
    }

    func image(_ m: WorldMapData, _ crowd: WorldMap.Crowd?, _ f: MapMover.Frame, ui: CGFloat, moving: Bool) -> (image: CGImage, box: CGRect)? {
        guard let crowd else { key = nil; last = nil; return nil }
        let b = f.box
        let k = Key(box: b, size: f.size, crowd: crowd)
        // While it moves: the one there is, on its place.
        if let last, k == key || (moving && key?.size == f.size && key?.crowd == crowd) { return last }
        var all = crowd.cities.map { (cc: $0.cc, at: m.project(lat: $0.lat, lon: $0.lon), n: $0.n) }
        for (cc, n) in MapMath.small(countries: crowd.countries, cities: crowd.cities.map { ($0.cc, $0.n) }, wide: m.wide) {
            if let p = m.places[cc] { all.append((cc, p, n)) }
        }
        guard !all.isEmpty else { key = nil; last = nil; return nil }
        let w = max(1, Int(f.size.width / 2)), h = max(1, Int(f.size.height / 2))
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: space,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
              let grad = CGGradient(colorsSpace: space, colors: MapMath.bell.map { CGColor(srgbRed: 0, green: 0, blue: 0, alpha: $0) } as CFArray, locations: MapMath.bellAt)
        else { return nil }
        // Top-left origin, as the plane.
        ctx.translateBy(x: 0, y: CGFloat(h)); ctx.scaleBy(x: 1, y: -1)
        let scale = CGFloat(w) / b.width            // pixels per unit
        let dp = f.scale / ui                       // points per unit
        let closer = min(2.4, max(0.6, sqrt(4000 / 4.2 / b.width)))
        let top = log1p(Double(all.map(\.n).max() ?? 1))
        for (cc, cities) in Dictionary(grouping: all, by: \.cc) {
            let edge = land(m, cc)
            var spots: [(x: CGFloat, y: CGFloat, r: CGFloat, weight: CGFloat)] = []
            for c in cities.sorted(by: { $0.n < $1.n }) {
                let p = c.at
                let weight = CGFloat(log1p(Double(c.n)) / top)
                let r = MapMath.glow(weight, wide: m.wide[cc], dp: dp, closer: closer) * ui / 2
                let x = (p.x - b.minX) * scale, y = (p.y - b.minY) * scale
                if x < -r || y < -r || x > CGFloat(w) + r || y > CGFloat(h) + r { continue }
                spots.append((x, y, r, weight))
            }
            if spots.isEmpty { continue }
            ctx.saveGState()
            var t = CGAffineTransform(scaleX: scale, y: scale).translatedBy(x: -b.minX, y: -b.minY)
            if let clip = edge?.copy(using: &t) { ctx.addPath(clip); ctx.clip() }
            for s in spots {
                ctx.setAlpha(MapMath.strength(s.weight))
                let c = CGPoint(x: s.x, y: s.y)
                ctx.drawRadialGradient(grad, startCenter: c, startRadius: 0, endCenter: c, endRadius: s.r, options: [])
            }
            ctx.restoreGState()
        }
        guard let data = ctx.data else { return nil }
        let row = ctx.bytesPerRow / 4
        let px = data.bindMemory(to: UInt32.self, capacity: row * h)
        Self.shade.withUnsafeBufferPointer { shade in
            for i in 0..<(row * h) where px[i] != 0 { px[i] = shade[Int(px[i] >> 24)] }
        }
        guard let img = ctx.makeImage() else { return nil }
        key = k
        last = (img, b)
        return last
    }
}

/* The names on the map: which ones and where, kept while nothing changes and
 * chosen anew ten times a second while the map moves (between that they move
 * with it); and each as a picture made once, with the sea's colour around
 * its letters so that it reads over the heat. */
final class NameTags {
    struct Key: Equatable {
        let box: CGRect; let size: CGSize; let origin: CGPoint; let over: [CGRect]
        let home: String?; let dot: CGPoint?; let crowd: WorldMap.Crowd?
    }
    static let every: TimeInterval = 0.1
    private var key: Key?
    private var at: TimeInterval = 0
    private var chosen: [MapMath.Label] = []

    func labels(_ k: Key, moving: Bool, _ choose: () -> [MapMath.Label]) -> [MapMath.Label] {
        if k == key { return chosen }
        let now = ProcessInfo.processInfo.systemUptime
        if moving, let old = key, old.size == k.size, old.home == k.home, old.crowd == k.crowd, now - at < Self.every { return chosen }
        chosen = choose(); key = k; at = now
        return chosen
    }

    private static func font(_ size: CGFloat, bold: Bool, medium: Bool = false) -> CTFont {
        #if os(macOS)
        return NSFont.systemFont(ofSize: size, weight: bold ? .semibold : medium ? .medium : .regular)
        #else
        return UIFont.systemFont(ofSize: size, weight: bold ? .semibold : medium ? .medium : .regular)
        #endif
    }
    private static func line(_ s: String, _ font: CTFont) -> CTLine {
        CTLineCreateWithAttributedString(NSAttributedString(string: s, attributes: [
            .init(kCTFontAttributeName as String): font, .init(kCTForegroundColorFromContextAttributeName as String): true]))
    }

    /* A text's width at the names' size, kept. */
    private static var widths: [String: CGFloat] = [:]
    static func width(_ s: String) -> CGFloat {
        if let w = widths[s] { return w }
        let w = CGFloat(CTLineGetTypographicBounds(line(s, font(11, bold: false, medium: true)), nil, nil, nil))
        widths[s] = w
        return w
    }

    private struct Name: Hashable { let name: String; let count: String; let own: Bool; let ui: CGFloat; let density: CGFloat; let dark: Bool }
    private var tags: [Name: (image: CGImage, size: CGSize)] = [:]

    /* A name with its dot and count, its middle where the label's is. */
    func tag(_ t: MapMath.Label, own: Bool, ui: CGFloat, density: CGFloat, dark: Bool) -> (image: CGImage, size: CGSize)? {
        let k = Name(name: t.name, count: t.count, own: own, ui: ui, density: density, dark: dark)
        if let had = tags[k] { return had }
        // Some hundreds are every country in one look; counts change all the time.
        if tags.count > 400 { tags = [:] }
        let made = Self.draw(t, own: own, ui: ui, density: density, dark: dark)
        tags[k] = made
        return made
    }

    private static func draw(_ t: MapMath.Label, own: Bool, ui: CGFloat, density: CGFloat, dark: Bool) -> (image: CGImage, size: CGSize)? {
        let name = line(t.name, font(11 * ui, bold: own)), count = t.count.isEmpty ? nil : line(t.count, font(11 * ui, bold: true))
        func length(_ l: CTLine) -> CGFloat { CGFloat(CTLineGetTypographicBounds(l, nil, nil, nil)) }
        let nameLen = length(name), countLen = count.map(length) ?? 0
        // From the middle to the farther end, and room for the halo.
        let cut = t.cut * ui
        let reach = count == nil ? nameLen / 2 : max(abs(cut) + nameLen, abs(cut) + 12 * ui + countLen)
        let w = ((2 * reach + 8 * ui) * density).rounded(.up), h = (22 * ui * density).rounded(.up)
        guard w > 0, w < 4096, let space = CGColorSpace(name: CGColorSpace.sRGB),
              let c = CGContext(data: nil, width: Int(w), height: Int(h), bitsPerComponent: 8, bytesPerRow: 0, space: space,
                                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        c.scaleBy(x: density, y: density)
        let size = CGSize(width: w / density, height: h / density)
        let mid = CGPoint(x: size.width / 2, y: size.height / 2)
        let base = mid.y - 11 * ui * 0.36
        let sea = Theme.cg(Theme.mapSea, dark: dark), ink = Theme.cg(own ? Theme.text : Theme.secondaryText, dark: dark), green = Theme.cg(Theme.ok, dark: dark)
        let way: CGFloat = t.rtl ? -1 : 1
        let nameX = count == nil ? mid.x - nameLen / 2 : t.rtl ? mid.x + cut : mid.x + cut - nameLen
        let countX = t.rtl ? mid.x + cut - 12 * ui - countLen : mid.x + cut + 12 * ui
        let r = 2.6 * ui
        let dot = CGRect(x: mid.x + cut + 7 * way * ui - r, y: mid.y - r, width: 2 * r, height: 2 * r)
        c.setLineJoin(.round)
        c.setLineWidth(2.6 * ui)
        c.setStrokeColor(sea); c.setFillColor(sea)
        c.setTextDrawingMode(.fillStroke)
        c.textPosition = CGPoint(x: nameX, y: base); CTLineDraw(name, c)
        if let count {
            c.textPosition = CGPoint(x: countX, y: base); CTLineDraw(count, c)
            c.fillEllipse(in: dot.insetBy(dx: -1.3 * ui, dy: -1.3 * ui))
        }
        c.setTextDrawingMode(.fill)
        c.setFillColor(ink)
        c.textPosition = CGPoint(x: nameX, y: base); CTLineDraw(name, c)
        if let count {
            c.setFillColor(green)
            c.fillEllipse(in: dot)
            c.textPosition = CGPoint(x: countX, y: base); CTLineDraw(count, c)
        }
        return c.makeImage().map { ($0, size) }
    }
}

#if !os(tvOS)
/*
 * What takes the fingers for the map: laid over it, or behind the cards that
 * scroll over it. One finger drags, two pinch around their middle, a double
 * tap puts it back; a pointer's wheel or two fingers on a trackpad too.
 */
#if os(macOS)
struct MapTouch: NSViewRepresentable {
    let mover: MapMover

    func makeNSView(context: Context) -> Pad { Pad(mover) }
    func updateNSView(_ v: Pad, context: Context) {}

    final class Pad: NSView {
        private let mover: MapMover
        init(_ m: MapMover) { mover = m; super.init(frame: .zero); setAccessibilityElement(false) }
        required init?(coder: NSCoder) { nil }

        override var acceptsFirstResponder: Bool { true }
        override var mouseDownCanMoveWindow: Bool { false }
        override var focusRingType: NSFocusRingType { get { .none } set {} }
        override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }

        /* Where the pointer is, as SwiftUI counts it (from the top). */
        private func at(_ e: NSEvent) -> CGPoint {
            CGPoint(x: e.locationInWindow.x, y: (window?.contentView?.bounds.height ?? 0) - e.locationInWindow.y)
        }
        override func mouseDown(with e: NSEvent) {
            window?.makeFirstResponder(self)
            if e.clickCount == 2 { mover.reset() } else { NSCursor.closedHand.push() }
            if e.clickCount == 2 { return }
            held = true
        }
        private var held = false
        override func mouseUp(with e: NSEvent) { if held { NSCursor.pop(); held = false } }
        override func mouseDragged(with e: NSEvent) { mover.pan(e.deltaX, e.deltaY) }
        override func magnify(with e: NSEvent) { mover.zoom(1 + e.magnification, at: at(e)) }
        override func scrollWheel(with e: NSEvent) {
            // Two fingers move it; a mouse's wheel brings it closer.
            if e.hasPreciseScrollingDeltas { mover.pan(e.scrollingDeltaX, e.scrollingDeltaY) }
            else if e.scrollingDeltaY != 0 { mover.zoom(exp(max(-3, min(3, e.scrollingDeltaY)) * 0.12), at: at(e)) }
        }
        override func keyDown(with e: NSEvent) {
            switch e.specialKey {
            case .leftArrow?: mover.step(-1, 0)
            case .rightArrow?: mover.step(1, 0)
            case .upArrow?: mover.step(0, -1)
            case .downArrow?: mover.step(0, 1)
            default:
                switch e.charactersIgnoringModifiers {
                case "+", "=": mover.zoom(1.4)
                case "-", "_": mover.zoom(1 / 1.4)
                case "0": mover.reset()
                default: super.keyDown(with: e)
                }
            }
        }
    }
}
#else
struct MapTouch: UIViewRepresentable {
    let mover: MapMover

    func makeUIView(context: Context) -> Pad { Pad(mover) }
    func updateUIView(_ v: Pad, context: Context) {}

    final class Pad: UIView, UIGestureRecognizerDelegate {
        private let mover: MapMover
        private let drag = UIPanGestureRecognizer()
        private let pinch = UIPinchGestureRecognizer()
        private let twice = UITapGestureRecognizer()
        private var link: CADisplayLink?
        private var speed = CGPoint.zero

        init(_ m: MapMover) {
            mover = m
            super.init(frame: .zero)
            backgroundColor = .clear
            isAccessibilityElement = false
            isMultipleTouchEnabled = true
            drag.maximumNumberOfTouches = 2
            drag.allowedScrollTypesMask = .all
            twice.numberOfTapsRequired = 2
            drag.addTarget(self, action: #selector(dragged))
            pinch.addTarget(self, action: #selector(pinched))
            twice.addTarget(self, action: #selector(tapped))
            for g in [drag, pinch, twice] as [UIGestureRecognizer] { g.delegate = self; addGestureRecognizer(g) }
        }
        required init?(coder: NSCoder) { nil }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window == nil { stop(); return }
            // The page under the cards scrolls by the cards; here the map moves.
            var v = superview
            while let s = v {
                if let scroll = s as? UIScrollView { scroll.panGestureRecognizer.require(toFail: drag); break }
                v = s.superview
            }
        }
        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith o: UIGestureRecognizer) -> Bool { g.view === self && o.view === self }
        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) { stop(); super.touchesBegan(touches, with: event) }

        @objc private func dragged() {
            switch drag.state {
            case .began, .changed:
                stop()
                let t = drag.translation(in: nil)
                drag.setTranslation(.zero, in: nil)
                mover.pan(t.x, t.y)
            case .ended:
                // It glides on, as pages do.
                let v = drag.velocity(in: nil)
                guard hypot(v.x, v.y) > 60, !UIAccessibility.isReduceMotionEnabled else { return }
                speed = v
                let l = CADisplayLink(target: self, selector: #selector(glide))
                l.add(to: .main, forMode: .common)
                link = l
            default: break
            }
        }
        @objc private func glide(_ l: CADisplayLink) {
            let dt = CGFloat(min(0.05, l.targetTimestamp - l.timestamp))
            mover.pan(speed.x * dt, speed.y * dt)
            let left = pow(0.998, dt * 1000)
            speed = CGPoint(x: speed.x * left, y: speed.y * left)
            if hypot(speed.x, speed.y) < 12 { stop() }
        }
        private func stop() { link?.invalidate(); link = nil }
        @objc private func pinched() {
            guard pinch.state == .began || pinch.state == .changed else { return }
            stop()
            mover.zoom(pinch.scale, at: pinch.location(in: nil))
            pinch.scale = 1
        }
        @objc private func tapped() { stop(); mover.reset() }
    }
}
#endif
#endif
