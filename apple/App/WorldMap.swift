import SwiftUI

/*
 * The map behind the Protection page, as on the desktop and Android
 * (components/WorldMap.js, android WorldMap.kt): the countries in grey with
 * their borders, the one this device is in lit (green while protected,
 * amber with a problem, grey while off), a dot on it, and a line to the
 * user's own server's country while it carries the traffic. The shapes are
 * world-map.txt (made by scripts/world-map.js from Natural Earth, public
 * domain): one country a line, "CC x,y M.. l.. z" on a 4000 x 2832 plane.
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
