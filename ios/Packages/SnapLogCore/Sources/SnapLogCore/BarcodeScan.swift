/// The scan screen ("Scan a barcode", #31 A6b), from public/app.js: the camera loop in `startCamera`
/// (which code in view is looked up, and what is said about one that holds no product number),
/// `cameraProblem`, the typed number of `viewScan`, and where `lookUpBarcode` goes with the server's
/// answer. What one code holds is ScanCodes.swift's; this is what the screen does with what is in view.
///
/// The app reads codes with VisionKit's `DataScannerViewController`, where the page reads video frames
/// with a barcode reader. docs/ios.md ("Scan a barcode") has what was read of Apple's documentation, and
/// why there is no second scanner for phones VisionKit cannot scan on.
public enum BarcodeScan {
    // MARK: What the scanner is asked to read

    /// The codes the app asks the scanner for, each named as Vision's `VNBarcodeSymbology` constant is
    /// (`.ean13`, `.qr`...; the constants as Apple's Vision documentation lists them, read 2026-12-09),
    /// with the page's format name for it (`BARCODE_FORMATS` and `MORE_FORMATS`). The app maps each case
    /// to its constant in a switch, so a wrong name does not compile; Apple does not document the
    /// constants' raw strings, so nothing depends on them.
    ///
    /// Vision has no UPC-A constant: a UPC-A is read as an EAN-13, as the page's vendored reader reads it,
    /// and `readScannedCode` takes its 12 or 13 digits either way (how Vision writes it is checked only on
    /// a phone). The page's ITF is any Interleaved 2 of 5; the app asks for ITF-14 only, the one ITF
    /// `readScannedCode` says anything about (a case's barcode).
    public enum Symbology: String, CaseIterable, Sendable {
        case ean13, ean8, upce, qr, microQR, dataMatrix, gs1DataBar, gs1DataBarExpanded, gs1DataBarLimited, itf14

        /// The page's name for this format, which `ScanCodes.readScannedCode` takes.
        public var format: String {
            switch self {
            case .ean13: "ean_13"
            case .ean8: "ean_8"
            case .upce: "upc_e"
            case .qr: "qr_code"
            case .microQR: "micro_qr_code"
            case .dataMatrix: "data_matrix"
            case .gs1DataBar: "databar"
            case .gs1DataBarExpanded: "databar_expanded"
            case .gs1DataBarLimited: "databar_limited"
            case .itf14: "itf"
            }
        }
    }

    /// One code in view: which kind the scanner says it is (nil for one the app did not ask for), and
    /// its text (nil when the scanner could not give it as text).
    public struct Code: Equatable, Sendable {
        public var symbology: Symbology?
        public var text: String?

        public init(_ symbology: Symbology?, _ text: String?) {
            self.symbology = symbology
            self.text = text
        }

        /// `readScannedCode(c.format, c.rawValue)`: what the code holds, or nil for one to pass over.
        public var reading: ScanCodes.Reading? { ScanCodes.readScannedCode(symbology?.format, text) }
    }

    // MARK: The camera loop

    /// How often the page looks at the camera: its `tick` runs every 250 ms.
    public static let tick: Duration = .milliseconds(250)

    /// What one look at the camera leads to.
    public enum Step: Equatable, Sendable {
        /// Look this number up: the camera stops (`lookUpBarcode(hit.code)`).
        case lookUp(String)
        /// Say what this code is instead (`noProductNote`, or `BarcodeScan.noProductNote` until the app
        /// reads labels), the camera still looking.
        case tell(ScanCodes.Kind)
        /// Say `ScanCodes.scanHint` again: no such code has been in view for `ScanCodes.noteClear`.
        case hint
    }

    /// The page's `tick` from the moment the camera is ready, one look at a time: which code in view is
    /// looked up, and when a code with no product number is said and the hint comes back. A new one for
    /// each start of the camera, as the page's `told` and `toldSeen` are.
    public struct Watch: Sendable {
        /// The kind of code with no product number the person was last told about (`told`).
        private var told: ScanCodes.Kind?
        /// When such a code was last in view (`toldSeen`).
        private var toldSeen: Duration = .zero
        /// A code with no product number other than a case's has been in view since this watch began:
        /// what sets the page's `s.labelOffer`, which shows "Photograph the label" under the line.
        ///
        /// The page's flag lasts longer than a watch. It is reset only when the scan screen opens
        /// (`startScan`), not when the camera starts again ("Use the camera again", or a return from the
        /// background, which both call `startCamera`), so the button stays from the first such code until
        /// the screen is left, with the camera on or off. The page's comment beside it ("it stays until the
        /// camera starts again") says otherwise; its code is what C3 ports. A watch is new at each start, so
        /// C3 keeps the offer on the screen once any watch has set this, until the screen closes. The app has
        /// no label screen yet (C3), so nothing shows it.
        public private(set) var labelOffer = false

