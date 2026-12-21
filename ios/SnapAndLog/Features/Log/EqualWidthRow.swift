import SwiftUI

/// A row of buttons of one width, each as wide as the row allows: a `.routes` row of public/style.css.
///
/// Its ideal width is the widest button's times their number, so `ViewThatFits` offers it only where every
/// button's words fit on one line at that width. An `HStack` would report the sum of the buttons' widths and
/// then give each an equal share, which breaks a long word such as "Numbers" over two lines.
///
/// Its only initializer takes nothing, so `EqualWidthRow { ... }` lays out what the braces hold.
nonisolated struct EqualWidthRow: Layout {
    /// The page's `gap: 8px`.
    private let spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard !subviews.isEmpty else { return .zero }
        let widest = subviews.map { $0.sizeThatFits(.unspecified).width }.max() ?? 0
        let width = proposal.width ?? widest * CGFloat(subviews.count) + gaps(subviews)
        let each = share(of: width, subviews)
        let height = subviews.map { $0.sizeThatFits(ProposedViewSize(width: each, height: nil)).height }.max() ?? 0
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let each = share(of: bounds.width, subviews)
        var x = bounds.minX
        for subview in subviews {
            subview.place(
                at: CGPoint(x: x, y: bounds.minY), anchor: .topLeading,
                proposal: ProposedViewSize(width: each, height: bounds.height)
            )
            x += each + spacing
        }
    }

    private func gaps(_ subviews: Subviews) -> CGFloat {
        spacing * CGFloat(max(subviews.count - 1, 0))
    }

    private func share(of width: CGFloat, _ subviews: Subviews) -> CGFloat {
        max(0, (width - gaps(subviews)) / CGFloat(max(subviews.count, 1)))
    }
}
