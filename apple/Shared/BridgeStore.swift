import Foundation

/*
 * The Tor bridge store, as the desktop's (electron/bridge-store.js) and
 * Android's (BridgeStore.kt): hundreds of bridges kept in the app group,
 * fetched again every 24 hours while the last way out is on (the Mac), and
 * when the user presses Update in Settings. From
 * shroudly.codeshare.me/v1/bridges/store (the Tor Project's built-in ones,
 * this country's, and those three public collectors gather and find
 * reachable; one checks from inside Russia, only its Tor bridges are taken); the same sources directly
 * when that server cannot be reached. Every line is checked for its form;
 * each Tor start takes a few of each kind at random, those that answer on
 * this network first (pick, BridgeScan). The app fetches
 * them; the tunnel reads them when Tor starts.
 */
enum BridgeStore {
    static let kinds = ["webtunnel", "obfs4", "vanilla", "snowflake", "meek"]
    static let day: TimeInterval = 24 * 60 * 60
    static let server = URL(string: "https://shroudly.codeshare.me/v1/bridges/store")!
    static let moatBuiltin = URL(string: "https://bridges.torproject.org/moat/circumvention/builtin")!
    // {kind}: obfs4, {KIND}: OBFS4.
    static let collectors = [
        "https://raw.githubusercontent.com/scriptzteam/Tor-Bridges-Collector-v2/HEAD/bridges/{kind}_tested.txt",
        "https://raw.githubusercontent.com/center2055/OnionHop-Bridges-Collector/HEAD/bridge/{kind}_tested.txt",
        "https://raw.githubusercontent.com/igareck/vpn-configs-for-russia/HEAD/TOR-BRIDGES/TOR_BRIDGES_{KIND}.txt",
    ]
    static let maxOf = ["webtunnel": 300, "obfs4": 400, "vanilla": 300, "snowflake": 8, "meek": 4]
    static let pickOf = ["webtunnel": 8, "obfs4": 10, "vanilla": 6, "snowflake": 2, "meek": 1]
    private static let addr = #"(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]):\d{1,5}"#

    /* A bridge line of a kind, cleaned, or nil. Pure. */
    static func line(_ kind: String, _ raw: String?) -> String? {
        guard let raw else { return nil }
        let t = raw.trimmingCharacters(in: .whitespaces)
        if t.contains("\n") || t.contains("\r") { return nil }
        var s = t.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
        if s.lowercased().hasPrefix("bridge ") { s = String(s.dropFirst(7)) }
        guard !s.isEmpty, s.count <= 1500, s.range(of: #"^[\x21-\x7e ]+$"#, options: .regularExpression) != nil else { return nil }
        if kind == "vanilla" {
            return s.range(of: "^\(addr) [0-9A-Fa-f]{40}$", options: .regularExpression) != nil ? s : nil
        }
        guard kinds.contains(kind) else { return nil }
        let name = kind == "meek" ? "meek_lite" : kind
        return s.range(of: "^\(name) \(addr)( |$)", options: .regularExpression) != nil ? s : nil
    }

    /* Good lines only, once each, at most maxOf a kind. Pure. */
    static func clean(_ lists: [String: [String]]) -> [String: [String]] {
        var out: [String: [String]] = [:]
        for k in kinds {
            var seen = Set<String>()
            let u = (lists[k] ?? []).compactMap { line(k, $0) }.filter { seen.insert($0).inserted }.prefix(maxOf[k] ?? 0)
            if !u.isEmpty { out[k] = Array(u) }
        }
        return out
    }

    static func counts(_ b: [String: [String]]) -> [String: Int] {
        Dictionary(uniqueKeysWithValues: kinds.map { ($0, b[$0]?.count ?? 0) })
    }

    /* A few of each kind at random, for one Tor start. known: true, it
     * answers on this network; false, it does not; nil, not known. Those that
     * answer first, two not known among them, the silent ones last. */
    static func pick(_ b: [String: [String]], known: (String, String) -> Bool? = { _, _ in nil }) -> [String: [String]] {
        var out: [String: [String]] = [:]
        for k in kinds {
            guard let all = b[k]?.shuffled(), !all.isEmpty else { continue }
            let good = all.filter { known(k, $0) == true }, open = all.filter { known(k, $0) == nil }
            let size = pickOf[k] ?? 0, spare = good.isEmpty ? 0 : min(2, open.count), first = max(0, size - spare)
            let order = good.prefix(first) + open.prefix(spare) + good.dropFirst(first) + open.dropFirst(spare) + all.filter { known(k, $0) == false }
            out[k] = Array(order.prefix(size))
        }
        return out
    }

    /* The store's first, then what Tor would have had, without repeats. Pure. */
    static func withStore(_ picked: [String: [String]], _ bridges: [String: [String]]) -> [String: [String]] {
        var out = bridges
        for k in kinds {
            guard let mine = picked[k], !mine.isEmpty else { continue }
            var seen = Set<String>()
            out[k] = (mine + (out[k] ?? [])).filter { seen.insert($0).inserted }
        }
        return out
    }

    /* {"bridges": {"obfs4": [...], ...}} (the server's answer, or the file). */
    static func fromJSON(_ data: Data) -> [String: [String]] {
        guard let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let b = o["bridges"] as? [String: Any] else { return [:] }
        var lists: [String: [String]] = [:]
        for (k, v) in b { if let a = v as? [String] { lists[k] = a } }
        return clean(lists)
    }

    // ── kept in the app group ───────────────────────────────────────────────
    static var file: URL { AppGroup.folder.appendingPathComponent("bridge-store.json") }
    static let failedKey = "bridgeStoreFailed"

    static func load() -> (at: Date?, bridges: [String: [String]]) {
        guard let data = try? Data(contentsOf: file),
              let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return (nil, [:]) }
        let at = (o["at"] as? Double).flatMap { $0 > 0 ? Date(timeIntervalSince1970: $0) : nil }
        return (at, fromJSON(data))
    }

