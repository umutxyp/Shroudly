import SwiftUI

/* About: the version, who makes it, open source, the privacy policy and
 * "Share logs". As in the Google Play copy, the source code is linked, not
 * the downloads of other platforms. */
struct AboutView: View {
    // The logo chosen in Settings.
    @AppStorage(Logos.key) private var logo = "classic"
    static let notices = Bundle.main.url(forResource: "Notices", withExtension: "txt")
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""

    @EnvironmentObject private var controller: TunnelController
    @State private var logs = ""
    #if !os(tvOS)
    @ObservedObject private var snowflake = Snowflake.shared
    @AppStorage(Snowflake.key) private var snowflakeOn = false
    #endif

    var body: some View {
        Form {
            #if !os(tvOS)
            // Apple TV shows it beside the list (TVPage).
            Section {
                HStack(spacing: 14) {
                    Image(Logos.picture(logo))
                        .resizable()
                        .frame(width: 56, height: 56)
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Shroudly").font(.headline)
                        Text(tr("versionLabel", ["version": Diagnostics.version])).font(.footnote).foregroundStyle(Theme.secondaryText)
                        Text(tr("madeBy")).font(.footnote).foregroundStyle(Theme.secondaryText)
                    }
                }
            }
            #endif
            Section {
                #if !os(tvOS)
                Text(tr("openSourceDesc")).font(.footnote).foregroundStyle(Theme.secondaryText)
                #endif
                WebLink(url: Ids.repoURL) { Label(tr("linkSourceCode"), systemImage: "chevron.left.forwardslash.chevron.right") }
                WebLink(url: Ids.privacyURL) { Label(tr("androidPrivacyPolicy"), systemImage: "hand.raised") }
                WebLink(url: Ids.releasesURL) { Label(tr("linkReleases"), systemImage: "doc.text") }
                // Who makes it: Codeshare's own site.
                if let site = URL(string: "https://codeshare.me") {
                    WebLink(url: site) { Label(tr("linkWebsite"), systemImage: "globe") }
                }
                // The licences of what is built in (Notices.txt, as Android's res/raw/notices.txt).
                NavigationLink {
                    ScrollView {
                        Text(Self.notices)
                            .font(.caption.monospaced())
                            .foregroundStyle(Theme.secondaryText)
                            #if !os(tvOS)
                            .textSelection(.enabled)
                            #endif
                            .padding()
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .background(Theme.background)
                    .navigationTitle(tr("openSourceTitle"))
                } label: {
                    Label(tr("openSourceTitle"), systemImage: "doc.plaintext")
                }
            } header: {
                Text(tr("openSourceTitle"))
            } footer: {
                // Apple TV: words under the list, not a row the remote stops on.
                #if os(tvOS)
                Text(tr("openSourceDesc"))
                #endif
            }
            // Help people in censored countries: an app made for it, which
            // keeps running on its own (Psiphon's Conduit).
            // Not where Tor itself is blocked: the user there needs the help.
            if !HelpNudge.torBlockedHere() {
            Section {
                #if !os(tvOS)
                // Shroudly itself (Snowflake.swift), while it runs: not in
                // the store copy (Distribution.snowflake).
                if Distribution.snowflake {
                Toggle(isOn: Binding(get: { snowflakeOn }, set: { on in
                    snowflakeOn = on
                    snowflake.sync(active: on)
                })) {
                    Labelled(title: tr("snowflakeDevice"), detail: tr("snowflakeWhenApple"))
                }
                if let line = snowflake.line {
                    Text(line).font(.footnote).foregroundStyle(snowflake.state == .unreachable ? Theme.warn : Theme.secondaryText)
                }
                Text(tr("snowflakeHow")).font(.footnote).foregroundStyle(Theme.secondaryText)
                }
                Text(tr("helpOthersBodyConduit")).font(.footnote).foregroundStyle(Theme.secondaryText)
                #endif
                WebLink(url: HelpOthers.conduitURL(language: Bundle.main.preferredLocalizations.first ?? "en")) {
                    Label(tr("helpOthersConduit"), systemImage: "person.2.wave.2")
                }
                #if os(tvOS)
                // A row the remote can reach: as the list's footer it sat
                // below the last thing that takes the focus, cut off and
                // never scrolled into view.
                Text(tr("helpOthersBodyConduit"))
                    .font(.system(size: 25))
                    .foregroundStyle(Theme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
                    .focusable()
                #endif
            } header: {
                Text(tr("helpOthers"))
            }
            }
            #if !os(tvOS)
            Section {
                #if os(iOS)
                // iPhone and iPad: the Logs page (not a tab of its own there).
                NavigationLink { LogsView().background(Theme.background).navigationTitle(tr("navLogs")) } label: {
                    Label(tr("navLogs"), systemImage: "list.bullet.rectangle")
                }
                #endif
                ShareLink(item: logs.isEmpty ? Diagnostics.header() : logs) {
                    Label(tr("androidShareLogs"), systemImage: "square.and.arrow.up")
                }
            }
            #endif
        }
        .formStyle(.grouped)
        .listBackgroundHidden()
        .background(Theme.background)
        .task { logs = await Diagnostics.text(sites: controller.siteLog()) }
        #if !os(tvOS)
        .onAppear { snowflake.sync(active: snowflakeOn) }
        #endif
    }
}

/* Follow Shroudly: Codeshare's accounts, then its developer's. The same list
 * as the desktop's (components/follow.json, tests/net/follow.test.js) and
 * Android's (FollowActivity). On Apple TV, which opens no links, each shows
 * its address to open on a phone or computer (WebLink). */
struct FollowView: View {
    struct Account: Identifiable {
        let name: String
        let handle: String
        let url: String
        var id: String { url }
    }

