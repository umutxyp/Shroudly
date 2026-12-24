import SwiftUI

/*
 * The Routes page, as the desktop's and Android's (components/RoutesPanel.js,
 * android RoutesPage.kt): the ways a site can take, in the order Shroudly
 * tries them, with what each did this session; then the sites that needed
 * one, each with its way and, where Tor can be used (the Mac), a button to
 * send it through Tor or back.
 *
 * Without the user's own server: direct first (the engine's techniques, the
 * device's own address), Tor last on the Mac, only for a site nothing else
 * opens. With the user's own server: every site goes through it.
 */
struct RoutesView: View {
    @EnvironmentObject private var controller: TunnelController
    @ObservedObject var watch: NetworkWatch
    @State private var rows: [ConnRow] = []
    @State private var torSites: [String] = Conns.torSites()
    @State private var settings = SettingsStore().load()

    private var on: Bool { controller.phase == .on }
    private var ownOn: Bool { !settings.ownServer.isEmpty }
    private var own: String? { settings.ownServerLink?.host }
    /* Tor is the Mac's only (iOS ends a tunnel that big; Apple TV has none). */
    private var torHere: Bool {
        #if os(macOS)
        return true
        #else
        return false
        #endif
    }

    private var sites: [ConnRow] {
        rows.filter { !$0.blocked && !Conns.isSystem($0.host, own: own) && ($0.down > 0 || $0.active > 0) }
    }
    private func count(_ route: String) -> String { sites.filter { $0.route == route }.count.formatted(.number) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                #if !os(tvOS)
                Text(tr("navRoutes"))
                    .font(.system(size: 30, weight: .bold))
                    .foregroundStyle(Theme.text)
                    .accessibilityAddTraits(.isHeader)
                    .padding(.top, 14)
                #endif
                Text(tr(ownOn ? "routesDescOwn" : "routesDesc"))
                    .font(.system(size: Theme.isTV ? 24 : 14))
                    .foregroundStyle(Theme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, 4)
                ForEach(order, id: \.self) { card($0) }
                list
            }
            .padding(.horizontal, Theme.isTV ? 0 : 16)
            .padding(.bottom, 20)
        }
        .macScrollBarHidden()
        .task(id: on) {
            while !Task.isCancelled {
                settings = SettingsStore().load()
                torSites = Conns.torSites()
                rows = on ? await controller.conns() : []
                try? await Task.sleep(nanoseconds: 2_000_000_000)
            }
        }
    }

    private enum Way: Hashable { case direct, tor, server }
    private var order: [Way] {
        let all: [Way] = ownOn ? [.server, .direct, .tor] : [.direct, .tor, .server]
        // No Tor here: its card says so only on the Mac.
        return torHere ? all : all.filter { $0 != .tor }
    }

    @ViewBuilder private func card(_ w: Way) -> some View {
        switch w {
        case .direct:
            RouteCard(step: ownOn ? nil : tr("routeStep", ["n": 1.formatted(.number)]), symbol: "bolt", title: tr("routeDirect"), dim: ownOn,
                      state: tr(ownOn ? "routeNotUsed" : on ? "routeOn" : "routeOff"), tone: !ownOn && on ? Theme.ok : Theme.faintText,
                      rows: [(tr("routeOpened"), count("technique")),
                             (tr("techniqueLabel"), controller.lastOpened?.strategy.isEmpty == false && controller.lastOpened?.strategy != "Tor" ? controller.lastOpened!.strategy : "—"),
                             (tr("sitesSeeIp"), tr("yourOwnIp"))])
        case .tor:
            RouteCard(step: ownOn ? nil : tr("routeStep", ["n": 2.formatted(.number)]), symbol: "globe", title: tr("routeTorTitle"), dim: ownOn || !settings.torLastResort,
                      state: tr(ownOn ? "routeNotUsed" : !settings.torLastResort ? "routeOff" : controller.lastResort?.state == "failed" ? "lastResortFailed" : "routeWhenNeeded"),
                      tone: ownOn || !settings.torLastResort ? Theme.faintText : Theme.warn,
                      rows: [(tr("routeOpened"), count("tor")), (tr("routeChosenSites"), torSites.count.formatted(.number))])
        case .server:
            RouteCard(step: ownOn ? tr("routeEverySite") : nil, symbol: "server.rack", title: tr("ownServer"), dim: !ownOn,
                      state: tr(!ownOn ? "routeNotSet" : !on ? "routeOff" : watch.ownServerDown != nil ? "ownServerDown" : "routeConnected"),
                      tone: !ownOn || !on ? Theme.faintText : watch.ownServerDown != nil ? Theme.warn : Theme.accent,
                      rows: [(tr("routeServer"), own ?? "—"), (tr("routeOpened"), count("server")), (tr("sitesSeeIp"), on ? watch.exit ?? "—" : "—")])
        }
    }

    /* The sites that needed a way, newest first. */
    private var list: some View {
        let shown = Array(sites.filter { ["technique", "server", "tor"].contains($0.route) || Conns.viaTor($0.host, torSites) != nil }.prefix(80))
        return VStack(alignment: .leading, spacing: 0) {
            Text(tr("rememberedTitle"))
                .font(.system(size: Theme.isTV ? 28 : 15, weight: .semibold))
                .foregroundStyle(Theme.text)
                .accessibilityAddTraits(.isHeader)
            Text(tr("rememberedDesc"))
                .font(.system(size: Theme.isTV ? 22 : 12.5))
                .foregroundStyle(Theme.faintText)
                .padding(.top, 2)
                .padding(.bottom, 6)
            ForEach(shown) { r in row(r) }
            if shown.isEmpty {
                Text(tr(on ? "rememberedEmpty" : "statsInactiveHint"))
                    .font(.system(size: Theme.isTV ? 22 : 13))
                    .foregroundStyle(Theme.faintText)
                    .padding(.vertical, 6)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .panel(14)
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Theme.line, lineWidth: 1))
    }

    private func row(_ r: ConnRow) -> some View {
        let chosen = Conns.viaTor(r.host, torSites)
        let tone: Color = r.route == "tor" ? Theme.warn : r.route == "server" ? Theme.accent : r.route == "technique" ? Theme.ok : Theme.faintText
        let way: String = r.route == "tor" ? tr("routeTor") : r.route == "server" ? tr("routeOwnServer")
            : r.route == "technique" ? tr("routeTechnique") : r.route == "udp" ? "UDP" : tr("routeNotBlocked")
        let name = r.host.hasPrefix("www.") ? String(r.host.dropFirst(4)) : r.host
        return HStack(spacing: 12) {
            Text(String(name.first ?? "?").uppercased())
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Theme.secondaryText)
                .frame(width: 30, height: 30)
                .background(RoundedRectangle(cornerRadius: 8).fill(Theme.cardRaised))
                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Theme.lineStrong, lineWidth: 1))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: r.host)
                    .font(.system(size: Theme.isTV ? 24 : 14.5))
                    .foregroundStyle(Theme.text)
                    .lineLimit(1)
                    .truncationMode(.middle)
                (Text(way).foregroundColor(tone) + Text(r.active > 0 ? " · \(tr("siteOpenNow"))" : ""))
                    .font(.system(size: Theme.isTV ? 20 : 12.5))
                    .foregroundStyle(Theme.faintText)
                    .lineLimit(1)
            }
            Spacer(minLength: 6)
            if torHere, !ownOn || chosen != nil {
                Button {
                    Conns.set(chosen ?? r.host, tor: chosen == nil)
                    torSites = Conns.torSites()
                    Task { await controller.torSiteChanged(on: chosen == nil) }
                } label: {
                    Text(tr(chosen != nil ? "connsTorBack" : "connsTor"))
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(chosen != nil ? Theme.accent : Theme.text)
                        .padding(.horizontal, 12)
                        .frame(minHeight: 32)
                        .background(RoundedRectangle(cornerRadius: 8).fill(Theme.cardRaised))
                        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Theme.lineStrong, lineWidth: 1))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(tr(chosen != nil ? "connsTorBack" : "connsTor")): \(r.host)")
            }
        }
        .padding(.vertical, 8)
        .accessibilityElement(children: .combine)
    }
}

