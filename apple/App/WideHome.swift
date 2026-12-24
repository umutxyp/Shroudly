import SwiftUI

#if !os(tvOS)
/*
 * What a wide window has around the map (iPad and the Mac), as the
 * desktop's (components/SitesPanel.js, app/page.js, ControlPanel.js): the
 * sites opened on one side, the pages and the quick switches on the other,
 * and along the bottom how it is going.
 */

/* The pages under each other, their names under their icons, then the
 * quick switches (the desktop's .rail). */
struct SideRail: View {
    struct Mode: Identifiable {
        let id: String
        let title: String
        let symbol: String
        let on: Bool
        let flip: () -> Void
    }
    @Binding var tab: ContentView.MainTab
    let modes: [Mode]

    var body: some View {
        ScrollView {
            VStack(spacing: 2) {
                ForEach(ContentView.MainTab.allCases, id: \.self) { t in
                    Button { tab = t } label: { cell(t.title, t.icon, lit: t == tab, tint: t == tab ? Theme.accent : Theme.secondaryText) }
                        .buttonStyle(.plain)
                        .accessibilityLabel(t.title)
                        .accessibilityAddTraits(t == tab ? [.isSelected] : [])
                }
                if !modes.isEmpty {
                    Rectangle().fill(Theme.line).frame(width: 40, height: 1).padding(.vertical, 6)
                }
                ForEach(modes) { m in
                    Button(action: m.flip) {
                        cell(m.title, m.symbol, lit: false, tint: m.on ? Theme.text : Theme.secondaryText, dot: m.on)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(m.title)
                    .accessibilityValue(m.on ? tr("routeOn") : tr("routeOff"))
                    .accessibilityAddTraits(m.on ? [.isSelected] : [])
                }
            }
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity)
        }
        .scrollIndicators(.never)
        .frame(width: 84)
    }

    private func cell(_ title: String, _ symbol: String, lit: Bool, tint: Color, dot: Bool = false) -> some View {
        VStack(spacing: 4) {
            Image(systemName: symbol)
                .font(.system(size: 18, weight: .regular))
                .foregroundStyle(tint)
                .frame(height: 22)
                .overlay(alignment: .topTrailing) {
                    if dot { Circle().fill(Theme.ok).frame(width: 7, height: 7).offset(x: 5, y: -2) }
                }
            Text(title)
                .font(.system(size: 11, weight: lit ? .semibold : .regular))
                .foregroundStyle(lit || dot ? Theme.text : Theme.secondaryText)
                .multilineTextAlignment(.center)
                .lineLimit(2)
                .minimumScaleFactor(0.75)
        }
        .padding(.horizontal, 2)
        .padding(.vertical, 6)
        .frame(width: 72)
        .frame(minHeight: 56)
        .background(RoundedRectangle(cornerRadius: 10).fill(lit ? Theme.cardRaised : .clear))
        .contentShape(Rectangle())
    }
}

/* The sites opened since protection started, the newest first, each with
 * the way it went and how many connections it had. On top "Automatic":
 * Shroudly picks the way for each site by itself. */
struct SitesPanel: View {
    let on: Bool
    /* Debug builds' screenshots. */
    var preview = false
    @EnvironmentObject private var controller: TunnelController
    @State private var rows: [ConnRow] = []
    @State private var query = ""
    @State private var filter = Filter.all

    private enum Filter: Hashable { case all, bypassed, tor }
    private var filters: [(Filter, String)] {
        let two: [(Filter, String)] = [(.all, tr("sitesAll")), (.bypassed, tr("sitesBypassed"))]
        #if os(macOS)
        return two + [(.tor, tr("sitesTor"))]
        #else
        // Tor is the Mac's only.
        return two
        #endif
    }

    private var shown: [ConnRow] {
        let own = SettingsStore().load().ownServerLink?.host
        let needle = query.trimmingCharacters(in: .whitespaces).lowercased()
        return Array(rows.lazy
            .filter { !$0.blocked && ($0.down > 0 || $0.active > 0) && !Conns.isSystem($0.host, own: own) }
            .filter { filter == .all || (filter == .tor ? $0.route == "tor" : ["technique", "server", "tor"].contains($0.route)) }
            .filter { needle.isEmpty || $0.host.contains(needle) }
            .prefix(60))
    }

