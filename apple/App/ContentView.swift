import StoreKit
import SwiftUI
import UniformTypeIdentifiers

/* The main screen: the status, one big button, and the way to Settings and About. */
struct ContentView: View {
    @EnvironmentObject private var controller: TunnelController
    @Environment(\.scenePhase) private var scenePhase
    #if !os(tvOS)
    @Environment(\.requestReview) private var requestReview
    #endif
    @AppStorage("noticeSeen") private var noticeSeen = false
    // When Shroudly itself last went wrong: "Something not working?" shows
    // for a day after (Report.offered).
    @AppStorage(Report.faultKey) private var reportFaultAt: Double = 0
    @State private var showNotice = false
    @StateObject private var watch = NetworkWatch()
    @Environment(\.layoutDirection) private var direction
    @Environment(\.openURL) private var openURL
    // The card asking whether the user would like to help (HelpNudge).
    @State private var helpDue = false
    // What changed in this version, once after an update (WhatsNew).
    @State private var newsVersion: String?
    @State private var showNews = false
    // A note from Shroudly's makers (RemoteConfig.notice), until closed.
    @State private var remoteNotice: RemoteConfig.Notice?
    // The App Store's required update, or the App Store offered (StoreUpdateCheck).
    @State private var storeAsk: StoreUpdateCheck.Ask?
    // The engine's counters, asked every two seconds while on and in front.
    @State private var stats: EngineStats?
    /* Where Shroudly is open now (the map's heat), every 15 s while seen. */
    @State private var crowd: WorldMap.Crowd?
    #if !os(tvOS)
    // The tab shown (the desktop app's six, at the bottom).
    @State private var tab: MainTab = .protection
    #else
    // Apple TV's tab along the top.
    @State private var tvTab = 0
    #endif
    // Read so the switch takes a new accent at once.
    @AppStorage(Accent.key) private var accentId = Accent.defaultId
    @AppStorage(Accent.followKey) private var accentFollows = false
    // The logo chosen in Settings, in the header.
    @AppStorage(Logos.key) private var logo = "classic"
    // The quick switches on Protection (as Settings' own).
    @AppStorage(AdBlock.Key.on, store: AppGroup.defaults) private var adBlock = false
    // Drawn again after a switch kept outside @AppStorage (the Mac's Tor).
    @State private var chipTick = 0

    var body: some View {
        layout
        #if os(macOS)
        // As the desktop's window: any size, the wide design from 980.
        .frame(minWidth: 460, maxWidth: .infinity)
        #endif
        .noticeCover(isPresented: $showNotice) {
            NoticeView {
                noticeSeen = true
                showNotice = false
                Task { await controller.start() }
            }
        }
        // Looked at while the screen is open and protection is on.
        .task(id: controller.phase == .on && scenePhase == .active) {
            while !Task.isCancelled {
                await watch.refresh(protected: controller.phase == .on && scenePhase == .active)
                guard controller.phase == .on && scenePhase == .active else { return }
                try? await Task.sleep(nanoseconds: 5_000_000_000)
            }
        }
        .task(id: controller.phase == .on && scenePhase == .active) {
            guard controller.phase == .on, scenePhase == .active else { crowd = nil; return }
            while !Task.isCancelled {
                crowd = await controller.crowd()
                try? await Task.sleep(nanoseconds: 15_000_000_000)
            }
        }
        .task(id: controller.phase == .on && scenePhase == .active) {
            guard controller.phase == .on, scenePhase == .active else { stats = nil; return }
            while !Task.isCancelled {
                if let s = await controller.stats() { stats = s }
                try? await Task.sleep(nanoseconds: 2_000_000_000)
            }
        }
        .task(id: RatingPrompt.Moment(phase: controller.phase, active: scenePhase == .active)) {
            #if !os(tvOS)
            await RatingPrompt.maybeAsk(controller: controller, active: scenePhase == .active) { requestReview() }
            #endif
        }
        // Each time the app comes to the front: the help card's turn, and,
        // after an update, what changed.
        .task(id: scenePhase == .active) {
            #if os(iOS)
            // Helping censored people runs while the app is in front.
            Snowflake.shared.sync(active: scenePhase == .active)
            #elseif os(macOS)
            Snowflake.shared.sync(active: true)
            #endif
            guard scenePhase == .active else { return }
            helpDue = HelpNudge.due()
            let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
            #if DEBUG
            #if os(tvOS)
            switch UserDefaults.standard.string(forKey: "ShroudlyTab") {
            case "routes": tvTab = 1
            case "stats": tvTab = 2
            case "settings": tvTab = 3
            case "follow": tvTab = 4
            case "about": tvTab = 5
            default: break
            }
            #endif
            #if !os(tvOS)
            // Screenshots of each tab (a debug build only): -ShroudlyTab routes|stats|settings|logs|follow|about.
            switch UserDefaults.standard.string(forKey: "ShroudlyTab") {
            case "routes": tab = .routes
            case "stats": tab = .stats
            case "settings": tab = .settings
            case "logs": tab = .logs
            case "follow": tab = .follow
            case "about": tab = .about
            default: break
            }
            #endif
            switch UserDefaults.standard.string(forKey: "ShroudlyScreen") {
            case "help": helpDue = true
            case "whatsnew": newsVersion = version; showNews = true; return
            case "on", "off", "warn-national", "warn-server", "exit": return
            default: break
            }
            #endif
            if !version.isEmpty, let v = WhatsNew.pending(current: version, usedBefore: noticeSeen, notes: WhatsNew.forThisSystem()) {
                newsVersion = v
                showNews = true
                return
            }
            // Not over the first run's notice nor What's new.
            guard noticeSeen, !showNotice else { return }
            if let n = RemoteConfig.notice() { remoteNotice = n; return }
            if let ask = await StoreUpdateCheck.next(), scenePhase == .active, !showNews { storeAsk = ask }
        }
        .alert(storeAskTitle, isPresented: Binding(get: { storeAsk != nil }, set: { if !$0 { storeAsk = nil } }), presenting: storeAsk) { ask in
            switch ask {
            case .update:
                Button(tr("appleUpdateOpen")) { openURL(StoreUpdate.pageURL) }
                Button(tr("updLater"), role: .cancel) {}
            case .move:
                Button(tr("masOpen")) { StoreUpdateCheck.moveTapped(); openURL(StoreUpdate.pageURL) }
                Button(tr("supportBannerLater"), role: .cancel) {}
            }
        } message: { ask in
            switch ask {
            case .update(let v): Text(tr("appleUpdateBody", ["version": v]))
            case .move: Text(tr("appleMoveBody"))
            }
        }
        .alert(Text(verbatim: "Shroudly"), isPresented: Binding(get: { remoteNotice != nil }, set: { if !$0 { remoteNotice = nil } }), presenting: remoteNotice) { n in
            if let link = n.link {
                Button(tr("noticeOpen")) { RemoteConfig.closeNotice(n.id); openURL(link) }
            }
            Button(tr("noticeClose"), role: .cancel) { RemoteConfig.closeNotice(n.id) }
        } message: { n in
            Text(verbatim: n.text)
        }
        .alert(tr("whatsNewTitle", ["version": newsVersion ?? ""]), isPresented: $showNews) {
            Button(tr("whatsNewOk")) { WhatsNew.seen() }
        } message: {
            Text(WhatsNew.lines(WhatsNew.forThisSystem()))
        }
    }

