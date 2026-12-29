import SwiftUI

/*
 * What is being typed and not sent or applied yet: the report, and Settings'
 * own server, DNS address and lists. Kept here and not in their pages: beside
 * the rail (iPad, the Mac) only the page shown exists, so looking something
 * up under Logs in the middle of a report threw the report away. In memory
 * only, gone with the app.
 */
final class Drafts: ObservableObject {
    static let shared = Drafts()

    @Published var report = Report.Fields()
    @Published var reportAgree = false

    @Published var server = ""
    @Published var allow = AdBlock.allow().joined(separator: "\n")
    @Published var dnsKind: String
    @Published var dnsServer: String
    /* Settings' tab last open. */
    @Published var group: SettingsView.Group = .general

    private init() {
        let s = SettingsStore().load()
        dnsKind = s.dnsKind
        dnsServer = s.dnsServer
        #if DEBUG && !os(tvOS)
        // Screenshots (a debug build only): -ShroudlyGroup connection|sharing|app.
        if let g = SettingsView.Group.allCases.first(where: { "\($0)" == UserDefaults.standard.string(forKey: "ShroudlyGroup") }) { group = g }
        #endif
    }
}

/*
 * Download and upload as they go: bytes a second from two readings in a row,
 * the last minute kept. Fed with every reading (ContentView, every two
 * seconds), also one like the last: nothing carried is a speed of 0. Above
 * the pages, so the graphs go on while another page is shown.
 */
final class Meter: ObservableObject {
    @Published private(set) var down: [Double] = []
    @Published private(set) var up: [Double] = []
    private var last: (at: Date, down: Int64, up: Int64)?

    func add(_ s: EngineStats, at now: Date = Date()) {
        if let l = last {
            let dt = now.timeIntervalSince(l.at)
            guard dt > 0.2 else { return }
            down = Array((down + [max(0, Double(s.down - l.down) / dt)]).suffix(30))
            up = Array((up + [max(0, Double(s.up - l.up) / dt)]).suffix(30))
        }
        last = (now, s.down, s.up)
    }

    /* Not asked for a while (the app was not in front): the next reading
     * starts anew, not as one long average. */
    func pause() { last = nil }

    func clear() {
        last = nil
        if !down.isEmpty { down = [] }
        if !up.isEmpty { up = [] }
    }

    #if DEBUG
    /* Screenshots: a believable minute. */
    func sample() {
        down = (0..<30).map { (i: Int) -> Double in
            let t = Double(i)
            let wave: Double = 0.55 * sin(t * 0.62) + 0.3 * sin(t * 1.7)
            return 1_400_000 * (1 + wave)
        }
        up = down.map { $0 * 0.07 + 9_000 }
    }
    #endif
}

/* How fast it goes now, under Protection's numbers (a wide window has it in
 * its strip): one on each side of the middle, so a number that grows moves
 * nothing else. Alone in watching the meter. */
struct HomeSpeed: View {
    @ObservedObject var meter: Meter
    let size: CGFloat

    var body: some View {
        HStack(spacing: size * 1.5) {
            one("arrow.down", tr("download"), meter.down.last, Theme.accent).frame(maxWidth: .infinity, alignment: .trailing)
            one("arrow.up", tr("upload"), meter.up.last, Theme.ok).frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func one(_ symbol: String, _ name: String, _ v: Double?, _ tint: Color) -> some View {
        HStack(spacing: size / 3) {
            Image(systemName: symbol).font(.system(size: size - 2, weight: .semibold)).foregroundStyle(tint)
            Text(verbatim: "\(Self.bytes(v ?? 0))/s").font(.system(size: size, weight: .medium).monospacedDigit()).foregroundStyle(Theme.text)
                .lineLimit(1).minimumScaleFactor(0.7)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(name): \(Self.bytes(v ?? 0))/s")
    }

    private static func bytes(_ n: Double) -> String {
        #if os(tvOS)
        return TVStats.bytes(n)
        #else
        return StatsPage.bytes(n)
        #endif
    }
}
