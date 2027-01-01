import Foundation

/*
 * Why a site does not open, the same file and rules as the desktop
 * (electron/site-why.js) and Android (SiteWhy.kt): blocked in this country
 * (since when, if known), down for everybody by its own word, or the
 * country's internet being cut. One file about every country (now.json,
 * scripts/watch) is taken whole and looked up here: which site was tried,
 * and where, is asked of nobody. The country is the one of the device's
 * time zone.
 *
 * The app fetches it, only while protection is on (so through the tunnel):
 * every six hours, and when a card about a site that stays shut is shown and
 * the file is older than half an hour. Kept in memory only.
 */
enum SiteWhy {
    static let sources = [
        "https://raw.githubusercontent.com/umutxyp/Shroudly/site-list/now.json",
        "https://cdn.jsdelivr.net/gh/umutxyp/Shroudly@site-list/now.json",
    ]
    static let every: TimeInterval = 6 * 3600
    static let stale: TimeInterval = 30 * 60
    static let retry: TimeInterval = 10 * 60
    private static let live: TimeInterval = 4 * 3600
    private static let blockFor: TimeInterval = 20 * 24 * 3600

    struct Down { let name: String; let domains: Set<String> }
    struct Net { let level: String; let since: String }
    struct File {
        let at: Date
        let zones, blocked: [String: Set<String>]
        let since: [String: [String: String]]
        let net: [String: Net]
        let down: [Down]
    }
    /* down: the service's name; blocked: since a day, or nil. */
    enum Why: Equatable { case down(String), blocked(since: String?) }

    private static func matches(_ s: String, _ re: String) -> Bool { s.range(of: re, options: .regularExpression) != nil }

    static func time(_ v: Any?) -> Date? {
        guard let s = v as? String else { return nil }
        let f = ISO8601DateFormatter()
        if let d = f.date(from: s) { return d }
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: s)
    }

    private static func byCountry<T>(_ v: Any?, _ make: (Any) -> T?) -> [String: T] {
        var out: [String: T] = [:]
        for (k, x) in v as? [String: Any] ?? [:] where matches(k, "^[a-z]{2}\\z") { if let t = make(x) { out[k] = t } }
        return out
    }

    /* The file as used, with only what has the right form, or nil. */
    static func parse(_ data: Data) -> File? {
        guard let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], (o["v"] as? Int) == 1,
              let at = time(o["generated"]), o["blocked"] is [String: Any], o["zones"] is [String: Any] else { return nil }
        let words: (Any) -> Set<String>? = { ($0 as? String).map { Set($0.split(separator: " ").map(String.init)) } }
        return File(at: at, zones: byCountry(o["zones"], words), blocked: byCountry(o["blocked"], words),
                    since: byCountry(o["since"]) { ($0 as? [String: Any])?.compactMapValues { ($0 as? String).flatMap { matches($0, "^\\d{4}-\\d{2}-\\d{2}\\z") ? $0 : nil } } },
                    net: byCountry(o["net"]) { v in
                        guard let n = v as? [String: Any], let l = n["level"] as? String, ["cut", "disrupted"].contains(l), let s = n["since"] as? String, time(s) != nil else { return nil }
                        return Net(level: l, since: s)
                    },
                    down: ((o["down"] as? [Any]) ?? []).prefix(50).compactMap { v in
                        guard let d = v as? [String: Any], let n = d["name"] as? String, n.count <= 40, let l = d["domains"] as? [Any] else { return nil }
                        return Down(name: n, domains: Set(l.compactMap { $0 as? String }))
                    })
    }

    static func country(_ f: File?, zone: String) -> String? {
        zone.isEmpty ? nil : f?.zones.first { $0.value.contains(zone) }?.key
    }

    /* host and the names above it, down to the last two labels. */
    static func names(_ host: String) -> [String] {
        var h = host.trimmingCharacters(in: .whitespaces).lowercased()
        if h.hasSuffix(".") { h.removeLast() }
        if h.hasPrefix("www.") { h.removeFirst(4) }
        let l = h.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        guard l.count > 1, l.allSatisfy({ matches($0, "^[a-z0-9_-]{1,63}\\z") }) else { return [] }
        return (0..<(l.count - 1)).map { l[$0...].joined(separator: ".") }
    }

    /* own: only the site's own name, not one under it (what a page loads). */
    static func why(_ f: File?, host: String, zone: String, now: Date = Date(), own: Bool = false) -> Why? {
        var n = names(host)
        if own { n = Array(n.prefix(1)) }
        guard let f, !n.isEmpty else { return nil }
        let age = now.timeIntervalSince(f.at)
        if age < live, let d = f.down.first(where: { d in n.contains { d.domains.contains($0) } }) { return .down(d.name) }
        guard age <= blockFor, let cc = country(f, zone: zone), let list = f.blocked[cc], let hit = n.first(where: { list.contains($0) }) else { return nil }
        return .blocked(since: f.since[cc]?[hit])
    }

    /* The same id for as long as it is the same trouble, or nil. */
    static func net(_ f: File?, zone: String, now: Date = Date()) -> String? {
        guard let f, now.timeIntervalSince(f.at) < live, let cc = country(f, zone: zone), let e = f.net[cc] else { return nil }
        return "net-\(cc)-\(e.since.prefix(10))"
    }

    static func day(_ since: String?) -> String? {
        let p = (since ?? "").split(separator: "-").compactMap { Int($0) }
        guard p.count == 3, let d = Calendar(identifier: .gregorian).date(from: DateComponents(year: p[0], month: p[1], day: p[2])) else { return nil }
        return d.formatted(date: .abbreviated, time: .omitted)
    }
}

/* The file in use, for the app's cards. */
@MainActor
final class SiteWhyStore: ObservableObject {
    static let shared = SiteWhyStore()
    @Published private(set) var file: SiteWhy.File?
    private var at = Date.distantPast
    private var tried = Date.distantPast
    private var busy = false

    /* Called only while protection is on. */
    func refresh(older: TimeInterval = SiteWhy.every) async {
        let now = Date()
        guard !busy, now.timeIntervalSince(at) >= older, now.timeIntervalSince(tried) >= SiteWhy.retry else { return }
        busy = true; tried = now
        defer { busy = false }
        for s in SiteWhy.sources {
            guard let u = URL(string: s) else { continue }
            var r = URLRequest(url: u, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
            r.setValue("Shroudly", forHTTPHeaderField: "User-Agent")
            guard let (data, resp) = try? await URLSession.shared.data(for: r), (resp as? HTTPURLResponse)?.statusCode == 200,
                  data.count < 2 << 20, let f = SiteWhy.parse(data) else { continue }
            file = f; at = Date()
            return
        }
    }

    /* The line for a card about `host` (shown: as it is named there). */
    func line(_ host: String, shown: String, own: Bool = false) -> String? {
        switch SiteWhy.why(file, host: host, zone: TimeZone.current.identifier, own: own) {
        case nil: return nil
        case .down(let name)?: return tr("whyDown", ["host": name])
        case .blocked(let since)?:
            if let d = SiteWhy.day(since) { return tr("whyBlockedSince", ["host": shown, "date": d]) }
            return tr("whyBlocked", ["host": shown])
        }
    }

    /* This country's internet is being cut while the last way out is off and
     * could be had: said in the box, until it is closed. */
    func notice(torOff: Bool) -> RemoteConfig.Notice? {
        guard torOff, let id = SiteWhy.net(file, zone: TimeZone.current.identifier), !RemoteConfig.noticeClosed(id) else { return nil }
        return RemoteConfig.Notice(id: id, text: tr("whyNet"), link: nil)
    }
}