    private var storeAskTitle: String {
        storeAsk == .move ? tr("appleMoveTitle") : tr("appleUpdateTitle")
    }

    /* The Mac's small window: tighter spacing (Orb.size too). */
    #if os(macOS)
    static let compact = true
    #else
    static let compact = false
    #endif
    /* An iPad: the Protection column larger, not a phone's in the middle
     * of a big screen (the desktop's grows the same way, globals.css). */
    static var pad: Bool {
        #if os(iOS)
        UIDevice.current.userInterfaceIdiom == .pad
        #else
        false
        #endif
    }

    /* Apple TV: its own layout, for the remote's focus. iPhone, iPad and the
     * Mac: the desktop app's pages (components/ControlPanel.js, app/page.js),
     * the logo, name and status over each, in the system's own tabs. */
    @ViewBuilder private var layout: some View {
        #if os(tvOS)
        // Apple TV: the system's tabs along the top, as Apple TV apps have
        // them, with the desktop's pages in them.
        TabView(selection: $tvTab) {
            // The icons alone along the top, their names read out.
            NavigationStack { tvHome }
                .tabItem { Image(systemName: "checkmark.shield").accessibilityLabel(tr("navProtection")) }.tag(0)
            NavigationStack { TVPage(title: tr("navRoutes"), symbol: "point.topleft.down.to.point.bottomright.curvepath") { RoutesView(watch: watch) } }
                .tabItem { Image(systemName: "point.topleft.down.to.point.bottomright.curvepath").accessibilityLabel(tr("navRoutes")) }.tag(1)
            NavigationStack { tvStats }
                .tabItem { Image(systemName: "chart.bar").accessibilityLabel(tr("navStats")) }.tag(2)
            NavigationStack { TVPage(title: tr("navSettings"), symbol: "slider.vertical.3") { SettingsView() } }
                .tabItem { Image(systemName: "slider.vertical.3").accessibilityLabel(tr("navSettings")) }.tag(3)
            NavigationStack { TVPage(title: tr("followTitle"), symbol: "person.2", text: "\(tr("followDesc"))\n\n\(tr("followTv"))") { FollowView() } }
                .tabItem { Image(systemName: "person.2").accessibilityLabel(tr("navFollow")) }.tag(4)
            NavigationStack { TVPage(title: "Shroudly", text: "\(tr("versionLabel", ["version": Diagnostics.version]))\n\(tr("madeBy"))") { AboutView() } }
                .tabItem { Image(systemName: "info.circle").accessibilityLabel(tr("navInfo")) }.tag(5)
        }
        #else
        // The Mac, and an iPad with the room for it: the desktop's window, the
        // pages on a rail at the side, and on Protection the sites beside the
        // map. iPhone and an iPad's narrow window: the system's own tabs
        // along the bottom, Liquid Glass on iOS 26 (icons only on iPhone,
        // press and slide along them as in Apple's apps).
        GeometryReader { g in
            if Self.railed(g.size.width) {
                HStack(spacing: 0) {
                    tabScreen(tab, room: g.size.width).id(tab)
                    Rectangle().fill(Theme.line).frame(width: 1).ignoresSafeArea()
                    SideRail(tab: $tab, modes: railModes)
                        .background(Theme.card.ignoresSafeArea())
                }
            } else {
                bottomTabs
            }
        }
        #endif
    }

    #if !os(tvOS)
    /* The desktop's rail: always on the Mac, on an iPad from its width. */
    static func railed(_ width: CGFloat) -> Bool {
        #if os(macOS)
        true
        #else
        pad && width >= 700
        #endif
    }
    /* The sites beside the map, as the desktop's wide window. */
    static func wide(_ width: CGFloat) -> Bool { railed(width) && width >= 980 }

    /* The quick switches under the rail's pages (the narrow page's chips). */
    private var railModes: [SideRail.Mode] {
        let _ = chipTick
        var m = [SideRail.Mode(id: "ads", title: tr("modeAds"), symbol: "shield.slash", on: adBlock) {
            adBlock.toggle()
            controller.adblockChanged()
        }]
        #if os(macOS)
        m.append(SideRail.Mode(id: "tor", title: tr("sitesTor"), symbol: "globe", on: torLastResort) { setTorLastResort(!torLastResort) })
        #endif
        return m
    }

