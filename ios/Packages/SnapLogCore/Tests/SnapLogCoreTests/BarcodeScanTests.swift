import Foundation
import SnapLogCore
import Testing

// The scan screen (#31, A6b): the codes asked of the iPhone's scanner, the camera loop's choice among
// the codes in view, the typed number, and where each answer of GET /api/foods/barcode/:code leads, with
// the words of the screens it leads to. The website has no unit tests for these. The answers are the
// server's own and the expected words and steps the page's own, both printed by Node (BarcodeAnswers.swift).

private func refusal(_ status: Int, _ body: String) throws -> APIError {
    try #require(APIError.from(status: status, body: Data(body.utf8), retryAfter: nil))
}

private func answer(_ body: String) throws -> BarcodeAnswer {
    try JSONDecoder().decode(BarcodeAnswer.self, from: Data(body.utf8))
}

private func code(_ name: String) throws -> String {
    try #require(ServerAnswers.barcodeCodes[name])
}

/// The credit as the page shows it: its text, the links' words in their place.
private func creditText(_ p: Product) -> String? {
    ProductInfo.credit(p)?.map { part in
        switch part {
        case .text(let text): text
        case .link(_, let text): text
        }
    }.joined()
}

private let kinds: [ScanCodes.Kind] = [.link, .text, .case, .weighed]

// ---- what the scanner is asked to read

@Test func theScannerIsAskedForEveryFormatThePageReadsButUpcA() {
    let page = Set(ScanCodes.barcodeFormats + ScanCodes.moreFormats)
    let app = BarcodeScan.Symbology.allCases.map(\.format)
    #expect(Set(app) == page.subtracting(["upc_a"]), "Vision has no UPC-A; it reads one as an EAN-13")
    #expect(Set(app).count == app.count, "two symbologies give one format")
    // The names are Vision's constants', which the app maps in a switch.
    #expect(BarcodeScan.Symbology.allCases.map(\.rawValue) == [
        "ean13", "ean8", "upce", "qr", "microQR", "dataMatrix", "gs1DataBar", "gs1DataBarExpanded", "gs1DataBarLimited", "itf14",
    ])
}

@Test func aCodeIsReadAsThePageReadsItsFormat() {
    #expect(BarcodeScan.Code(.ean13, "0036000291452").reading == .retail("0036000291452"))
    #expect(BarcodeScan.Code(.ean13, "036000291452").reading == .retail("036000291452"), "a UPC-A written in 12 digits")
    #expect(BarcodeScan.Code(.upce, "04252614").reading == .retail("042100005264"))
    #expect(BarcodeScan.Code(.itf14, "10012345678902").reading == .noProduct(.case))
    #expect(BarcodeScan.Code(.qr, "https://id.gs1.org/01/09506000134352").reading == .code("9506000134352"))
    #expect(BarcodeScan.Code(nil, "0036000291452").reading == nil, "a code the app did not ask for")
    #expect(BarcodeScan.Code(.ean13, nil).reading == nil, "a code with no text")
}

// ---- the camera loop

/// A line of the page's loop ("<ms> say <words>") as `Watch` gives it: "<ms> tell <kind>" or "<ms> hint".
/// Its other lines ("<ms> lookUp <code>", "<ms> labelOffer true") are the same in both.
private func asWatchSaysIt(_ line: String) throws -> String {
    let parts = line.split(separator: " ", maxSplits: 2).map(String.init)
    guard parts.count == 3, parts[1] == "say" else { return line }
    if parts[2] == ScanCodes.scanHint { return "\(parts[0]) hint" }
    let kind = try #require(kinds.first { ScanCodes.noProductNote($0) == parts[2] }, "the page said \(parts[2])")
    return "\(parts[0]) tell \(kind)"
}

