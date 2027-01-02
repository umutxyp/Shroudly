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
    @ObservedObject private var why = SiteWhyStore.shared
    /* The site whose card was closed (shutLine). */
    @State private var shutClosed: String?
    @Environment(\.layoutDirection) private var direction
    @Environment(\.openURL) private var openURL
    // The card asking whether the user would like to help (HelpNudge).
    @State private var helpDue = false
    // What is said in the box over the screen, one at a time (Popup).
    @State private var says: Says?
    // The engine's counters, asked every two seconds while on and in front.
    @State private var stats: EngineStats?
    /* Where Shroudly is open now (the map's heat), every 15 s while seen. */
    @State private var crowd: WorldMap.Crowd?
    /* Where the user moved the map (kept here, watched by the map alone). */
    @State private var mover = MapMover()
    /* The speeds and their last minute (kept here, watched by what draws them). */
    @State private var meter = Meter()
    // Solid cards, or panes of glass over the map (Glass.swift).
    @AppStorage(Glass.key) private var surface = Glass.first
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
    // What the switch just pressed did (ModeNotice).
    @State private var modeSaid: ModeNotice.Said?

    var body: some View {
        layout
        // Apple TV's remote reaches only the box while one is open.
        .disabled(TVOnly.on && says != nil)
        .accessibilityHidden(says != nil)
        .overlay {
            if let says {
                box(says).id(says).transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.18), value: says)
        #if !os(tvOS)
        .overlay(alignment: .top) {
            if let s = modeSaid { ModeNotice(said: s) { modeSaid = nil } }
        }
        .animation(.easeOut(duration: 0.18), value: modeSaid)
        #endif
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
            #if DEBUG
            if watch.preview { crowd = .sample; return }
            #endif
            guard controller.phase == .on, scenePhase == .active else { crowd = nil; return }
            while !Task.isCancelled {
                crowd = await controller.crowd()
                try? await Task.sleep(nanoseconds: 15_000_000_000)
            }
        }
        .task(id: controller.phase == .on && scenePhase == .active) {
            #if DEBUG
            if watch.preview { meter.sample() }
            #endif
            if controller.phase == .on { meter.pause() } else if !watch.preview { meter.clear() }
            guard controller.phase == .on, scenePhase == .active else { stats = nil; return }
            while !Task.isCancelled {
                if let s = await controller.stats() {
                    stats = s
                    if !watch.preview { meter.add(s) }
                }
                try? await Task.sleep(nanoseconds: 2_000_000_000)
            }
        }
        // Why sites stay shut (SiteWhy): looked at now and then, and, for the
        // site a card is about, a newer file first.
        .task(id: controller.phase == .on && scenePhase == .active) {
            guard controller.phase == .on, scenePhase == .active else { return }
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            while !Task.isCancelled {
                await why.refresh()
                try? await Task.sleep(nanoseconds: 1800 * 1_000_000_000)
            }
        }
        .task(id: "\(controller.torAskHost) \(controller.shut ?? "")") {
            guard controller.phase == .on, controller.torAsk != nil || controller.shut != nil else { return }
            await why.refresh(older: SiteWhy.stale)
        }
        .task(id: RatingPrompt.Moment(phase: controller.phase, active: scenePhase == .active)) {
            #if !os(tvOS)
            await RatingPrompt.maybeAsk(controller: controller, active: scenePhase == .active) { requestReview() }
            #endif
        }
        // Each time the app comes to the front: the help card's turn, and
        // what is to be said in the box.
        .task(id: scenePhase == .active) {
            // Helping censored people runs while the app is in front, and not
            // in a version that must be updated first.
            #if os(iOS)
            Snowflake.shared.sync(active: scenePhase == .active && UpdateLock.locked() == nil)
            #elseif os(macOS)
            Snowflake.shared.sync(active: UpdateLock.locked() == nil)
            #endif
            guard scenePhase == .active else { return }
            helpDue = HelpNudge.due()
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
            case "whatsnew": says = .news(UpdateLock.mine); return
            case "required": says = .required(UpdateLock.mine); return
            case "update": says = .update(UpdateLock.mine); return
            case "move": says = .move; return
            case "note": says = .note(.init(id: "test", text: tr("appleNoticeBody"), link: Ids.repoURL)); return
            case "on", "off", "warn-national", "warn-server", "exit": return
            default: break
            }
            #endif
            await decide()
            // What the remote settings say may change while the app is open.
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 60 * 1_000_000_000)
                guard !Task.isCancelled else { return }
                await look()
            }
        }
    }

    // MARK: the box

    /* What the box says: the first of these that has something to say, on
     * every system (components/Popups.js, MainActivity.popups). */
    enum Says: Hashable {
        /* A version that must be updated first: nothing goes past it. */
        case required(String)
        case update(String)
        case move
        case note(RemoteConfig.Notice)
        case news(String)
    }

    /* When the app comes to the front. */
    private func decide() async {
        if await look() { return }
        // Not over the first run's notice.
        if says == nil, !showNotice, let v = WhatsNew.pending(current: UpdateLock.mine, usedBefore: noticeSeen, notes: WhatsNew.forThisSystem()), !UpdateLock.mine.isEmpty {
            says = .news(v)
            return
        }
        guard says == nil, noticeSeen, !showNotice, let ask = await StoreUpdateCheck.next() else { return }
        guard scenePhase == .active, says == nil else { return }
        switch ask {
        case .update(let v): says = .update(v)
        case .move: says = .move
        }
    }

    /* Tor could be had here (the Mac) and is turned off. */
    private var torOff: Bool {
        #if os(macOS)
        guard phase == .on else { return false }
        let s = SettingsStore().load()
        return !s.torLastResort && s.ownServer.isEmpty
        #else
        return false
        #endif
    }

    /* The two that come with the remote settings; true when one is shown. */
    @discardableResult private func look() async -> Bool {
        if let v = await StoreUpdateCheck.required() {
            if says != .required(v) { says = .required(v) }
            return true
        }
        // It may be used after all.
        if case .required = says { says = nil }
        guard says == nil, noticeSeen, !showNotice, let n = RemoteConfig.notice() ?? why.notice(torOff: torOff) else { return false }
        says = .note(n)
        return true
    }

    private func box(_ s: Says) -> Popup {
        func done(_ also: @escaping () -> Void = {}) -> () -> Void { { also(); says = nil } }
        switch s {
        case .required(let v):
            let page = StoreUpdateCheck.updatePage
            return Popup(symbol: "arrow.down.circle", title: tr("appleUpdateTitle"), text: tr("updateRequired", ["version": v]),
                         actions: [.init(label: StoreUpdateCheck.source == .other ? tr("updOpenDownload") : tr("appleUpdateOpen"), primary: true) {
                             Task { await controller.updatePressed() }
                             openURL(page) { ok in
                                 // No TestFlight app here: its page says how.
                                 if !ok, page.scheme != "https" { openURL(URL(string: "https://testflight.apple.com")!) }
                             }
                         }])
        case .update(let v):
            return Popup(symbol: "arrow.down.circle", title: tr("appleUpdateTitle"), text: tr("appleUpdateBody", ["version": v]),
                         actions: [.init(label: tr("appleUpdateOpen"), primary: true, run: done { openURL(StoreUpdate.pageURL) }),
                                   .init(label: tr("updLater"), run: done())], close: done())
        case .move:
            return Popup(symbol: "arrow.down.app", title: tr("appleMoveTitle"), text: tr("appleMoveBody"),
                         actions: [.init(label: tr("masOpen"), primary: true, run: done { StoreUpdateCheck.moveTapped(); openURL(StoreUpdate.pageURL) }),
                                   .init(label: tr("supportBannerLater"), run: done())], close: done())
        case .note(let n):
            let shut = done { RemoteConfig.closeNotice(n.id) }
            var actions: [Popup.Action] = []
            if let link = n.link { actions.append(.init(label: tr("noticeOpen"), primary: true) { shut(); openURL(link) }) }
            actions.append(.init(label: tr("noticeClose"), primary: n.link == nil, run: shut))
            return Popup(symbol: "info.circle", title: "Shroudly", text: n.text, actions: actions, close: shut)
        case .news(let v):
            let shut = done { WhatsNew.seen() }
            return Popup(symbol: "sparkles", title: tr("whatsNewTitle", ["version": v]), text: WhatsNew.lines(WhatsNew.forThisSystem()),
                         actions: [.init(label: tr("whatsNewOk"), primary: true, run: shut)], close: shut)
        }
    }

    private enum TVOnly {
        #if os(tvOS)
        static let on = true
        #else
        static let on = false
        #endif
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
                let glass = surface == "glass"
                // One page for both looks: changing it (in Settings) does
                // not open Settings anew.
                HStack(spacing: 0) {
                    tabScreen(tab, room: g.size.width).id(tab)
                    if !glass {
                        Rectangle().fill(Theme.line).frame(width: 1).ignoresSafeArea()
                        SideRail(tab: $tab, modes: railModes)
                            .background(Theme.card.ignoresSafeArea())
                    }
                }
                .overlay(alignment: .trailing) {
                    // Glass: the map under everything, the menu a pane over it.
                    if glass {
                        SideRail(tab: $tab, modes: railModes)
                            .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                            .panel(20)
                            .padding(Glass.gap)
                    }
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

    /* What the glass menu, floating beside a page, covers of it. */
    private func side(_ room: CGFloat?) -> CGFloat { room != nil && surface == "glass" ? Glass.rail : 0 }

    /* The quick switches under the rail's pages (the narrow page's chips). */
    private var railModes: [SideRail.Mode] {
        let _ = chipTick
        var m = [SideRail.Mode(id: "ads", title: tr("modeAds"), symbol: "shield.slash", on: adBlock) {
            adBlock.toggle()
            controller.adblockChanged()
            modeSaid = .init(tr(adBlock ? "modeOnAds" : "modeOffAds"), on: adBlock, waits: controller.phase != .on)
        }]
        #if os(macOS)
        m.append(SideRail.Mode(id: "tor", title: tr("sitesTor"), symbol: "globe", on: torLastResort) { setTorLastResort(!torLastResort) })
        #endif
        return m
    }

    /* The tab at the bottom: About and Follow have none (an iPad's window
     * made narrow with one of them open), they are under Settings there. */
    private var bottomTab: Binding<MainTab> {
        Binding(get: { MainTab.shown.contains(tab) ? tab : .settings }, set: { tab = $0 })
    }

    @ViewBuilder private var bottomTabs: some View {
        if #available(iOS 18.0, macOS 15.0, *) {
            TabView(selection: bottomTab) {
                ForEach(MainTab.shown, id: \.self) { t in
                    Tab(value: t) { tabScreen(t) } label: { tabLabel(t) }
                }
            }
            .tabViewStyle(.sidebarAdaptable)
            .modifier(TabBarMinimize())
        } else {
            TabView(selection: bottomTab) {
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
            map(3.6)
            VStack(spacing: 24) {
                statusCard.frame(maxWidth: 900).overMap()
                card.frame(maxWidth: 900).overMap()
                if Report.offered(faultAt: reportFaultAt) {
                    NavigationLink {
                        // Laid out as the other pages: its name on the left,
                        // the form beside it, not stretched across the TV.
                        TVPage(title: tr("reportTitle"), symbol: "exclamationmark.bubble") { ReportView(watch: watch) }
                    } label: {
                        Label(tr("reportLink"), systemImage: "exclamationmark.bubble")
                    }
                }
                gap(20)
                placeCard.frame(maxWidth: 900).overMap()
            }
            .padding(.horizontal, 90)
            .padding(.vertical, 40)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .followsMap(mover)
    }

    /* Apple TV's Stats: every counter in tiles of the same size. */
    private var tvStats: some View {
        ZStack {
            PageBack()
            tvCounters(full: true)
                .frame(maxWidth: 1500)
                .padding(.horizontal, 90)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func tvCounters(full: Bool) -> some View {
        TVStats(on: phase == .on, since: watch.preview ? Self.previewSince : controller.connectedSince,
                stats: watch.preview ? Self.previewStats : stats, onMap: crowd?.total, full: full)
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

    /* One tab: its page, in a stack of its own. Beside the rail only the one
     * shown exists: what must outlive a look at another is in Drafts and Meter. */
    private func tabScreen(_ t: MainTab, room: CGFloat? = nil) -> some View {
        NavigationStack {
            ZStack {
                // Protection has the map itself under it.
                if t != .protection { PageBack() }
                // The B design: no bar over the pages, each has its title.
                page(t, room: room)
                    .padding(.trailing, t == .protection ? 0 : side(room))
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    // Drawn anew when the look changes (Settings, where it is changed, stays).
                    .id(t == .settings ? "" : surface)
            }
            .navigationTitle("Shroudly")
            #if os(iOS)
            .toolbar(.hidden, for: .navigationBar)
            #endif
        }
        .environment(\.railRoom, side(room))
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
            if let room, Self.wide(room) { wideHome(room) } else { home(chips: room == nil, side: side(room)) }
        case .routes: RoutesView(watch: watch).pageWidth()
        case .stats:
            StatsPage(on: phase == .on, since: watch.preview ? Self.previewSince : controller.connectedSince,
                      stats: watch.preview ? Self.previewStats : stats, onMap: crowd?.total, meter: meter)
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
                .frame(maxWidth: .infinity, alignment: .leading)
                .pageWidth()
            c()
        }
    }

    /* The Protection tab in the map design (the desktop's narrow window,
     * ControlPanel.js; Android's MainActivity): the map behind, how things
     * stand on a card at the top with three numbers while it works, the
     * one card with something to say, the quick switches, and at the
     * bottom where sites open from, with Start / Stop. */
    private func home(chips: Bool, side: CGFloat) -> some View {
        GeometryReader { screen in
            ZStack {
                map(Self.pad ? 3.6 : 4.2)
                ScrollView {
                    VStack(spacing: 12) {
                        statusCard.overMap()
                        card.overMap()
                        if Report.offered(faultAt: reportFaultAt) {
                            NavigationLink { ReportView(watch: watch).pageWidth().onPage() } label: {
                                Label(tr("reportLink"), systemImage: "ladybug")
                                    .font(.system(size: 14, weight: .medium))
                                    .foregroundStyle(Theme.text.opacity(0.85))
                            }
                            .buttonStyle(.plain)
                        }
                        // On the rail when there is one.
                        if chips { quickChips.overMap() }
                        gap(120)
                        placeCard.overMap()
                        footer.overMap()
                    }
                    .frame(maxWidth: Self.pad ? 560 : 440)
                    .padding(.horizontal, 16)
                    .padding(.top, 12)
                    .padding(.trailing, side)
                    .frame(maxWidth: .infinity)
                    .frame(minHeight: screen.size.height)
                    // Between and beside the cards a finger moves the map.
                    .background(MapTouch(mover: mover))
                }
                .macScrollBarHidden()
                underRail(side)
            }
            .followsMap(mover)
        }
    }

    /* The menu's pane over the map's side: no name goes under it. */
    private func underRail(_ side: CGFloat) -> some View {
        Color.clear.frame(width: side).overMap().frame(maxWidth: .infinity, alignment: .trailing).allowsHitTesting(false)
    }

    /* The Protection tab in a wide window, as the desktop's: the sites, then
     * the map with the place, the state and the one button over it, and how
     * it is going along the bottom while it works. */
    private func wideHome(_ room: CGFloat) -> some View {
        let working = phase == .on && mapTone == .on
        let band: Color = mapTone == .on ? Theme.ok : mapTone == .warn || phase == .off ? Theme.warn : Theme.secondaryText
        let line = controller.notice ?? (phase == .off ? "" : homeLine)
        let glow: Color = mapTone == .on ? Theme.ok : mapTone == .warn ? Theme.warn : Theme.mapSea
        let glass = surface == "glass"
        let sites = SitesPanel(on: phase == .on, preview: watch.preview).frame(width: 300)
        let wideMap = map(3.4).overlay(MapTouch(mover: mover).ignoresSafeArea())
        return ZStack {
            if glass { wideMap }
            HStack(spacing: 0) {
            if glass {
                sites
                    .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                    .panel(20)
                    .overMap()
                    .padding([.vertical, .leading], Glass.gap)
            } else {
                sites.background(Theme.card.ignoresSafeArea())
                Rectangle().fill(Theme.line).frame(width: 1).ignoresSafeArea()
            }
            ZStack {
                if !glass { wideMap }
                LinearGradient(colors: [glow.opacity(glass ? 0 : mapTone == .off ? 0.78 : 0.14), .clear], startPoint: .top, endPoint: .center)
                    .ignoresSafeArea()
                    .allowsHitTesting(false)
                VStack(spacing: 14) {
                    VStack(spacing: 8) {
                        HStack(spacing: 10) {
                            if let f = WorldMap.flag(watch.home) { Text(f) } else { Image(systemName: "globe").foregroundStyle(Theme.faintText) }
                            Text(WorldMap.name(watch.home) ?? tr("unknownPlace")).foregroundStyle(Theme.text).lineLimit(1)
                            people(in: watch.home)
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
                        .buttonStyle(PowerButtonStyle(filled: phase == .off, bare: glass))
                        .disabled(phase == .stopping)
                        .accessibilityLabel(phase == .off ? tr("start") : tr("stop"))
                        .padding(.top, 4)
                        #if os(iOS)
                        .onChange(of: controller.phase) { new in
                            if new == .on { Feel.on() } else if new == .off { Feel.off() }
                        }
                        #endif
                    }
                    .overMap()
                    card.frame(maxWidth: 520).overMap()
                    if Report.offered(faultAt: reportFaultAt) {
                        NavigationLink { ReportView(watch: watch).pageWidth().onPage() } label: {
                            Label(tr("reportLink"), systemImage: "ladybug")
                                .font(.system(size: 13, weight: .medium))
                                .foregroundStyle(Theme.secondaryText)
                        }
                        .buttonStyle(.plain)
                    }
                    gap(20)
                    if working {
                        StatusStrip(since: watch.preview ? Self.previewSince : controller.connectedSince, opened: openedNow,
                                    address: watch.exitCc != nil ? watch.exit ?? tr("yourOwnIp") : tr("yourOwnIp"),
                                    technique: (watch.preview ? "tlsrec" : controller.lastOpened?.strategy).flatMap { $0.isEmpty ? nil : $0 } ?? "—",
                                    stats: watch.preview ? Self.previewStats : stats, meter: meter, roomy: room >= 1300)
                            .overMap()
                    }
                }
                .padding(.horizontal, glass ? Glass.gap : 20)
                .padding(.top, 22)
                .padding(.bottom, glass ? Glass.gap : 18)
            }
            }
            .padding(.trailing, glass ? Glass.rail - Glass.gap : 0)
            underRail(side(room))
        }
        .followsMap(mover)
    }

    /* The quick switches (as the desktop's chips): ads and trackers, and on
     * the Mac the last way out. */
    private var quickChips: some View {
        HStack(spacing: 8) {
            let _ = chipTick
            Chip(title: tr("modeAds"), symbol: "shield.slash", on: adBlock) {
                adBlock.toggle()
                controller.adblockChanged()
                modeSaid = .init(tr(adBlock ? "modeOnAds" : "modeOffAds"), on: adBlock, waits: controller.phase != .on)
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
        modeSaid = .init(tr(on ? "modeOnTor" : "modeOffTor"), on: on, waits: controller.phase != .on)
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

    /* The map under Protection. */
    private func map(_ zoom: CGFloat) -> some View {
        WorldMap(home: watch.home, place: watch.place, to: phase == .on ? watch.exitCc : nil, tone: mapTone, zoom: zoom, crowd: crowd, mover: mover)
            .equatable()
            .ignoresSafeArea()
    }

    /* The room between the cards, where the map's middle is. */
    private func gap(_ least: CGFloat) -> some View {
        Color.clear.frame(maxWidth: .infinity, minHeight: least, maxHeight: .infinity).freeOfMap().allowsHitTesting(false)
    }

    /* How many are open in this country now, in green after its name. */
    @ViewBuilder private func people(in cc: String?) -> some View {
        if let n = crowd?.count(in: cc) {
            HStack(spacing: Theme.isTV ? 9 : 5) {
                Circle().fill(Theme.ok).frame(width: Theme.isTV ? 10 : 6, height: Theme.isTV ? 10 : 6)
                Text(n.formatted(.number)).monospacedDigit()
            }
            .font(.system(size: Theme.isTV ? 24 : 12.5, weight: .semibold))
            .foregroundStyle(Theme.ok)
            .padding(.horizontal, Theme.isTV ? 14 : 9)
            .padding(.vertical, Theme.isTV ? 5 : 3)
            .background(Theme.ok.opacity(0.13), in: Capsule())
            .fixedSize()
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(tr("onlineNow")): \(n.formatted(.number))")
        }
    }

    /* How things stand (the map design's top card): the state on a band,
     * green while protected and amber with a problem or while off, what
     * the engine is doing under it, and the three numbers while it works. */
    private var statusCard: some View {
        let band: Color = mapTone == .on ? Theme.ok : mapTone == .warn || phase == .off ? Theme.warn : Theme.secondaryText
        let line = controller.notice ?? homeLine
        let numbers = phase == .on && !hasCard && controller.notice == nil
        // The band has the card's own corners, as its shape: cut with the
        // card's (clipShape) it was rounded at its lower corners too, and
        // did not reach the card's sides there.
        let low: CGFloat = line.isEmpty && !controller.vpnNotAllowed && !numbers ? 14 : 0
        let top = UnevenRoundedRectangle(topLeadingRadius: 14, bottomLeadingRadius: low, bottomTrailingRadius: low, topTrailingRadius: 14, style: .continuous)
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
            .background(phase == .starting || phase == .stopping ? Color.clear : band.opacity(0.12), in: top)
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
            if numbers {
                tiles.overlay(alignment: .top) { Rectangle().fill(Theme.line).frame(height: 1) }
                HomeSpeed(meter: meter, size: Theme.isTV ? 24 : Self.pad ? 15 : 13)
                    .padding(.horizontal, 8)
                    .padding(.bottom, Theme.isTV ? 22 : 12)
            }
        }
        .panel(14)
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
                    people(in: from)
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
                .tint(phase == .off ? Theme.accentSolid : Theme.pair(0xEBF0F8, 0x161E30))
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
        phase == .on && (watch.ownServerDown != nil || watch.national != nil || controller.dnsAround || controller.torAsk != nil || shutLine != nil || (helpDue && controller.notice == nil && !Theme.isTV))
    }

    /* Where there is no Tor: why the site no technique opened stays shut, when
     * that is known, and only for the site's own name. */
    private var shutLine: String? {
        guard phase == .on, let h = controller.shut, h != shutClosed else { return nil }
        return why.line(h, shown: h, own: true)
    }

    /* The one card under the status, when there is one. */
    @ViewBuilder private var card: some View {
        if phase == .on, let down = watch.ownServerDown {
            NoticeCard(symbol: "exclamationmark.triangle", title: tr("ownServerDown"),
                    text: tr("ownServerDownBody", ["server": down.server, "why": OwnServer.whyText(down.why),
                                                   "path": "\(tr("navSettings")) \(direction == .rightToLeft ? "←" : "→") \(tr("ownServer"))"]), warn: true)
        } else if phase == .on, let host = controller.torAsk {
            // A site needs Tor; asked here, never in a window of its own (issue #77).
            let name = host.isEmpty ? "…" : host
            NoticeCard(symbol: "network", title: tr("torAskTitle", ["host": name]), lead: why.line(controller.torAskHost, shown: name),
                       text: tr("torAskCard", ["host": name]), actions: [
                           Popup.Action(label: tr("torAskYes"), primary: true) { Task { await controller.answerTor(true) } },
                           Popup.Action(label: tr("torAskNo")) { Task { await controller.answerTor(false) } },
                       ])
        } else if phase == .on, controller.dnsAround {
            // A DNS profile or app answers apps' lookups before the tunnel.
            NoticeCard(symbol: "exclamationmark.triangle", title: tr("dnsAroundTitle"), text: tr("dnsAroundApple"), warn: true)
        } else if phase == .on, watch.national != nil {
            NoticeCard(symbol: "exclamationmark.triangle", title: tr("nationalOnlyTitle"), text: tr("nationalOnlyBody"), warn: true,
                    link: (tr("nationalOnlyHelp"), NationalNet.guideURL(language: Bundle.main.preferredLocalizations.first ?? "en")))
        } else if let line = shutLine {
            NoticeCard(symbol: "exclamationmark.triangle", title: tr("blockedNoticeTitle", ["host": controller.shut ?? ""]), text: line, warn: true, close: { shutClosed = controller.shut })
        } else if phase == .on, helpDue, controller.notice == nil, !Theme.isTV {
            NoticeCard(symbol: "person.2.wave.2", title: tr("helpNudgeTitle"), text: tr("helpNudgeBodyPhone"), actions: [
                Popup.Action(label: tr("helpNudgeShow"), primary: true) {
                    HelpNudge.accepted()
                    helpDue = false
                    openURL(HelpOthers.conduitURL(language: Bundle.main.preferredLocalizations.first ?? "en"))
                },
                Popup.Action(label: tr("supportBannerLater")) {
                    HelpNudge.refused()
                    helpDue = false
                },
            ])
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
                .background(Capsule().fill(on ? Theme.accent.opacity(0.14) : .clear))
                .capsulePanel(rim: on ? Theme.accent.opacity(0.35) : Theme.lineStrong)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? [.isSelected] : [])
        .accessibilityValue(on ? tr("routeOn") : tr("routeOff"))
    }
}

/* Start filled in the accent, Stop quieter on the card's raised fill. */
struct PowerButtonStyle: ButtonStyle {
    let filled: Bool
    /* On the map itself, not on a card: a pane of its own with glass. */
    var bare = false
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(filled ? Color.white : Theme.text)
            .background(
                RoundedRectangle(cornerRadius: 11, style: .continuous)
                    .fill(filled ? Theme.accentSolid : bare ? .clear : Theme.cardRaised)
            )
            .modifier(Bare(on: bare && !filled))
            .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(filled ? Color.clear : Theme.lineStrong, lineWidth: 1))
            .opacity(enabled ? (configuration.isPressed ? 0.85 : 1) : 0.6)
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

private struct Bare: ViewModifier {
    let on: Bool
    @ViewBuilder func body(content: Content) -> some View {
        if on { content.panel(11, rim: nil) } else { content }
    }
}

/* Everything Shroudly has to say on its page is this one card (the desktop's
 * Notice.js, Android's style Notice): a pane like every other card, the icon
 * in its square as the only colour, the words, and the buttons under them,
 * beside each other where they fit and under each other where they do not. */
private struct NoticeCard: View {
    let symbol: String
    let title: String
    /* Said first: why this card is here. */
    var lead: String?
    let text: String
    /* Something that needs a look: its icon in amber. */
    var warn = false
    var link: (String, URL)?
    var actions: [Popup.Action] = []
    var close: (() -> Void)?

    #if os(tvOS)
    private static let tile: CGFloat = 56, pad: CGFloat = 26, gap: CGFloat = 20, radius: CGFloat = 28, lift: CGFloat = 9
    #else
    private static let tile: CGFloat = 32, pad: CGFloat = 14, gap: CGFloat = 12, radius: CGFloat = 18
    /* Over and under the title: its first line beside the icon's middle. */
    #if os(macOS)
    private static let lift: CGFloat = 8
    #else
    private static let lift: CGFloat = 5.5
    #endif
    #endif

    private var tint: Color { warn ? Theme.warn : Theme.accent }

    var body: some View {
        HStack(alignment: .top, spacing: Self.gap) {
            Image(systemName: symbol)
                .font(.system(size: Self.tile * 0.47, weight: .medium))
                .foregroundStyle(tint)
                .frame(width: Self.tile, height: Self.tile)
                .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: Self.tile * 0.29, style: .continuous))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Self.gap * 0.25) {
                Text(title)
                    .font(.callout.weight(.semibold))
                    .foregroundStyle(Theme.text)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.vertical, Self.lift)
                if let lead {
                    Text(lead)
                        .font(.footnote)
                        .foregroundStyle(Theme.text)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Text(text)
                    .font(.footnote)
                    .foregroundStyle(Theme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
                if let link {
                    WebLink(url: link.1) { Text(link.0) }
                        .font(.footnote.weight(.semibold))
                        .padding(.top, Self.gap * 0.35)
                }
                if !actions.isEmpty { buttons.padding(.top, Self.gap * 0.6) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let close, !Theme.isTV {
                Button(action: close) {
                    Image(systemName: "xmark")
                        .font(.footnote.weight(.semibold))
                        .frame(width: Self.tile, height: Self.tile)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(Theme.secondaryText)
                .accessibilityLabel(tr("noticeClose"))
            }
        }
        .padding(Self.pad)
        .panel(Self.radius)
        .accessibilityElement(children: close == nil && actions.isEmpty && link == nil ? .combine : .contain)
    }

    private var buttons: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: Self.gap * 0.75) { ForEach(actions) { button($0) } }
            VStack(alignment: .leading, spacing: Self.gap * 0.6) { ForEach(actions) { button($0) } }
        }
    }

    @ViewBuilder private func button(_ a: Popup.Action) -> some View {
        #if os(tvOS)
        Button(a.label, action: a.run).font(.footnote.weight(.semibold))
        #else
        Button(action: a.run) {
            Text(a.label)
                .font(.footnote.weight(.semibold))
                .multilineTextAlignment(.center)
                .padding(.horizontal, 14)
                .frame(minHeight: 36)
        }
        .buttonStyle(PowerButtonStyle(filled: a.primary))
        #endif
    }
}

#if !os(tvOS)

/* The desktop's Logs tab (components/LogsPanel.js): the app's and the
 * tunnel's last lines, newest first, with the desktop's filters (the level
 * read from the words, as these lines carry none) and the count. At the top,
 * where a user who is asked for it finds it: Copy, and Share (on the Mac
 * Save to a file). All give the same text (Diagnostics): which device, which
 * version, how things stand, then the log, whatever is filtered. */
struct LogsView: View {
    @EnvironmentObject private var controller: TunnelController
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
        var logo: String? { Brands.named(raw) }
    }

    @State private var lines: [String] = []
    @State private var filter: Filter = .all
    @State private var query = ""
    @State private var copied = false
    #if os(macOS)
    @State private var saving = false
    @State private var saved: Bool?
    #else
    @State private var full = ""
    #endif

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
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { send(oneLine: true) }
                VStack(spacing: 10) { send(oneLine: false) }
            }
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
            Text(tr("logEntries", ["count": String(shown.count)]))
                .font(.system(size: 12.5))
                .foregroundStyle(Theme.faintText)
        }
        .padding(16)
        #if os(macOS)
        .fileExporter(isPresented: $saving, document: LogFile(text: Diagnostics.text(sites: [])), contentType: .plainText,
                      defaultFilename: "shroudly-log.txt") { result in
            if case .success = result { saved = true } else { saved = false }
        }
        #else
        // What Share hands on, made anew now and then while the page is open.
        .task {
            while !Task.isCancelled {
                full = await Diagnostics.text(sites: controller.siteLog(), room: Diagnostics.sendRoom)
                try? await Task.sleep(nanoseconds: 20_000_000_000)
            }
        }
        #endif
        .task(id: copied) {
            guard copied else { return }
            try? await Task.sleep(nanoseconds: 2_500_000_000)
            if !Task.isCancelled { copied = false }
        }
        .task {
            while !Task.isCancelled {
                lines = Array((SharedLog(name: "app.log").tail(200) + SharedLog(name: "tunnel.log").tail(400)).sorted().suffix(500))
                try? await Task.sleep(nanoseconds: 2_000_000_000)
            }
        }
    }

    private func card(_ e: Entry) -> some View {
        let tone = e.opened ? Theme.accent : e.warn ? Theme.warn : Theme.secondaryText
        return HStack(spacing: 12) {
            // The site's own logo, how it went as a dot on it; the sign alone for a line about no known site.
            Group {
                if let logo = e.logo {
                    Image(logo).resizable().scaledToFit().frame(width: 15, height: 15).foregroundStyle(Theme.text)
                } else {
                    Image(systemName: e.opened ? "checkmark" : e.warn ? "exclamationmark.triangle" : "info")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(tone)
                }
            }
            .frame(width: 28, height: 28)
            .background(Circle().fill(Theme.cardRaised))
            .overlay(alignment: .bottomTrailing) {
                if e.logo != nil, e.opened || e.warn { Circle().fill(tone).frame(width: 7, height: 7) }
            }
            .accessibilityHidden(true)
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
        .panel(18, many: true)
        .textSelection(.enabled)
    }

    @ViewBuilder private func send(oneLine: Bool) -> some View {
        Button {
            Task {
                copy(await Diagnostics.text(sites: controller.siteLog(), room: Diagnostics.sendRoom))
                copied = true
            }
        } label: {
            // As wide as the longer of its two words: nothing moves as it changes.
            ZStack {
                words(tr("copyLogs"), "doc.on.doc", oneLine).opacity(copied ? 0 : 1).accessibilityHidden(copied)
                words(tr("logsCopied"), "checkmark", oneLine).opacity(copied ? 1 : 0).accessibilityHidden(!copied)
            }
        }
        .buttonStyle(PowerButtonStyle(filled: true))
        #if os(macOS)
        Button { saving = true } label: {
            words(saved == true ? tr("logsSaved") : saved == false ? tr("logsSaveFailed") : tr("saveLogs"), "square.and.arrow.down", oneLine)
        }
        .buttonStyle(PowerButtonStyle(filled: false))
        #else
        ShareLink(item: full.isEmpty ? Diagnostics.header() : full) {
            words(tr("androidShareLogs"), "square.and.arrow.up", oneLine)
        }
        .buttonStyle(PowerButtonStyle(filled: false))
        #endif
    }

    private func words(_ title: String, _ icon: String, _ oneLine: Bool) -> some View {
        Label(title, systemImage: icon)
            .font(.system(size: 14, weight: .semibold))
            .multilineTextAlignment(.center)
            .lineLimit(oneLine ? 1 : nil)
            .fixedSize(horizontal: oneLine, vertical: true)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            #if os(iOS)
            .frame(minHeight: 44)
            #else
            .frame(minHeight: 34)
            #endif
            .contentShape(Rectangle())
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
