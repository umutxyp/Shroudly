import Foundation
import Network

/*
 * The bridge scan, as the desktop's (electron/bridge-scan.js, where it is all
 * told) and Android's (BridgeScan.kt): which of the bridge store's bridges
 * answer on this very network, picked first for Tor (BridgeStore.pick).
 * obfs4 and vanilla: a TCP connection; webtunnel: a TLS session with the name
 * in its url=. Nothing is sent through a bridge, only addresses on the
 * internet are dialled, a few at a time. By itself (need) only when Snowflake
 * has not got Tor through for a while; "Scan" in Settings goes through all.
 * Kept a day in the app group, for the network it was found on.
 *
 * While the tunnel is on it is the tunnel that scans (ProviderMessage): its
 * own connections go past it, and its names over encrypted DNS. The app's
 * would end at the tunnel, where every address answers.
 */
enum BridgeScan {
    static let kinds = ["webtunnel", "obfs4", "vanilla"]
    static let keep: TimeInterval = 24 * 60 * 60
    static let recheck: TimeInterval = 60 * 60
    static let want = ["webtunnel": 12, "obfs4": 15, "vanilla": 8]
    static let tries = 60
    static let timeout: TimeInterval = 5
    typealias Resolve = @Sendable (String) async -> [String]

    struct Target: Equatable { let host: String; let port: UInt16; let tls: Bool }
    struct Info: Equatable { var scanning = false, done = 0, total = 0, tried = 0, good = 0 }

    // ── pure ───────────────────────────────────────────────────────────────
    static func addrBytes(_ s: String) -> [UInt8]? {
        var v4 = in_addr()
        if s.withCString({ inet_pton(AF_INET, $0, &v4) }) == 1 { return withUnsafeBytes(of: &v4) { Array($0) } }
        var v6 = in6_addr()
        if s.contains(":"), s.withCString({ inet_pton(AF_INET6, $0, &v6) }) == 1 { return withUnsafeBytes(of: &v6) { Array($0) } }
        return nil
    }

    /* Only an address on the internet is dialled: never a private, loopback
     * or block-page range (10.10.34.35 is one); the lists are other people's. */
    static func publicAddr(_ a: String) -> Bool {
        guard let b = addrBytes(a) else { return false }
        return publicBytes(b)
    }
    private static func publicBytes(_ b: [UInt8]) -> Bool {
        if b.count == 4 {
            let x = b[0], y = b[1]
            if x == 192 && y == 0 && b[2] == 0 { return false }
            return !(x == 0 || x == 10 || x == 127 || x >= 224 || (x == 100 && y >= 64 && y < 128) || (x == 169 && y == 254)
                     || (x == 172 && y >= 16 && y < 32) || (x == 192 && y == 168) || (x == 198 && (y == 18 || y == 19)))
        }
        // An IPv4 address inside an IPv6 one (mapped, NAT64, 6to4) is judged as
        // itself; ::/96 and a network's own NAT64 (64:ff9b:1::/48) are nobody's
        // outside.
        if b[0..<12].allSatisfy({ $0 == 0 }) { return false }
        if b[0..<10].allSatisfy({ $0 == 0 }) && b[10] == 0xff && b[11] == 0xff { return publicBytes(Array(b[12..<16])) }
        if b[0] == 0 && b[1] == 0x64 && b[2] == 0xff && b[3] == 0x9b { return b[4..<12].allSatisfy { $0 == 0 } && publicBytes(Array(b[12..<16])) }
        if b[0] == 0x20 && b[1] == 0x02 { return publicBytes(Array(b[2..<6])) }
        if b[0] & 0xfe == 0xfc || (b[0] == 0xfe && b[1] & 0xc0 == 0x80) || b[0] == 0xff { return false }
        if b[0] == 0x20 && b[1] == 0x01 && b[2] == 0x0d && b[3] == 0xb8 { return false }
        return true
    }

    /* "host:port", an IPv6 address in brackets, apart. */
    private static func split(_ s: Substring) -> (host: String, port: UInt16)? {
        guard let c = s.lastIndex(of: ":"), let p = UInt16(s[s.index(after: c)...]), p > 0 else { return nil }
        let h = s[..<c]
        return (h.hasPrefix("[") && h.hasSuffix("]") ? String(h.dropFirst().dropLast()) : String(h), p)
    }