@Test func theCameraLoopDoesWhatThePagesLoopDoes() throws {
    #expect(BarcodePage.cameraRuns.count == 5)
    for run in BarcodePage.cameraRuns {
        let frames = try run.frames.map { frame -> (from: Int, to: Int, codes: [BarcodeScan.Code]) in
            let codes = try frame.codes.map { code -> BarcodeScan.Code in
                let symbology = try #require(BarcodeScan.Symbology.allCases.first { $0.format == code.format }, "\(code.format)")
                return BarcodeScan.Code(symbology, code.text)
            }
            return (from: frame.from, to: frame.to, codes: codes)
        }
        // The page's start, before its first look: the app says the first and the last of these.
        #expect(Array(run.events.prefix(3)) == [
            "0 say \(BarcodeScan.starting)", "0 say Loading the barcode reader…", "0 say \(ScanCodes.scanHint)",
        ])
        let expected = try run.events.dropFirst(3).map(asWatchSaysIt)

        var watch = BarcodeScan.Watch()
        var got: [String] = []
        var offered = false
        var at = 0
        looking: while at <= 12000 {
            let codes = frames.first { at >= $0.from && at < $0.to }?.codes ?? []
            switch watch.look(at: codes, now: .milliseconds(at)) {
            case .lookUp(let code)?:
                got.append("\(at) lookUp \(code)")
                break looking
            case .tell(let kind)?: got.append("\(at) tell \(kind)")
            case .hint?: got.append("\(at) hint")
            case nil: break
            }
            if watch.labelOffer != offered {
                offered = watch.labelOffer
                got.append("\(at) labelOffer \(offered)")
            }
            at += 250
        }
        #expect(got == expected, "\(run.name)")
    }
}

@Test func theLoopLooksEvery250Milliseconds() {
    #expect(BarcodeScan.tick == .milliseconds(250))
}

@Test func theNotesUnderTheCameraOfferTheLabelAsThePagesDo() {
    #expect(ScanCodes.noProductNote(.link) == "That code is a web link, not a product barcode. Look for a barcode with numbers under it, or photograph its Nutrition Facts label.")
    #expect(ScanCodes.noProductNote(.text) == "That code holds no product number. Look for a barcode with numbers under it, or photograph its Nutrition Facts label.")
    #expect(ScanCodes.noProductNote(.weighed) == "That code is for food sold by weight, which no food database knows. Look for a barcode with numbers under it, or photograph its Nutrition Facts label.")
    #expect(ScanCodes.noProductNote(.case) == "That barcode is for a case or a pack of several, not one item. Scan the barcode on one item instead.")
}

@Test func whyTheCameraIsOffIsSaidInThePagesWordsWhereThereAreSome() {
    // The page's `cameraProblem` and `giveUp` (public/app.js at commit 142544b).
    #expect(BarcodeScan.CameraProblem.noCamera.message == "No camera was found. Type the number instead.")
    #expect(BarcodeScan.CameraProblem.wouldNotStart.message == "The camera would not start. Type the number instead.")
    #expect(BarcodeScan.CameraProblem.stopped.message == "The barcode reader stopped working. Type the number instead.")
    // The app's own, for cases the page words for a browser.
    #expect(BarcodeScan.CameraProblem.turnedOff.message ==
        "The camera is turned off for Snap and Log. Turn it on in Settings, under Privacy & Security, Camera, or type the number instead.")
    #expect(BarcodeScan.CameraProblem.cannotScan.message == "This device cannot read barcodes with its camera. Type the number instead.")
    #expect(BarcodeScan.starting == "Starting the camera…")
}

// ---- the typed number

@Test func aTypedNumberIsCheckedAsThePageChecksIt() {
    #expect(BarcodeScan.typed("") == .empty)
    #expect(BarcodeScan.typed(" ") == .notANumber, "`required` lets a space through, and the digits check stops it")
    #expect(BarcodeScan.typed("1234567") == .notANumber)
    #expect(BarcodeScan.typed("123456789012345") == .notANumber)
    #expect(BarcodeScan.typed("0 51500 25516 2") == .lookUp("051500255162"))
    #expect(BarcodeScan.typed("12345678") == .lookUp("12345678"))
    #expect(BarcodeScan.typed("12345678901234") == .lookUp("12345678901234"))
    #expect(ScanCodes.typedNumberError == "A barcode number has 8 to 14 digits. Type all of them, including the small ones at each end.")
}

@Test func theFieldKeepsTwentyUnitsAsMaxlengthDoes() {
    #expect(BarcodeScan.typedLimited("0515002551620515002551") == "05150025516205150025")
    #expect(BarcodeScan.typedLimited("05150025516205150025") == "05150025516205150025")
    // An emoji is two UTF-16 units, and is not cut in half.
    #expect(BarcodeScan.typedLimited("051500255162051500😀1") == "051500255162051500😀")
    #expect(BarcodeScan.typedLimited("0515002551620515002😀") == "0515002551620515002")
}

