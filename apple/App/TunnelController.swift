import Foundation
#if os(macOS)
import UserNotifications
#endif
import NetworkExtension

/*
 * The app's side of protection: the VPN configuration the system keeps for
 * Shroudly (NETunnelProviderManager), starting and stopping the packet
 * tunnel, and its status as the system reports it.
 *
 * The first Start adds the configuration, which the system asks the user to
 * allow once. "Keep protection on" is the system's on-demand rule: it starts
 * the tunnel again by itself after a restart or a drop, until Stop, which
 * turns the rule off first (or the system would start it again at once).
 *
 * A failure is said once (notice): a start that did not come up, or
 * protection that ended without the user stopping it, either by an error
 * (the tunnel then lets apps connect directly) or by the system, usually for
 * another VPN app.
 */
@MainActor
final class TunnelController: ObservableObject {
    enum Phase { case off, starting, on, stopping }

    @Published private(set) var phase: Phase = .off {
        // Without the tunnel this app's own requests would go straight out.
        didSet { if phase != .on { SiteIcons.shared.open([], own: nil) } }
    }
    @Published private(set) var connectedSince: Date?
    @Published var notice: String?
    // The last way out (Tunnel/TorRoute.swift) while it is not off: its state
    // ("starting", "ready", "failed") and progress, from the stats answer.
    @Published private(set) var lastResort: (state: String, progress: Int)?
    /* A DNS profile or app goes around the tunnel (the engine's dns_around). */
    @Published private(set) var dnsAround = false
    /* A site needs Tor and the user has not said yes yet: its name (issue #77). */
    @Published private(set) var torAsk: String?
    /* ...and the name it was asked for, or, where there is no Tor, the last
     * site no technique opened (SiteWhy). */
    @Published private(set) var torAskHost = ""
    @Published private(set) var shut: String?
    /* Protection's line and card (the B design): blocked sites opened since
     * it came on, and the last one. */
    struct Opened: Equatable { let host: String; let strategy: String; let ms: Int; let at: Date }
    @Published private(set) var opened = 0
    @Published private(set) var lastOpened: Opened?
    /* This copy may not make a VPN at all: signed without Apple's VPN
     * permission (VpnErrors, issue #65). The notice says so, with how to
     * install it properly. */
    @Published private(set) var vpnNotAllowed = false

    private var manager: NETunnelProviderManager?
    private var observer: NSObjectProtocol?
    private var lastStatus: NEVPNStatus = .invalid
    private var userStopped = false
    private let log = SharedLog(name: "app.log")
    private let store = SettingsStore()

    func load() async {
        do {
            let all = try await NETunnelProviderManager.loadAllFromPreferences()
            manager = all.first { ($0.protocolConfiguration as? NETunnelProviderProtocol)?.providerBundleIdentifier == Ids.tunnel }
        } catch {
            log.write("Reading the VPN configuration: \(error.localizedDescription)")
            if VpnErrors.missingPermission(error, reading: true) {
                vpnNotAllowed = true
                notice = tr("appleVpnNotSigned")
                log.write("This copy is signed without the VPN permission (Network Extension): iOS will not ask for it")
            }
        }
        observe()
        lastStatus = manager?.connection.status ?? .invalid
        update(manager?.connection.status ?? .invalid)
        // On when the version before had to be updated (UpdateLock): on again.
        if UpdateLock.wanted, UpdateLock.locked() == nil {
            UpdateLock.wanted = false
            if phase == .off { log.write("Updated: protection starts again"); await start() }
        }
    }

    /* The required update's button (UpdateLock): protection for as long as
     * fetching it may take, if it was on. */
    func updatePressed() async {
        UpdateLock.pressed()
        if UpdateLock.idle || UpdateLock.wanted { await start() }
    }