    @ViewBuilder private var bottomTabs: some View {
        if #available(iOS 18.0, macOS 15.0, *) {
            TabView(selection: $tab) {
                ForEach(MainTab.shown, id: \.self) { t in
                    Tab(value: t) { tabScreen(t) } label: { tabLabel(t) }
                }
            }
            .tabViewStyle(.sidebarAdaptable)
            .modifier(TabBarMinimize())
        } else {
            TabView(selection: $tab) {
                ForEach(MainTab.shown, id: \.self) { t in
                    tabScreen(t).tabItem { tabLabel(t) }.tag(t)
                }
            }
        }
    }
    #endif

    #if os(tvOS)
    /* Apple TV's Protection, as on every other screen (the map design: the
     * desktop's ControlPanel.js, the iPhone, Android TV): the map behind,
     * how things stand on top, the one card with something to say, and
     * where sites open from with Start / Stop (the remote's button) at the
     * bottom; the counters themselves are under Stats. */
    private var tvHome: some View {
        ZStack {
            WorldMap(home: watch.home, to: phase == .on ? watch.exitCc : nil, tone: mapTone, zoom: 3.6, crowd: crowd)
                .ignoresSafeArea()
            VStack(spacing: 24) {
                statusCard.frame(maxWidth: 900)
                card.frame(maxWidth: 900)
                if Report.offered(faultAt: reportFaultAt) {
                    NavigationLink {
                        // Laid out as the other pages: its name on the left,
                        // the form beside it, not stretched across the TV.
                        TVPage(title: tr("reportTitle"), symbol: "exclamationmark.bubble") { ReportView(watch: watch) }
                    } label: {
                        Label(tr("reportLink"), systemImage: "exclamationmark.bubble")
                    }
                }
                Spacer(minLength: 20)
                placeCard.frame(maxWidth: 900)
            }
            .padding(.horizontal, 90)
            .padding(.vertical, 40)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    /* Apple TV's Stats: every counter in tiles of the same size. */
    private var tvStats: some View {
        ZStack {
            Theme.background.ignoresSafeArea()
            tvCounters(full: true)
                .frame(maxWidth: 1500)
                .padding(.horizontal, 90)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func tvCounters(full: Bool) -> some View {
        TVStats(on: phase == .on, since: watch.preview ? Self.previewSince : controller.connectedSince,
                stats: watch.preview ? Self.previewStats : stats, full: full)
    }
    #endif

    #if !os(tvOS)
    /* The desktop app's tabs (app/page.js), in its order. */
    enum MainTab: CaseIterable {
        case protection, routes, stats, logs, settings, follow, about

        /* The tabs at the bottom, as the desktop's narrow window: About and
         * Follow are rows of Settings there. The rail has all seven. */
        static let shown: [MainTab] = [.protection, .routes, .stats, .logs, .settings]

        /* SF Symbols for the desktop's lucide icons (components/icons.js). */
        var icon: String {
            switch self {
            case .protection: return "checkmark.shield"
            case .routes: return "point.topleft.down.to.point.bottomright.curvepath"
            case .stats: return "chart.bar"
            case .logs: return "doc.text"
            case .settings: return "slider.vertical.3"
            case .follow: return "person.2"
            case .about: return "info.circle"
            }
        }

        var title: String {
            switch self {
            case .protection: return tr("navProtection")
            case .routes: return tr("navRoutes")
            case .stats: return tr("navStats")
            case .logs: return tr("navLogs")
            case .settings: return tr("navSettings")
            case .follow: return tr("navFollow")
            case .about: return tr("navInfo")
            }
        }
    }

    /* One tab: its page, in a stack of its own (what a page opens stays in
     * its tab). */
    private func tabScreen(_ t: MainTab, room: CGFloat? = nil) -> some View {
        NavigationStack {
            ZStack {
                Theme.background.ignoresSafeArea()
                // The B design: no bar over the pages, each has its title.
                page(t, room: room).frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .navigationTitle("Shroudly")
            #if os(iOS)
            .toolbar(.hidden, for: .navigationBar)
            #endif
        }
    }

    /* A tab's icon and name: the icon alone in the iPhone's bar (VoiceOver
     * says the name), both in the iPad's bar and in a sidebar. */
    @ViewBuilder private func tabLabel(_ t: MainTab) -> some View {
        #if os(iOS)
        // The desktop's icons, as SF Symbols (the shield for Protection).
        let label = Label { Text(t.title) } icon: { Image(systemName: t.icon) }
        if UIDevice.current.userInterfaceIdiom == .phone {
            label.labelStyle(.iconOnly)
        } else {
            label
        }
        #else
        Label { Text(t.title) } icon: { Image(systemName: t.icon) }
        #endif
    }

    /* room: the window's width when the rail is at its side. */
    @ViewBuilder private func page(_ t: MainTab, room: CGFloat?) -> some View {
        switch t {
        case .protection:
            if let room, Self.wide(room) { wideHome(room) } else { home(chips: room == nil) }
        case .routes: RoutesView(watch: watch).pageWidth()
        case .stats:
            StatsPage(on: phase == .on, since: watch.preview ? Self.previewSince : controller.connectedSince,
                      stats: watch.preview ? Self.previewStats : stats)
        case .settings:
            // About and Follow: Settings' rows where there is no rail.
            SettingsView(more: room == nil).pageWidth()
        case .logs: LogsView().pageWidth()
        case .follow: titled(tr("navFollow")) { FollowView() }
        case .about: titled(tr("navInfo")) { AboutView().pageWidth() }
        }
    }

    #endif
    /* What opened; believable numbers in a debug build's screenshots. */
    private var openedNow: Int { watch.preview ? 12 : controller.opened }
    #if !os(tvOS)

    /* A page under its own large title (the B design: no bar on top). */
    private func titled<C: View>(_ title: String, @ViewBuilder _ c: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.system(size: 30, weight: .bold))
                .foregroundStyle(Theme.text)
                .accessibilityAddTraits(.isHeader)
                .padding(.horizontal, 20)
                .padding(.top, 14)
            c()
        }
    }

    /* The Protection tab in the map design (the desktop's narrow window,
     * ControlPanel.js; Android's MainActivity): the map behind, how things
     * stand on a card at the top with three numbers while it works, the
     * one card with something to say, the quick switches, and at the
     * bottom where sites open from, with Start / Stop. */
    private func home(chips: Bool) -> some View {
        GeometryReader { screen in
            ZStack {
                WorldMap(home: watch.home, to: phase == .on ? watch.exitCc : nil, tone: mapTone, zoom: Self.pad ? 3.6 : 4.2, crowd: crowd)
                    .ignoresSafeArea()
                ScrollView {
                    VStack(spacing: 12) {
                        statusCard
                        card
                        if Report.offered(faultAt: reportFaultAt) {
                            NavigationLink { ReportView(watch: watch).pageWidth().background(Theme.background.ignoresSafeArea()) } label: {
                                Label(tr("reportLink"), systemImage: "ladybug")
                                    .font(.system(size: 14, weight: .medium))
                                    .foregroundStyle(Theme.text.opacity(0.85))
                            }
                            .buttonStyle(.plain)
                        }
                        // On the rail when there is one.
                        if chips { quickChips }
                        Spacer(minLength: 120)
                        placeCard
                        footer
                    }
                    .frame(maxWidth: Self.pad ? 560 : 440)
                    .padding(.horizontal, 16)
                    .padding(.top, 12)
                    .frame(maxWidth: .infinity)
                    .frame(minHeight: screen.size.height)
                }
                .macScrollBarHidden()
            }
        }
    }

    /* The Protection tab in a wide window, as the desktop's: the sites, then
     * the map with the place, the state and the one button over it, and how
     * it is going along the bottom while it works. */
    private func wideHome(_ room: CGFloat) -> some View {
        let working = phase == .on && mapTone == .on
        let band: Color = mapTone == .on ? Theme.ok : mapTone == .warn || phase == .off ? Theme.warn : Theme.secondaryText
        let line = controller.notice ?? (phase == .off ? "" : homeLine)
        let glow: Color = mapTone == .on ? Theme.ok : mapTone == .warn ? Theme.warn : Theme.mapSea
        return HStack(spacing: 0) {
            SitesPanel(on: phase == .on, preview: watch.preview)
                .frame(width: 300)
                .background(Theme.card.ignoresSafeArea())
            Rectangle().fill(Theme.line).frame(width: 1).ignoresSafeArea()
            ZStack {
                WorldMap(home: watch.home, to: phase == .on ? watch.exitCc : nil, tone: mapTone, zoom: 3.4, crowd: crowd)
                    .ignoresSafeArea()
                LinearGradient(colors: [glow.opacity(mapTone == .off ? 0.78 : 0.14), .clear], startPoint: .top, endPoint: .center)
                    .ignoresSafeArea()
                    .allowsHitTesting(false)
                VStack(spacing: 14) {
                    VStack(spacing: 8) {
                        HStack(spacing: 10) {
                            if let f = WorldMap.flag(watch.home) { Text(f) } else { Image(systemName: "globe").foregroundStyle(Theme.faintText) }
                            Text(WorldMap.name(watch.home) ?? tr("unknownPlace")).foregroundStyle(Theme.text).lineLimit(1)
                        }
                        .font(.system(size: 22, weight: .semibold))
                        HStack(spacing: 6) {
                            Image(systemName: working ? "checkmark.shield" : "shield").foregroundStyle(band)
                            (Text(title).foregroundColor(band) + Text(netName.map { " · \($0)" } ?? "").foregroundColor(Theme.secondaryText))
                                .accessibilityAddTraits(.isHeader)
                        }
                        .font(.system(size: 13.5, weight: .semibold))
                        if !line.isEmpty {
                            Text(line)
                                .font(.system(size: 13))
                                .foregroundStyle(controller.notice == nil ? Theme.secondaryText : Theme.warn)
                                .multilineTextAlignment(.center)
                                .fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: 460)
                        }
                        if controller.vpnNotAllowed {
                            Link(tr("appleInstallHelp"), destination: VpnErrors.installHelp).font(.callout.weight(.semibold))
                        }
                        Button { toggle() } label: {
                            HStack(spacing: 8) {
                                if phase == .starting || phase == .stopping { ProgressView().controlSize(.small) }
                                Text(buttonTitle)
                            }
                            .font(.system(size: 14, weight: .semibold))
                            .padding(.horizontal, 24)
                            .frame(minHeight: Self.compact ? 36 : 44)
                        }
                        .buttonStyle(PowerButtonStyle(filled: phase == .off))
                        .disabled(phase == .stopping)
                        .accessibilityLabel(phase == .off ? tr("start") : tr("stop"))
                        .padding(.top, 4)
                        #if os(iOS)
                        .onChange(of: controller.phase) { new in
                            if new == .on { Feel.on() } else if new == .off { Feel.off() }
                        }
                        #endif
                    }
                    card.frame(maxWidth: 520)
                    if Report.offered(faultAt: reportFaultAt) {
                        NavigationLink { ReportView(watch: watch).pageWidth().background(Theme.background.ignoresSafeArea()) } label: {
                            Label(tr("reportLink"), systemImage: "ladybug")
                                .font(.system(size: 13, weight: .medium))
                                .foregroundStyle(Theme.secondaryText)
                        }
                        .buttonStyle(.plain)
                    }
                    Spacer(minLength: 20)
                    if working {
                        StatusStrip(since: watch.preview ? Self.previewSince : controller.connectedSince, opened: openedNow,
                                    address: watch.exitCc != nil ? watch.exit ?? tr("yourOwnIp") : tr("yourOwnIp"),
                                    technique: (watch.preview ? "tlsrec" : controller.lastOpened?.strategy).flatMap { $0.isEmpty ? nil : $0 } ?? "—",
                                    stats: watch.preview ? Self.previewStats : stats, roomy: room >= 1300)
                    }
                }
                .padding(.horizontal, 20)
                .padding(.top, 22)
                .padding(.bottom, 18)
            }
        }
    }

    /* The quick switches (as the desktop's chips): ads and trackers, and on
     * the Mac the last way out. */
    private var quickChips: some View {
        HStack(spacing: 8) {
            let _ = chipTick
            Chip(title: tr("modeAds"), symbol: "shield.slash", on: adBlock) {
                adBlock.toggle()
                controller.adblockChanged()
            }
            #if os(macOS)
            Chip(title: tr("sitesTor"), symbol: "globe", on: torLastResort) { setTorLastResort(!torLastResort) }
            #endif
        }
        .frame(maxWidth: .infinity)
    }

    #if os(macOS)
    /* As the switch in Settings does it (SettingsView's onChange). */
    private var torLastResort: Bool { SettingsStore().load().torLastResort }
    private func setTorLastResort(_ on: Bool) {
        let store = SettingsStore()
        let old = store.load()
        var new = old
        new.torLastResort = on
        guard old != new else { return }
        AppGroup.defaults.set(on, forKey: "torApproved")
        if !on { AppGroup.defaults.set(Date().timeIntervalSince1970, forKey: "torAskRest") }
        store.save(new)
        chipTick += 1
        Task { await controller.settingsChanged(from: old, to: new) }
    }
    #endif

    #endif
    /* "9.9 s", "2 h 14 min" in the user's language (short units; Turkish and
     * Azerbaijani without the closing dot, as the desktop's unit()). */
    static func unit(_ v: Double, _ u: UnitDuration) -> String {
        let f = MeasurementFormatter()
        f.unitOptions = .providedUnit
        // .medium: "42 dk", "1,2 sn" (.short runs them together: "42d").
        f.unitStyle = .medium
        f.numberFormatter.maximumFractionDigits = 1
        let s = f.string(from: Measurement(value: v, unit: u))
        let lang = Bundle.main.preferredLocalizations.first ?? "en"
        return lang.hasPrefix("tr") || lang.hasPrefix("az") ? (s.hasSuffix(".") ? String(s.dropLast()) : s) : s
    }

    static func seconds(_ ms: Int) -> String { ms >= 0 ? unit((Double(ms) / 100).rounded() / 10, .seconds) : "—" }

    static func spoken(_ t: TimeInterval) -> String {
        let min = max(0, Int(t / 60))
        let h = min / 60, m = min % 60
        let mm = unit(Double(m), .minutes)
        return h > 0 ? "\(unit(Double(h), .hours)) \(mm)" : mm
    }
    /* The traffic carried, as the Stats page writes it. */
    private static func carried(_ n: Int64) -> String {
        #if os(tvOS)
        return TVStats.bytes(Double(n))
        #else
        return StatsPage.bytesIn(n)
        #endif
    }

    /* While it works, three numbers that move, as on the desktop: blocked
     * sites opened, how long it has been on, the traffic it carried (in
     * the status card, under its band). */
    private var tiles: some View {
        TimelineView(.periodic(from: .now, by: 20)) { _ in
            let st = watch.preview ? Self.previewStats : stats
            let since = watch.preview ? Self.previewSince : controller.connectedSince
            HStack(alignment: .top, spacing: 8) {
                ForEach([(openedNow.formatted(.number), tr("homeSitesOpened")),
                         (since.map { Self.spoken(Date().timeIntervalSince($0)) } ?? "–", tr("uptime")),
                         (Self.carried((st?.up ?? 0) + (st?.down ?? 0)), tr("dataTransferred"))], id: \.1) { v, l in
                    VStack(spacing: 4) {
                        Text(v).font(.system(size: Theme.isTV ? 34 : Self.pad ? 22 : 17, weight: .semibold).monospacedDigit()).foregroundStyle(Theme.text)
                            .lineLimit(1).minimumScaleFactor(0.7)
                        Text(l).font(.system(size: Theme.isTV ? 22 : Self.pad ? 14 : 12)).foregroundStyle(Theme.secondaryText)
                            .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: .infinity)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, Theme.isTV ? 22 : 12)
        }
    }
    #if !os(tvOS)

    /* "A Codeshare product", as under the desktop's tabs: here at the foot
     * of Protection, the system's tabs having no room under them. */
    private var footer: some View {
        let parts = tr("footerProduct").components(separatedBy: "{brand}")
        return (Text(parts.first ?? "") + Text("Codeshare").fontWeight(.semibold).foregroundColor(Theme.text.opacity(0.85))
                + Text(parts.count > 1 ? parts[1] : ""))
            .font(.system(size: 12))
            .foregroundStyle(Theme.faintText)
            .padding(.vertical, 7)
    }
    #endif

    /* How things stand (the map design's top card): the state on a band,
     * green while protected and amber with a problem or while off, what
     * the engine is doing under it, and the three numbers while it works. */
    private var statusCard: some View {
        let band: Color = mapTone == .on ? Theme.ok : mapTone == .warn || phase == .off ? Theme.warn : Theme.secondaryText
        let line = controller.notice ?? homeLine
        return VStack(spacing: 0) {
            HStack(spacing: 8) {
                if phase == .on || phase == .off {
                    Image(systemName: phase == .on && mapTone == .on ? "checkmark.shield" : "shield")
                        .font(.system(size: Theme.isTV ? 30 : 16, weight: .semibold))
                }
                Text(title)
                    .font(.system(size: Theme.isTV ? 34 : Self.pad ? 19 : 16, weight: .semibold))
                    .multilineTextAlignment(.center)
                    .accessibilityAddTraits(.isHeader)
            }
            .foregroundStyle(band)
            .frame(maxWidth: .infinity)
            .padding(.vertical, Theme.isTV ? 22 : 12)
            .padding(.horizontal, 14)
            .background(phase == .starting || phase == .stopping ? Color.clear : band.opacity(0.12))
            if !line.isEmpty {
                Text(line)
                    .font(.system(size: Theme.isTV ? 24 : 13.5))
                    .foregroundStyle(controller.notice == nil ? Theme.secondaryText : Theme.warn)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .frame(maxWidth: .infinity)
                    .overlay(alignment: .top) { Rectangle().fill(Theme.line).frame(height: 1) }
            }
            if controller.vpnNotAllowed {
                Link(tr("appleInstallHelp"), destination: VpnErrors.installHelp)
                    .font(.callout.weight(.semibold))
                    .padding(.bottom, 10)
            }
            if phase == .on, !hasCard, controller.notice == nil {
                tiles.overlay(alignment: .top) { Rectangle().fill(Theme.line).frame(height: 1) }
            }
        }
        .panel(14)
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Theme.line, lineWidth: 1))
        .accessibilityElement(children: .combine)
    }

    /* Under the state: the desktop's words, or what the engine is doing now
     * (the address sites see is on the card at the bottom). */
    private var homeLine: String {
        if phase == .on, watch.exit != nil, watch.ownServerDown == nil, watch.national == nil { return "" }
        let s = subtitle
        if s != tr("tagline") { return s }
        return phase == .off ? tr("dpiBypassStopped") : ""
    }

    /* Where sites open from (the device's country, or the own server's while
     * it carries the traffic), the network, the technique and the time on,
     * and the one button: Start filled in the accent, Stop quieter. */
    private var placeCard: some View {
        let exitCc = phase == .on && watch.ownServerDown == nil ? watch.exitCc : nil
        let from = exitCc ?? watch.home
        let working = phase == .on && mapTone == .on
        let since = watch.preview ? Self.previewSince : controller.connectedSince
        return TimelineView(.periodic(from: .now, by: 30)) { _ in
            VStack(alignment: .leading, spacing: Theme.isTV ? 14 : 8) {
                Text(tr(phase == .on ? "sitesOpenFrom" : "youAreIn"))
                    .font(.system(size: Theme.isTV ? 22 : 12))
                    .foregroundStyle(Theme.faintText)
                HStack(spacing: 10) {
                    if let f = WorldMap.flag(from) { Text(f).font(.system(size: Theme.isTV ? 40 : 22)) }
                    else { Image(systemName: "globe").foregroundStyle(Theme.faintText) }
                    Text(WorldMap.name(from) ?? tr("unknownPlace"))
                        .font(.system(size: Theme.isTV ? 34 : 17, weight: .semibold))
                        .foregroundStyle(Theme.text)
                        .lineLimit(1)
                }
                let parts = [exitCc != nil ? watch.exit : nil, netName,
                             working && exitCc == nil ? (watch.preview ? "tlsrec" : controller.lastOpened?.strategy).flatMap { $0.isEmpty ? nil : $0 } : nil,
                             working ? since.map { Self.spoken(Date().timeIntervalSince($0)) } : nil].compactMap { $0 }
                if !parts.isEmpty {
                    Text(parts.joined(separator: " · "))
                        .font(.system(size: Theme.isTV ? 22 : 13))
                        .foregroundStyle(Theme.secondaryText)
                        .lineLimit(2)
                }
                Button { toggle() } label: {
                    HStack(spacing: 9) {
                        if phase == .starting || phase == .stopping { ProgressView().controlSize(.small) }
                        else { Image(systemName: "power") }
                        Text(buttonTitle)
                    }
                    .font(.system(size: Theme.isTV ? 30 : 16, weight: .semibold))
                    .frame(maxWidth: .infinity, minHeight: Theme.isTV ? 70 : 48)
                }
                #if os(tvOS)
                // The system's style, for the remote's focus.
                .buttonStyle(.borderedProminent)
                .tint(phase == .off ? Theme.accent : Theme.cardRaised)
                #else
                .buttonStyle(PowerButtonStyle(filled: phase == .off))
                #endif
                .disabled(phase == .stopping)
                .accessibilityLabel(phase == .off ? tr("start") : tr("stop"))
                .padding(.top, 4)
                #if os(iOS)
                // A firm tap when it is on, a light one when off.
                .onChange(of: controller.phase) { new in
                    if new == .on { Feel.on() } else if new == .off { Feel.off() }
                }
                #endif
            }
            .padding(Theme.isTV ? 28 : 16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .panel(14)
            .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Theme.line, lineWidth: 1))
        }
    }

    private var buttonTitle: String {
        switch phase {
        case .off: return tr("powerStart")
        case .on: return tr("powerStop")
        case .starting: return tr("starting")
        case .stopping: return tr("stopping")
        }
    }

    /* The network's kind, as the system names it. */
    private var netName: String? {
        switch watch.kind {
        case "wifi": return "Wi-Fi"
        case "cellular": return tr("netMobile")
        case "wired": return tr("netWired")
        default: return nil
        }
    }

    /* Debug builds' screenshots: believable numbers instead of dashes. */
    private static let previewSince = Date().addingTimeInterval(-(42 * 60 + 17))
    private static let previewStats = EngineStats(["conns_active": 14, "conns_total": 386, "desync": 212, "blocked": 37, "bytes_down": 248_000_000, "bytes_up": 19_400_000, "online": 1_204])

    private var hasCard: Bool {
        phase == .on && (watch.ownServerDown != nil || watch.national != nil || controller.dnsAround || controller.torAsk != nil || (helpDue && controller.notice == nil && !Theme.isTV))
    }

    /* The one card under the status, when there is one. */
    @ViewBuilder private var card: some View {
        if phase == .on, let down = watch.ownServerDown {
            Warning(title: tr("ownServerDown"),
                    text: tr("ownServerDownBody", ["server": down.server, "why": OwnServer.whyText(down.why),
                                                   "path": "\(tr("navSettings")) \(direction == .rightToLeft ? "←" : "→") \(tr("ownServer"))"]))
        } else if phase == .on, let host = controller.torAsk {
            // A site needs Tor; asked here, never in a window of its own (issue #77).
            TorAskCard(host: host.isEmpty ? "…" : host,
                       yes: { Task { await controller.answerTor(true) } },
                       no: { Task { await controller.answerTor(false) } })
        } else if phase == .on, controller.dnsAround {
            // A DNS profile or app answers apps' lookups before the tunnel.
            Warning(title: tr("dnsAroundTitle"), text: tr("dnsAroundApple"))
        } else if phase == .on, watch.national != nil {
            Warning(title: tr("nationalOnlyTitle"), text: tr("nationalOnlyBody"),
                    link: (tr("nationalOnlyHelp"), NationalNet.guideURL(language: Bundle.main.preferredLocalizations.first ?? "en")))
        } else if phase == .on, helpDue, controller.notice == nil, !Theme.isTV {
            HelpCard(later: {
                HelpNudge.refused()
                helpDue = false
            }, show: {
                HelpNudge.accepted()
                helpDue = false
                openURL(HelpOthers.conduitURL(language: Bundle.main.preferredLocalizations.first ?? "en"))
            })
        }
    }

    /* Under the status: the address sites see while it works through your
     * own server (issue #66), else the tagline. */
    private var subtitle: String {
        if phase == .on, let ip = watch.exit, watch.ownServerDown == nil, watch.national == nil {
            return tr("ownServerExit", ["ip": ip])
        }
        // The last way out (Tunnel/TorRoute.swift) at work.
        if phase == .on, let lr = controller.lastResort, watch.ownServerDown == nil, watch.national == nil {
            switch lr.state {
            case "ready": return tr("lastResortReady")
            case "failed": return tr("lastResortFailed")
            default: return tr("lastResortStarting", ["progress": String(lr.progress)])
            }
        }
        // Just started: an app that was open before may hold its old
        // connections; said for the first two minutes.
        if phase == .on, let since = controller.connectedSince, Date().timeIntervalSince(since) < 120,
           watch.ownServerDown == nil, watch.national == nil {
            return tr("reopenAppsHint")
        }
        return tr("tagline")
    }

    /* The tunnel's phase; "on" for a debug build's warning screenshots. */
    private var phase: TunnelController.Phase { watch.preview ? .on : controller.phase }

    /* The map's look: amber when on but your own server or the world does
     * not answer. */
    private var mapTone: WorldMap.Tone {
        switch phase {
        case .off, .starting, .stopping: return .off
        case .on: return watch.ownServerDown != nil || watch.national != nil ? .warn : .on
        }
    }

    private var title: String {
        switch phase {
        case .off: return tr("notProtected")
        case .starting: return tr("starting")
        case .on: return tr("protected")
        case .stopping: return tr("stopping")
        }
    }

    private func toggle() {
        if controller.phase == .off && !noticeSeen {
            showNotice = true
            return
        }
        Task {
            switch controller.phase {
            case .off: await controller.start()
            case .on, .starting: await controller.stop()
            case .stopping: break
            }
        }
    }
}