/* One way a site can take: its step, sign and name, how it stands, and
 * what it did this session. */
private struct RouteCard: View {
    let step: String?
    let symbol: String
    let title: String
    let dim: Bool
    let state: String
    let tone: Color
    let rows: [(String, String)]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 11) {
                Image(systemName: symbol)
                    .font(.system(size: Theme.isTV ? 26 : 15, weight: .medium))
                    .foregroundStyle(Theme.text)
                    .frame(width: Theme.isTV ? 56 : 34, height: Theme.isTV ? 56 : 34)
                    .background(RoundedRectangle(cornerRadius: 9).fill(Theme.cardRaised))
                    .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Theme.lineStrong, lineWidth: 1))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    if let step { Text(step).font(.system(size: Theme.isTV ? 20 : 12)).foregroundStyle(Theme.faintText) }
                    Text(title)
                        .font(.system(size: Theme.isTV ? 28 : 16, weight: .semibold))
                        .foregroundStyle(Theme.text)
                        .accessibilityAddTraits(.isHeader)
                }
            }
            Text(state)
                .font(.system(size: Theme.isTV ? 22 : 13, weight: .semibold))
                .foregroundStyle(tone)
                .padding(.top, 2)
            VStack(spacing: 0) {
                ForEach(rows, id: \.0) { k, v in
                    Rectangle().fill(Theme.line).frame(height: 1)
                    HStack(alignment: .firstTextBaseline) {
                        Text(k).foregroundStyle(Theme.secondaryText)
                        Spacer(minLength: 10)
                        Text(verbatim: v).fontWeight(.medium).foregroundStyle(Theme.text).multilineTextAlignment(.trailing)
                    }
                    .font(.system(size: Theme.isTV ? 22 : 13.5))
                    .padding(.vertical, 9)
                    .accessibilityElement(children: .combine)
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .panel(14)
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Theme.line, lineWidth: 1))
        .opacity(dim ? 0.72 : 1)
    }
}
