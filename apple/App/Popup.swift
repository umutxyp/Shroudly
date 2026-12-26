import SwiftUI

/*
 * The one box Shroudly says things in that everybody should read: what a new
 * version changed, a note from its makers, an update. In the middle of the
 * screen, over everything, the same on every system: components/Popup.js
 * (the desktop) and android/.../Popup.kt draw the same box.
 *
 * It fits every language and every screen: the text scrolls inside it when
 * it is long, and the buttons are always in sight below it, beside each
 * other where they fit and under each other where they do not, their words
 * on two lines rather than cut. Without `close` it stays until one of its
 * buttons ends it.
 */
struct Popup: View {
    struct Action: Identifiable {
        let label: String
        var primary = false
        let run: () -> Void
        var id: String { label }
    }

    let symbol: String
    let title: String
    /* Said first, quieter (why this box is here). */
    var lead: String?
    let text: String
    var actions: [Action] = []
    var close: (() -> Void)?

    #if os(tvOS)
    private static let width: CGFloat = 1040, pad: CGFloat = 44, gap: CGFloat = 26, radius: CGFloat = 36
    private static let titleFont = Font.system(size: 40, weight: .semibold), buttonFont = Font.system(size: 30, weight: .semibold)
    /* Smaller before it scrolls: a remote scrolls badly. */
    private static let textFonts = [29, 25, 22].map { Font.system(size: $0) }
    @FocusState private var focus: String?
    #else
    private static let width: CGFloat = 440, pad: CGFloat = 20, gap: CGFloat = 14, radius: CGFloat = 22
    #if os(macOS)
    private static let titleFont = Font.system(size: 16, weight: .semibold), buttonFont = Font.system(size: 13.5, weight: .semibold)
    private static let textFonts = [Font.system(size: 13.5)]
    #else
    private static let titleFont = Font.headline, buttonFont = Font.subheadline.weight(.semibold)
    private static let textFonts = [Font.subheadline]
    #endif
    #endif

    var body: some View {
        ZStack {
            Color.black.opacity(0.6)
                .ignoresSafeArea()
                .contentShape(Rectangle())
                .onTapGesture { close?() }
                .accessibilityHidden(true)
            box
                .frame(maxWidth: Self.width)
                .padding(16)
        }
        .dynamicTypeSize(...DynamicTypeSize.accessibility2)
        #if os(tvOS)
        .onAppear { focus = actions.first?.id }
        .onExitCommand { close?() }
        #endif
    }

    private var box: some View {
        VStack(alignment: .leading, spacing: Self.gap) {
            HStack(spacing: Self.gap - 2) {
                Image(systemName: symbol)
                    .font(Self.titleFont)
                    .foregroundStyle(Theme.accent)
                    .frame(width: Self.pad * 1.9, height: Self.pad * 1.9)
                    .background(Theme.accent.opacity(0.14), in: RoundedRectangle(cornerRadius: Self.pad * 0.6, style: .continuous))
                    .accessibilityHidden(true)
                Text(verbatim: title)
                    .font(Self.titleFont)
                    .foregroundStyle(Theme.text)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
            }
            .layoutPriority(1)
            // As it is where it fits, scrolled where it does not.
            ViewThatFits(in: .vertical) {
                ForEach(Self.textFonts.indices, id: \.self) { i in words(Self.textFonts[i]) }
                ScrollView {
                    words(Self.textFonts[Self.textFonts.count - 1])
                        #if os(tvOS)
                        .focusable()
                        #endif
                }
            }
            if !actions.isEmpty { buttons.layoutPriority(1) }
        }
        .padding(Self.pad)
        .frame(maxWidth: .infinity, alignment: .leading)
        .panel(Self.radius, rim: Theme.lineStrong)
        .shadow(color: .black.opacity(0.35), radius: 24, y: 10)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
    }

    private func words(_ font: Font) -> some View {
        VStack(alignment: .leading, spacing: Self.gap * 0.6) {
            if let lead {
                Text(verbatim: lead).foregroundStyle(Theme.secondaryText)
            }
            ForEach(Array(text.split(separator: "\n").enumerated()), id: \.offset) { _, line in
                Text(verbatim: String(line)).foregroundStyle(Theme.text)
            }
        }
        .font(font)
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var buttons: some View {
        if actions.count == 1 {
            button(actions[0], oneLine: false)
        } else {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: Self.gap * 0.7) { ForEach(actions) { button($0, oneLine: true) } }
                VStack(spacing: Self.gap * 0.7) { ForEach(actions) { button($0, oneLine: false) } }
            }
        }
    }

    @ViewBuilder private func button(_ a: Action, oneLine: Bool) -> some View {
        let label = Text(verbatim: a.label)
            .font(Self.buttonFont)
            .multilineTextAlignment(.center)
            .lineLimit(oneLine ? 1 : nil)
            .fixedSize(horizontal: oneLine, vertical: true)
            .frame(maxWidth: .infinity)
        #if os(tvOS)
        Button(action: a.run) { label.padding(.vertical, 6) }
            .focused($focus, equals: a.id)
        #else
        Button(action: a.run) {
            label
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .frame(minHeight: Self.minButton)
                .contentShape(Rectangle())
        }
        .buttonStyle(PowerButtonStyle(filled: a.primary))
        .keyboardShortcut(a.primary ? .defaultAction : .cancelAction)
        #endif
    }

    #if os(iOS)
    private static let minButton: CGFloat = 44
    #else
    private static let minButton: CGFloat = 36
    #endif
}