@Test func aCodeIsLookedUpAtItsAddress() throws {
    #expect(BarcodeScan.lookUpPath("0051500255162") == "/api/foods/barcode/0051500255162")
    #expect(BarcodeScan.lookUpPath("12 3/4") == "/api/foods/barcode/12%203%2F4")
    let request = APIRequest.get(BarcodeScan.lookUpPath(try code("productTyped")))
    #expect(request.method == "GET")
    #expect(request.body == nil)
}

// ---- where an answer goes

@Test func aProductOrAQuestionIsReadFromTheServersAnswer() throws {
    guard case .product(let typed) = try answer(ServerAnswers.barcodeProductTyped) else {
        Issue.record("not a product")
        return
    }
    #expect(typed.barcode == "0051500255162")
    #expect(typed.name == "Creamy Peanut Butter")
    #expect(try answer(ServerAnswers.barcodeProductScanned) == .product(typed), "the typed UPC-A and the scanned EAN-13 are one product")
    #expect(BarcodeOutcome(try answer(ServerAnswers.barcodeProductTyped)) == .product(typed))

    guard case .question(let asked, let offer) = try answer(ServerAnswers.barcodeQuestion) else {
        Issue.record("not a question")
        return
    }
    #expect(asked.barcode == "00125307")
    #expect(asked.storeBarcode == "store")
    #expect(offer.count == 36, "the offer's id, a UUID")
    #expect(BarcodeOutcome(try answer(ServerAnswers.barcodeQuestion)) == .question(asked, offer: offer))

    // An answer with neither, and a question without its offer, are not answers.
    #expect(throws: DecodingError.self) { try answer(#"{"offer":"x"}"#) }
    let noOffer = ServerAnswers.barcodeQuestion.replacingOccurrences(of: #","offer":"\#(offer)""#, with: "")
    #expect(noOffer != ServerAnswers.barcodeQuestion)
    #expect(throws: DecodingError.self) { try answer(noOffer) }
}

@Test func aBarcodeNobodyKnowsGoesWhereThePageSendsIt() throws {
    let rows: [(name: String, status: Int, body: String, page: (title: String, first: String, error: String?, photoInstead: Bool))] = [
        ("notKnown", 404, ServerAnswers.barcodeNotKnown, BarcodePage.labelNotKnown),
        ("weighed", 404, ServerAnswers.barcodeWeighed, BarcodePage.labelWeighed),
        ("storeNotKnown", 404, ServerAnswers.barcodeStoreNotKnown, BarcodePage.labelStore),
        ("tooManyThisMinute", 429, ServerAnswers.barcodeTooManyThisMinute, BarcodePage.labelTooMany),
        ("notAnswering", 503, ServerAnswers.barcodeNotAnswering, BarcodePage.labelNotAnswering),
    ]
    for row in rows {
        let barcode = try code(row.name)
        let outcome = BarcodeOutcome(code: barcode, refusal: try refusal(row.status, row.body))
        guard case .notKnown(let notKnown)? = outcome else {
            Issue.record("\(row.name) went to \(String(describing: outcome))")
            continue
        }
        #expect(notKnown.barcode == barcode)
        #expect(notKnown.title == row.page.title, "\(row.name)")
        let screen = LabelScreen(.notKnown(notKnown))
        #expect(screen.paragraphs.first == row.page.first, "\(row.name)")
        #expect(notKnown.notAskedBecause == row.page.error, "\(row.name)")
        #expect(screen.openingError == row.page.error, "\(row.name)")
        #expect(notKnown.offersPhotoInstead == row.page.photoInstead, "\(row.name)")
    }

    let weighed = BarcodeOutcome(code: try code("weighed"), refusal: try refusal(404, ServerAnswers.barcodeWeighed))
    guard case .notKnown(let store)? = weighed else {
        Issue.record("not the label screen")
        return
    }
    #expect(store.store?.kind == "weighed")
    #expect(try refusal(404, ServerAnswers.barcodeStoreNotKnown).storeBarcode == "store")
    #expect(try refusal(404, ServerAnswers.barcodeNotKnown).storeBarcode == nil)

    // Every limit, and the databases not answering: not asked, in the server's words.
    for (status, body) in [(429, ServerAnswers.barcodeTooManyToday), (503, ServerAnswers.barcodeEveryoneThisMinute)] {
        let error = try refusal(status, body)
        #expect(BarcodeOutcome(code: "5901234140997", refusal: error)
            == .notKnown(BarcodeNotKnown(barcode: "5901234140997", store: nil, notAskedBecause: error.message)))
    }
}

