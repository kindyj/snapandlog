/// What a code the camera reads, or a number the person types, gives to look up (issues #29 and #100),
/// from public/app.js: `BARCODE_FORMATS`, `MORE_FORMATS`, `CODE_TEXT_MAX`, `gtinOutcome`,
/// `readScannedCode`, `SCAN_HINT`, `NOTE_CLEAR_MS`, `noProductNote`, `upcEToUpcA`, and the check of a
/// typed number in `viewScan`. GS1's own rules are in GS1.swift.
///
/// The format names are the page's (the vendored reader's and the browser's `BarcodeDetector`'s), so
/// the app names what its scanner reads in them before asking. Only digits ever leave here, and only
/// those go to the server.
public enum ScanCodes {
    /// `BARCODE_FORMATS`: the grocery barcodes, read exactly as before #100. The vendored reader names a
    /// UPC-A "ean_13".
    public static let barcodeFormats = ["ean_13", "ean_8", "upc_a", "upc_e"]

    /// `MORE_FORMATS`: the codes read since #100. QR, Micro QR and Data Matrix can carry a GS1 Digital
    /// Link address or element string, GS1 DataBar is on loose produce and some packs, and ITF is read
    /// only to say that an ITF-14 is a case's barcode.
    public static let moreFormats = ["qr_code", "micro_qr_code", "data_matrix", "databar", "databar_expanded", "databar_limited", "itf"]

    /// `CODE_TEXT_MAX`: longer than any GS1 code needs, in UTF-16 units; a longer one is not read at all.
    public static let codeTextMax = 2048

    /// `SCAN_HINT`: the line under the camera while it looks.
    public static let scanHint = "Hold the barcode inside the box."

    /// `NOTE_CLEAR_MS`: how long a no-product line stays once its code is out of view.
    public static let noteClear: Duration = .milliseconds(2000)

    /// The `kind` of a code that holds no product number to look up.
    public enum Kind: String, Sendable {
        /// A web address that is not a GS1 Digital Link one.
        case link
        /// Any other text, or GS1 that breaks GS1's rules or is about something other than one product.
        case text
        /// A case's or a pack's number: an ITF-14, or a GTIN-14 starting 1 to 8.
        case `case`
        /// An item sold by weight: a GTIN-14 starting 9.
        case weighed
    }

    /// What `readScannedCode` says a read holds.
    public enum Reading: Equatable, Sendable {
        /// `{ code, retail: true }`: a grocery barcode's digits, taken as before #100 (the server checks
        /// the check digit). Preferred when a frame holds several codes.
        case retail(String)
        /// `{ code }`: the product number in another code, 8 or 13 digits as the server's
        /// `displayBarcode` writes it, its check digit checked.
        case code(String)
        /// `{ kind }`: a code that holds no product number to look up.
        case noProduct(Kind)
    }

    /// `readScannedCode(format, rawValue)`: what a code the camera read holds, or nil for a read to pass
    /// over. nil stands for anything in the page that is not a string. A grocery barcode is taken as
    /// before: 6 to 14 digits, a UPC-E as its UPC-A.
    public static func readScannedCode(_ format: String?, _ rawValue: String?) -> Reading? {
        let text = Array((rawValue ?? "").utf16)
        let name = Array((format ?? "").utf16)
        if barcodeFormats.contains(where: { $0.utf16.elementsEqual(name) }) {
            guard text.count >= 6, text.count <= 14, text.allSatisfy(JS.isDigit) else { return nil }
            let digits = String(decoding: text, as: UTF16.self)
            return .retail(name.elementsEqual("upc_e".utf16) ? upcEToUpcA(digits) : digits)
        }
        if text.isEmpty { return nil }
        if name.elementsEqual("itf".utf16) || name.elementsEqual("itf_14".utf16) {
            // An ITF-14 is a case's barcode (2.1.7.2). Any other ITF is no GS1 code, and could be a misread.
            return text.count == 14 && GS1.gtinCheckDigitOk(text) ? .noProduct(.case) : nil
        }
        let isQr = name.elementsEqual("qr_code".utf16) || name.elementsEqual("micro_qr_code".utf16)
        if !isQr && !name.elementsEqual("data_matrix".utf16) && !name.starts(with: "databar".utf16) { return nil }
        if text.count > codeTextMax { return .noProduct(.text) }
        // A QR Code's element string is taken only when it says it is GS1: its identifier ]Q3, a GS
        // before it, or each AI in parentheses. QR Codes on packages hold all kinds of text.
        let saysGs1 = text.starts(with: "]Q3".utf16) || text.first == GS1.gs || text.first == GS1.open
        let gtin = GS1.gtinFromDigitalLink(text) ?? (!isQr || saysGs1 ? GS1.gtinFromElementString(text) : nil)
        if let gtin, let outcome = gtinOutcome(gtin) { return outcome }
        let isLink = GS1.startsLowercased(text, "https://") || GS1.startsLowercased(text, "http://")
            || GS1.startsLowercased(text, "www.")
        return .noProduct(isLink ? .link : .text)
    }