/* A quick switch on Protection (the desktop's chips): its name and sign,
 * lit in the accent while on; a switch to VoiceOver. */
private struct Chip: View {
    let title: String
    let symbol: String
    let on: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Label(title, systemImage: symbol)
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(on ? Theme.accent : Theme.secondaryText)
                .padding(.horizontal, 14)
                .frame(minHeight: 36)
                .background(Capsule().fill(on ? Theme.accent.opacity(0.14) : Theme.card))
                .overlay(Capsule().strokeBorder(on ? Theme.accent.opacity(0.35) : Theme.lineStrong, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? [.isSelected] : [])
        .accessibilityValue(on ? tr("routeOn") : tr("routeOff"))
    }
}

/* Start filled in the accent, Stop quieter on the card's raised fill. */
struct PowerButtonStyle: ButtonStyle {
    let filled: Bool
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(filled ? Color.white : Theme.text)
            .background(
                RoundedRectangle(cornerRadius: 11, style: .continuous)
                    .fill(filled ? Theme.accent : Theme.cardRaised)
            )
            .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(filled ? Color.clear : Theme.lineStrong, lineWidth: 1))
            .opacity(enabled ? (configuration.isPressed ? 0.85 : 1) : 0.6)
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

/* A notice under the status: what is wrong, and where to read more. */
private struct Warning: View {
    let title: String
    let text: String
    var link: (String, URL)?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(title, systemImage: "exclamationmark.triangle.fill")
                .font(.callout.weight(.semibold))
                .foregroundStyle(Theme.warn)
                .fixedSize(horizontal: false, vertical: true)
            Text(text)
                .font(.footnote)
                .foregroundStyle(Theme.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
            if let link {
                WebLink(url: link.1) { Text(link.0) }.font(.footnote.weight(.semibold))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .panel(14)
        .padding(.horizontal, 16)
        .accessibilityElement(children: .combine)
    }
}

/* Whether the user would like to help people in censored countries: said
 * plainly, with "Not now" and the way to the app made for it (Conduit). */
private struct HelpCard: View {
    let later: () -> Void
    let show: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(tr("helpNudgeTitle"), systemImage: "person.2.wave.2")
                .font(.callout.weight(.semibold))
                .foregroundStyle(Theme.text)
            Text(tr("helpNudgeBodyPhone"))
                .font(.footnote)
                .foregroundStyle(Theme.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 12) {
                Spacer()
                Button(tr("supportBannerLater"), action: later)
                    .foregroundStyle(Theme.secondaryText)
                Button(tr("helpNudgeShow"), action: show)
                    .buttonStyle(.borderedProminent)
            }
            .font(.footnote.weight(.semibold))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .panel(14)
        .padding(.horizontal, 16)
    }
}

