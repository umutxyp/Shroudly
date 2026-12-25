import Foundation
import Network

/*
 * What the main screen says beside "Protected", while protection is on and
 * the app is open:
 *  - your own server not working: the tunnel says so (OwnServer.Down, from
 *    the engine), shown for 90 seconds after it last did, as on the desktop;
 *  - only this country's network working (NationalNet): looked at once a
 *    minute at most; the country is kept (HelpNudge asks no one there);
 *  - working through your own server: the address sites see (issue #66),
 *    looked at every ten minutes, a minute after a look that got nothing.
 */
@MainActor
final class NetworkWatch: ObservableObject {
    struct Down: Equatable {
        let server: String
        let why: String
    }

    @Published private(set) var ownServerDown: Down?
    @Published private(set) var national: String?
    @Published private(set) var exit: String?
    /* The own server's country, for the map's line to it. */
    @Published private(set) var exitCc: String?
    /* Where the device is (the map, the card under it): the country of the
     * address sites see while no server of the user's own carries the
     * traffic, looked at every half hour while protected, and kept for when
     * it is off; until then the region set on the device. */
    @Published private(set) var home: String? = UserDefaults.standard.string(forKey: NetworkWatch.homeKey) ?? Locale.current.region?.identifier
    static let homeKey = "mapHome"
    /* This device's own city there, for the map's dot (OnlineCount.place:
     * the live count's answer, kept by the tunnel), or nil. */
    @Published private(set) var place: OnlineCount.Place? = OnlineCount.place()
    private var homeAt = Date.distantPast
    /* The network underneath, for the top of Protection (the B design):
     * "wifi", "cellular" or "wired"; nil when none or another kind. */
    @Published private(set) var kind: String?
    private let path = NWPathMonitor()
    private var nationalAt = Date.distantPast
    private var exitAt = Date.distantPast
    /* Debug builds: a warning shown as if protection were on, for
     * screenshots (-ShroudlyScreen warn-server | warn-national). */
    private(set) var preview = false

    init() {
        path.pathUpdateHandler = { [weak self] p in
            let types = p.availableInterfaces.map(\.type)
            let k: String? = types.contains(.wifi) ? "wifi" : types.contains(.cellular) ? "cellular" : types.contains(.wiredEthernet) ? "wired" : nil
            Task { @MainActor [weak self] in if self?.kind != k { self?.kind = k } }
        }
        path.start(queue: DispatchQueue(label: "shroudly.netkind"))
        #if DEBUG
        switch UserDefaults.standard.string(forKey: "ShroudlyScreen") {
        case "warn-server": ownServerDown = Down(server: "SOCKS5 203.0.113.5:1080", why: "noAnswer"); preview = true
        case "warn-national": national = "IR"; preview = true
        case "exit": exit = "203.0.113.7 · 🇩🇪 Germany"; exitCc = "DE"; home = "TR"; place = Self.sample; preview = true
        case "help", "whatsnew", "on": preview = true; home = "TR"; place = Self.sample; SiteHistory.shared.seedPreview()
        default: break
        }
        #endif
    }

    #if DEBUG
    private static let sample = OnlineCount.Place(cc: "TR", city: "İzmir", lat: 38.42, lon: 27.14)
    #endif

    deinit { path.cancel() }

    func refresh(protected: Bool) async {
        if preview { return }
        let p = OnlineCount.place()
        if p != place { place = p }
        guard protected else {
            ownServerDown = nil
            national = nil
            nationalAt = .distantPast
            exit = nil
            exitCc = nil
            exitAt = .distantPast
            homeAt = .distantPast
            return
        }
        let d = AppGroup.defaults
        let at = d.double(forKey: OwnServer.Down.at)
        if at > 0, Date().timeIntervalSince1970 - at < OwnServer.Down.shownFor, let why = d.string(forKey: OwnServer.Down.why) {
            ownServerDown = Down(server: d.string(forKey: OwnServer.Down.server) ?? "", why: why)
        } else {
            ownServerDown = nil
        }
        if Date().timeIntervalSince(nationalAt) >= 60 {
            nationalAt = Date()
            national = await NationalNet.check()
            if let national { UserDefaults.standard.set(national, forKey: HelpNudge.homeCountryKey) }
        }
        if SettingsStore().load().ownServer.isEmpty || ownServerDown != nil {
            exit = nil
            exitCc = nil
            exitAt = .distantPast
            // No server of the user's own: the address sites see is the
            // device's, and its country is where the device is.
            if national == nil, Date().timeIntervalSince(homeAt) >= (homeAt == .distantPast ? 0 : 1800) {
                homeAt = Date()
                if let cc = await OwnServer.trace()?.cc {
                    home = cc
                    UserDefaults.standard.set(cc, forKey: Self.homeKey)
                    // For the live count's map (2.7.16): the tunnel sends it with its ping.
                    AppGroup.defaults.set(cc, forKey: OnlineCount.countryKey)
                }
            }
        } else if Date().timeIntervalSince(exitAt) >= (exit == nil ? 60 : 600) {
            exitAt = Date()
            let t = await OwnServer.trace()
            exit = t.map { OwnServer.withPlace($0.ip, $0.cc) }
            exitCc = t?.cc
        }
    }
}
