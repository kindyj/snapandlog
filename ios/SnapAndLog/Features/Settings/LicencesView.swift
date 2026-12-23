import SwiftUI

/// The website's page of credits, public/licenses.html, for what the app has too: the app's own licence
/// and the link to its source code, the food databases' credits and the list derived from GS1's Barcode Syntax Dictionary, in the page's words and order
/// (test/ios-licence-resource.test.js compares them). The page's "Barcode reading software" is not here:
/// it names the files under public/vendor/ that the website loads into a browser, and the app reads
/// barcodes with Apple's own frameworks.
///
/// Under them, the Apache License 2.0 text of the Dictionary, with the copyright lines of its own header.
/// The app carries the table of GS1 Application Identifiers derived from it (`GS1.aiTable` in
/// SnapLogCore), and section 4(a) of the licence asks that whoever receives a derived work gets a copy of
/// the licence. The text is the file public/vendor/gs1-syntax-dictionary.LICENSE.txt, which the website
/// serves too, added to the app as a resource by project.yml, so there is one copy to keep.
struct LicencesView: View {
    @Environment(\.dismiss) private var dismiss

    /// The resource's name, as project.yml adds it: the file's own name.
    static let resourceName = "gs1-syntax-dictionary.LICENSE"

    /// The text of the licence file, or nil when the app was built without it.
    static func licenceText(in bundle: Bundle = .main) -> String? {
        guard let url = bundle.url(forResource: resourceName, withExtension: "txt") else { return nil }
        return try? String(contentsOf: url, encoding: .utf8)
    }

    var body: some View {
        Page {
            ScreenTitle("Acknowledgements and licences")
            // Above the text, which is long: the end of it is a long way down at a larger text size.
            WideButton("Close") { dismiss() }
            heading("The app's code")
            Card {
                paragraph("The code of the Snap and Log website and iPhone app is open source, under the GNU Affero General Public License, version 3 only (AGPL-3.0-only): [Source code](https://github.com/kindyj/snapandlog).")
            }
            heading("Food data")
            Card {
                paragraph("Packaged-food numbers found by barcode may come from [Open Food Facts](https://openfoodfacts.org/), a database made by its contributors. The Open Food Facts database is made available under the [Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/), and its individual contents under the [Database Contents License 1.0](https://opendatacommons.org/licenses/dbcl/1-0/). This app shows no Open Food Facts photos. Each product screen links to its product page there.")
                paragraph("Packaged-food numbers may also come from USDA FoodData Central: U.S. Department of Agriculture, Agricultural Research Service. [FoodData Central](https://fdc.nal.usda.gov/). USDA publishes this data in the public domain (CC0 1.0).")
            }
            heading("Barcode standards data")
            Card {
                // The page's last sentence, "The iPhone app uses the same list.", is for its own readers.
                paragraph("The list of GS1 Application Identifiers, which lets this app find the product number in a barcode that carries more than one piece of data, is derived from the [GS1 Barcode Syntax Dictionary](https://github.com/gs1/gs1-syntax-dictionary), copyright the BWIPP project, the Zint Project and GS1 AISBL. Apache License 2.0: [licence text and copyright lines](https://snapandlog.com/vendor/gs1-syntax-dictionary.LICENSE.txt).")
            }
            Text(verbatim: Self.licenceText() ?? "The licence text is missing from this build of the app. It is at https://snapandlog.com/vendor/gs1-syntax-dictionary.LICENSE.txt")
                .font(.system(.footnote, design: .monospaced))
                .foregroundStyle(Theme.ink)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("licence-text")
        }
    }
    private func heading(_ words: String) -> some View {
        Text(words)
            .font(.title3.bold())
            .foregroundStyle(Theme.ink)
            .accessibilityAddTraits(.isHeader)
    }

    /// A paragraph of the page, its links opening in Safari.
    private func paragraph(_ words: LocalizedStringKey) -> some View {
        Text(words)
            .foregroundStyle(Theme.ink)
            .tint(Theme.brand)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// The page's "Acknowledgements and licences" link, opening `LicencesView` in a sheet: at the foot of
/// Settings and of the sign-in screen, under the legal links, as on the website.
struct LicencesLink: View {
    @State private var showing = false

    var body: some View {
        Button("Acknowledgements and licences") { showing = true }
            .font(.footnote)
            .tint(Theme.brand)
            .frame(maxWidth: .infinity)
            .accessibilityIdentifier("licences-button")
            .sheet(isPresented: $showing) {
                LicencesView()
            }
    }
}
