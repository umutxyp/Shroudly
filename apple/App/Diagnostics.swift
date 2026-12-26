import Foundation

/*
 * "Copy logs" and "Share logs" (Logs, About): sent only when the user pastes
 * it somewhere or shares it, through the system's share sheet. The version, the system and the device model, the
 * settings, and the last lines of the app's and the tunnel's logs; the site
 * lines only while protection is on (the tunnel keeps them in memory alone).
 */
enum Diagnostics {
    static let lines = 3000

    static var version: String {
        let v = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        let b = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
        return "\(v) (\(b))"
    }

    static var model: String {
        var u = utsname()
        uname(&u)
        return withUnsafeBytes(of: &u.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    }

    static func header() -> String {
        let s = SettingsStore().load()
        let os = ProcessInfo.processInfo.operatingSystemVersionString
        return """
        Shroudly \(version)
        \(os), \(model)
        Technique \(s.strategy.id), QUIC off \(s.quicOff), IPv6 off \(s.ipv6Off), keep on \(s.keepOn)
        """
    }

    /* room: how many letters each of the three logs may take, the newest of
     * its lines first. */
    static func text(sites: [String], room: Int = .max) -> String {
        var parts = [header(), "", "== App", newest(SharedLog(name: "app.log").tail(lines), room),
                     "", "== Tunnel", newest(SharedLog(name: "tunnel.log").tail(lines), room)]
        if !sites.isEmpty { parts += ["", "== Sites", newest(sites.suffix(lines), room)] }
        return parts.joined(separator: "\n")
    }

    /* Copied or shared: mail apps cut what is pasted at 65,536 letters, as
     * WhatsApp does. A log sent to us ended a month before the trouble it was
     * sent for. */
    static let sendRoom = 19_000

    /* The last whole lines that fit, with what is left out said above them. */
    static func newest(_ all: some BidirectionalCollection<String>, _ room: Int) -> String {
        var used = 0, kept: [String] = []
        for l in all.reversed() {
            used += l.utf16.count + 1
            if used > room { break }
            kept.append(l)
        }
        if kept.count < all.count { kept.append("... \(all.count - kept.count) older lines left out ...") }
        return kept.reversed().joined(separator: "\n")
    }
}
