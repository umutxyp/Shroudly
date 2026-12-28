import SwiftUI

/* What a quick switch did, said at the top for a few seconds: that it is on
 * and what it is for, or that it is off (the desktop's
 * components/QuickModes.js and Toast.js). A touch puts it away. */
struct ModeNotice: View {
    struct Said: Equatable {
        let id = UUID()
        let on: Bool
        let title: String
        let note: String?

        /* The text's first line, and the ones under it; `waits`: it works
         * only while protection is on, and it is off. */
        init(_ text: String, on: Bool, waits: Bool) {
            let lines = text.split(separator: "\n", maxSplits: 1).map(String.init)
            self.on = on
            title = lines.first ?? ""
            let more = [lines.count > 1 ? lines[1] : nil, on && waits ? tr("modeWaits") : nil].compactMap { $0 }
            note = more.isEmpty ? nil : more.joined(separator: " ")
        }
    }

    let said: Said
    let close: () -> Void

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 11) {
            Circle().fill(said.on ? Theme.ok : Theme.secondaryText).frame(width: 9, height: 9)
            VStack(alignment: .leading, spacing: 3) {
                Text(said.title).font(.system(size: 14.5, weight: .semibold)).foregroundStyle(Theme.text)
                if let note = said.note {
                    Text(note).font(.system(size: 13)).foregroundStyle(Theme.secondaryText).fixedSize(horizontal: false, vertical: true)
                }
            }
            if said.note != nil { Spacer(minLength: 0) }
        }
        .padding(.horizontal, 15)
        .padding(.vertical, 12)
        .frame(maxWidth: said.note == nil ? nil : 440)
        .background(RoundedRectangle(cornerRadius: 14).fill(Theme.card))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Theme.lineStrong, lineWidth: 1))
        .shadow(color: .black.opacity(0.25), radius: 14, y: 6)
        .padding(.horizontal, 16)
        .padding(.top, 10)
        .contentShape(Rectangle())
        .onTapGesture(perform: close)
        .accessibilityElement(children: .combine)
        .transition(.opacity)
        .id(said.id)
        .task(id: said.id) {
            if #available(iOS 17.0, macOS 14.0, *) {
                AccessibilityNotification.Announcement([said.title, said.note].compactMap { $0 }.joined(separator: ". ")).post()
            }
            try? await Task.sleep(nanoseconds: said.note == nil ? 2_800_000_000 : 7_000_000_000)
            if !Task.isCancelled { close() }
        }
    }
}
