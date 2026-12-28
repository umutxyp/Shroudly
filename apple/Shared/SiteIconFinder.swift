import Foundation

/*
 * How a site's own icon is asked for: the desktop's electron/site-icons.js,
 * which says why each of these is so (Android: SiteIcons.kt). Only names that
 * are open right now are ever asked, by redirect or by a page's own link too.
 * Pure, for the tests: `ask` makes the request and follows nothing itself.
 */
struct SiteIconFinder {
    struct Answer { var status: Int; var type = ""; var location: String?; var body = Data() }

    static let maxIcon = 128 * 1024
    static let maxPage = 96 * 1024

    let open: (String) async -> Bool
    let ask: (_ url: URL, _ max: Int, _ part: Bool) async throws -> Answer

    /* A name, not an address. */
    static func isName(_ h: String) -> Bool {
        h.count <= 253 && h.range(of: "^[a-z0-9-]{1,63}(\\.[a-z0-9-]{1,63})+$", options: .regularExpression) != nil && h.contains { $0.isLetter }
    }

    /* The icon's file, or nil: the usual place first, then what the page names. */
    func find(_ host: String) async -> Data? {
        guard let usual = URL(string: "https://\(host)/favicon.ico"), let top = URL(string: "https://\(host)/") else { return nil }
        if let d = await picture(usual) { return d }
        guard let (url, page) = await get(top, Self.maxPage, true), page.status == 200, page.type.lowercased().contains("html") else { return nil }
        for u in Self.links(String(decoding: page.body, as: UTF8.self), url) {
            if let d = await picture(u) { return d }
        }
        return nil
    }

    private func picture(_ url: URL) async -> Data? {
        guard let (_, a) = await get(url, Self.maxIcon, false), a.status == 200, Self.isPicture(a.body) else { return nil }
        return a.body
    }

    private func get(_ url: URL, _ max: Int, _ part: Bool) async -> (URL, Answer)? {
        var at = url
        for _ in 0..<3 {
            guard at.scheme?.lowercased() == "https", at.port == nil || at.port == 443, at.user == nil,
                  let host = at.host?.lowercased(), Self.isName(host), await open(host), let a = try? await ask(at, max, part) else { return nil }
            guard (300...399).contains(a.status), let to = a.location else { return (at, a) }
            guard let next = URL(string: to, relativeTo: at)?.absoluteURL else { return nil }
            at = next
        }
        return nil
    }

    private static func attr(_ tag: String, _ name: String) -> String {
        guard let re = try? NSRegularExpression(pattern: "\\s\(name)\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", options: .caseInsensitive),
              let m = re.firstMatch(in: tag, range: NSRange(tag.startIndex..., in: tag)) else { return "" }
        for i in 1...3 { if let r = Range(m.range(at: i), in: tag) { return String(tag[r]) } }
        return ""
    }

    /* The icons a page names in its <head>, the ones nearest to 64 pixels
     * first. An SVG is none here: the system draws none from a file. */
    static func links(_ html: String, _ base: URL) -> [URL] {
        let head = html.range(of: "</head>", options: .caseInsensitive).map { String(html[..<$0.lowerBound]) } ?? html
        guard let re = try? NSRegularExpression(pattern: "<link\\b[^>]{0,2000}>", options: .caseInsensitive) else { return [] }
        var out = [(Int, URL)]()
        for m in re.matches(in: head, range: NSRange(head.startIndex..., in: head)) {
            guard let r = Range(m.range, in: head) else { continue }
            let tag = String(head[r])
            let rel = attr(tag, "rel").lowercased().split(whereSeparator: \.isWhitespace)
            guard rel.contains("icon") || rel.contains("apple-touch-icon") else { continue }
            let href = attr(tag, "href").replacingOccurrences(of: "&amp;", with: "&").trimmingCharacters(in: .whitespaces)
            guard !href.isEmpty, let u = URL(string: href, relativeTo: base)?.absoluteURL, u.scheme?.lowercased() == "https", u.host != nil,
                  !attr(tag, "type").lowercased().contains("svg"), !u.path.lowercased().hasSuffix(".svg") else { continue }
            let side = Int(attr(tag, "sizes").lowercased().split(separator: "x").first ?? "") ?? (rel.contains("icon") ? 32 : 180)
            if !out.contains(where: { $0.1 == u }) { out.append((abs(side - 64), u)) }
        }
        return out.enumerated().sorted { ($0.element.0, $0.offset) < ($1.element.0, $1.offset) }.prefix(3).map(\.element.1)
    }

    /* A picture the system draws, by its first bytes. */
    static func isPicture(_ d: Data) -> Bool {
        let b = [UInt8](d.prefix(16))
        guard d.count >= 24 else { return false }
        func text(_ r: Range<Int>) -> String { String(decoding: b[r], as: UTF8.self) }
        return (b[0] == 0x89 && text(1..<4) == "PNG") || text(0..<4) == "GIF8" || (b[0] == 0xff && b[1] == 0xd8) ||
            (text(0..<4) == "RIFF" && text(8..<12) == "WEBP") || (b[0...3] == [0, 0, 1, 0] && (1...32).contains(b[4]) && b[5] == 0)
    }
}