    /// `gtinOutcome(gtin14)`: a GTIN-14 as what the lookup takes, or why it is not looked up; nil when it
    /// is not 14 digits with a right check digit. The first digit (GS1's indicator) is 0 for a single
    /// item; 1 to 8 name a case or pack, and 9 an item sold by weight. A single item's number is sent
    /// as 8 digits for an EAN-8, else 13, so a UPC-A goes as the 13 digits the vendored reader gives.
    public static func gtinOutcome(_ gtin14: String) -> Reading? {
        gtinOutcome(Array(gtin14.utf16))
    }

    static func gtinOutcome(_ gtin14: [UInt16]) -> Reading? {
        if gtin14.count != 14 || !GS1.gtinCheckDigitOk(gtin14) { return nil }
        if gtin14[0] == 0x39 { return .noProduct(.weighed) }
        if gtin14[0] != GS1.zero { return .noProduct(.case) }
        var i = 0
        while i < 13 && gtin14[i] == GS1.zero { i += 1 }
        if i == 13 { return .noProduct(.text) } // all zeros: a placeholder, no product's number
        let bare = gtin14[i...]
        let width = bare.count <= 8 ? 8 : 13
        let padded = [UInt16](repeating: GS1.zero, count: width - bare.count) + bare
        return .code(String(decoding: padded, as: UTF16.self))
    }

    /// `noProductNote(kind)`: what the person is told when the camera sees a code with no product number.
    public static func noProductNote(_ kind: Kind) -> String {
        let what = switch kind {
        case .link: "That code is a web link, not a product barcode."
        case .case: "That barcode is for a case or a pack of several, not one item."
        case .weighed: "That code is for food sold by weight, which no food database knows."
        case .text: "That code holds no product number."
        }
        if kind == .case { return "\(what) Scan the barcode on one item instead." }
        // The button under the line takes the label route (#207).
        return "\(what) Look for a barcode with numbers under it, or photograph its Nutrition Facts label."
    }

    /// `upcEToUpcA(code)`: a UPC-E is a UPC-A with zeros squeezed out, and the databases know products by
    /// the UPC-A. Anything but 8 digits starting 0 or 1 comes back as it is.
    public static func upcEToUpcA(_ code: String) -> String {
        let u = Array(code.utf16)
        guard u.count == 8, u[0] == 0x30 || u[0] == 0x31, u.allSatisfy(JS.isDigit) else { return code }
        let d = u.map { String(decoding: [$0], as: UTF16.self) }
        let (system, a, b, c, e4, e, last, check) = (d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7])
        let middle = switch u[6] {
        case 0x30...0x32: "\(a)\(b)\(last)0000\(c)\(e4)\(e)"
        case 0x33: "\(a)\(b)\(c)00000\(e4)\(e)"
        case 0x34: "\(a)\(b)\(c)\(e4)00000\(e)"
        default: "\(a)\(b)\(c)\(e4)\(e)0000\(last)"
        }
        return "\(system)\(middle)\(check)"
    }

    /// What the scan screen says when a typed number is not 8 to 14 digits.
    public static let typedNumberError =
        "A barcode number has 8 to 14 digits. Type all of them, including the small ones at each end."

    /// The scan screen's check of the number typed under the barcode: its ASCII digits, with anything
    /// else (spaces, dashes, other scripts' digits) dropped, when there are 8 to 14 of them; else nil,
    /// and the screen says `typedNumberError`.
    public static func typedNumber(_ typed: String) -> String? {
        let digits = typed.utf16.filter(JS.isDigit)
        guard digits.count >= 8, digits.count <= 14 else { return nil }
        return String(decoding: digits, as: UTF16.self)
    }
}
