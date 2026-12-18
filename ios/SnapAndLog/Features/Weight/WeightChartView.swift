import SnapLogCore
import SwiftUI

/// The chart of weigh-ins: `weightChart` in public/app.js, drawn as `.chart` and `.legend` in
/// public/style.css draw it. `WeightChart` (core) works out every point in the page's 300 by 120 box; this
/// stretches the box to the card's width at 120 points high, as the page's `preserveAspectRatio="none"`
/// does, and keeps each line's width in points, as its `vector-effect: non-scaling-stroke` keeps it in
/// pixels. Under it, "Low 184.8 lb" and "High 188.4 lb", then the legend of the lines drawn.
///
/// Drawn with `Path`, not Swift Charts: the page's scale (from the lowest point to the highest, 8 in from
/// each edge, and across by the day's local midnight) is ported and tested on Linux, where Swift Charts
/// would choose its own.
struct WeightChartView: View {
    let chart: WeightChart

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            GeometryReader { space in
                ZStack {
                    ForEach(chart.lines, id: \.kind) { line in
                        let look = Self.look(line.kind)
                        Self.path(line.points, in: space.size)
                            .stroke(look.color, style: look.stroke)
                            .opacity(look.lineOpacity)
                    }
                }
            }
            .frame(height: CGFloat(WeightChart.height))
            // The page's `role="img"` with its `aria-label`.
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(chart.spoken)
            .accessibilityAddTraits(.isImage)
            .accessibilityIdentifier("weight-chart")
            HStack(spacing: 8) {
                Text(chart.lowText)
                Spacer(minLength: 8)
                Text(chart.highText)
            }
            .font(.callout)
            .foregroundStyle(Theme.muted)
            // `.legend`: side by side while they fit, one under another when they do not.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 14) { legendItems }
                VStack(alignment: .leading, spacing: 4) { legendItems }
            }
            .font(.callout)
            .foregroundStyle(Theme.muted)
        }
    }

    private var legendItems: some View {
        ForEach(chart.lines, id: \.kind) { line in
            HStack(spacing: 6) {
                Self.swatch(line.kind)
                Text(line.label)
                    .fixedSize()
            }
        }
    }

    /// The points of the 300 by 120 box, stretched to `size`.
    private static func path(_ points: [WeightChart.Point], in size: CGSize) -> Path {
        let across = size.width / CGFloat(WeightChart.width)
        let down = size.height / CGFloat(WeightChart.height)
        var path = Path()
        path.addLines(points.map { CGPoint(x: CGFloat($0.x) * across, y: CGFloat($0.y) * down) })
        return path
    }

    /// `.legend span::before`: a short stroke of the line's own look, 16 wide.
    private static func swatch(_ kind: WeightChart.Kind) -> some View {
        let look = look(kind)
        return Path { path in
            path.move(to: CGPoint(x: 0, y: 1.5))
            path.addLine(to: CGPoint(x: 16, y: 1.5))
        }
        .stroke(look.color, style: look.stroke)
        .frame(width: 16, height: 3)
        .accessibilityHidden(true)
    }

    /// `.chart polyline` and its `.raw` and `.goal`: the average in the brand colour, 2.5 wide; each
    /// weigh-in muted, 1 wide, at 0.6 opacity (its legend stroke at full); the goal line in ink, 1.5 wide,
    /// dashed 5 and 4.
    private struct Look {
        let color: Color
        let stroke: StrokeStyle
        let lineOpacity: Double
    }

    private static func look(_ kind: WeightChart.Kind) -> Look {
        switch kind {
        case .raw: Look(color: Theme.muted, stroke: StrokeStyle(lineWidth: 1), lineOpacity: 0.6)
        case .avg: Look(color: Theme.brand, stroke: StrokeStyle(lineWidth: 2.5), lineOpacity: 1)
        case .goal: Look(color: Theme.ink, stroke: StrokeStyle(lineWidth: 1.5, dash: [5, 4]), lineOpacity: 1)
        }
    }
}