    func start() async {
        notice = nil
        // A version that must be updated first (UpdateLock): the box says so.
        guard UpdateLock.mayRun() else { return }
        // The tunnel idle for such a one (PacketTunnelProvider.goIdle): begun anew.
        if UpdateLock.idle { await halt() }
        userStopped = false
        let m: NETunnelProviderManager
        do {
            m = try await prepared(keepOn: store.load().keepOn)
        } catch {
            log.write("Saving the VPN configuration: \(error.localizedDescription)")
            if vpnNotAllowed || VpnErrors.missingPermission(error, reading: false) {
                vpnNotAllowed = true
                notice = tr("appleVpnNotSigned")
            } else {
                notice = tr("androidVpnDenied")
            }
            return
        }
        // The tunnel's notices (Tunnel/TorRoute.swift, TorNotice) in the app's
        // words: a DNS profile or app in the way, and (Mac) the last way out.
        AppGroup.defaults.set(tr("dnsAroundApple"), forKey: "dnsAroundText")
        #if os(macOS)
        if store.load().torLastResort {
            AppGroup.defaults.set(tr("torUsedDesktop"), forKey: "torUsedText")
            AppGroup.defaults.set(tr("torAskNotice"), forKey: "torAskText")
            // The Tor bridge store, renewed once a day has passed.
            BridgeStore.renewIfDue(torOn: true)
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
        }
        #endif
        do {
            try m.connection.startVPNTunnel(options: TunnelStart.byApp)
            log.write("Start asked")
        } catch {
            log.write("Start: \(error.localizedDescription)")
            notice = "\(tr("startFailed")): \(error.localizedDescription)"
            Report.fault()
        }
    }

    func stop() async {
        guard let m = manager else { return }
        userStopped = true
        UpdateLock.wanted = false
        notice = nil
        if m.isOnDemandEnabled {
            m.isOnDemandEnabled = false
            try? await m.saveToPreferences()
        }
        m.connection.stopVPNTunnel()
        log.write("Stop asked")
    }

    /* The settings changed: the on-demand rule follows "keep protection on",
     * and a running tunnel is started again when what it runs with changed. */
    func settingsChanged(from old: AppSettings, to new: AppSettings) async {
        guard let m = manager else { return }
        if old.keepOn != new.keepOn, m.isEnabled {
            applyOnDemand(m, keepOn: new.keepOn && phase != .off)
            try? await m.saveToPreferences()
        }
        guard !old.sameTunnel(as: new), phase == .on || phase == .starting else { return }
        log.write("Settings changed: starting protection again")
        await restart()
    }

    /* New remote settings (RemoteConfig): the tunnel again with them, if on. */
    func remoteChanged() async {
        guard phase == .on || phase == .starting else { return }
        log.write("Remote settings: protection starts again with them")
        await restart()
    }

    private func restart() async {
        guard manager != nil else { return }
        await halt()
        await start()
    }

    private func halt() async {
        guard let m = manager else { return }
        userStopped = true
        m.connection.stopVPNTunnel()
        for _ in 0..<50 where m.connection.status != .disconnected && m.connection.status != .invalid {
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
    }

    /* The engine and the tunnel run and the engine answers, as the tunnel says. */
    func healthy() async -> Bool {
        guard phase == .on, let session = manager?.connection as? NETunnelProviderSession else { return false }
        let data: Data? = await withCheckedContinuation { done in
            do {
                try session.sendProviderMessage(Data(ProviderMessage.health.rawValue.utf8)) { done.resume(returning: $0) }
            } catch {
                done.resume(returning: nil)
            }
        }
        guard let data, let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return false }
        return obj["engine"] as? Bool == true && obj["tunnel"] as? Bool == true
    }

    /* "Block ads and trackers" changed: the running tunnel is told (it
     * reads the setting from the app group). Nothing to do while off. */
    func adblockChanged() {
        guard phase == .on, let session = manager?.connection as? NETunnelProviderSession else { return }
        try? session.sendProviderMessage(Data(ProviderMessage.adblock.rawValue.utf8)) { _ in }
    }

    #if os(macOS)
    /* "Scan" under the bridge store, and its stop: by the tunnel while it is
     * on (the app's own connections would end at it), else by the app. */
    func scanBridges(_ on: Bool) async {
        if on && BridgeStore.load().bridges.isEmpty { await BridgeStore.update() }
        if phase == .on, let session = manager?.connection as? NETunnelProviderSession {
            try? session.sendProviderMessage(Data((on ? ProviderMessage.bridgeScan : .bridgeScanStop).rawValue.utf8)) { _ in }
        } else if on {
            await BridgeScan.scan(all: true)
        } else {
            BridgeScan.stop()
        }
    }
    #endif

    /* "Count me in the live total" changed: the running tunnel is told. */
    func countChanged() {
        guard phase == .on, let session = manager?.connection as? NETunnelProviderSession else { return }
        try? session.sendProviderMessage(Data(ProviderMessage.count.rawValue.utf8)) { _ in }
    }