    static let codeshare: [Account] = [
        Account(name: "Instagram", handle: "@codeshareme", url: "https://instagram.com/codeshareme"),
        Account(name: "X", handle: "@codeshareme", url: "https://x.com/codeshareme"),
        Account(name: "Discord", handle: "Codeshare", url: "https://discord.gg/BhdgVfsFVC"),
        Account(name: "LinkedIn", handle: "codeshareme", url: "https://www.linkedin.com/company/codeshareme"),
        Account(name: "Facebook", handle: "codeshareme", url: "https://www.facebook.com/codeshareme"),
        Account(name: "GitHub", handle: "codeshareme", url: "https://github.com/codeshareme"),
        Account(name: "codeshare.me", handle: "codeshare.me", url: "https://codeshare.me"),
    ]
    static let developer: [Account] = [
        Account(name: "Instagram", handle: "@umutxyp", url: "https://instagram.com/umutxyp"),
        Account(name: "YouTube", handle: "@umutxyp", url: "https://youtube.com/@umutxyp"),
        Account(name: "TikTok", handle: "@umutxyp", url: "https://tiktok.com/@umutxyp"),
        Account(name: "X", handle: "@devbayraktar", url: "https://x.com/devbayraktar"),
        Account(name: "Telegram", handle: "@umutxyp", url: "https://t.me/umutxyp"),
        Account(name: "GitHub", handle: "umutxyp", url: "https://github.com/umutxyp"),
        Account(name: "LinkedIn", handle: "umutxyp", url: "https://linkedin.com/in/umutxyp"),
        Account(name: "Facebook", handle: "umutxyp", url: "https://facebook.com/umutxyp"),
    ]

    var body: some View {
        #if os(tvOS)
        // What it is and how to open them are beside the list (TVPage).
        Form {
            // The developer's first: news, new versions and urgent notices go there.
            Section(tr("followDeveloper")) { rows(Self.developer) }
            Section(tr("followCodeshare")) { rows(Self.codeshare) }
        }
        #else
        // As the desktop's (components/InfoPanel.js): one card, its title and
        // words, then each list two by two.
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Label(tr("followTitle"), systemImage: "heart")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Theme.text)
                Text(tr("followDesc"))
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
                Text(tr("followDeveloper"))
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(Theme.faintText)
                    .padding(.top, 2)
                tiles(Self.developer)
                Text(tr("followCodeshare"))
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(Theme.faintText)
                    .padding(.top, 2)
                tiles(Self.codeshare)
            }
            .padding(16)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: Theme.radius))
            .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.line, lineWidth: 1))
            .frame(maxWidth: 560)
            .padding(16)
            .frame(maxWidth: .infinity)
        }
        .macScrollBarHidden()
        #endif
    }

    #if !os(tvOS)
    private func tiles(_ list: [Account]) -> some View {
        LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
            ForEach(list) { a in
                if let u = URL(string: a.url) {
                    Link(destination: u) {
                        HStack(alignment: .top) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(a.name).font(.system(size: 13.5, weight: .medium)).foregroundStyle(Theme.text)
                                Text(a.handle).font(.system(size: 12)).foregroundStyle(Theme.faintText)
                            }
                            .lineLimit(1)
                            Spacer(minLength: 4)
                            Image(systemName: "arrow.up.right.square")
                                .font(.system(size: 13))
                                .foregroundStyle(Theme.faintText)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Theme.background.opacity(0.6), in: RoundedRectangle(cornerRadius: Theme.radiusSmall))
                        .overlay(RoundedRectangle(cornerRadius: Theme.radiusSmall).stroke(Theme.line, lineWidth: 1))
                        .contentShape(RoundedRectangle(cornerRadius: Theme.radiusSmall))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }
    #endif

    @ViewBuilder private func rows(_ list: [Account]) -> some View {
        ForEach(list) { a in
            if let u = URL(string: a.url) {
                WebLink(url: u) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(a.name)
                        #if !os(tvOS)
                        Text(a.handle).font(.caption).foregroundStyle(Theme.secondaryText)
                        #endif
                    }
                }
            }
        }
    }
}
