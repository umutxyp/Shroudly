import SwiftUI

/* Liquid glass (Settings → Appearance), as the desktop's "glass" look: the
 * map lies under every page, and the cards, the menu, the buttons and the
 * panels are panes of the system's own glass over it (iOS, macOS and tvOS
 * 26: Liquid Glass; before them a frosted material with a fine light rim).
 * Off: the solid cards as before. */
enum Glass {
    /* On for everyone since 2.7.24, once for whoever updates too, whatever
     * they had: hence a key of its own. Turned off after that, it stays off. */
    static let key = "look"
    static let first = "glass"
    static var on: Bool { (UserDefaults.standard.string(forKey: key) ?? first) == "glass" }
    /* Room around the panes that float at the window's sides, and the menu's
     * width with it: what a page keeps free of them. */
    static let gap: CGFloat = 12
    static let rail: CGFloat = 84 + 2 * gap
}

private struct Panel<S: InsettableShape>: ViewModifier {
    @AppStorage(Glass.key) private var surface = Glass.first
    let shape: S
    let fill: Color
    /* The solid card's line (glass has its own edge). */
    let rim: Color?
    /* One of many in a list: frosted, without the glass's own lens. */
    let many: Bool

    func body(content: Content) -> some View {
        if surface == "glass" {
            if #available(iOS 26.0, macOS 26.0, tvOS 26.0, *), !many {
                content.glassEffect(.regular, in: shape)
            } else {
                content
                    .background(Theme.glassTint, in: shape)
                    .background(.ultraThinMaterial, in: shape)
                    .overlay(shape.strokeBorder(Theme.glassEdge, lineWidth: 1).allowsHitTesting(false))
            }
        } else {
            content
                .background(fill, in: shape)
                .overlay { if let rim { shape.strokeBorder(rim, lineWidth: 1).allowsHitTesting(false) } }
        }
    }
}

extension View {
    /* A card: the theme's card colour with its line, or glass. */
    func panel(_ radius: CGFloat = Theme.radius, fill: Color = Theme.card, rim: Color? = Theme.line, many: Bool = false) -> some View {
        modifier(Panel(shape: RoundedRectangle(cornerRadius: radius, style: .continuous), fill: fill, rim: rim, many: many))
    }

    /* A button's or a switch's capsule. */
    func capsulePanel(fill: Color = Theme.card, rim: Color? = Theme.lineStrong) -> some View {
        modifier(Panel(shape: Capsule(), fill: fill, rim: rim, many: false))
    }
}

/* What lies under a page: the theme's background, or with glass the still
 * map. */
struct PageBack: View {
    @AppStorage(Glass.key) private var surface = Glass.first

    var body: some View {
        Group {
            if surface == "glass" {
                WorldMap.Still(home: UserDefaults.standard.string(forKey: NetworkWatch.homeKey) ?? Locale.current.region?.identifier).equatable()
            } else {
                Theme.background
            }
        }
        .ignoresSafeArea()
    }
}

private struct RailRoom: EnvironmentKey { static let defaultValue: CGFloat = 0 }
extension EnvironmentValues {
    /* What the floating menu covers of a page, at its trailing side. */
    var railRoom: CGFloat {
        get { self[RailRoom.self] }
        set { self[RailRoom.self] = newValue }
    }
}
private struct Page: ViewModifier {
    @Environment(\.railRoom) private var room
    func body(content: Content) -> some View {
        content.padding(.trailing, room).background(PageBack())
    }
}
extension View {
    /* A page opened from another: on its own background, clear of the menu
     * floating beside it. */
    func onPage() -> some View { modifier(Page()) }

    /* A list's rows: the system's, or frosted glass over the map. */
    func glassRows() -> some View { modifier(Rows()) }
}
private struct Rows: ViewModifier {
    @AppStorage(Glass.key) private var surface = Glass.first
    func body(content: Content) -> some View {
        #if os(iOS)
        if surface == "glass" {
            content.listRowBackground(Rectangle().fill(.ultraThinMaterial).overlay(Theme.glassTint))
        } else {
            content
        }
        #else
        // The Mac's groups and Apple TV's rows let what is behind them through.
        content
        #endif
    }
}

/* The switch under Appearance. */
struct GlassToggle: View {
    @AppStorage(Glass.key) private var surface = Glass.first

    var body: some View {
        Toggle(isOn: Binding(get: { surface == "glass" }, set: { surface = $0 ? "glass" : "solid" })) {
            Labelled(title: tr("glassSurface"), detail: tr("glassSurfaceDesc"))
        }
    }
}
