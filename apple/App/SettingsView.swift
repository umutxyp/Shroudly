import SwiftUI
#if os(iOS)
import UIKit
#endif

/* Settings: the technique, QUIC and IPv6 off, keeping protection on, your
 * own server, and the language (the system's own setting). A change that the
 * tunnel runs with starts protection again, if it is on. */
struct SettingsView: View {
    @EnvironmentObject private var controller: TunnelController
    @State private var settings = SettingsStore().load()
    // What is typed and not applied yet stays while another page is looked
    // at (Drafts.swift); so does the tab open here.
    @ObservedObject private var drafts = Drafts.shared
    // "Your own server": what is being typed, why it cannot be used.
    private var draft: String { get { drafts.server } nonmutating set { drafts.server = newValue } }
    @State private var serverError: String?
    @FocusState private var editingServer: Bool
    // "Block ads and trackers" and its exceptions (AdBlock.swift): told to
    // the running engine at once, no restart.
    @AppStorage(AdBlock.Key.on, store: AppGroup.defaults) private var adBlock = false
    private var allowText: String { get { drafts.allow } nonmutating set { drafts.allow = newValue } }
    // Only the listed sites through Shroudly's ways (Shared/Conns.swift).
    @State private var onlyMode = Conns.onlyMode()
    @State private var onlyText = AppGroup.defaults.string(forKey: Conns.onlyKey) ?? ""
    // "Count me in the live total" (Shared/OnlineCount.swift): on by default.
    @AppStorage(OnlineCount.key, store: AppGroup.defaults) private var countMe = true
    // "DNS server": the kind and address being typed, and the test's result.
    private var dnsKind: String { drafts.dnsKind }
    private var dnsText: String { get { drafts.dnsServer } nonmutating set { drafts.dnsServer = newValue } }
    @State private var dnsStrict = SettingsStore().load().dnsStrict
    @State private var dnsResult: (ok: Bool, text: String)?
    @State private var dnsTesting = false
    /* iPhone and iPad: About and Follow as rows under the title (the tabs
     * at the bottom are the desktop's narrow window's five). */
    let more: Bool

    init(more: Bool = false) {
        self.more = more
    }

    #if !os(tvOS)
    // The desktop's four tabs of Settings (components/SettingsPanel.js).
    enum Group: CaseIterable { case general, connection, sharing, app
        var title: String {
            switch self {
            case .general: return tr("tabGeneral")
            case .connection: return tr("tabConnection")
            case .sharing: return tr("tabSharing")
            case .app: return tr("tabApp")
            }
        }
    }
    private var group: Group { get { drafts.group } nonmutating set { drafts.group = newValue } }
    #else
    enum Group { case general, connection, sharing, app }
    #endif

    /* Apple TV: every section on one page, for the remote. */
    private func show(_ g: Group) -> Bool {
        #if os(tvOS)
        return true
        #else
        return group == g
        #endif
    }

    #if !os(tvOS)
    /* About and Follow, side by side, each opening its page. */
    private var moreRows: some View {
        HStack(spacing: 10) {
            NavigationLink {
                AboutView().pageWidth()
                    .onPage()
                    .navigationTitle(tr("navInfo"))
            } label: { moreLabel(tr("navInfo"), "info.circle") }
            NavigationLink {
                FollowView().pageWidth()
                    .onPage()
                    .navigationTitle(tr("navFollow"))
            } label: { moreLabel(tr("navFollow"), "person.2") }
        }
        .buttonStyle(.plain)
    }

    private func moreLabel(_ title: String, _ symbol: String) -> some View {
        Label { Text(title).foregroundStyle(Theme.text) } icon: { Image(systemName: symbol).foregroundStyle(Theme.accent) }
            .font(.system(size: 15, weight: .medium))
            .frame(maxWidth: .infinity, minHeight: 46)
            .panel(11, rim: Theme.lineStrong)
            .contentShape(Rectangle())
    }
    #endif

    var body: some View {
        #if os(tvOS)
        form
        #else
        VStack(alignment: .leading, spacing: 0) {
            Text(tr("navSettings"))
                .font(.system(size: 30, weight: .bold))
                .foregroundStyle(Theme.text)
                .accessibilityAddTraits(.isHeader)
                .padding(.horizontal, 20)
                .padding(.top, 14)
            if more { moreRows.padding(.horizontal, 16).padding(.top, 10) }
            groupBar
                .padding(.top, 8)
            form
        }
        #endif
    }

