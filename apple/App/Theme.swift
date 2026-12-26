import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/* The desktop app's colours (app/globals.css), as the Android app's
 * (res/values, values-night): each one a light and a dark value, taken from
 * the look in use: the system's, or the one picked in Settings (Look). */
enum Theme {
    static let background = pair(0xF3F6FB, 0x0B101B)
    static let card = pair(0xFFFFFF, 0x111727)
    /* The chosen accent (Settings, Accent.swift); sky by default. */
    static var accent: Color { Accent.current }
    static var accentSolid: Color { Accent.solid }
    static let off = Color(white: 0.35)
    static let secondaryText = pair(0x46536B, 0x9AA3B5)
    // Text, its quieter shades, lines, the raised surface, the states and
    // the corner radii.
    static let text = pair(0x0B1220, 0xE7EBF3)
    static let faintText = pair(0x626E87, 0x8892A6)
    static let line = pair(0x0F1E3C, 0x8CA0C8, lightAlpha: 0.09, darkAlpha: 0.14)
    static let lineStrong = pair(0x0F1E3C, 0x8CA0C8, lightAlpha: 0.17, darkAlpha: 0.25)
    /* Raised on a card, and sunk into it (a search field): on glass a thin
     * film, so that the pane stays one piece of glass. */
    static var cardRaised: Color { Glass.on ? film : pair(0xEBF0F8, 0x161E30) }
    static var well: Color { Glass.on ? film : background }
    private static let film = pair(0x0F1E3C, 0xC8D7FF, lightAlpha: 0.07, darkAlpha: 0.09)
    /* Over the system's grey material: the cards' own blue. */
    static let glassTint = pair(0xFFFFFF, 0x24304F, lightAlpha: 0.45, darkAlpha: 0.45)
    static let glassEdge = pair(0xFFFFFF, 0xFFFFFF, lightAlpha: 0.55, darkAlpha: 0.14)
    static let ok = pair(0x047857, 0x3CCF91)
    static let warn = pair(0xB45309, 0xF2B44B)
    // The map (WorldMap.swift), as the desktop's map colours (app/globals.css).
    static let mapSea = pair(0xEEF2F8, 0x0B101B)
    static let mapLand = pair(0xD9E0EC, 0x1A2234)
    static let mapLit = pair(0xB3C2DC, 0x35456A)
    static let mapHomeOn = pair(0xB6E3CF, 0x1B3A3C)
    static let mapHomeWarn = pair(0xF0D9B0, 0x4A3D22)
    static let mapHomeOff = pair(0xC5CFE0, 0x27324A)
    static let danger = pair(0xC8211F, 0xF87171)
    static let shadow = pair(0x0F1E3C, 0x000000, lightAlpha: 0.16, darkAlpha: 0.45)
    static let radius: CGFloat = 18
    static let radiusSmall: CGFloat = 12

    /* A colour with a light and a dark value, resolved where it is drawn. */
    static func pair(_ light: Int, _ dark: Int, lightAlpha: CGFloat = 1, darkAlpha: CGFloat = 1) -> Color {
        #if os(macOS)
        return Color(NSColor(name: nil) { look in
            look.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? native(dark, darkAlpha) : native(light, lightAlpha)
        })
        #else
        return Color(UIColor { traits in
            traits.userInterfaceStyle == .dark ? native(dark, darkAlpha) : native(light, lightAlpha)
        })
        #endif
    }

    /* One of those colours as it is in the light or the dark look, for what
     * is drawn into a picture. */
    static func cg(_ c: Color, dark: Bool) -> CGColor {
        #if os(macOS)
        var out = NSColor(c).cgColor
        NSAppearance(named: dark ? .darkAqua : .aqua)?.performAsCurrentDrawingAppearance { out = NSColor(c).cgColor }
        return out
        #else
        return UIColor(c).resolvedColor(with: UITraitCollection(userInterfaceStyle: dark ? .dark : .light)).cgColor
        #endif
    }

    #if os(macOS)
    private static func native(_ v: Int, _ a: CGFloat) -> NSColor {
        NSColor(srgbRed: CGFloat((v >> 16) & 0xFF) / 255, green: CGFloat((v >> 8) & 0xFF) / 255, blue: CGFloat(v & 0xFF) / 255, alpha: a)
    }
    #else
    private static func native(_ v: Int, _ a: CGFloat) -> UIColor {
        UIColor(red: CGFloat((v >> 16) & 0xFF) / 255, green: CGFloat((v >> 8) & 0xFF) / 255, blue: CGFloat(v & 0xFF) / 255, alpha: a)
    }
    #endif
}

/* Light or dark (Settings → Appearance), as on the desktop and Android: the
 * system's by default, or one of them always. Set on the app's windows, so
 * everything in them, the system's own controls too, takes the look. */
enum Look {
    static let key = "theme"
    static let options = ["system", "light", "dark"]

    @MainActor static func apply(_ id: String) {
        #if os(macOS)
        NSApp.appearance = id == "light" ? NSAppearance(named: .aqua) : id == "dark" ? NSAppearance(named: .darkAqua) : nil
        #else
        let style: UIUserInterfaceStyle = id == "light" ? .light : id == "dark" ? .dark : .unspecified
        for scene in UIApplication.shared.connectedScenes {
            guard let ws = scene as? UIWindowScene else { continue }
            for w in ws.windows { w.overrideUserInterfaceStyle = style }
        }
        #endif
    }
}

extension Theme {
    /* Apple TV: no browser, and the help card points at phone apps. */
    static var isTV: Bool {
        #if os(tvOS)
        true
        #else
        false
        #endif
    }
}

extension View {
    /* The list's own background hidden, so the theme's shows; Apple TV's
     * lists have none to hide (and no such modifier). */
    /* Room above a form's first section. A tab whose first section has no
     * title (Settings, Connection: the technique) otherwise starts right
     * under the tabs above it, as if stuck to them. */
    @ViewBuilder func topRoom(_ points: CGFloat) -> some View {
        #if os(tvOS)
        self
        #else
        if #available(iOS 17.0, macOS 14.0, *) {
            self.contentMargins(.top, points, for: .scrollContent)
        } else {
            self.safeAreaInset(edge: .top, spacing: 0) { Color.clear.frame(height: points) }
        }
        #endif
    }

    @ViewBuilder func listBackgroundHidden() -> some View {
        #if os(tvOS)
        self
        #elseif os(macOS)
        // The Mac's scroll bar, drawn wide beside a narrow window, hidden:
        // the trackpad and the wheel scroll as before.
        self.scrollContentBackground(.hidden).scrollIndicators(.never)
        #else
        self.scrollContentBackground(.hidden)
        #endif
    }

    /* The main screen's scroll view (it scrolls only when it does not fit):
     * no scroll bar on the Mac. */
    @ViewBuilder func macScrollBarHidden() -> some View {
        #if os(macOS)
        // .never: hidden even with "Show scroll bars: Always" in System Settings.
        self.scrollIndicators(.never)
        #else
        self
        #endif
    }
}

/* A link to a web page. Apple TV has no browser: there the label is shown with
 * the address under it, to open on a phone or computer. */
struct WebLink<Label: View>: View {
    let url: URL
    @ViewBuilder let label: () -> Label

    var body: some View {
        #if os(tvOS)
        VStack(alignment: .leading, spacing: 4) {
            label()
            Text(url.absoluteString.replacingOccurrences(of: "https://", with: ""))
                .font(.caption).foregroundStyle(Theme.secondaryText)
        }
        .focusable()
        #else
        Link(destination: url, label: label)
        #endif
    }
}
