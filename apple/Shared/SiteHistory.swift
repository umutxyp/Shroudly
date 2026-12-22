import Foundation

/*
 * What Shroudly opened, day by day, for Statistics (the desktop's
 * electron/site-history.js, Android's SiteHistory.kt: the same numbers):
 * the traffic of sites it carried past a block, how many it opened, how many
 * on the first try, and each site's bytes with the technique that worked;
 * and, as one number a day with no names, all the traffic that went through
 * it, so the page moves on a network that blocks little. Kept on the device for 30 days in the app group (the tunnel writes, the
 * app reads), never sent anywhere.
 *
 * Bytes come from the engine's Connections counters, which start from zero
 * with the engine: what is added is the growth since the last look.
 */
final class SiteHistory {
    static let shared = SiteHistory()

    struct Bar: Equatable { let day: String; let at: Date; let bytes: Int64 }
    struct Top: Equatable { let host: String; let bytes: Int64; let technique: String }
    struct Summary: Equatable {
        let span: Int; let bytes: Int64; let sites: Int; let firstTry: Int?
        let bars: [Bar]; let top: [Top]
        var traffic: Int64 = 0
    }

    private static let key = "siteHistory"
    private static let days = 30
    private static let hostsPerDay = 300

    private let lock = NSLock()
    private var store: [String: [String: Any]]?
    private var seen: [String: Int64] = [:]
    private var dirty = false
    var now: () -> Date = { Date() }
    var defaults: UserDefaults = AppGroup.defaults