    #if !os(tvOS)
    /* The B design's tabs: the names in a row, the chosen one in the text
     * colour with a line in the accent under it, a fine line under the row;
     * sideways when they do not fit. */
    private var groupBar: some View {
        VStack(spacing: 0) {
            ScrollView(.horizontal) {
                HStack(spacing: 22) { ForEach(Group.allCases, id: \.self) { groupButton($0) } }
                    .padding(.horizontal, 20)
            }
            .scrollIndicators(.never)
            Rectangle().fill(Theme.line).frame(height: 1)
        }
    }

    private func groupButton(_ g: Group) -> some View {
        Button { group = g } label: {
            Text(g.title)
                .font(.system(size: 14, weight: group == g ? .semibold : .regular))
                .lineLimit(1)
                .fixedSize()
                .foregroundStyle(group == g ? Theme.text : Theme.secondaryText)
                .padding(.vertical, 11)
                .overlay(alignment: .bottom) {
                    Rectangle().fill(Theme.accent).frame(height: 2).opacity(group == g ? 1 : 0)
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(group == g ? .isSelected : [])
    }
    #endif

    private func saveOnly() {
        Conns.setOnly(mode: onlyMode, text: onlyText)
        controller.blocksChanged()
    }

    private var form: some View {
        Form {
        SwiftUI.Group {
            if show(.connection) {
            Section {
                Picker(tr("strategy"), selection: $settings.strategyId) {
                    ForEach(Strategies.all, id: \.id) { s in
                        Text(tr(s.labelKey)).tag(s.id)
                    }
                }
            }
            }
            if show(.app) {
            Section(tr("theme")) {
                ThemePicker()
                #if os(tvOS)
                // Apple TV has no accent section: Liquid glass with the look.
                GlassToggle()
                #endif
            }
            #if !os(tvOS)
            Section(tr("accentColour")) {
                AccentPicker()
                GlassToggle()
            }
            Section(tr("logoChoice")) {
                LogoPicker()
            }
            #endif
            }
            if show(.connection) {
            Section(tr("androidNetworkSection")) {
                Toggle(isOn: $settings.quicOff) {
                    Labelled(title: tr("androidQuicOff"), detail: tr("androidQuicOffDesc"))
                }
                Toggle(isOn: $settings.ipv6Off) {
                    Labelled(title: tr("androidIpv6Off"), detail: tr("androidIpv6OffDesc"))
                }
                Toggle(isOn: $settings.keepOn) {
                    Labelled(title: tr("appleKeepOn"), detail: tr("appleKeepOnDesc"))
                }
                // The last way out (Tunnel/TorRoute.swift): the Mac only
                // (iOS ends a tunnel that big; Apple TV has no Tor).
                #if os(macOS)
                // Off (the default): Shroudly as the Mac's proxy, as the
                // desktop app from GitHub (AppSettings.proxyOnly).
                Toggle(isOn: $settings.macAllApps) {
                    Labelled(title: tr("macAllApps"), detail: tr("macAllAppsDesc"))
                }
                Toggle(isOn: $settings.torLastResort) {
                    Labelled(title: tr("lastResort"), detail: settings.ownServer.isEmpty ? "\(tr("lastResortDesc")) \(tr("lastResortAsks"))" : tr("lastResortOwnServer"))
                }
                if settings.torLastResort && settings.ownServer.isEmpty {
                    BridgeStoreRow()
                }
                #endif
            }
            }
            if show(.app) {
            Section {
                Toggle(isOn: $countMe) {
                    Labelled(title: tr("shareOnlineCount"), detail: tr("shareOnlineCountDesc"))
                }
                .onChange(of: countMe) { _ in controller.countChanged() }
            }
            }
            #if !os(tvOS)
            if show(.connection) {
            // Which sites Shroudly works on: all, or only the listed ones,
            // every other going out as it is (the desktop's "Only listed
            // sites"); into the running tunnel at once.
            Section {
                Toggle(isOn: $onlyMode) {
                    Labelled(title: tr("routeListed"), detail: onlyMode ? tr("routeListedDesc") : tr("routeAllDesc"))
                }
                .onChange(of: onlyMode) { _ in saveOnly() }
                if onlyMode {
                    TextEditor(text: $onlyText)
                        .font(.system(size: 13, design: .monospaced))
                        .frame(minHeight: 110)
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        #endif
                        .onChange(of: onlyText) { _ in saveOnly() }
                    Text(tr("siteListHint")).font(.footnote).foregroundStyle(Theme.secondaryText)
                }
            } header: {
                Text(tr("siteListLabel"))
            }
            }
            #endif
            if show(.connection) {
            Section {
                Toggle(isOn: $adBlock) {
                    Labelled(title: tr("adBlock"), detail: tr("adBlockDesc"))
                }
                .onChange(of: adBlock) { _ in controller.adblockChanged() }
                if adBlock {
                    #if os(tvOS)
                    TextField(tr("adBlockAllow"), text: $drafts.allow)
                        .onSubmit { saveAllow() }
                    #else
                    VStack(alignment: .leading, spacing: 6) {
                        Text(tr("adBlockAllow"))
                        Text(tr("adBlockAllowDesc"))
                            .font(.footnote)
                            .foregroundStyle(Theme.secondaryText)
                            .fixedSize(horizontal: false, vertical: true)
                        TextEditor(text: $drafts.allow)
                            .font(.callout.monospaced())
                            .frame(minHeight: 70)
                            .scrollContentBackground(.hidden)
                            .autocorrectionDisabled()
                            #if os(iOS)
                            .textInputAutocapitalization(.never)
                            .keyboardType(.URL)
                            #endif
                    }
                    Button(tr("dnsServerUse")) { saveAllow() }
                        .disabled(AdBlock.clean(allowText.components(separatedBy: CharacterSet(charactersIn: " \t\n\r,"))) == AdBlock.allow())
                    #endif
                }
            }
            }
            if show(.connection) {
            Section {
                Text(tr("dnsServerDesc"))
                    .font(.footnote)
                    .foregroundStyle(Theme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
                Picker(tr("dnsServer"), selection: $drafts.dnsKind) {
                    Text(tr("dnsServerAuto")).tag("auto")
                    Text(tr("dnsKindDoh")).tag("doh")
                    Text(tr("dnsKindDot")).tag("dot")
                    Text(tr("dnsKindTcp")).tag("tcp")
                    Text(tr("dnsKindUdp")).tag("udp")
                }
                .onChange(of: dnsKind) { k in
                    dnsResult = nil
                    if k == "auto" { settings.dnsKind = "auto"; settings.dnsServer = ""; dnsText = "" }
                }
                if dnsKind != "auto" {
                    TextField(CustomDns.examples[dnsKind] ?? "", text: $drafts.dnsServer)
                        .font(.callout.monospaced())
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        .keyboardType(.URL)
                        #endif
                        .onSubmit { Task { await useDns(anyway: false) } }
                    Toggle(isOn: $dnsStrict) {
                        Labelled(title: tr("dnsServerStrict"), detail: tr("dnsServerStrictDesc"))
                    }
                    .onChange(of: dnsStrict) { on in
                        // The server in use: alone or not, at once.
                        if settings.dnsKind == dnsKind && !settings.dnsServer.isEmpty { settings.dnsStrict = on }
                    }
                    HStack {
                        Button(tr("dnsServerUse")) { Task { await useDns(anyway: false) } }
                            .disabled(dnsTesting || dnsText.trimmingCharacters(in: .whitespaces).isEmpty)
                        if dnsTesting { ProgressView().controlSize(.small) }
                        if dnsResult?.ok == false {
                            Spacer()
                            Button(tr("dnsServerUseAnyway")) { Task { await useDns(anyway: true) } }
                        }
                    }
                    if let r = dnsResult {
                        Text(r.text)
                            .font(.footnote)
                            .foregroundStyle(r.ok ? Theme.secondaryText : Theme.warn)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            } header: {
                Text(tr("dnsServer"))
            }
            }
            if show(.sharing) {
            Section {
                Text(tr("ownServerDesc"))
                    .font(.footnote)
                    .foregroundStyle(Theme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
                // The saved link with its password covered while it is not
                // being edited: the screen may be seen by others.
                TextField("socks5://… · ss://…", text: Binding(
                    get: { editingServer || settings.ownServer.isEmpty ? draft : OwnServer.masked(settings.ownServer) },
                    set: { draft = $0; serverError = nil }))
                    .focused($editingServer)
                    .font(.callout.monospaced())
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    .keyboardType(.URL)
                    #endif
                    .onSubmit { useServer() }
                    .onChange(of: editingServer) { on in
                        if on && draft.isEmpty { draft = settings.ownServer }
                    }
                Button(tr("dnsServerUse")) { useServer() }
                    .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || draft == settings.ownServer)
                if let serverError {
                    Text(serverError)
                        .font(.footnote)
                        .foregroundStyle(Theme.warn)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let link = settings.ownServerLink {
                    Text(tr("ownServerInUse", ["server": OwnServer.describe(link)]))
                        .font(.footnote)
                    Button(tr("ownServerOff"), role: .destructive) {
                        settings.ownServer = ""
                        draft = ""
                        serverError = nil
                        editingServer = false
                    }
                }
                // The others kept (issue #114): used again with a tap, or removed.
                let others = settings.ownServers.filter { $0 != settings.ownServer }
                if !others.isEmpty {
                    Text(tr("ownServerSaved"))
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.secondaryText)
                    ForEach(others, id: \.self) { l in
                        HStack {
                            Text(OwnServer.parse(l).link.map { OwnServer.describe($0) } ?? OwnServer.masked(l))
                                .font(.callout.monospaced())
                                .lineLimit(2)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            Button(tr("ownServerUseThis")) {
                                settings.useOwnServer(l)
                                draft = ""
                                serverError = nil
                                editingServer = false
                            }
                            .buttonStyle(.borderless)
                            Button(tr("ownServerRemove"), role: .destructive) { settings.removeOwnServer(l) }
                                .buttonStyle(.borderless)
                        }
                    }
                }
            } header: {
                Text(tr("ownServer"))
            }
            }
            if show(.general) {
            Section(tr("language")) {
                Labelled(title: tr("languageSystem"), detail: tr("appleLanguageDesc"))
                #if os(iOS)
                Button(tr("appleOpenSettings")) {
                    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                }
                #endif
            }
            }
        }
        .glassRows()
        }
        .formStyle(.grouped)
        .topRoom(14)
        .listBackgroundHidden()
        .onChange(of: settings) { new in
            let store = SettingsStore()
            let old = store.load()
            guard old != new else { return }
            // The Tor toggle turned on by hand is the user's yes to it (issue #77).
            if old.torLastResort != new.torLastResort { AppGroup.defaults.set(new.torLastResort, forKey: "torApproved") }
            if old.torLastResort && !new.torLastResort { AppGroup.defaults.set(Date().timeIntervalSince1970, forKey: "torAskRest") }
            store.save(new)
            Task { await controller.settingsChanged(from: old, to: new) }
        }
    }
}

extension SettingsView {
    /* The server typed, asked for example.com (by the system's lookup for
     * its name: the app is not the tunnel); used when it answers, or anyway. */
    private func useDns(anyway: Bool) async {
        let p = CustomDns.parse(dnsKind, dnsText)
        guard let spec = p.spec else {
            dnsResult = (false, tr(CustomDns.errorKey(p.error ?? "url"), ["example": CustomDns.examples[dnsKind] ?? ""]))
            return
        }
        if !anyway {
            dnsTesting = true
            defer { dnsTesting = false }
            let c = CustomDnsClient(spec, bootstrap: { name in await Self.systemLookup(name) })
            let began = Date()
            do {
                let a = try await c.query(Dns.query("example.com", type: 1, id: UInt16.random(in: 1...0xfffe)))
                let ms = Int(Date().timeIntervalSince(began) * 1000)
                dnsResult = (true, tr("dnsServerOk", ["ms": String(ms), "address": Dns.addressesV4(a).first ?? "–"]))
            } catch {
                dnsResult = (false, tr("dnsServerFails", ["error": error.localizedDescription]))
                return
            }
        }
        settings.dnsKind = dnsKind
        settings.dnsServer = dnsText.trimmingCharacters(in: .whitespacesAndNewlines)
        settings.dnsStrict = dnsStrict
    }

    private static func systemLookup(_ name: String) async -> String? {
        await withCheckedContinuation { k in
            DispatchQueue.global().async {
                var hints = addrinfo(ai_flags: 0, ai_family: AF_INET, ai_socktype: SOCK_STREAM, ai_protocol: 0, ai_addrlen: 0, ai_canonname: nil, ai_addr: nil, ai_next: nil)
                var res: UnsafeMutablePointer<addrinfo>?
                guard getaddrinfo(name, nil, &hints, &res) == 0, let r = res else { return k.resume(returning: nil) }
                defer { freeaddrinfo(res) }
                var buf = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
                let ok = r.pointee.ai_addr.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { sin in
                    var a = sin.pointee.sin_addr
                    return inet_ntop(AF_INET, &a, &buf, socklen_t(INET_ADDRSTRLEN)) != nil
                }
                k.resume(returning: ok ? String(cString: buf) : nil)
            }
        }
    }

    /* The exceptions as typed, cleaned, kept and told to the engine. */
    private func saveAllow() {
        allowText = AdBlock.setAllow(allowText).joined(separator: "\n")
        controller.adblockChanged()
    }

    /* The link typed, used when it is one Shroudly can use; else why not. */
    private func useServer() {
        let typed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let p = OwnServer.parse(typed)
        if let error = p.error {
            serverError = OwnServer.errorText(error, method: p.method, what: p.what)
            return
        }
        serverError = nil
        settings.useOwnServer(typed)
        draft = ""
        editingServer = false
    }
}

#if os(macOS)
/* The Tor bridge store (Shared/BridgeStore.swift), under the last way out:
 * each kind's count, when they were renewed, Update, and Scan (which of
 * them answer on this network, Shared/BridgeScan.swift). */
struct BridgeStoreRow: View {
    @EnvironmentObject private var controller: TunnelController
    @State private var scan = BridgeScan.Info()
    private let tick = Timer.publish(every: 1, on: .main, in: .common).autoconnect()
    @State private var at: Date?
    @State private var counts: [String: Int] = [:]
    @State private var failed = false
    @State private var busy = false

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(tr("torBridgeStore"))
                Text(tr("torBridgeStoreDesc")).font(.caption).foregroundStyle(.secondary)
                let shown = ["obfs4", "webtunnel", "vanilla", "snowflake", "meek"].filter { (counts[$0] ?? 0) > 0 }
                if !shown.isEmpty {
                    Text(shown.map { "\((counts[$0] ?? 0).formatted(.number)) \($0)" }.joined(separator: " · "))
                        .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                        .environment(\.layoutDirection, .leftToRight)
                }
                Text(line).font(.caption).foregroundStyle(failed ? Color.orange : .secondary)
                if let s = scanLine { Text(s).font(.caption).foregroundStyle(.secondary) }
            }
            Spacer(minLength: 8)
            Button(scan.scanning ? tr("torBridgeScanStop") : tr("torBridgeScan")) {
                let on = !scan.scanning
                scan.scanning = on
                Task { await controller.scanBridges(on); reload() }
            }
            .disabled(busy)
            Button {
                busy = true
                Task {
                    await BridgeStore.update()
                    await MainActor.run { busy = false; reload() }
                }
            } label: {
                if busy { ProgressView().controlSize(.small) } else { Text(tr("torBridgeStoreUpdate")) }
            }
            .disabled(busy || scan.scanning)
            .accessibilityLabel(busy ? tr("torBridgeStoreUpdating") : tr("torBridgeStoreUpdate"))
        }
        .onAppear { reload() }
        // Its count each second; the tunnel's scan ends by itself.
        .onReceive(tick) { _ in if scan.scanning { scan = BridgeScan.info() } }
    }

    private var scanLine: String? {
        if scan.scanning { return tr("torBridgeScanning", ["done": scan.done.formatted(.number), "total": scan.total.formatted(.number)]) }
        if scan.tried == 0 { return nil }
        return scan.good > 0 ? tr("torBridgeScanDone", ["good": scan.good.formatted(.number), "total": scan.tried.formatted(.number)]) : tr("torBridgeScanNone")
    }

    private var line: String {
        if busy { return tr("torBridgeStoreUpdating") }
        if failed { return tr("torBridgeStoreFailed") }
        if let at { return tr("torBridgeStoreUpdated", ["time": at.formatted(.relative(presentation: .named))]) }
        return tr("torBridgeStoreNever")
    }

    private func reload() {
        let s = BridgeStore.load()
        at = s.at
        counts = BridgeStore.counts(s.bridges)
        failed = BridgeStore.failed
        scan = BridgeScan.info()
    }
}
#endif

struct Labelled: View {
    let title: String
    let detail: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
            Text(detail)
                .font(.footnote)
                .foregroundStyle(Theme.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.vertical, 2)
    }
}
