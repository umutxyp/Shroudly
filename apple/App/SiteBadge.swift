import SwiftUI

/* The small square in front of a site's name: the service's own logo, or the
 * name's first letter (the desktop's SiteBadge, components/SitesPanel.js). */
struct SiteBadge: View {
    let host: String
    let line: Color

    var body: some View {
        Group {
            if let logo = Brands.site(host) {
                Image(logo).resizable().scaledToFit().frame(width: 17, height: 17).foregroundStyle(Theme.text)
            } else {
                Text(String((host.hasPrefix("www.") ? host.dropFirst(4) : host[...]).first ?? "?").uppercased())
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.secondaryText)
            }
        }
        .frame(width: 30, height: 30)
        .background(RoundedRectangle(cornerRadius: 8).fill(Theme.cardRaised))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(line, lineWidth: 1))
        .accessibilityHidden(true)
    }
}