    /* How many are open in each country and city now, for the map's heat;
     * nil while not protected or not counted. */
    func crowd() async -> WorldMap.Crowd? {
        guard phase == .on, let session = manager?.connection as? NETunnelProviderSession else { return nil }
        let data: Data? = await withCheckedContinuation { done in
            do {
                try session.sendProviderMessage(Data(ProviderMessage.map.rawValue.utf8)) { done.resume(returning: $0) }
            } catch {
                done.resume(returning: nil)
            }
        }
        return data.flatMap(WorldMap.Crowd.init(json:))
    }

    /* The engine's counters, while protection is on. */
    func stats() async -> EngineStats? {
        guard phase == .on, let session = manager?.connection as? NETunnelProviderSession else { return nil }
        let data: Data? = await withCheckedContinuation { done in
            do {
                try session.sendProviderMessage(Data(ProviderMessage.stats.rawValue.utf8)) { done.resume(returning: $0) }
            } catch {
                done.resume(returning: nil)
            }
        }
        guard let data, let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { lastResort = nil; dnsAround = false; torAsk = nil; shut = nil; opened = 0; lastOpened = nil; return nil }
        dnsAround = (obj["dnsAround"] as? Bool) == true
        opened = (obj["opened"] as? NSNumber)?.intValue ?? 0
        if let l = obj["lastOpened"] as? [String: Any], let h = l["host"] as? String {
            let o = Opened(host: h, strategy: l["strategy"] as? String ?? "", ms: (l["ms"] as? NSNumber)?.intValue ?? -1,
                           at: Date(timeIntervalSince1970: (l["at"] as? NSNumber)?.doubleValue ?? 0))
            if lastOpened != o { lastOpened = o }
        } else if lastOpened != nil {
            lastOpened = nil
        }
        torAsk = obj["torAsk"] as? String
        torAskHost = obj["torAskHost"] as? String ?? ""
        shut = obj["shut"] as? String
        if let t = obj["lastResort"] as? [String: Any], let st = t["state"] as? String {
            lastResort = (st, (t["progress"] as? NSNumber)?.intValue ?? 0)
        } else {
            lastResort = nil
        }
        guard let s = obj["stats"] as? [String: Any], !s.isEmpty else { return nil }
        return EngineStats(s)
    }

    /* The user's answer to Tor (ContentView's card, issue #77): yes starts
     * it and is kept; no turns the last way out off (Settings turns it on). */
    func answerTor(_ yes: Bool) async {
        torAsk = nil
        if yes {
            // Asked again with the last way out off (TorNotice.askAgainDue):
            // on, and protection started again with it. Read before the yes
            // is kept: with no settings saved yet, the yes alone reads as on.
            let store = SettingsStore()
            let old = store.load()
            AppGroup.defaults.set(true, forKey: "torApproved")
            if !old.torLastResort {
                var new = old
                new.torLastResort = true
                store.save(new)
                await settingsChanged(from: old, to: new)
                return
            }
            guard let session = manager?.connection as? NETunnelProviderSession else { return }
            try? session.sendProviderMessage(Data(ProviderMessage.torYes.rawValue.utf8)) { _ in }
        } else {
            AppGroup.defaults.set(false, forKey: "torApproved")
            AppGroup.defaults.set(Date().timeIntervalSince1970, forKey: "torAskRest") // TorNotice.restKey: asked again after a day
            let store = SettingsStore()
            let old = store.load()
            var new = old
            new.torLastResort = false
            store.save(new)
            await settingsChanged(from: old, to: new)
        }
    }

    /* The Connections list (issue #74), while protection is on. */
    func conns() async -> [ConnRow] {
        guard phase == .on, let session = manager?.connection as? NETunnelProviderSession else { return [] }
        let data: Data? = await withCheckedContinuation { done in
            do {
                try session.sendProviderMessage(Data(ProviderMessage.conns.rawValue.utf8)) { done.resume(returning: $0) }
            } catch {
                done.resume(returning: nil)
            }
        }
        guard let data, let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let rows = obj["rows"] as? [[String: Any]] else { return [] }
        let list = rows.compactMap(ConnRow.init)
        SiteIcons.shared.open(phase == .on ? list : [], own: SettingsStore().load().ownServerLink?.host)
        return list
    }

