import SwiftUI

/// A screen's page, as `#app` in public/style.css: a column 16 points in from the edges, on the page's
/// colour, that scrolls, so the keyboard never covers a field for good (the column scrolls the field
/// into view) and a drag down puts the keyboard away.
///
/// What scrolls up past the top goes under a strip of the page's colour, from the top of the screen
/// down to where the page begins: under the navigation bar's title and Back on a screen that has one,
/// under the clock on one that does not. Without it iOS 26 shows the page through the bar, softened
/// but readable, and the title over a photo or a field could not be read.
struct Page<Content: View>: View {
    private let content: Content

    init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                content
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .top, spacing: 0) {
            Color.clear
                .frame(height: 0)
                .background(Theme.background, ignoresSafeAreaEdges: .top)
        }
        .background(Theme.background.ignoresSafeArea())
        .modifier(BarTrial())
    }
}

/// Temporary: ways to keep the bar's title readable, tried by a UI test.
private struct BarTrial: ViewModifier {
    @Environment(\.colorScheme) private var look
    private let trial = ProcessInfo.processInfo.environment["SNAPLOG_BAR"] ?? "none"

    func body(content: Content) -> some View {
        switch trial {
        case "background":
            content
                .toolbarBackground(Theme.background, for: .navigationBar)
                .toolbarBackgroundVisibility(.visible, for: .navigationBar)
        case "scheme":
            content.toolbarColorScheme(look, for: .navigationBar)
        case "both":
            content
                .toolbarBackground(Theme.background, for: .navigationBar)
                .toolbarBackgroundVisibility(.visible, for: .navigationBar)
                .toolbarColorScheme(look, for: .navigationBar)
        case "ink":
            content.toolbar {
                ToolbarItem(placement: .principal) {
                    Text("Log a food").font(.headline).foregroundStyle(Theme.ink)
                }
            }
        default:
            content
        }
    }
}

/// "Saving to Monday, December 7": the day a new meal will be saved to, said on the Log screen and on a
/// new meal whenever it is not the phone's today (`LogFood.dayToName`). The date is written as the
/// phone writes a weekday, a month and a day.
struct SavingToDay: View {
    private let date: Date

    init(_ date: Date) {
        self.date = date
    }

    var body: some View {
        Text("Saving to \(date.formatted(.dateTime.weekday(.wide).month(.wide).day()))")
            .fontWeight(.semibold)
            .foregroundStyle(Theme.brand)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("saving-to-day")
    }
}

/// A screen's title: the `h1` of public/style.css.
struct ScreenTitle: View {
    private let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .font(.title.bold())
            .foregroundStyle(Theme.ink)
            .accessibilityAddTraits(.isHeader)
    }
}

/// `.card` in public/style.css: a rounded box on the page.
struct Card<Content: View>: View {
    private let content: Content

    init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            content
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 14))
        .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(Theme.line, lineWidth: 1) }
    }
}
