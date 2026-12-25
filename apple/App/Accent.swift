import SwiftUI

/* The accent colour, chosen in Settings: the desktop app's nine
 * (components/Appearance.js), sky by default as there. Kept in the app's own
 * defaults; the main screen, links and switches follow it. */
enum Accent {
    static let key = "accent"

    static let options: [(id: String, color: Color)] = [
        // Dark: the bright one; light: the same family, deep enough for its
        // own text on white and white text on it (globals.css, accents.xml).
        ("sky", Theme.pair(0x2A62CC, 0x5B93FF)),
        ("teal", Theme.pair(0x0F766E, 0x2DD4BF)),
        ("emerald", Theme.pair(0x047857, 0x34D399)),
        ("lime", Theme.pair(0x4D7C0F, 0xA3E635)),
        ("amber", Theme.pair(0xB45309, 0xFBBF24)),
        ("rose", Theme.pair(0xCF1B45, 0xFB7185)),
        ("pink", Theme.pair(0xC0267A, 0xF472B6)),
        ("violet", Theme.pair(0x7C3AED, 0xA78BFA)),
        ("indigo", Theme.pair(0x4F46E5, 0x818CF8)),
    ]

    static let defaultId = "sky"
    static let followKey = "accentFollowsLogo"

    /* The accent each logo matches, for "Colour follows the icon": the one
     * nearest the logo's main colour (components/Appearance.js LOGO_ACCENT,
     * android Accent.kt: the same table). */
    static let logoAccent: [String: String] = [
        "classic": "sky", "flat": "sky", "line": "sky", "paper": "sky", "key": "amber", "veil": "violet",
        "terminal": "emerald", "night": "teal", "coral": "rose",
        "newyear": "emerald", "halloween": "amber", "valentine": "rose", "spring": "emerald", "ramadan": "amber", "winter": "sky",
        "tr": "rose", "ir": "rose", "ru": "sky", "cn": "rose", "pk": "emerald", "az": "rose", "kz": "teal", "eg": "rose", "vn": "rose",
    ]

    /* The accent in use: the logo's while the colour follows the icon (the
     * one picked kept for when it is off), else the one picked. */
    static func effective(_ picked: String?, follows: Bool, logo: String) -> String {
        follows ? (logoAccent[Logos.chosen(logo)] ?? defaultId) : (picked ?? defaultId)
    }

    /* An unknown or missing id (the logo's blue, chosen before 2.6.63) is sky. */
    static func color(_ id: String?) -> Color {
        options.first { $0.id == id }?.color ?? options[0].color
    }

    private static var chosen: String {
        let d = UserDefaults.standard
        return effective(d.string(forKey: key), follows: d.bool(forKey: followKey), logo: Logos.current)
    }
    static var current: Color { color(chosen) }

    /* What a filled button is painted with (the desktop's --accent-solid):
     * the dark look's sky deeper, for the white text on it. */
    static var solid: Color {
        let id = chosen
        return options.contains { $0.id == id } && id != defaultId ? color(id) : Theme.pair(0x2A62CC, 0x2F6AD9)
    }

}

/* Settings: the swatches in a row, the chosen one ringed. */
struct AccentPicker: View {
    @AppStorage(Accent.key) private var accent = Accent.defaultId
    @AppStorage(Accent.followKey) private var follows = false
    @AppStorage(Logos.key) private var logo = "classic"

    var body: some View {
        let shown = Accent.effective(accent, follows: follows, logo: logo)
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: 5), spacing: 12) {
            ForEach(Accent.options, id: \.id) { o in
                // A colour picked by hand: the icon's no longer followed.
                Button { follows = false; accent = o.id } label: {
                    Circle()
                        .fill(o.color)
                        .frame(width: 30, height: 30)
                        .overlay(Circle().stroke(Theme.text, lineWidth: shown == o.id ? 3 : 0).padding(-4))
                        .frame(maxWidth: .infinity, minHeight: 40)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(o.id)
                .accessibilityAddTraits(shown == o.id ? .isSelected : [])
            }
        }
        .padding(.vertical, 4)
    }
}

/* Settings: light or dark, the system's by default (Look, Theme.swift). */
struct ThemePicker: View {
    @AppStorage(Look.key) private var look = "system"

    var body: some View {
        Picker(tr("theme"), selection: $look) {
            ForEach(Look.options, id: \.self) { id in
                Text(id == "light" ? tr("themeLight") : id == "dark" ? tr("themeDark") : tr("themeSystem")).tag(id)
            }
        }
        #if os(tvOS)
        .pickerStyle(.automatic)
        #else
        .pickerStyle(.segmented)
        .labelsHidden()
        #endif
    }
}