    /* Where a bridge of a kind is reached, or nil (it names no server of its own). */
    static func target(_ kind: String, _ line: String) -> Target? {
        let parts = line.split(separator: " ")
        switch kind {
        case "webtunnel":
            guard let u = parts.first(where: { $0.hasPrefix("url=") })?.dropFirst(4) else { return nil }
            let tls = u.hasPrefix("https://")
            guard tls || u.hasPrefix("http://") else { return nil }
            let authority = u.dropFirst(tls ? 8 : 7).prefix { $0 != "/" && $0 != "?" && $0 != "#" }
            guard !authority.isEmpty, !authority.contains("@") else { return nil }
            if let (h, p) = split(authority), !h.isEmpty, !h.contains(":") || authority.hasPrefix("[") { return Target(host: h.lowercased(), port: p, tls: tls) }
            let bare = authority.hasPrefix("[") && authority.hasSuffix("]") ? authority.dropFirst().dropLast() : authority
            guard !bare.contains(":") || addrBytes(String(bare)) != nil else { return nil }
            return Target(host: bare.lowercased(), port: tls ? 443 : 80, tls: tls)
        case "obfs4", "vanilla":
            let i = kind == "obfs4" ? 1 : 0
            guard parts.count > i + (kind == "vanilla" ? 1 : 0), kind == "vanilla" || parts[0] == "obfs4", let (h, p) = split(parts[i]), addrBytes(h) != nil else { return nil }
            return Target(host: h, port: p, tls: false)
        default: return nil
        }
    }

    // ── kept in the app group ──────────────────────────────────────────────
    private static var file: URL { AppGroup.folder.appendingPathComponent("bridge-scan.json") }
    // Where the scan under way is: [done, total, when]; the app reads the tunnel's.
    private static let progressKey = "bridgeScanProgress"

    struct Seen { var at: Double = 0; var lines: [String: [Double]] = [:] }

    static func load() -> Seen {
        guard let d = try? Data(contentsOf: file), let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { return Seen() }
        return Seen(at: (o["at"] as? NSNumber)?.doubleValue ?? 0, lines: (o["seen"] as? [String: [Double]] ?? [:]).filter { $0.value.count == 2 })
    }

    private static func save(_ s: Seen) {
        guard let d = try? JSONSerialization.data(withJSONObject: ["at": s.at, "seen": s.lines] as [String: Any]) else { return }
        try? d.write(to: file, options: .atomic)
    }

    /* true: it answered here within the day; false: it did not; nil: not known. */
    static func known(_ s: Seen, _ kind: String, _ line: String, now: Date = Date()) -> Bool? {
        guard let v = s.lines["\(kind) \(line)"], now.timeIntervalSince1970 - v[0] < keep else { return nil }
        return v[1] >= 0
    }

    static func info() -> Info {
        var i = Info()
        let s = load(), b = BridgeStore.load().bridges
        for k in kinds { for l in b[k] ?? [] { if let w = known(s, k, l) { i.tried += 1; if w { i.good += 1 } } } }
        // A scan whose process ended is not one under way.
        if let p = AppGroup.defaults.array(forKey: progressKey) as? [Double], p.count == 3, Date().timeIntervalSince1970 - p[2] < 15 {
            i.scanning = true; i.done = Int(p[0]); i.total = Int(p[1])
        }
        return i
    }

    // ── the scan ───────────────────────────────────────────────────────────
    private actor Work {
        var on = false, stopped = false, gen = 0
        var jobs: [(k: String, line: String)] = [], next = 0, done = 0
        var found: [String: Int] = [:], fresh: [String: [Double]] = [:]
        private var told = Date.distantPast

        func take() -> Bool { if on { return false }; on = true; stopped = false; next = 0; done = 0; found = [:]; fresh = [:]; return true }
        func begin(_ j: [(k: String, line: String)]) { jobs = j; tell(true) }
        func stop() { stopped = true }
        func moved() { gen += 1; stopped = true }
        func job(all: Bool) -> (k: String, line: String)? {
            while !stopped && next < jobs.count {
                let j = jobs[next]
                next += 1
                if all || (found[j.k] ?? 0) < (BridgeScan.want[j.k] ?? 0) { return j }
                done += 1
            }
            return nil
        }
        func answer(_ j: (k: String, line: String), _ ms: Double) {
            // Stopped or on another network meanwhile: this answer is not kept.
            if stopped { return }
            fresh["\(j.k) \(j.line)"] = [Date().timeIntervalSince1970, ms]
            if ms >= 0 { found[j.k, default: 0] += 1 }
            done += 1
            tell(false)
        }
        private func tell(_ now: Bool) {
            if !now && Date().timeIntervalSince(told) < 0.5 { return }
            told = Date()
            AppGroup.defaults.set([Double(done), Double(jobs.count), told.timeIntervalSince1970], forKey: BridgeScan.progressKey)
        }
        func finish() { on = false; jobs = []; AppGroup.defaults.removeObject(forKey: BridgeScan.progressKey) }
    }
    private static let work = Work()

    static func stop() { Task { await work.stop() } }

    /* Another network: what answered on the last one says nothing here. */
    static func networkChanged() {
        Task { await work.moved(); save(Seen()) }
    }

    /* Tor is wanted and not through yet: a scan, unless one was just made. */
    static func need(resolve: @escaping Resolve, log: @escaping @Sendable (String) -> Void, found: @escaping @Sendable () -> Void) {
        if Date().timeIntervalSince1970 - load().at < recheck { return }
        Task.detached(priority: .utility) { if await scan(all: false, resolve: resolve, log: log) > 0 { found() } }
    }