    var body: some View {
        let list = shown
        VStack(alignment: .leading, spacing: 12) {
            search.padding(.horizontal, 4)
            segments.padding(.horizontal, 4)
            automatic
            HStack {
                Text(tr("recentSites")).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 8)
                Text(tr("sitesConnections"))
            }
            .font(.system(size: 12))
            .foregroundStyle(Theme.faintText)
            .padding(.horizontal, 10)
            .padding(.top, 4)
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(list) { row($0) }
                    if list.isEmpty {
                        Text(tr(!on ? "statsInactiveHint" : query.isEmpty && filter == .all ? "connsEmpty" : "sitesNoneMatch"))
                            .font(.system(size: 12.5))
                            .foregroundStyle(Theme.faintText)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(10)
                    }
                }
            }
            .macScrollBarHidden()
        }
        .padding(.horizontal, 10)
        .padding(.top, 14)
        .task(id: on) {
            #if DEBUG
            if preview { rows = Self.sample; return }
            #endif
            while !Task.isCancelled {
                rows = on ? await controller.conns() : []
                guard on else { return }
                try? await Task.sleep(nanoseconds: 2_000_000_000)
            }
        }
    }

    private var search: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").font(.system(size: 13)).foregroundStyle(Theme.faintText).accessibilityHidden(true)
            TextField(tr("sitesSearch"), text: $query)
                .textFieldStyle(.plain)
                .font(.system(size: 13.5))
                .foregroundStyle(Theme.text)
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                .keyboardType(.webSearch)
                #endif
        }
        .padding(.horizontal, 10)
        .frame(height: 36)
        .background(RoundedRectangle(cornerRadius: 8).fill(Theme.background))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Theme.line, lineWidth: 1))
    }

    private var segments: some View {
        HStack(spacing: 2) {
            ForEach(filters, id: \.0) { f, label in
                Button { filter = f } label: {
                    Text(label)
                        .font(.system(size: 12.5, weight: filter == f ? .semibold : .medium))
                        .foregroundStyle(filter == f ? Theme.text : Theme.secondaryText)
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                        .padding(.horizontal, 6)
                        .frame(maxWidth: .infinity, minHeight: 28)
                        .background(RoundedRectangle(cornerRadius: 6).fill(filter == f ? Theme.cardRaised : .clear))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(filter == f ? [.isSelected] : [])
            }
        }
        .padding(3)
        .background(RoundedRectangle(cornerRadius: 9).fill(Theme.background))
        .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Theme.line, lineWidth: 1))
    }

    private var automatic: some View {
        HStack(spacing: 12) {
            Image(systemName: "bolt")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: 30, height: 30)
                .background(RoundedRectangle(cornerRadius: 8).fill(Theme.accent))
            VStack(alignment: .leading, spacing: 1) {
                Text(tr("autoRowTitle")).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(Theme.text)
                Text(tr("autoRowDesc")).font(.system(size: 12)).foregroundStyle(Theme.secondaryText)
            }
            .lineLimit(1)
            Spacer(minLength: 4)
            Image(systemName: "checkmark").font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.ok)
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 8).fill(Theme.cardRaised))
        .accessibilityElement(children: .combine)
    }

    private func row(_ r: ConnRow) -> some View {
        let way = r.route == "tor" ? tr("routeTor") : r.route == "server" ? tr("routeOwnServer")
            : r.route == "technique" ? tr("routeTechnique") : r.route == "udp" ? "UDP" : tr("routeNotBlocked")
        let tone = r.route == "tor" ? Theme.warn : r.route == "server" ? Theme.accent : r.route == "technique" ? Theme.ok : Theme.faintText
        let when = r.active > 0 ? tr("siteOpenNow") : Self.ago(r.ago)
        let name = r.host.hasPrefix("www.") ? String(r.host.dropFirst(4)) : r.host
        return HStack(spacing: 12) {
            Text(String(name.first ?? "?").uppercased())
                .font(.system(size: 13, weight: .bold))
                .foregroundStyle(Theme.secondaryText)
                .frame(width: 30, height: 30)
                .background(RoundedRectangle(cornerRadius: 8).fill(Theme.cardRaised))
                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Theme.line, lineWidth: 1))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: r.host)
                    .font(.system(size: 13.5, weight: .medium))
                    .foregroundStyle(Theme.text)
                    .truncationMode(.middle)
                (Text(way).foregroundColor(tone) + Text(when.isEmpty ? "" : " · \(when)").foregroundColor(Theme.faintText))
                    .font(.system(size: 12))
                    .minimumScaleFactor(0.8)
            }
            .lineLimit(1)
            Spacer(minLength: 0)
            Text(r.conns.formatted(.number)).font(.system(size: 12).monospacedDigit()).foregroundStyle(Theme.faintText).fixedSize()
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .accessibilityElement(children: .combine)
    }

    private static let relative: RelativeDateTimeFormatter = {
        let f = RelativeDateTimeFormatter()
        f.locale = Locale(identifier: Bundle.main.preferredLocalizations.first ?? "en")
        f.unitsStyle = .short
        f.dateTimeStyle = .named
        return f
    }()
    /* "6 min. ago"; "now" in the first 45 seconds, as the desktop's agoMs. */
    static func ago(_ ms: Int64) -> String {
        guard ms >= 0 else { return "" }
        let s = Double(ms) / 1000
        return relative.localizedString(fromTimeInterval: s < 45 ? 0 : -max(60, s))
    }

    #if DEBUG
    private static let sample: [ConnRow] = [
        ("discord.com", 3, 212, "technique", 0), ("roblox.com", 0, 96, "technique", 120_000), ("x.com", 0, 41, "technique", 360_000),
        ("wikipedia.org", 0, 18, "direct", 720_000), ("soundcloud.com", 0, 7, "technique", 1_860_000), ("github.dev", 0, 31, "direct", 60_000),
    ].compactMap { ConnRow(["host": $0.0, "active": $0.1, "conns": $0.2, "route": $0.3, "ago": $0.4, "down": 1000, "up": 100]) }
    #endif
}

