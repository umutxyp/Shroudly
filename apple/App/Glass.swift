import SwiftUI

/* Liquid glass (Settings → Appearance), as the desktop's "glass" look: the
 * cards, the round button and the panels made of the system's own glass
 * (iOS, macOS and tvOS 26: Liquid Glass; before them a frosted material with
 * a fine light rim), over the plain page. Off: the solid cards as before. */
enum Glass {
    static let key = "surface"
}

private struct Panel<S: InsettableShape>: ViewModifier {
    @AppStorage(Glass.key) private var surface = "solid"
    let shape: S
    let fill: Color

    func body(content: Content) -> some View {
        if surface == "glass" {
            if #available(iOS 26.0, macOS 26.0, tvOS 26.0, *) {
                content.glassEffect(.regular, in: shape)
            } else {
                content
                    .background(.ultraThinMaterial, in: shape)
                    .overlay(shape.strokeBorder(Color.white.opacity(0.14), lineWidth: 1).allowsHitTesting(false))
            }
        } else {
            content.background(fill, in: shape)
        }
    }
}

extension View {
    /* A card: the theme's card colour, or glass. */
    func panel(_ radius: CGFloat = Theme.radius, fill: Color = Theme.card) -> some View {
        modifier(Panel(shape: RoundedRectangle(cornerRadius: radius, style: .continuous), fill: fill))
    }

    /* A round one (the power button). */
    func roundPanel(fill: Color = Theme.card) -> some View {
        modifier(Panel(shape: Circle(), fill: fill))
    }

}

/* The switch under Appearance. */
struct GlassToggle: View {
    @AppStorage(Glass.key) private var surface = "solid"

    var body: some View {
        Toggle(isOn: Binding(get: { surface == "glass" }, set: { surface = $0 ? "glass" : "solid" })) {
            Labelled(title: tr("glassSurface"), detail: tr("glassSurfaceDesc"))
        }
    }
}
