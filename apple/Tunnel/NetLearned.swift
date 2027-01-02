import CryptoKit
import Foundation
import Network

/*
 * What opened sites, kept across restarts, and for each network apart (as
 * net-memory.js and engine-manager.js do on the desktop, NetLearned.kt on
 * Android). The engine forgets everything when it stops: without this each
 * start, and each move between home, work and mobile data, made the first
 * connections to a blocked site search again.
 *
 * Given to the engine at its start and when the network under the tunnel
 * changes (LEARN host technique seconds-ago); the network's own last, as a
 * later one replaces an earlier one. One that no longer works is replaced by
 * the engine as soon as it fails.
 *
 * A network is told by its kind and its router's address, kept only as a
 * hash with a salt of this device's. Mobile data is one network: its operator
 * is not for an app to know. In the app group's settings; written a moment
 * after the last change, and when the tunnel stops. On the tunnel's queue.
 */
final class NetLearned {
    static let key = "learnedTechniques"
    static let networks = 12, sites = 150, sitesAll = 300
    static let ttl: TimeInterval = 30 * 24 * 60 * 60

    struct Entry: Codable, Equatable { var s: String; var t: Double }
    private struct Store: Codable {
        var salt: String
        var all: [String: Entry]
        var nets: [String: [String: Entry]]
    }

    private let defaults: UserDefaults
    private var store: Store
    private var net = ""
    private var dirty = false

    init(_ d: UserDefaults = AppGroup.defaults) {
        defaults = d
        store = d.data(forKey: Self.key).flatMap { try? JSONDecoder().decode(Store.self, from: $0) }
            ?? Store(salt: UUID().uuidString, all: [:], nets: [:])
    }

    /* "" when there is nothing to tell it by. */
    static func mark(kind: String, gateways: [String]) -> String {
        if kind == "mobile" { return kind }
        // By its IPv4 router where there is one: the IPv6 one is heard of
        // seconds later, or not at all, and the network is the same. (The
        // interface's name after an IPv6 address, "%en0", may change.)
        let all = Set(gateways.map { String($0.prefix { $0 != "%" }) }.filter { !$0.isEmpty }).sorted()
        let v4 = all.filter { !$0.contains(":") }
        let g = v4.isEmpty ? all : v4
        return g.isEmpty ? "" : "\(kind) \(g.joined(separator: ","))"
    }

    static func mark(_ path: Network.NWPath) -> String {
        guard path.status == .satisfied, let i = path.availableInterfaces.first else { return "" }
        let kind = i.type == .cellular ? "mobile" : i.type == .wifi ? "wifi" : i.type == .wiredEthernet ? "wired" : "other"
        return mark(kind: kind, gateways: path.gateways.compactMap { if case let .hostPort(host, _) = $0 { return "\(host)" }; return nil })
    }

    /* On this network from now on ("": not known, nothing is kept for it). */
    func on(_ mark: String) {
        net = mark.isEmpty ? "" : String(SHA256.hash(data: Data("\(store.salt) \(mark)".utf8)).map { String(format: "%02x", $0) }.joined().prefix(16))
    }

    private static func sound(_ host: String, _ technique: String) -> Bool {
        host.range(of: "^[A-Za-z0-9.-]{1,253}$", options: .regularExpression) != nil
            && technique.range(of: "^[A-Za-z0-9_.()+-]{1,63}$", options: .regularExpression) != nil
            && !technique.hasPrefix("raw-")
    }

    private static func lines(_ m: [String: Entry], _ now: Double) -> [String] {
        m.filter { now - $0.value.t < ttl && $0.value.t <= now + 60 && sound($0.key, $0.value.s) }
            .sorted { ($0.value.t, $0.key) < ($1.value.t, $1.key) }
            .map { "LEARN \($0.key) \($0.value.s) \(max(0, Int(now - $0.value.t)))" }
    }

    /* The engine's commands: everywhere's, then this network's own; only the
     * latter after a move. */
    func commands(moved: Bool = false, now: Date = Date()) -> [String] {
        let n = now.timeIntervalSince1970
        return (moved ? [] : Self.lines(store.all, n)) + Self.lines(store.nets[net] ?? [:], n)
    }

    private static func put(_ m: inout [String: Entry], _ host: String, _ e: Entry, _ max: Int) {
        m[host] = e
        if m.count > max, let old = m.min(by: { $0.value.t < $1.value.t }) { m[old.key] = nil }
    }

    func remember(_ host: String, _ technique: String, now: Date = Date()) {
        guard Self.sound(host, technique) else { return }
        let e = Entry(s: technique, t: now.timeIntervalSince1970)
        Self.put(&store.all, host, e, Self.sitesAll)
        if !net.isEmpty {
            Self.put(&store.nets[net, default: [:]], host, e, Self.sites)
            // The networks longest without anything learned make way.
            func last(_ k: String) -> Double { store.nets[k]?.values.map(\.t).max() ?? 0 }
            while store.nets.count > Self.networks, let old = store.nets.keys.filter({ $0 != net }).min(by: { last($0) < last($1) }) { store.nets[old] = nil }
        }
        dirty = true
    }

    /* What opened it did not, after all. */
    func forget(_ host: String) {
        store.all[host] = nil
        store.nets[net]?[host] = nil
        dirty = true
    }

    func save() {
        guard dirty, let d = try? JSONEncoder().encode(store) else { return }
        dirty = false
        defaults.set(d, forKey: Self.key)
    }
}