/* Along the bottom while it works: how long, what sites see, what was
 * carried and how fast it goes. */
struct StatusStrip: View {
    let since: Date?
    let opened: Int
    let address: String
    let technique: String
    let stats: EngineStats?
    /* Room for every cell (the desktop hides two in a window under 1180). */
    let roomy: Bool
    @State private var last: (at: Date, down: Int64, up: Int64)?
    @State private var down = 0.0
    @State private var up = 0.0

    var body: some View {
        HStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 4) {
                Label(tr("protected"), systemImage: "checkmark.shield")
                    .font(.system(size: 13.5, weight: .medium)).foregroundStyle(Theme.ok).lineLimit(1).minimumScaleFactor(0.75)
                TimelineView(.periodic(from: .now, by: 20)) { _ in
                    Text(since.map { ContentView.spoken(Date().timeIntervalSince($0)) } ?? "–")
                        .font(.system(size: 12)).foregroundStyle(Theme.faintText).lineLimit(1)
                }
            }
            .modifier(Cell())
            if roomy { line; cell(tr("homeSitesOpened"), opened.formatted(.number)) }
            line; cell(tr("sitesSeeIp"), address)
            if roomy { line; cell(tr("techniqueLabel"), technique) }
            line; cell(tr("dataTransferred"), StatsPage.bytesIn((stats?.up ?? 0) + (stats?.down ?? 0)))
            line
            VStack(alignment: .leading, spacing: 4) {
                Text("\(tr("download")) · \(tr("upload"))").font(.system(size: 12)).foregroundStyle(Theme.faintText).lineLimit(1).minimumScaleFactor(0.75)
                HStack(spacing: 10) {
                    speed("arrow.down", down, Theme.accent)
                    speed("arrow.up", up, Theme.ok)
                }
            }
            .modifier(Cell())
        }
        .fixedSize(horizontal: false, vertical: true)
        .panel(12)
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.line, lineWidth: 1))
        .onChange(of: stats) { s in sample(s) }
    }

    private var line: some View { Rectangle().fill(Theme.line).frame(width: 1) }

    private func cell(_ name: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(name).font(.system(size: 12)).foregroundStyle(Theme.faintText).lineLimit(2).minimumScaleFactor(0.8)
            Text(verbatim: value).font(.system(size: 13.5, weight: .medium).monospacedDigit()).foregroundStyle(Theme.text).lineLimit(1).minimumScaleFactor(0.7)
        }
        .modifier(Cell())
        .accessibilityElement(children: .combine)
    }

    private func speed(_ symbol: String, _ v: Double, _ tint: Color) -> some View {
        HStack(spacing: 4) {
            Image(systemName: symbol).font(.system(size: 11, weight: .semibold)).foregroundStyle(tint)
            Text(verbatim: "\(StatsPage.bytes(v))/s").font(.system(size: 13, weight: .medium).monospacedDigit()).foregroundStyle(Theme.text)
                .lineLimit(1).minimumScaleFactor(0.7)
        }
    }

    private struct Cell: ViewModifier {
        func body(content: Content) -> some View {
            content.padding(.horizontal, 14).padding(.vertical, 12).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        }
    }

    private func sample(_ s: EngineStats?) {
        guard let s else { last = nil; down = 0; up = 0; return }
        let now = Date()
        if let l = last, now.timeIntervalSince(l.at) > 0.2 {
            let dt = now.timeIntervalSince(l.at)
            down = max(0, Double(s.down - l.down) / dt)
            up = max(0, Double(s.up - l.up) / dt)
        }
        last = (now, s.down, s.up)
    }
}
#endif
