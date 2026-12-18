import SwiftUI

/// The Apache License 2.0 text of GS1's Barcode Syntax Dictionary, with the copyright lines of the
/// Dictionary's own header, shown from Settings. The app carries the table of GS1 Application Identifiers
/// derived from the Dictionary (`GS1.aiTable` in SnapLogCore), and section 4(a) of the licence asks that
/// whoever receives a derived work gets a copy of the licence. The text is the file
/// public/vendor/gs1-syntax-dictionary.LICENSE.txt, which the website serves too, added to the app as a
/// resource by project.yml, so there is one copy to keep.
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
            Text("The list of GS1 Application Identifiers this app uses to read barcodes is derived from GS1's Barcode Syntax Dictionary, which is under the Apache License 2.0. Its licence follows.")
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
            Text("[The food-data and barcode-reader credits are on the website.](https://snapandlog.com/licenses.html)")
                .font(.footnote)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            Text(verbatim: Self.licenceText() ?? "The licence text is missing from this build of the app. It is at https://snapandlog.com/vendor/gs1-syntax-dictionary.LICENSE.txt")
                .font(.system(.footnote, design: .monospaced))
                .foregroundStyle(Theme.ink)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("licence-text")
        }
    }
}
