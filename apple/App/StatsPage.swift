import SwiftUI

#if !os(tvOS)
/*
 * The Stats tab in the B design (the desktop's StatsPanel.js): today, 7 or
 * 30 days of what Shroudly opened (SiteHistory, written by the tunnel):
 * the traffic, the sites, how many on the first try; one bar a day; the top
 * five sites with the technique that worked; then Connections by site
 * (issue #74) and the people online now.
 */
struct StatsPage: View {
    let on: Bool
    let since: Date?
    let stats: EngineStats?

    @State private var span = 7
    @State private var h: SiteHistory.Summary?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text(tr("navStats"))
                    .font(.system(size: 30, weight: .bold))
                    .foregroundStyle(Theme.text)
                    .accessibilityAddTraits(.isHeader)
                Picker(tr("statsSpan"), selection: $span) {
                    ForEach([1, 7, 30], id: \.self) { n in
                        Text(n == 1 ? tr("statsToday") : tr("statsDays", ["count": String(n)])).tag(n)
                    }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                if !on {
                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: "info.circle").foregroundStyle(Theme.accent)
                        Text(tr("statsInactiveHint"))
                            .foregroundStyle(Theme.secondaryText)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .font(.system(size: 13))
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                    .background(Theme.accent.opacity(0.12), in: RoundedRectangle(cornerRadius: 14))
                }
                totals
                daily
                topSites
                ConnectionsSection(on: on)
                online
            }
            .frame(maxWidth: 560)
            .padding(16)
            .frame(maxWidth: .infinity)
        }
        .macScrollBarHidden()
        .task(id: span) {
            while !Task.isCancelled {
                SiteHistory.shared.reload()
                let s = SiteHistory.shared.summary(span: span)
                if s != h { h = s }
                try? await Task.sleep(nanoseconds: 15_000_000_000)
            }
        }
    }

    private func box<C: View>(@ViewBuilder _ c: () -> C) -> some View {
        c()
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: 18))
            .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(Theme.line, lineWidth: 1))
    }

    private var totals: some View {
        let pct = h?.firstTry.map { (Double($0) / 100).formatted(.percent.precision(.fractionLength(0))) } ?? "—"
        return box {
            HStack(alignment: .top, spacing: 12) {
                ForEach([(Self.bytesIn(h?.bytes ?? 0), tr("statsOpenedTraffic")),
                         ((h?.sites ?? 0).formatted(.number), tr("statsSites")),
                         (pct, tr("statsFirstTry"))], id: \.1) { v, l in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(v).font(.system(size: 16).monospacedDigit()).foregroundStyle(Theme.text).lineLimit(1).minimumScaleFactor(0.7)
                        Text(l).font(.system(size: 12)).foregroundStyle(Theme.secondaryText).fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
    }

    private var daily: some View {
        let bars = Array((h?.bars ?? []).suffix(max(7, min(span, 30))))
        let maxB = max(1, bars.map(\.bytes).max() ?? 1)
        let many = bars.count > 7
        return box {
            VStack(spacing: 12) {
                HStack {
                    Text(tr("statsDaily"))
                    Spacer(minLength: 8)
                    if let t = bars.last { Text("\(Self.dayName(t.at)) · \(Self.bytesIn(t.bytes))") }
                }
                .font(.system(size: 12))
                .foregroundStyle(Theme.secondaryText)
                HStack(alignment: .bottom, spacing: many ? 3 : 10) {
                    ForEach(Array(bars.enumerated()), id: \.element.day) { i, b in
                        let now = i == bars.count - 1
                        let label = !many ? Self.dayName(b.at) : (bars.count - 1 - i) % 7 == 0 ? Self.dayName(b.at, long: true) : ""
                        VStack(spacing: 6) {
                            GeometryReader { g in
                                VStack(spacing: 0) {
                                    Spacer(minLength: 0)
                                    RoundedRectangle(cornerRadius: 4)
                                        .fill(now ? Theme.accent : Theme.accent.opacity(0.25))
                                        .frame(height: max(3, g.size.height * CGFloat(b.bytes) / CGFloat(maxB)))
                                }
                            }
                            .frame(height: 88)
                            Text(label.isEmpty ? " " : label)
                                .font(.system(size: many ? 10 : 11, weight: now ? .semibold : .regular))
                                .foregroundStyle(now ? Theme.accent : Theme.faintText)
                                .lineLimit(1)
                                .fixedSize()
                                .frame(maxWidth: .infinity)
                        }
                    }
                }
                .environment(\.layoutDirection, .leftToRight)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(bars.map { "\(Self.dayName($0.at, long: true)): \(Self.bytesIn($0.bytes))" }.joined(separator: ", "))
            }
        }
    }

    private var topSites: some View {
        let top = h?.top ?? []
        let maxB = max(1, top.first?.bytes ?? 1)
        return box {
            VStack(alignment: .leading, spacing: 0) {
                Text(tr("statsTopSites")).font(.system(size: 12)).foregroundStyle(Theme.secondaryText).padding(.bottom, 4)
                if top.isEmpty {
                    Text(tr("statsNoneYet")).font(.system(size: 12)).foregroundStyle(Theme.faintText).padding(.vertical, 10)
                }
                ForEach(Array(top.enumerated()), id: \.element.host) { i, s in
                    if i > 0 { Rectangle().fill(Theme.line).frame(height: 1) }
                    HStack(alignment: .top, spacing: 12) {
                        VStack(alignment: .leading, spacing: 10) {
                            Text(s.host).font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.text).lineLimit(1)
                            GeometryReader { g in
                                ZStack(alignment: .leading) {
                                    RoundedRectangle(cornerRadius: 2).fill(Theme.cardRaised)
                                    RoundedRectangle(cornerRadius: 2).fill(Theme.accent)
                                        .frame(width: max(3, g.size.width * CGFloat(s.bytes) / CGFloat(maxB)))
                                }
                            }
                            .frame(height: 4)
                        }
                        VStack(alignment: .trailing, spacing: 4) {
                            Text(Self.bytesIn(s.bytes)).font(.system(size: 16).monospacedDigit()).foregroundStyle(Theme.text).lineLimit(1)
                            Text(s.technique.isEmpty ? "—" : s.technique).font(.system(size: 11)).foregroundStyle(Theme.secondaryText).lineLimit(1)
                        }
                        .frame(width: 104, alignment: .trailing)
                    }
                    .padding(.vertical, 10)
                }
            }
        }
    }

    /* The people using Shroudly now, worldwide (the tunnel's live count). */
    private var online: some View {
        HStack(spacing: 12) {
            Circle().fill(Theme.ok).frame(width: 8, height: 8)
            Text(tr("onlineNow")).font(.system(size: 13)).foregroundStyle(Theme.secondaryText)
            Spacer(minLength: 8)
            Text(on ? (stats?.online.map { $0.formatted(.number) } ?? "—") : "—")
                .font(.system(size: 16).monospacedDigit())
                .foregroundStyle(Theme.text)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 18))
        .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(Theme.line, lineWidth: 1))
    }

    /* Bytes in the language's own number style ("1,8 GB" in Turkish). */
    static func bytesIn(_ n: Int64) -> String {
        guard n > 0 else { return "0 MB" }
        let units = ["B", "KB", "MB", "GB", "TB"]
        var v = Double(n), i = 0
        while v >= 1024 && i < units.count - 1 { v /= 1024; i += 1 }
        let d = i > 0 && v < 100 ? 1 : 0
        return "\(v.formatted(.number.precision(.fractionLength(d)))) \(units[i])"
    }

    static func dayName(_ d: Date, long: Bool = false) -> String {
        d.formatted(long ? .dateTime.day().month(.abbreviated) : .dateTime.weekday(.abbreviated))
    }

    /* As the desktop writes them (components/StatsPanel.js fmtBytes): 0 B,
     * 512 B, 1.5 KB, 23 MB. */
    static func bytes(_ n: Double) -> String {
        guard n > 0 else { return "0 B" }
        let units = ["B", "KB", "MB", "GB", "TB"]
        var v = n, i = 0
        while v >= 1024 && i < units.count - 1 { v /= 1024; i += 1 }
        return String(format: v < 10 && i > 0 ? "%.1f %@" : "%.0f %@", v, units[i])
    }
}