@Test func anyOtherRefusalStaysOnTheScanScreen() throws {
    for (status, body) in [(400, ServerAnswers.barcodeBadCheckDigit), (507, ServerAnswers.barcodeStorageFull)] {
        let error = try refusal(status, body)
        #expect(BarcodeOutcome(code: "051500255163", refusal: error) == nil, "\(status)")
        #expect(APIError.message(for: error) == error.message)
    }
    #expect(try refusal(400, ServerAnswers.barcodeBadCheckDigit).message == "That barcode number is not right. Check the digits.")
    #expect(BarcodeOutcome(code: "051500255162", refusal: .noConnection) == nil)
    // A 503 that is not the barcode route's, with no `label`, is not a reason to offer the label.
    #expect(BarcodeOutcome(code: "051500255162", refusal: APIError(kind: .unavailable, status: 503, message: "Busy.")) == nil)
}

// ---- the words of the screens it leads to

@Test func theProductsCardSaysWhatThePagesSays() throws {
    let rows: [(body: String, page: (title: String, lines: [String]))] = [
        (ServerAnswers.barcodeProductTyped, BarcodePage.productTyped),
        (ServerAnswers.barcodeProductUsda, BarcodePage.productUsda),
        (ServerAnswers.barcodeOthersLabel, BarcodePage.othersLabel),
        (ServerAnswers.barcodeMine, BarcodePage.mine),
    ]
    for row in rows {
        guard case .product(let p) = try answer(row.body) else {
            Issue.record("not a product")
            continue
        }
        let lines: [String?] = [
            ProductInfo.productName(p), p.brand.isEmpty ? nil : p.brand, BarcodeScreens.numbersFrom(p),
            BarcodeScreens.uncheckedLine(p), ProductInfo.per100Line(p), creditText(p), BarcodeScreens.barcodeLine(p),
        ]
        #expect(lines.compactMap { $0 } == row.page.lines)
        #expect(row.page.title == "Scanned food")
    }
}

@Test func onlyAnotherPersonsLabelCanBeReported() throws {
    guard case .product(let p) = try answer(ServerAnswers.barcodeOthersLabelReported) else {
        Issue.record("not a product")
        return
    }
    #expect(p.labelID == 7)
    #expect(p.reported)
    let report = try #require(LabelReport(p))
    #expect(report.path == "/api/foods/barcode/5901234123457/report")
    #expect(String(decoding: try JSONEncoder().encode(report), as: UTF8.self) == #"{"label_id":7}"#)
    let again = try JSONDecoder().decode(Product.self, from: JSONEncoder().encode(p))
    #expect(again == p)

    // A server from before the report sends no `label_id`, so nothing is offered; nor on any other product.
    for body in [ServerAnswers.barcodeOthersLabel, ServerAnswers.barcodeMine, ServerAnswers.barcodeProductTyped] {
        guard case .product(let other) = try answer(body) else {
            Issue.record("not a product")
            continue
        }
        #expect(LabelReport(other) == nil)
        #expect(!other.reported)
    }

    // "Use up what's left" keeps the product, so the report is offered there too.
    var draft = UseUpDraft(calories: 500, slot: nil)
    draft.show(p)
    #expect(draft.found?.product == p)
}

@Test func theQuestionSaysWhatThePagesSays() throws {
    guard case .question(let p, _) = try answer(ServerAnswers.barcodeQuestion) else {
        Issue.record("not a question")
        return
    }
    let lines: [String] = [
        BarcodeScreens.questionLine, BarcodeScreens.listsAs(p), ProductInfo.productName(p), p.brand,
        ProductInfo.per100Line(p), creditText(p) ?? "",
    ]
    #expect(lines == BarcodePage.question.lines)
    #expect(BarcodePage.question.title == "Is this your food?")
}
