import SnapLogCore
import SwiftUI

/// The screens a lookup leads to, besides the amount screen (ProductAmountView.swift): the question for a
/// store's own number, and a barcode no food database answered for. C3 replaces the end of
/// `BarcodeNotKnownView` with the label screen. `ProductCard`, `ProductName` and `FoodCredit` are the
/// amount screen's too.

/// "Is this your food?": a store's own number that a food database knows, which another store can use
/// for another food, so the answer is never shown as this barcode's. `viewQuestion`'s line and card, then
/// Yes, which keeps the answer as the person's own numbers and opens the amount screen on them, and No,
/// which opens the label screen for the barcode (until C3, the screen that stands in for it).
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

/// A barcode no food database answered for, until C3: the top of `viewLabel` (why), the server's words
/// when the databases were not asked (without their clause on photographing the label: `notAskedLine`),
/// what the app cannot do yet, and for a store's own number or a lookup not made, the page's way back to
/// the photo estimate. No on "Is this your food?" opens it too, as a store's own number.
struct BarcodeNotKnownView: View {
    let notKnown: BarcodeNotKnown
    let numbers: () -> Void
    /// "No label? Estimate it from a photo instead": back to the Log screen.
    let photoInstead: () -> Void

    var body: some View {
        Text(notKnown.opening)
            .foregroundStyle(Theme.ink)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("not-known-opening")
        if let why = notKnown.notAskedLine {
            ErrorLine(why)
        }
        NotYetCard(text: BarcodeScreens.labelNotYet, numbers: numbers)
        if notKnown.offersPhotoInstead {
            Button("No label? Estimate it from a photo instead", action: photoInstead)
                .foregroundStyle(Theme.brand)
                .frame(minHeight: 44)
        }
    }
}

/// The top card of `viewProduct`: the product's name and brand, whose numbers they are, a warning on
/// numbers nobody has checked, the numbers per 100 g, the credit, and the barcode.
struct ProductCard: View {
    let product: Product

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

/// What the app cannot do yet, and Numbers, which it can.
private struct NotYetCard: View {
    let text: String
    let numbers: () -> Void

    var body: some View {
        Card {
            Text(text)
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
            WideButton("Numbers", action: numbers)
                .accessibilityLabel("Numbers: enter the numbers myself")
        }
    }
}