    static func dayKey(_ d: Date) -> String {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = .current
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: d)
    }

    /* Read again from the group (the app: the tunnel wrote it). */
    func reload() {
        lock.lock(); store = nil; lock.unlock()
    }

    private func all() -> [String: [String: Any]] {
        if let s = store { return s }
        let s = defaults.dictionary(forKey: Self.key) as? [String: [String: Any]] ?? [:]
        store = s
        return s
    }

    private func today() -> (String, [String: Any]) {
        var m = all()
        let k = Self.dayKey(now())
        if let d = m[k] { return (k, d) }
        // Older than the longest view: dropped, by date.
        let oldest = Self.dayKey(now().addingTimeInterval(-Double(Self.days) * 86_400))
        for d in m.keys where d < oldest { m.removeValue(forKey: d) }
        let d: [String: Any] = ["a": Int64(0), "b": Int64(0), "o": 0, "f": 0, "s": [String: [String: Any]]()]
        m[k] = d
        store = m
        return (k, d)
    }

    private func put(_ k: String, _ d: [String: Any]) {
        var m = all(); m[k] = d; store = m; dirty = true
    }

    /* The engine said a blocked site opened: with which technique, after how
     * many tries. Counted once per site and day. */
    func opened(host: String, technique: String, attempts: Int) {
        guard !host.isEmpty else { return }
        lock.lock(); defer { lock.unlock() }
        var (k, d) = today()
        var sites = d["s"] as? [String: [String: Any]] ?? [:]
        var s = sites[host] ?? (sites.count < Self.hostsPerDay ? ["b": Int64(0), "t": "", "n": 0] : nil)
        guard s != nil else { return }
        if !technique.isEmpty { s!["t"] = String(technique.prefix(40)) }
        if (s!["n"] as? Int ?? 0) == 0 {
            s!["n"] = 1
            d["o"] = (d["o"] as? Int ?? 0) + 1
            if attempts == 1 { d["f"] = (d["f"] as? Int ?? 0) + 1 }
        }
        sites[host] = s
        d["s"] = sites
        put(k, d)
    }

    /* The engine started again: its counters start from zero. */
    func restarted() {
        lock.lock(); seen = [:]; lock.unlock()
    }

    /* Rows of the Connections list: the growth of each site's bytes; all of
     * it into the day's total, a carried site's also under its name. */
    func sample(_ rows: [ConnRow]) {
        lock.lock(); defer { lock.unlock() }
        var (k, d) = today()
        var sites = d["s"] as? [String: [String: Any]] ?? [:]
        var total = (d["b"] as? NSNumber)?.int64Value ?? 0
        var all = (d["a"] as? NSNumber)?.int64Value ?? 0
        var grew = false
        for r in rows where !r.host.isEmpty && !r.blocked {
            let now = r.up + r.down
            let before = seen[r.host]
            seen[r.host] = now
            let g = before.map { now - $0 } ?? now
            guard g > 0 else { continue }
            all += g
            grew = true
            if r.route == "direct" { continue }
            total += g
            if var s = sites[r.host] ?? (sites.count < Self.hostsPerDay ? ["b": Int64(0), "t": "", "n": 0] : nil) {
                s["b"] = ((s["b"] as? NSNumber)?.int64Value ?? 0) + g
                sites[r.host] = s
            }
            grew = true
        }
        if seen.count > 2000 { seen = [:] }
        guard grew else { return }
        d["a"] = all
        d["b"] = total
        d["s"] = sites
        put(k, d)
    }

    func save() {
        lock.lock(); defer { lock.unlock() }
        guard dirty, let s = store else { return }
        dirty = false
        defaults.set(s, forKey: Self.key)
    }

    #if DEBUG
    /* Screenshots (a debug build, -ShroudlyScreen on): a month of believable days. */
    func seedPreview() {
        lock.lock(); defer { lock.unlock() }
        var m: [String: [String: Any]] = [:]
        let sites: [(String, String, Int64)] = [("discord.com", "tlsrec", 640_000_000), ("x.com", "split2", 410_000_000),
                                               ("roblox.com", "fake-ttl", 230_000_000), ("wikipedia.org", "disorder", 96_000_000),
                                               ("medium.com", "tlsrec", 41_000_000)]
        for i in 0..<30 {
            let k = Self.dayKey(now().addingTimeInterval(-Double(i) * 86_400))
            let f = Double((i * 37 % 11) + 4) / 14
            var s: [String: [String: Any]] = [:]
            for (h, t, b) in sites { s[h] = ["b": Int64(Double(b) * f / 7), "t": t, "n": 1] }
            m[k] = ["a": Int64(Double(2_950_000_000) * f / 7), "b": Int64(Double(1_418_000_000) * f / 7), "o": 14, "f": 13, "s": s]
        }
        store = m
        defaults.set(m, forKey: Self.key)
    }
    #endif

    /* The last 1, 7 or 30 days: totals, one bar a day (oldest first; at
     * least a week of bars), and the top five sites. */
    func summary(span: Int) -> Summary {
        lock.lock(); defer { lock.unlock() }
        let n = [1, 7, 30].contains(span) ? span : 7
        let m = all()
        let t = now()
        var bars: [Bar] = []
        for i in stride(from: max(n, 7) - 1, through: 0, by: -1) {
            let at = t.addingTimeInterval(-Double(i) * 86_400)
            let k = Self.dayKey(at)
            bars.append(Bar(day: k, at: at, bytes: m[k].map(Self.traffic) ?? 0))
        }
        var bytes: Int64 = 0, traffic: Int64 = 0, opened = 0, first = 0
        var sites: [String: Top] = [:]
        for i in stride(from: n - 1, through: 0, by: -1) {
            guard let d = m[Self.dayKey(t.addingTimeInterval(-Double(i) * 86_400))] else { continue }
            bytes += (d["b"] as? NSNumber)?.int64Value ?? 0
            traffic += Self.traffic(d)
            opened += d["o"] as? Int ?? 0
            first += d["f"] as? Int ?? 0
            for (h, x) in d["s"] as? [String: [String: Any]] ?? [:] {
                let was = sites[h]
                let tech = (x["t"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? was?.technique ?? ""
                sites[h] = Top(host: h, bytes: (was?.bytes ?? 0) + ((x["b"] as? NSNumber)?.int64Value ?? 0), technique: tech)
            }
        }
        let top = sites.values.filter { $0.bytes > 0 }.sorted { $0.bytes > $1.bytes }.prefix(5)
        return Summary(span: n, bytes: bytes, sites: sites.values.filter { $0.bytes > 0 || !$0.technique.isEmpty }.count,
                       firstTry: opened > 0 ? Int((Double(first) * 100 / Double(opened)).rounded()) : nil,
                       bars: bars, top: Array(top), traffic: traffic)
    }

    /* A day's traffic; one from before the total was kept: its carried bytes. */
    private static func traffic(_ d: [String: Any]) -> Int64 {
        max((d["a"] as? NSNumber)?.int64Value ?? 0, (d["b"] as? NSNumber)?.int64Value ?? 0)
    }
}