/*
 * Connections by site under the counters, as on the desktop: what went
 * through Shroudly since protection started, searchable, with Block and
 * Allow (ConnectionsView has the same rows for Apple TV's own screen).
 */
struct ConnectionsSection: View {
    let on: Bool
    @EnvironmentObject private var controller: TunnelController
    @State private var rows: [ConnRow] = []
    @State private var blocked: [String] = Conns.blocked()
    @State private var torSites: [String] = Conns.torSites()
    @State private var torApps: [String] = Conns.torApps()
    @State private var query = ""

    /* Through Tor (the Mac, which has Tor; not with your own server). */
    private var torOk: Bool {
        #if os(macOS)
        return SettingsStore().load().ownServer.isEmpty
        #else
        return false
        #endif
    }

    private var needle: String { query.trimmingCharacters(in: .whitespaces).lowercased() }
    private var own: String? { SettingsStore().load().ownServerLink?.host }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(tr("connsTitle")).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(Theme.text)
            Text(tr("connsDesc")).font(.system(size: 12)).foregroundStyle(Theme.faintText)
                .fixedSize(horizontal: false, vertical: true)
            if torOk {
                Text(tr("connsTorDesc")).font(.system(size: 12)).foregroundStyle(Theme.faintText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if torOk { appsThroughTor }
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(Theme.faintText)
                TextField(tr("connsSearch"), text: $query)
                    .textFieldStyle(.plain)
                    .font(.system(size: 13.5))
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    #endif
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(Theme.background, in: RoundedRectangle(cornerRadius: Theme.radiusSmall))
            .overlay(RoundedRectangle(cornerRadius: Theme.radiusSmall).stroke(Theme.line, lineWidth: 1))
            if let typed = Conns.clean(needle), typed.contains("."), !blocked.contains(typed), !rows.contains(where: { $0.host == typed }), !Conns.isSystem(typed, own: own) {
                Button(tr("connsBlockName", ["host": typed])) { block(typed, true); query = "" }
                    .buttonStyle(.plain)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.danger)
            }
            if torOk, let typed = Conns.clean(needle), typed.contains("."), Conns.viaTor(typed, torSites) == nil,
               !rows.contains(where: { $0.host == typed }), !Conns.isSystem(typed, own: own) {
                Button(tr("connsTorName", ["host": typed])) { tor(typed, true); query = "" }
                    .buttonStyle(.plain)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.accent)
            }
            let shown = rows.filter { needle.isEmpty || $0.host.contains(needle) }.prefix(100)
            let only = blocked.filter { b in !rows.contains { $0.host == b } && (needle.isEmpty || b.contains(needle)) }
            let torOnly = torOk ? torSites.filter { t in !rows.contains { $0.host == t } && (needle.isEmpty || t.contains(needle)) } : []
            if shown.isEmpty && only.isEmpty && torOnly.isEmpty {
                Text(on ? tr("connsEmpty") : tr("statsInactiveHint"))
                    .font(.system(size: 12.5))
                    .foregroundStyle(Theme.faintText)
                    .padding(.vertical, 6)
            }
            VStack(spacing: 0) {
                ForEach(Array(shown)) { r in row(r.host, meta(r), r.blocked) }
                ForEach(only, id: \.self) { h in row(h, tr("connsBlocked"), true) }
                ForEach(torOnly, id: \.self) { h in row(h, tr("connsTorChosen"), false) }
            }
        }
        .padding(16)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: Theme.radius))
        .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.line, lineWidth: 1))
        .task(id: on) {
            while !Task.isCancelled {
                rows = on ? await controller.conns() : []
                blocked = Conns.blocked()
                torSites = Conns.torSites()
                torApps = Conns.torApps()
                try? await Task.sleep(nanoseconds: 2_000_000_000)
            }
        }
    }

    /* "Apps always through Tor": a whole app picked at once (its names, and
     * its addresses for one that connects by address); the same consent. */
    private var appsThroughTor: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(tr("connsTorApps")).font(.system(size: 12.5, weight: .semibold)).foregroundStyle(Theme.text)
            Text(tr("connsTorAppsDesc")).font(.system(size: 11.5)).foregroundStyle(Theme.faintText)
                .fixedSize(horizontal: false, vertical: true)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 104), spacing: 6, alignment: .leading)], alignment: .leading, spacing: 6) {
                ForEach(TorAppsList.apps, id: \.id) { a in
                    let picked = torApps.contains(a.id)
                    Button { torApp(a.id, !picked) } label: {
                        Text(a.name).font(.system(size: 12, weight: .semibold)).lineLimit(1)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 5)
                            .foregroundStyle(picked ? Theme.background : Theme.secondaryText)
                            .background(picked ? Theme.accent : Theme.cardRaised, in: Capsule())
                            .overlay(Capsule().stroke(picked ? Color.clear : Theme.line, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(picked ? .isSelected : [])
                }
            }
        }
        .padding(10)
        .background(Theme.background, in: RoundedRectangle(cornerRadius: Theme.radiusSmall))
        .overlay(RoundedRectangle(cornerRadius: Theme.radiusSmall).stroke(Theme.line, lineWidth: 1))
    }

    // The names of the apps picked (their buttons decide those).
    private var appNames: [String] { Conns.appEntries(torApps).filter { !$0.contains("/") } }

    private func torApp(_ id: String, _ on: Bool) {
        guard let now = Conns.set(app: id, tor: on) else { return }
        torApps = now
        Task { await controller.torSiteChanged(on: on) }
    }

    private func row(_ host: String, _ sub: String, _ isBlocked: Bool) -> some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(host).font(.system(size: 13)).foregroundStyle(Theme.text).lineLimit(1).truncationMode(.middle)
                Text(sub).font(.system(size: 11.5)).foregroundStyle(isBlocked ? Theme.warn : Theme.faintText).lineLimit(1)
            }
            Spacer(minLength: 8)
            // A name an app picked sends there: that app's button brings it back.
            if torOk && !isBlocked && !Conns.isSystem(host, own: own) && !(Conns.viaTor(host, torSites) == nil && Conns.viaTor(host, appNames) != nil) {
                let by = Conns.viaTor(host, torSites)
                Button(by != nil ? tr("connsTorBack") : tr("connsTor")) { if let by { tor(by, false) } else { tor(host, true) } }
                    .buttonStyle(.plain)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(by != nil ? Theme.accent : Theme.text)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(Theme.cardRaised, in: RoundedRectangle(cornerRadius: 8))
            }
            if isBlocked || !Conns.isSystem(host, own: own) {
                Button(isBlocked ? tr("connsAllow") : tr("connsBlock")) { block(host, !isBlocked) }
                    .buttonStyle(.plain)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(isBlocked ? Theme.text : Theme.danger)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(Theme.cardRaised, in: RoundedRectangle(cornerRadius: 8))
            }
        }
        .padding(.vertical, 8)
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.line).frame(height: 1) }
    }

    private func meta(_ r: ConnRow) -> String {
        if r.blocked { return tr("connsBlocked") + (r.refused > 0 ? " · " + tr("connsRefused", ["count": String(r.refused)]) : "") }
        var parts = ["↓ " + ByteCountFormatter.string(fromByteCount: r.down, countStyle: .binary),
                     "↑ " + ByteCountFormatter.string(fromByteCount: r.up, countStyle: .binary)]
        if r.active > 0 { parts.append(tr("connsOpen", ["count": String(r.active)])) }
        switch r.route {
        case "tor": parts.append(tr("connsRouteTor"))
        case "server": parts.append(tr("connsRouteServer"))
        case "technique": parts.append(tr("connsRouteTechnique"))
        case "udp": parts.append("UDP")
        default: break
        }
        if Conns.isSystem(r.host, own: own) { parts.append(tr("connsSystem")) }
        if r.route != "tor", torOk, Conns.viaTor(r.host, torSites) != nil || Conns.viaTor(r.host, appNames) != nil { parts.append(tr("connsTorChosen")) }
        return parts.joined(separator: " · ")
    }

    private func tor(_ host: String, _ on: Bool) {
        guard let now = Conns.set(host, tor: on) else { return }
        torSites = now
        Task { await controller.torSiteChanged(on: on) }
    }

    private func block(_ host: String, _ on: Bool) {
        if on && Conns.isSystem(host, own: own) { return }
        guard let now = Conns.set(host, blocked: on) else { return }
        blocked = now
        rows = rows.map { r in
            guard r.host == host || r.host.hasSuffix("." + host) else { return r }
            var o = r.dictionary; o["blocked"] = on ? 1 : 0; if on { o["active"] = 0 }
            return ConnRow(o) ?? r
        }
        controller.blocksChanged()
    }
}
#endif