/* A site no technique opened can go through Tor, much more slowly: asked,
 * with "No" and "Use Tor" (issue #77). */
private struct TorAskCard: View {
    let host: String
    let yes: () -> Void
    let no: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(tr("torAskTitle", ["host": host]), systemImage: "network")
                .font(.callout.weight(.semibold))
                .foregroundStyle(Theme.text)
                .fixedSize(horizontal: false, vertical: true)
            Text(tr("torAskCard", ["host": host]))
                .font(.footnote)
                .foregroundStyle(Theme.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 12) {
                Spacer()
                Button(tr("torAskNo"), action: no)
                    .foregroundStyle(Theme.secondaryText)
                Button(tr("torAskYes"), action: yes)
                    .buttonStyle(.borderedProminent)
            }
            .font(.footnote.weight(.semibold))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .panel(14)
        .padding(.horizontal, 16)
    }
}

#if !os(tvOS)

/* The desktop's Logs tab (components/LogsPanel.js): the app's and the
 * tunnel's last lines, newest last, with the desktop's filters (the level
 * read from the words, as these lines carry none), the count, Copy, and
 * Save to a file. */
struct LogsView: View {
    enum Level: String, CaseIterable { case all, info, success, warning, error
        var title: String {
            switch self {
            case .all: return tr("logAll")
            case .info: return tr("logInfo")
            case .success: return tr("logSuccess")
            case .warning: return tr("logWarning")
            case .error: return tr("logError")
            }
        }
        var color: Color {
            switch self {
            case .all: return Theme.secondaryText
            case .info: return Theme.accent
            case .success: return Theme.ok
            case .warning: return Theme.warn
            case .error: return Theme.danger
            }
        }