        public init() {}

        /// One look at the codes in view, `now` counted from any fixed moment. A grocery barcode first, as
        /// before #100; then a product number from any other code. A code with no product number is said
        /// once, and the camera keeps looking; when none has been in view for `ScanCodes.noteClear`, the
        /// hint comes back, and the next such code is told afresh. Nil: nothing changes.
        public mutating func look(at codes: [Code], now: Duration) -> Step? {
            let read = codes.compactMap(\.reading)
            for reading in read {
                if case .retail(let code) = reading { return .lookUp(code) }
            }
            for reading in read {
                if case .code(let code) = reading { return .lookUp(code) }
            }
            for reading in read {
                guard case .noProduct(let kind) = reading else { continue }
                toldSeen = now
                guard kind != told else { return nil }
                told = kind
                if kind != .case { labelOffer = true }
                return .tell(kind)
            }
            if told != nil, now - toldSeen >= ScanCodes.noteClear {
                told = nil
                return .hint
            }
            return nil
        }
    }

    /// `noProductNote(kind)` until the app reads labels (C3): the page's words without "or photograph its
    /// Nutrition Facts label", which point at a button the app does not have yet. A case's is the page's.
    public static func noProductNote(_ kind: ScanCodes.Kind) -> String {
        let page = ScanCodes.noProductNote(kind)
        let label = ", or photograph its Nutrition Facts label."
        guard page.hasSuffix(label) else { return page }
        return String(page.dropLast(label.count)) + "."
    }

    /// The line under the camera while it starts (`setScanNote` in `startCamera`).
    public static let starting = "Starting the camera…"

    /// Why the camera is off and the number must be typed, in the words of the page's `cameraProblem`
    /// and `giveUp` where an iPhone has the same case.
    public enum CameraProblem: Equatable, Sendable {
        /// The device has no camera (the simulator): the page's `NotFoundError`.
        case noCamera
        /// There is a camera, but VisionKit cannot read codes on this device
        /// (`DataScannerViewController.isSupported` is false: Apple names a chip before the A12 Bionic, and
        /// visionOS). No iPhone that runs iOS 26 is one.
        case cannotScan
        /// The person said no to the camera, or Screen Time or a profile restricts it: the page's
        /// `NotAllowedError`, pointed at the iPhone's Settings as the photo's camera is.
        case turnedOff
        /// The scanner would not start (`startScanning()` threw): the page's words for any other failure.
        case wouldNotStart
        /// The scanner stopped while it was looking: the page's words for a reader that keeps failing.
        case stopped

        public var message: String {
            switch self {
            case .noCamera: "No camera was found. Type the number instead."
            case .cannotScan: "This device cannot read barcodes with its camera. Type the number instead."
            case .turnedOff:
                "The camera is turned off for Snap and Log. Turn it on in Settings, under Privacy & Security, Camera, or type the number instead."
            case .wouldNotStart: "The camera would not start. Type the number instead."
            case .stopped: "The barcode reader stopped working. Type the number instead."
            }
        }
    }

    // MARK: The typed number

    /// The field's `maxlength="20"`, counted as a browser counts it, in UTF-16 units.
    public static let typedMax = 20

    /// What the field keeps of what is typed or pasted: at most `typedMax` UTF-16 units, cut at the end of
    /// a whole character, as `maxlength` stops a browser.
    public static func typedLimited(_ text: String) -> String {
        var kept = text
        while kept.utf16.count > typedMax { kept.removeLast() }
        return kept
    }

    /// What "Look it up" does with the field.
    public enum Typed: Equatable, Sendable {
        /// Nothing is typed: the field's `required` stops the form, and the cursor goes to the field.
        case empty
        /// Not 8 to 14 digits: say `ScanCodes.typedNumberError`.
        case notANumber
        /// Look up these digits.
        case lookUp(String)
    }

    /// `lookUpTyped`: the digits typed, when there are 8 to 14 of them.
    public static func typed(_ text: String) -> Typed {
        if text.isEmpty { return .empty }
        return ScanCodes.typedNumber(text).map(Typed.lookUp) ?? .notANumber
    }

    /// The request for a code: GET /api/foods/barcode/:code, the code written by `encodeURIComponent`.
    public static func lookUpPath(_ code: String) -> String {
        "/api/foods/barcode/\(JS.encodeURIComponent(code))"
    }
}