    static func save(_ b: [String: [String]], at: Date = Date()) {
        guard let data = try? JSONSerialization.data(withJSONObject: ["at": at.timeIntervalSince1970, "bridges": b]) else { return }
        try? data.write(to: file, options: .atomic)
    }

    static func due(now: Date = Date()) -> Bool {
        guard let at = load().at else { return true }
        return now.timeIntervalSince(at) >= day
    }

    static func sample() -> [String: [String]] {
        let s = BridgeScan.load()
        return pick(load().bridges) { BridgeScan.known(s, $0, $1) }
    }

    static var failed: Bool { AppGroup.defaults.bool(forKey: failedKey) }

    // ── fetched ────────────────────────────────────────────────────────────
    private static func get(_ url: URL, post: String? = nil) async throws -> Data {
        var r = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 25)
        r.setValue("Shroudly", forHTTPHeaderField: "User-Agent")
        if let post {
            r.httpMethod = "POST"
            r.httpBody = Data(post.utf8)
            r.setValue("application/vnd.api+json", forHTTPHeaderField: "Content-Type")
        }
        let (data, resp) = try await URLSession.shared.data(for: r)
        guard (resp as? HTTPURLResponse)?.statusCode == 200, data.count < 4 << 20 else { throw URLError(.badServerResponse) }
        return data
    }

    private static func direct() async -> [String: [String]] {
        var lists: [String: [String]] = [:]
        if let d = try? await get(moatBuiltin, post: "{}"),
           let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] {
            lists["obfs4", default: []] += o["obfs4"] as? [String] ?? []
            lists["snowflake", default: []] += o["snowflake"] as? [String] ?? []
            lists["meek", default: []] += (o["meek"] as? [String] ?? []) + (o["meek-azure"] as? [String] ?? [])
        }
        for c in RemoteConfig.bridgeSources(RemoteConfig.settings()) ?? collectors { for k in ["webtunnel", "obfs4", "vanilla"] {
            if let u = URL(string: c.replacingOccurrences(of: "{kind}", with: k).replacingOccurrences(of: "{KIND}", with: k.uppercased())), let d = try? await get(u) {
                lists[k, default: []] += String(decoding: d, as: UTF8.self).components(separatedBy: .newlines)
            }
        } }
        return clean(lists)
    }

    private static let busy = Busy()
    private actor Busy {
        var on = false
        func take() -> Bool { if on { return false }; on = true; return true }
        func done() { on = false }
    }

    /* Fetch them again; whether new ones were kept. One fetch at a time. */
    @discardableResult
    static func update() async -> Bool {
        guard await busy.take() else { return false }
        defer { Task { await busy.done() } }
        var got = (try? await get(server)).map(fromJSON) ?? [:]
        if got.isEmpty { got = await direct() }
        if got.isEmpty {
            AppGroup.defaults.set(true, forKey: failedKey)
            return false
        }
        save(got)
        AppGroup.defaults.set(false, forKey: failedKey)
        return true
    }

    /* Once a day has passed, while the last way out is on. */
    static func renewIfDue(torOn: Bool) {
        guard torOn, due() else { return }
        Task.detached(priority: .utility) { await update() }
    }
}