        static func of(_ line: String) -> Level {
            let l = line.lowercased()
            if l.contains("error") || l.contains("failed") || l.contains("protection ends") || l.contains("could not") { return .error }
            if l.contains("blocked") || l.contains("warning") || l.contains("not reachable") || l.contains("cannot") || l.contains("did not") { return .warning }
            if l.contains("protection on") || l.contains("is ready") || l.contains("listening") || l.contains("opened") || l.contains("allowed") { return .success }
            return .info
        }
    }

    /* The B design's filters: everything, the warnings, the sites opened. */
    enum Filter: Hashable { case all, warn, opened }

    /* One line as a card: an opened site as "x.com opened" over
     * "technique · 3 tries · 1.2 s", other lines cut at their first "; " or
     * ": " into a title and the rest (the desktop's logEntry). */
    struct Entry: Identifiable {
        let id: Int
        let time: String
        let title: String
        let sub: String
        let opened: Bool
        let level: Level
        let raw: String

        private static let stamp = try! NSRegularExpression(pattern: "^\\d{4}-\\d\\d-\\d\\d (\\d\\d:\\d\\d):\\d\\d\\.\\d{3} ")
        private static let openedRe = try! NSRegularExpression(pattern: "^(?:engine: )?([A-Za-z0-9.:_-]+): blocked here, opened with (\\S+) \\((\\d+) tries, [^,)]+(?:, ([\\d.]+) s)?\\)")

