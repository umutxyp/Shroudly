import ImageIO
import SwiftUI

/*
 * The icons of sites whose logo the app does not carry, for the lists that
 * show names (SiteBadge). In memory only: what was opened is written nowhere.
 * Asked for from the site itself while its name is on the screen and it is
 * open (SiteIconFinder). This app's own requests go through the tunnel as
 * every app's, so only while protection is on.
 */
@MainActor
final class SiteIcons: ObservableObject {
    static let shared = SiteIcons()

    @Published private var kept: [String: CGImage] = [:]
    private var asked: [String: Date] = [:]
    private var lately: [String: Date] = [:]
    private var shown: [String: Int] = [:]
    private var queue: [String] = []
    private var busy = 0
    private var on = false

    private static let openFor: TimeInterval = 120
    private static let again: TimeInterval = 3600

    /* Its own, or the one of the site it is part of. */
    func icon(_ host: String) -> CGImage? {
        var h = host[...]
        while let dot = h.firstIndex(of: ".") {
            if let i = kept[String(h)] ?? kept["www.\(h)"] { return i }
            h = h[h.index(after: dot)...]
        }
        return nil
    }

    func show(_ host: String) { shown[host, default: 0] += 1 }
    func hide(_ host: String) { let n = (shown[host] ?? 1) - 1; shown[host] = n > 0 ? n : nil }

    /* The list as the engine gave it just now (TunnelController.conns);
     * empty while protection is off, and nothing is asked then. */
    func open(_ rows: [ConnRow], own: String?) {
        on = !rows.isEmpty
        guard on else { queue = []; return }
        let now = Date()
        let open = rows.filter { $0.active > 0 && $0.down > 0 && !$0.blocked && !Conns.isSystem($0.host, own: own) }.map(\.host)
        for h in open { lately[h] = now }
        lately = lately.filter { now.timeIntervalSince($0.value) < Self.openFor }
        for h in open where shown[h] != nil && Brands.site(h) == nil && SiteIconFinder.isName(h) && icon(h) == nil && !queue.contains(h) {
            if let at = asked[h], now.timeIntervalSince(at) < Self.again { continue }
            if queue.count < 40 { queue.append(h) }
        }
        next()
    }

    private func next() {
        while busy < 2, !queue.isEmpty {
            let host = queue.removeFirst()
            if kept.count >= 300 { kept = [:]; asked = [:] }
            asked[host] = Date()
            busy += 1
            Task {
                let finder = SiteIconFinder(open: { h in await MainActor.run { self.on && self.lately[h] != nil } }, ask: Self.ask)
                let file = await finder.find(host)
                let drawn = await Task.detached(priority: .utility) { file.flatMap(Self.draw) }.value
                if let drawn { kept[host] = drawn }
                busy -= 1
                next()
            }
        }
    }

    /* No cookies, no referrer, nothing kept, and nothing that says it is
     * Shroudly asking. A redirect is handed back, not followed. */
    private static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.httpCookieStorage = nil
        c.httpShouldSetCookies = false
        c.urlCredentialStorage = nil
        c.urlCache = nil
        c.timeoutIntervalForRequest = 10
        c.timeoutIntervalForResource = 15
        c.httpAdditionalHeaders = ["User-Agent": "Mozilla/5.0"]
        return URLSession(configuration: c, delegate: Stay(), delegateQueue: nil)
    }()

    private final class Stay: NSObject, URLSessionTaskDelegate {
        func urlSession(_ s: URLSession, task: URLSessionTask, willPerformHTTPRedirection r: HTTPURLResponse, newRequest: URLRequest,
                        completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
    }

    nonisolated private static func ask(_ url: URL, _ max: Int, _ part: Bool) async throws -> SiteIconFinder.Answer {
        var r = URLRequest(url: url)
        r.setValue(part ? "text/html" : "image/*", forHTTPHeaderField: "Accept")
        let (bytes, resp) = try await session.bytes(for: r)
        defer { bytes.task.cancel() }
        guard let http = resp as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        var a = SiteIconFinder.Answer(status: http.statusCode, type: http.value(forHTTPHeaderField: "Content-Type") ?? "",
                                      location: http.value(forHTTPHeaderField: "Location"))
        guard a.status == 200 else { return a }
        // Of a page its beginning is enough; an icon this large is none.
        for try await b in bytes {
            if a.body.count >= max { if part { break } else { throw URLError(.dataLengthExceedsMaximum) } }
            a.body.append(b)
        }
        return a
    }

    /* In one colour (IconInk), as large as it can be: a mask for the text's. */
    nonisolated static func draw(_ file: Data) -> CGImage? {
        guard let src = CGImageSourceCreateWithData(file as CFData, nil) else { return nil }
        // An .ico holds several: the largest that is still an icon.
        var best: (Int, Int)?
        for i in 0..<min(CGImageSourceGetCount(src), 32) {
            guard let p = CGImageSourceCopyPropertiesAtIndex(src, i, nil) as? [CFString: Any],
                  let w = p[kCGImagePropertyPixelWidth] as? Int, let h = p[kCGImagePropertyPixelHeight] as? Int,
                  (1...1024).contains(w), (1...1024).contains(h) else { continue }
            if best == nil || w > best!.1 { best = (i, w) }
        }
        let n = 64
        guard let best, let pic = CGImageSourceCreateImageAtIndex(src, best.0, nil),
              let c = CGContext(data: nil, width: n, height: n, bitsPerComponent: 8, bytesPerRow: n * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        c.interpolationQuality = .high
        let k = Double(n) / Double(max(pic.width, pic.height))
        let w = Double(pic.width) * k, h = Double(pic.height) * k
        c.draw(pic, in: CGRect(x: (Double(n) - w) / 2, y: (Double(n) - h) / 2, width: w, height: h))
        guard let data = c.data else { return nil }
        var px = [UInt8](UnsafeRawBufferPointer(start: data, count: n * n * 4))
        for i in stride(from: 0, to: px.count, by: 4) where px[i + 3] > 0 && px[i + 3] < 255 {
            for j in i..<i + 3 { px[j] = UInt8(min(255, Int(px[j]) * 255 / Int(px[i + 3]))) }
        }
        guard let ink = IconInk.of(px, n), let part = IconInk.drawnOn(ink, n) else { return nil }
        var white = [UInt8](repeating: 0, count: n * n * 4)
        for i in 0..<n * n { for j in 0..<4 { white[i * 4 + j] = ink[i] } }   // premultiplied white
        guard let p = CGDataProvider(data: Data(white) as CFData),
              let whole = CGImage(width: n, height: n, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: n * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                  bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue), provider: p, decode: nil,
                                  shouldInterpolate: true, intent: .defaultIntent) else { return nil }
        c.clear(CGRect(x: 0, y: 0, width: n, height: n))
        // A context counts from the bottom.
        let z = Double(n) / part.side
        c.draw(whole, in: CGRect(x: -part.x * z, y: -(Double(n) - part.y - part.side) * z, width: Double(n) * z, height: Double(n) * z))
        return c.makeImage()
    }
}
