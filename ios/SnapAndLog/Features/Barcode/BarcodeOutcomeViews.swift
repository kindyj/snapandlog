import SnapLogCore
import SwiftUI

/// The question a lookup leads to for a store's own number, and the parts of the amount screen
/// (ProductAmountView.swift) it shares: `ProductCard`, `ProductName` and `FoodCredit`. A barcode no food
/// database answered for leads to the label screen (LabelViews.swift).

/// "Is this your food?": a store's own number that a food database knows, which another store can use
/// for another food, so the answer is never shown as this barcode's. `viewQuestion`'s line and card, then
/// Yes, which keeps the answer as the person's own numbers and opens the amount screen on them, and No,
/// which opens the label screen for the barcode, as a store's own number.
struct StoreQuestionView: View {
    let product: Product
    /// Yes refused, in the server's words.
    let error: String?
    let yes: () -> Void
    let no: () -> Void

    var body: some View {
        Text(BarcodeScreens.questionLine)
            .fontWeight(.semibold)
            .foregroundStyle(Theme.ink)
            .fixedSize(horizontal: false, vertical: true)
        Card {
            Text(BarcodeScreens.listsAs(product))
                .font(.subheadline)
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
            ProductName(product: product)
            Text(ProductInfo.per100Line(product))
                .font(.subheadline)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            if let credit = ProductInfo.credit(product) {
                FoodCredit(parts: credit)
            }
        }
        if let error {
            ErrorLine(error)
        }
        PrimaryButton(BarcodeScreens.yes, action: yes)
        WideButton(BarcodeScreens.no, action: no)
        Text(BarcodeScreens.yesKeeps)
            .font(.subheadline)
            .foregroundStyle(Theme.muted)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// The top card of `viewProduct`: the product's name and brand, whose numbers they are, a warning on
/// numbers nobody has checked with the way to report them, the numbers per 100 g, the credit, and the barcode.
struct ProductCard: View {
    let product: Product
    /// What the screen's overlay says while a report is sent.
    @Binding var busy: String?

    var body: some View {
        Card {
            ProductName(product: product)
            Text(BarcodeScreens.numbersFrom(product))
                .font(.subheadline)
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
            if let unchecked = BarcodeScreens.uncheckedLine(product) {
                Text(unchecked)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            LabelReportControl(product: product, busy: $busy)
                .id(product.labelID)
            Text(ProductInfo.per100Line(product))
                .font(.subheadline)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            if let credit = ProductInfo.credit(product) {
                FoodCredit(parts: credit)
            }
            Text(BarcodeScreens.barcodeLine(product))
                .font(.subheadline)
                .foregroundStyle(Theme.muted)
        }
    }
}

/// On another person's label, "Report these numbers" (`labelReport` in public/app.js), and once this person has
/// reported it, that they have; nothing for any other product. A refusal is said under the button. Give it the
/// label's id as its identity, so that what it says goes with that label.
struct LabelReportControl: View {
    let product: Product
    @Binding var busy: String?
    @Environment(AppModel.self) private var model
    @State private var sent = false
    @State private var error: String?

    var body: some View {
        if let report = LabelReport(product) {
            if sent || product.reported {
                Text(LabelReport.done)
                    .font(.subheadline)
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                LinkButton(LabelReport.button) { send(report) }
                if let error {
                    ErrorLine(error)
                }
            }
        }
    }

    private func send(_ report: LabelReport) {
        guard busy == nil else { return }
        error = nil
        busy = "Sending…"
        Task {
            do {
                try await withTimeInTheBackground("Report a label") { try await model.api.reportLabel(report) }
                sent = true
            } catch {
                self.error = APIError.message(for: error)
            }
            busy = nil
        }
    }
}

/// `.productname` and the brand under it.
struct ProductName: View {
    let product: Product

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(ProductInfo.productName(product))
                .font(.title2.bold())
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
            if !product.brand.isEmpty {
                Text(product.brand)
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

/// The credit the food databases' licences ask for (`foodCredit`), its links opening in Safari.
struct FoodCredit: View {
    let parts: [ProductInfo.CreditPart]

    var body: some View {
        Text(text)
            .font(.subheadline)
            .foregroundStyle(Theme.muted)
            .tint(Theme.brand)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var text: AttributedString {
        var out = AttributedString()
        for part in parts {
            switch part {
            case .text(let words):
                out.append(AttributedString(words))
            case .link(let href, let words):
                var link = AttributedString(words)
                link.link = URL(string: href)
                out.append(link)
            }
        }
        return out
    }
}