        init(_ i: Int, _ line: String) {
            id = i; raw = line; level = Level.of(line)
            let ns = line as NSString
            var msg = line
            var t = ""
            if let m = Self.stamp.firstMatch(in: line, range: NSRange(location: 0, length: ns.length)) {
                t = ns.substring(with: m.range(at: 1))
                msg = ns.substring(from: m.range.location + m.range.length)
            }
            time = t
            let ms = msg as NSString
            if let m = Self.openedRe.firstMatch(in: msg, range: NSRange(location: 0, length: ms.length)) {
                func g(_ k: Int) -> String? { m.range(at: k).location == NSNotFound ? nil : ms.substring(with: m.range(at: k)) }
                var parts = [g(2) ?? "", tr("logsTries", ["count": g(3) ?? "0"])]
                if let sec = g(4).flatMap(Double.init) { parts.append(ContentView.seconds(Int(sec * 1000))) }
                title = tr("lastOpenedTitle", ["host": g(1) ?? ""]); sub = parts.joined(separator: " · "); opened = true
                return
            }
            opened = false
            for sep in ["; ", ": "] {
                if let r = msg.range(of: sep) {
                    let head = msg.distance(from: msg.startIndex, to: r.lowerBound)
                    if head >= 3 && head <= 48 && msg.distance(from: r.upperBound, to: msg.endIndex) >= 6 {
                        title = String(msg[..<r.lowerBound]); sub = String(msg[r.upperBound...]); return
                    }
                }
            }
            title = msg; sub = ""
        }

        var warn: Bool { level == .warning || level == .error }
    }

    @State private var lines: [String] = []
    @State private var filter: Filter = .all
    @State private var query = ""
    @State private var copied = false
    @State private var saving = false
    @State private var saved: Bool?

    private var entries: [Entry] { lines.reversed().enumerated().map { Entry($0.offset, $0.element) } }