    /* The blocked names changed (Shared/Conns.swift): the running tunnel
     * gives them to the engine again. */
    /* A site sent through Tor from the Connections list (the Mac): the
     * user's consent to Tor, so the last way out is allowed, and turned on
     * (protection started again with it) if it was off. */
    func torSiteChanged(on: Bool) async {
        if on {
            let store = SettingsStore()
            let old = store.load() // before the yes is kept (answerTor)
            AppGroup.defaults.set(true, forKey: "torApproved")
            if !old.torLastResort {
                var new = old
                new.torLastResort = true
                store.save(new)
                await settingsChanged(from: old, to: new)
                return
            }
        }
        blocksChanged()
    }

    func blocksChanged() {
        guard phase == .on, let session = manager?.connection as? NETunnelProviderSession else { return }
        try? session.sendProviderMessage(Data(ProviderMessage.blocks.rawValue.utf8)) { _ in }
    }

    /* The site lines the tunnel keeps in memory, for "Share logs". */
    func siteLog() async -> [String] {
        guard phase == .on, let session = manager?.connection as? NETunnelProviderSession else { return [] }
        let data: Data? = await withCheckedContinuation { done in
            do {
                try session.sendProviderMessage(Data(ProviderMessage.siteLog.rawValue.utf8)) { done.resume(returning: $0) }
            } catch {
                done.resume(returning: nil)
            }
        }
        guard let data, let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [] }
        return obj["lines"] as? [String] ?? []
    }

    private func prepared(keepOn: Bool) async throws -> NETunnelProviderManager {
        let m = manager ?? NETunnelProviderManager()
        let p = (m.protocolConfiguration as? NETunnelProviderProtocol) ?? NETunnelProviderProtocol()
        p.providerBundleIdentifier = Ids.tunnel
        // What Settings → VPN shows under the name; there is no server.
        p.serverAddress = "Shroudly"
        p.disconnectOnSleep = false
        m.protocolConfiguration = p
        m.localizedDescription = "Shroudly"
        m.isEnabled = true
        applyOnDemand(m, keepOn: keepOn)
        try await m.saveToPreferences()
        // A configuration just saved has to be read back before it can start.
        try await m.loadFromPreferences()
        manager = m
        observe()
        return m
    }

    private func applyOnDemand(_ m: NETunnelProviderManager, keepOn: Bool) {
        let rule = NEOnDemandRuleConnect()
        rule.interfaceTypeMatch = .any
        m.onDemandRules = [rule]
        m.isOnDemandEnabled = keepOn
    }

    private func observe() {
        guard observer == nil else { return }
        observer = NotificationCenter.default.addObserver(forName: .NEVPNStatusDidChange, object: nil, queue: .main) { [weak self] note in
            guard let connection = note.object as? NEVPNConnection else { return }
            Task { @MainActor in
                guard let self, connection === self.manager?.connection else { return }
                self.update(connection.status)
            }
        }
    }

    private func update(_ status: NEVPNStatus) {
        let before = lastStatus
        lastStatus = status
        switch status {
        case .connecting:
            phase = .starting
        case .connected where UpdateLock.idle:
            // Up for the system's sake only: nothing goes through it.
            phase = .off
            connectedSince = nil
            WidgetState.set(on: false)
        case .connected, .reasserting:
            phase = .on
            connectedSince = manager?.connection.connectedDate ?? connectedSince ?? Date()
            notice = nil
            WidgetState.set(on: true, since: connectedSince)
        case .disconnecting:
            phase = .stopping
        default:
            phase = .off
            connectedSince = nil
            opened = 0
            lastOpened = nil
            WidgetState.set(on: false)
            if before != .invalid && before != .disconnected && !userStopped { explainStop(after: before) }
            userStopped = false
        }
    }

    /* Protection ended without Stop: why, as the system tells it. */
    private func explainStop(after before: NEVPNStatus) {
        guard let connection = manager?.connection else { return }
        connection.fetchLastDisconnectError { [weak self] error in
            Task { @MainActor in
                guard let self, self.phase == .off else { return }
                // Ended because it must be updated first: the box says so.
                if UpdateLock.locked() != nil { self.log.write("Protection ended: this version must be updated first"); return }
                let detail = error.map { ": \($0.localizedDescription)" } ?? ""
                self.log.write("Protection ended\(detail)")
                // Ended with an error (not the user switching the VPN off in
                // the system's settings): Shroudly's own trouble, a report
                // is offered for a day (Report.offered).
                if error != nil { Report.fault() }
                if before == .connecting {
                    self.notice = "\(tr("startFailed"))\(detail)"
                } else {
                    self.notice = error == nil ? tr("appleVpnRevoked") : tr("androidProtectionLost")
                }
            }
        }
    }
}