    /* all: every bridge ("Scan"); otherwise some of each kind, until enough
     * answered. How many answered; one scan at a time. */
    @discardableResult
    static func scan(all: Bool, resolve: @escaping Resolve = { _ in [] }, log: @escaping @Sendable (String) -> Void = { _ in }) async -> Int {
        let tune = RemoteConfig.bridgeScan(RemoteConfig.settings())
        if !all && tune.off { return 0 }
        guard await work.take() else { return 0 }
        let gen = await work.gen
        let b = BridgeStore.load().bridges
        let before = load()
        var jobs: [(i: Int, k: String, line: String)] = []
        for k in kinds {
            var lines = (b[k] ?? []).filter { target(k, $0) != nil }.shuffled()
            // Those that answered before first: asked again, they are soonest enough.
            if !all {
                let good = lines.filter { known(before, k, $0) == true }, rest = lines.filter { known(before, k, $0) != true }
                lines = Array((good + rest).prefix(tune.tries > 0 ? tune.tries : tries))
            }
            for (i, l) in lines.enumerated() { jobs.append((i, k, l)) }
        }
        jobs.sort { $0.i < $1.i }   // the kinds in turn
        await work.begin(jobs.map { ($0.k, $0.line) })
        let n = min(jobs.count, tune.atOnce > 0 ? tune.atOnce : all ? 12 : 8)
        await withTaskGroup(of: Void.self) { g in
            for _ in 0..<n {
                g.addTask {
                    while let j = await work.job(all: all) {
                        var ms = -1.0
                        if let t = target(j.k, j.line) { ms = await knock(t, resolve: resolve) }
                        await work.answer(j, ms)
                    }
                }
            }
        }
        let fresh = await work.fresh, found = await work.found, done = await work.done
        let stopped = await work.stopped, moved = await work.gen != gen
        await work.finish()
        if moved || jobs.isEmpty { return 0 }
        let here = Set(kinds.flatMap { k in (b[k] ?? []).map { "\(k) \($0)" } })
        let now = Date().timeIntervalSince1970
        var s = Seen(at: stopped ? before.at : now, lines: before.lines.merging(fresh) { $1 })
        s.lines = s.lines.filter { here.contains($0.key) && now - $0.value[0] < keep }
        save(s)
        let sum = found.values.reduce(0, +)
        log("Tor bridge scan\(stopped ? " (stopped)" : ""): \(sum) of \(done) bridges tried answer on this network (\(kinds.map { "\(found[$0] ?? 0) \($0)" }.joined(separator: ", ")))")
        return sum
    }

    private static func systemAddrs(_ name: String) async -> [String] {
        await withCheckedContinuation { done in
            DispatchQueue.global(qos: .utility).async {
                var hints = addrinfo(), res: UnsafeMutablePointer<addrinfo>?
                hints.ai_socktype = SOCK_STREAM
                guard getaddrinfo(name, nil, &hints, &res) == 0 else { done.resume(returning: []); return }
                defer { freeaddrinfo(res) }
                var out: [String] = [], p = res
                while let a = p {
                    var h = [CChar](repeating: 0, count: Int(NI_MAXHOST))
                    if getnameinfo(a.pointee.ai_addr, a.pointee.ai_addrlen, &h, socklen_t(h.count), nil, 0, NI_NUMERICHOST) == 0 { out.append(String(cString: h)) }
                    p = a.pointee.ai_next
                }
                done.resume(returning: out)
            }
        }
    }

    /* One bridge asked: the milliseconds it took to answer, or -1. */
    static func knock(_ t: Target, resolve: Resolve) async -> Double {
        var ip = t.host
        if addrBytes(t.host) == nil {
            var a = await resolve(t.host)
            if a.isEmpty { a = await systemAddrs(t.host) }
            a = a.filter(publicAddr)
            guard let first = a.first(where: { !$0.contains(":") }) ?? a.first else { return -1 }
            ip = first
        }
        guard publicAddr(ip), let port = NWEndpoint.Port(rawValue: t.port) else { return -1 }
        let params: NWParameters
        if t.tls {
            let o = NWProtocolTLS.Options()
            if addrBytes(t.host) == nil { sec_protocol_options_set_tls_server_name(o.securityProtocolOptions, t.host) }
            params = NWParameters(tls: o)
        } else { params = .tcp }
        params.prohibitedInterfaceTypes = [.other]   // never through a VPN's own interface
        params.preferNoProxies = true
        let c = NWConnection(host: NWEndpoint.Host(ip), port: port, using: params)
        let q = DispatchQueue(label: "bridge-scan")
        let from = Date()
        return await withCheckedContinuation { done in
            var over = false   // touched on q only
            let end = { (ok: Bool) in
                if over { return }
                over = true
                c.stateUpdateHandler = nil
                c.cancel()
                done.resume(returning: ok ? max(1, Date().timeIntervalSince(from) * 1000) : -1)
            }
            c.stateUpdateHandler = { s in
                switch s {
                case .ready: end(true)
                case .failed, .cancelled, .waiting: end(false)
                default: break
                }
            }
            q.asyncAfter(deadline: .now() + timeout) { end(false) }
            c.start(queue: q)
        }
    }
}