    var body: some View {
        let all = entries
        let warnings = all.filter(\.warn).count
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        let shown = all.filter { e in
            (filter == .all || (filter == .warn && e.warn) || (filter == .opened && e.opened))
                && (q.isEmpty || e.raw.lowercased().contains(q) || e.title.lowercased().contains(q))
        }
        return VStack(alignment: .leading, spacing: 12) {
            Text(tr("navLogs"))
                .font(.system(size: 30, weight: .bold))
                .foregroundStyle(Theme.text)
                .accessibilityAddTraits(.isHeader)
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(Theme.faintText)
                TextField(tr("logsSearch"), text: $query)
                    .textFieldStyle(.plain)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    #endif
            }
            .font(.system(size: 14))
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .panel(12)
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.line, lineWidth: 1))
            ScrollView(.horizontal) {
                HStack(spacing: 8) {
                    ForEach([(Filter.all, tr("logAll")),
                             (Filter.warn, warnings > 0 ? "\(tr("logsWarnings")) · \(warnings)" : tr("logsWarnings")),
                             (Filter.opened, tr("logsOpened"))], id: \.0) { f, label in
                        Button { filter = f } label: {
                            Text(label)
                                .font(.system(size: 13, weight: filter == f ? .semibold : .regular))
                                .foregroundStyle(filter == f ? Theme.background : Theme.secondaryText)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 7)
                                .background(filter == f ? Theme.text : .clear, in: Capsule())
                                .overlay(Capsule().strokeBorder(filter == f ? .clear : Theme.lineStrong, lineWidth: 1))
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(filter == f ? .isSelected : [])
                    }
                }
            }
            .scrollIndicators(.never)
            if shown.isEmpty {
                VStack(spacing: 10) {
                    Image(systemName: "list.bullet.rectangle").font(.system(size: 26, weight: .light))
                    Text(lines.isEmpty ? tr("noLogs") : tr("noLogsFiltered")).font(.system(size: 13))
                }
                .foregroundStyle(Theme.faintText)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollView {
                    LazyVStack(spacing: 8) {
                        ForEach(shown.prefix(400)) { e in card(e) }
                    }
                }
                .scrollIndicators(.never)
            }
            HStack(spacing: 8) {
                Text(tr("logEntries", ["count": String(shown.count)]))
                    .font(.system(size: 12.5))
                    .foregroundStyle(Theme.faintText)
                Spacer(minLength: 6)
                small(copied ? tr("logsCopied") : tr("copyLogs"), icon: copied ? "checkmark" : "doc.on.doc") {
                    copy(shown.reversed().map(\.raw).joined(separator: "\n"))
                    copied = true
                }
                small(saved == true ? tr("logsSaved") : saved == false ? tr("logsSaveFailed") : tr("saveLogs"), icon: "square.and.arrow.down") {
                    saving = true
                }
            }
        }
        .padding(16)
        .fileExporter(isPresented: $saving, document: LogFile(text: Diagnostics.text(sites: [])), contentType: .plainText,
                      defaultFilename: "shroudly-log.txt") { result in
            if case .success = result { saved = true } else { saved = false }
        }
        .task {
            while !Task.isCancelled {
                lines = Array((SharedLog(name: "app.log").tail(200) + SharedLog(name: "tunnel.log").tail(400)).sorted().suffix(500))
                try? await Task.sleep(nanoseconds: 2_000_000_000)
            }
        }
    }

    private func card(_ e: Entry) -> some View {
        HStack(spacing: 12) {
            Image(systemName: e.opened ? "checkmark" : e.warn ? "exclamationmark.triangle" : "info")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(e.opened ? Theme.accent : e.warn ? Theme.warn : Theme.secondaryText)
                .frame(width: 28, height: 28)
                .background(Circle().fill(Theme.cardRaised))
            VStack(alignment: .leading, spacing: 2) {
                Text(e.title)
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(Theme.text)
                    .lineLimit(2)
                if !e.sub.isEmpty {
                    Text(e.sub)
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.secondaryText)
                        .lineLimit(3)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Text(e.time)
                .font(.system(size: 11.5).monospacedDigit())
                .foregroundStyle(Theme.faintText)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .panel(18)
        .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(Theme.line, lineWidth: 1))
        .textSelection(.enabled)
    }

    private func small(_ title: String, icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: icon)
                .font(.system(size: 12.5, weight: .medium))
                .lineLimit(1)
                .minimumScaleFactor(0.75)
                .foregroundStyle(Theme.secondaryText)
                .padding(.horizontal, 11)
                .padding(.vertical, 7)
                .panel(Theme.radiusSmall)
                .overlay(RoundedRectangle(cornerRadius: Theme.radiusSmall).stroke(Theme.line, lineWidth: 1))
        }
        .buttonStyle(.plain)
    }

    private func copy(_ s: String) {
        #if os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(s, forType: .string)
        #else
        UIPasteboard.general.string = s
        #endif
    }
}

/* The log as a text file for Save logs. */
struct LogFile: FileDocument {
    static var readableContentTypes: [UTType] { [.plainText] }
    var text: String
    init(text: String) { self.text = text }
    init(configuration: ReadConfiguration) throws {
        text = configuration.file.regularFileContents.flatMap { String(data: $0, encoding: .utf8) } ?? ""
    }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: Data(text.utf8))
    }
}
#endif

#if !os(tvOS)
/* iOS 26: the tab bar draws in to one button while a page scrolls down, as
 * in Apple's own apps, and comes back on the way up. */
private struct TabBarMinimize: ViewModifier {
    func body(content: Content) -> some View {
        #if os(iOS)
        if #available(iOS 26.0, *) {
            content.tabBarMinimizeBehavior(.onScrollDown)
        } else {
            content
        }
        #else
        content
        #endif
    }
}
#endif

extension View {
    /* The notice before the first start: a sheet, but the whole screen on
     * Apple TV, where a sheet is a small box (NoticeView). */
    @ViewBuilder func noticeCover<C: View>(isPresented: Binding<Bool>, @ViewBuilder content: @escaping () -> C) -> some View {
        #if os(tvOS)
        fullScreenCover(isPresented: isPresented, content: content)
        #else
        sheet(isPresented: isPresented, content: content)
        #endif
    }
}

extension View {
    /* A page that is a list (Settings, About, Logs, the report): as wide as
     * Stats and Follow, in the middle. On an iPad they ran from edge to
     * edge, rows a whole screen long, beside pages that did not. */
    func pageWidth() -> some View {
        frame(maxWidth: 600).frame(maxWidth: .infinity)
    }
}
