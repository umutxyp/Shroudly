import SwiftUI

/*
 * The round switch in the middle of Protection, drawn the same on every
 * Shroudly (components/PowerOrb.js on the desktop, PowerOrb.kt on Android):
 * the B design's disc in the card's colour with a fine line, the power sign
 * and On / Off in it, grey while off and in the accent once protected (amber
 * when protected but not working), a soft light around it while on. Calm:
 * only a thin arc turns while starting or stopping.
 *
 * On iPhone and iPad it is the switch itself (a tap starts or stops, with a
 * tap of the Taptic Engine); on the Mac it shows the state over the
 * desktop's button; on Apple TV it takes the remote's focus.
 */
struct PowerOrb: View {
    enum Look { case off, busy, on, warn }

    let look: Look
    var size: CGFloat = 170
    /* A tap on it starts or stops (iPhone, iPad, Apple TV). */
    var action: (() -> Void)?

    private var tint: Color {
        switch look {
        case .off: return Theme.faintText
        case .busy, .on: return Theme.accent
        case .warn: return Theme.warn
        }
    }

    private var lit: Bool { look == .on || look == .warn }

    var body: some View {
        if let action {
            Button(action: action) { orb }
                .buttonStyle(OrbPress(size: size))
                .disabled(look == .busy)
                // Read out as what it does: the logo's picture name
                // ("MarkClosed") was all VoiceOver had to say.
                .accessibilityLabel(look == .off ? tr("start") : look == .busy ? tr("starting") : tr("stop"))
                .accessibilityIdentifier("power")
        } else {
            orb.accessibilityHidden(true)
        }
    }

    private var orb: some View {
        ZStack {
            // The B design (the desktop's .b-halo): a soft round light in the
            // state's colour, faint grey while off.
            Circle()
                .fill(RadialGradient(colors: lit ? [tint.opacity(0.16), tint.opacity(0.03), .clear]
                                         : [Theme.faintText.opacity(0.08), .clear],
                                     center: .center, startRadius: 0, endRadius: size * 0.74))
                .frame(width: size * 1.48, height: size * 1.48)
                .allowsHitTesting(false)
            disc
            if look == .busy { Turning(tint: tint, size: size) }
            VStack(spacing: size * 0.05) {
                Image(systemName: "power")
                    .font(.system(size: size * 0.24, weight: .light))
                Text(look == .busy ? " " : look == .off ? tr("orbOff") : tr("orbOn"))
                    .font(.system(size: max(11, size * 0.093), weight: .semibold))
                    .kerning(0.3)
                    .textCase(.uppercase)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
            }
            .foregroundStyle(tint)
            .frame(width: size * 0.8)
        }
        .frame(width: size * 1.48, height: size * 1.48)
        .animation(.easeInOut(duration: 0.3), value: look)
        .contentShape(Circle().inset(by: size * 0.24))
    }

    /* The card's colour with a fine line in the state's colour, and a soft
     * light of it around (the desktop's .b-orb). */
    private var disc: some View {
        Circle()
            .fill(Theme.card)
            .overlay(Circle().strokeBorder(tint.opacity(lit || look == .busy ? 0.5 : 0.35), lineWidth: 1))
            .frame(width: size, height: size)
            .shadow(color: lit ? tint.opacity(0.22) : .clear, radius: size * 0.17)
    }
}

/* Starting or stopping: a thin arc going round the disc. */
private struct Turning: View {
    let tint: Color
    let size: CGFloat
    @State private var turn = 0.0

    var body: some View {
        Circle()
            .trim(from: 0, to: 0.18)
            .stroke(tint, style: StrokeStyle(lineWidth: 2, lineCap: .round))
            .frame(width: size + 8, height: size + 8)
            .rotationEffect(.degrees(turn))
            .onAppear { withAnimation(.linear(duration: 1.1).repeatForever(autoreverses: false)) { turn = 360 } }
    }
}

/* A press sinks the orb a little (iPhone, iPad); Apple TV's focus lifts it
 * with a ring round it instead of the system's square platter. */
private struct OrbPress: ButtonStyle {
    let size: CGFloat

    func makeBody(configuration: Configuration) -> some View { Pressed(configuration: configuration, size: size) }

    private struct Pressed: View {
        let configuration: ButtonStyle.Configuration
        let size: CGFloat
        #if os(tvOS)
        @Environment(\.isFocused) private var focused
        #else
        private let focused = false
        #endif

        var body: some View {
            configuration.label
                .overlay(Circle().stroke(Theme.accent, lineWidth: 6).frame(width: size + 24, height: size + 24).opacity(focused ? 1 : 0))
                .scaleEffect(configuration.isPressed ? 0.96 : (focused ? 1.06 : 1))
                .animation(.spring(response: 0.3, dampingFraction: 0.6), value: configuration.isPressed)
                .animation(.easeOut(duration: 0.15), value: focused)
        }
    }
}
