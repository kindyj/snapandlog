import Foundation
import SnapLogCore
import Testing

// The amount screen ("Scanned food") and "Is this your food?" (#31, A7b). The website has no unit tests
// for these. The answers are the server's own, and the expected words, numbers and bodies are the page's
// own, both printed by Node (AmountAnswers.swift).

private func product(_ body: String) throws -> Product {
    switch try JSONDecoder().decode(BarcodeAnswer.self, from: Data(body.utf8)) {
    case .product(let p): return p
    case .question(let p, _): return p
    }
}

private func refusal(_ status: Int, _ body: String) throws -> APIError {
    try #require(APIError.from(status: status, body: Data(body.utf8), retryAfter: nil))
}

private func mode(_ text: String) throws -> Serving.Mode {
    try #require(Serving.Mode(rawValue: text))
}

/// A body as the app sends it: APIRequest's JSON, its keys sorted.
private func sent(_ body: some Encodable) throws -> String {
    String(decoding: try #require(try APIRequest.post("/api/meals", json: body).body), as: UTF8.self)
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

/// The calories as the page writes them, "23,520 kcal", as a number.
private func calories(_ kcal: String) -> Double? {
    guard kcal.hasSuffix(" kcal") else { return nil }
    return Double(kcal.dropLast(5).replacingOccurrences(of: ",", with: ""))
}

/// The page's `dayLabel`, as it stood in when the page was run.
private func dayName(_ day: String) -> String {
    ["2026-12-09": "Today", "2026-12-08": "Yesterday"][day] ?? "Mon, Dec 7"
}

// ---- the screen as it opens

@Test func theAmountScreenOpensAsThePagesDoes() throws {
    for row in AmountPage.starts {
        let p = try product(row.product)
        let start = Serving.productStart(p)
        let opensIn = try mode(row.mode)
        #expect(start.mode == opensIn, "\(p.name)")
        #expect(start.amount == row.amount, "\(p.name)")
        #expect(Serving.unitChoices(p).map(\.value.rawValue) == row.values, "\(p.name)")
        #expect(Serving.unitChoices(p).map(\.label) == row.choices, "\(p.name)")

        let note = Serving.unitNote(p, start.mode)
        // As the page drew it before the AI was asked (`asking: false`), as for a product it is not asked about.
        let lines = (note.isEmpty ? [] : [note]) + [ProductAmount.servingLine(p, asking: false)].compactMap { $0 }
        #expect(lines == row.lines, "\(p.name)")

        if let e = Serving.eaten(p, start) {
            #expect(e.calories == calories(row.kcal), "\(p.name)")
            #expect(Serving.eatenLine(p, e) == row.detail, "\(p.name)")
        } else {
            #expect(row.kcal == ProductAmount.enterAmount, "\(p.name)")
            #expect(row.detail.isEmpty, "\(p.name)")
        }
        #expect(ProductAmount.addLabel(dayName: "Today") == row.add)

        let top: [String?] = [
            ProductInfo.productName(p) + p.brand, BarcodeScreens.numbersFrom(p), BarcodeScreens.uncheckedLine(p),
            ProductInfo.per100Line(p), creditText(p), BarcodeScreens.barcodeLine(p),
        ]
        #expect(top.compactMap { $0 } == row.top, "\(p.name)")
    }
}

@Test func theServingLineIsThePages() throws {
    #expect(ProductAmount.servingLine(try product(ServerAnswers.amountPeanutButter), asking: false) == nil)
    #expect(ProductAmount.servingLine(try product(ServerAnswers.amountPeanutButter), asking: true) == nil)
    #expect(ProductAmount.servingLine(try product(ServerAnswers.amountNoServing), asking: false)
        == "No serving size is known for this product, so there is no amount to start from. Type how much you ate, or give the serving size from the package.")
    #expect(ProductAmount.servingLine(try product(ServerAnswers.amountNoServing), asking: true)
        == "No serving size is known for this product. Asking the AI for the usual one…")
    #expect(ProductAmount.servingLine(try product(ServerAnswers.amountGuess), asking: false)
        == "This serving size is the AI's guess, not what is printed: 3 cookies (35g). Check it against the package, or give the real one.")
    // ---- not in the page's runs: a guess with no words of its own is said by its weight.
    var bare = try product(ServerAnswers.amountGuess)
    bare.servingGuess = ServingGuess(servingG: 35, servingText: "")
    #expect(ProductAmount.servingLine(bare, asking: false)
        == "This serving size is the AI's guess, not what is printed: 35 g. Check it against the package, or give the real one.")
}

// ---- an amount entered, and what "Add it" sends

@Test func whatAddSendsIsWhatThePageSends() throws {
    let byName = Dictionary(uniqueKeysWithValues: AmountPage.adds.map { ($0.name, $0) })
    for row in AmountPage.adds {
        let p = try product(row.product)
        let unit = try mode(row.mode)
        let amount = ProductAmount.typed(Serving.Amount(mode: unit, amount: ""), row.typed)
        #expect(ProductAmount.addLabel(dayName: dayName(row.day)) == row.add, "\(row.name)")
        let body = ProductAmount.body(p, amount, day: row.day, slot: row.slot)

        if row.name == "pbComma" {
            // The app's difference: a lone comma is the decimal point, so "1,5" is the page's "1.5".
            let point = try #require(byName["pbPoint"])
            #expect(amount.amount == "1.5")
            #expect(try sent(try #require(body)) == point.body)
            #expect(Serving.eaten(p, amount)?.calories == calories(point.kcal))
            continue
        }
        if let expected = row.body {
            #expect(try sent(try #require(body, "\(row.name)")) == expected, "\(row.name)")
            let e = try #require(Serving.eaten(p, amount))
            #expect(e.calories == calories(row.kcal), "\(row.name)")
            #expect(Serving.eatenLine(p, e) == row.detail, "\(row.name)")
        } else {
            // The page's Add is disabled; the app's sends nothing.
            #expect(body == nil, "\(row.name)")
            #expect(Serving.eaten(p, amount) == nil, "\(row.name)")
            #expect(row.kcal == ProductAmount.enterAmount, "\(row.name)")
        }
    }
}

@Test func theTestsStepsGoAsThePagesDo() throws {
    let p = try product(ServerAnswers.amountPeanutButter)
    let choices = Serving.unitChoices(p)
    var amount = Serving.productStart(p)
    var states: [Serving.Amount] = [amount]
    amount = ProductAmount.typed(amount, "2")
    states.append(amount)
    amount = Serving.switchUnit(p, amount, to: .grams)
    states.append(amount)
    amount = Serving.switchUnit(p, amount, to: .oz)
    states.append(amount)
    amount = ProductAmount.typed(amount, "")
    states.append(amount)
    amount = ProductAmount.typed(amount, "3")
    states.append(amount)
    #expect(states.count == AmountPage.steps.count)
    for (s, step) in zip(states, AmountPage.steps) {
        #expect(s.amount == step.amount, "\(step.label)")
        #expect(choices.first { $0.value == s.mode }?.label == step.unit, "\(step.label)")
        let note = Serving.unitNote(p, s.mode)
        #expect((note.isEmpty ? [] : [note]) == step.lines, "\(step.label)")
        if let e = Serving.eaten(p, s) {
            #expect(e.calories == calories(step.kcal), "\(step.label)")
            #expect(Serving.eatenLine(p, e) == step.detail, "\(step.label)")
        } else {
            #expect(step.kcal == ProductAmount.enterAmount, "\(step.label)")
        }
    }
    #expect(try sent(try #require(ProductAmount.body(p, amount, day: "2026-12-09", slot: "dinner"))) == AmountPage.stepsBody)
}

@Test func theServersAnswersToAddAreRead() throws {
    let saved = try JSONDecoder().decode(MealSaved.self, from: Data(ServerAnswers.mealAdded.utf8))
    #expect(saved.id == 1)
    #expect(saved.notice == nil)
    // A refusal is said in the server's words, above the part of the day.
    #expect(try refusal(400, ServerAnswers.mealTooBig).message == "items.0.calories: Too big: expected number to be <=20000")
    #expect(try refusal(429, ServerAnswers.mealDayFull).message == "A day can hold 100 meals, and this day is full.")
    #expect(try refusal(429, ServerAnswers.mealTooManyToday).message
        == "You have logged 300 meals in the last 24 hours, the most an account can. Try again later.")
    #expect(try refusal(429, ServerAnswers.mealTooManyInAll).message
        == "Your account holds 30,000 meals, the most it can. Delete some old ones to log more.")
    #expect(try refusal(507, ServerAnswers.mealStorageFull).message.hasPrefix("Snap and Log has run out of storage space"))
}

@Test func aLoneCommaIsTheDecimalPoint() {
    let rows: [(typed: String, read: String)] = [
        ("1,5", "1.5"), (",5", ".5"), ("12,", "12."), ("1.5", "1.5"), ("1,000.5", "1,000.5"), ("1,2,3", "1,2,3"), ("", ""),
    ]
    for row in rows {
        #expect(Numbers.withPoint(row.typed) == row.read, "\(row.typed)")
    }
    // Typing keeps the unit and drops the exact grams of a unit change and the note, as `typeAmount` does.
    let typed = ProductAmount.typed(Serving.Amount(mode: .oz, amount: "2.258", exact: 64, note: "Moved."), "2,5")
    #expect(typed == Serving.Amount(mode: .oz, amount: "2.5", exact: nil, note: ""))
}

@Test func aPointAtTheEndIsReadAsSafariReadsIt() throws {
    // "1." is one serving, as Safari gives the page's number field: WebKit drops a point at the end
    // before it reads the number. The HTML standard's own rule gives no amount for it until a digit
    // follows. docs/ios.md lists it beside the lone comma.
    let p = try product(ServerAnswers.amountPeanutButter)
    let point = ProductAmount.typed(Serving.productStart(p), "1.")
    let one = ProductAmount.typed(Serving.productStart(p), "1")
    #expect(point.amount == "1.")
    #expect(Serving.eaten(p, point) == Serving.eaten(p, one))
    #expect(try sent(try #require(ProductAmount.body(p, point, day: "2026-12-09", slot: "lunch")))
        == sent(try #require(ProductAmount.body(p, one, day: "2026-12-09", slot: "lunch"))))
}

// ---- "Is this your food?"

@Test func theQuestionsYesAndNoAreThePages() throws {
    let answer = try JSONDecoder().decode(BarcodeAnswer.self, from: Data(ServerAnswers.amountQuestion.utf8))
    guard case .question(let p, let offer) = answer else {
        Issue.record("not a question")
        return
    }
    #expect([BarcodeScreens.yes, BarcodeScreens.no] == Array(AmountPage.questionButtons.dropFirst()))
    #expect(BarcodeScreens.yesKeeps == AmountPage.questionWords.last)

    // Yes sends back the offer's id, and opens the amount screen on the person's own copy.
    #expect(BarcodeKeep.path(try #require(p.barcode)) == AmountPage.yesPath)
    #expect(try sent(BarcodeKeep(offer: offer)) == AmountPage.yesBody)
    let kept = try JSONDecoder().decode(BarcodeKept.self, from: Data(ServerAnswers.keepYes.utf8)).product
    #expect(kept.mine)
    #expect(kept.origin == "off")
    #expect(kept.barcode == "00125307")

    // No opens the label screen, as a store's own number, for the reason the page gives.
    let no = BarcodeNotKnown.notTheirs(p)
    #expect(no.barcode == "00125307")
    #expect(no.store == BarcodeNotKnown.Store(kind: AmountPage.noKind, why: AmountPage.noWhy))
    #expect(no.notAskedBecause == nil)
    #expect(no.title == "The store's own barcode")
    #expect(LabelScreen(.notKnown(no)).paragraphs.first == AmountPage.noWhy)
    #expect(no.offersPhotoInstead)
}

@Test func yesRefusedIsSaidInTheServersWords() throws {
    let rows: [(status: Int, body: String, words: String)] = [
        (409, ServerAnswers.keepAgain, "You already have your own numbers for this barcode, so nothing was changed. Scan it again to use them."),
        (409, ServerAnswers.keepChanged, "The food database's answer for this barcode has changed since this screen was shown. Scan it again."),
        (409, ServerAnswers.keepGone, "That answer is no longer here. Scan the barcode again."),
        (400, ServerAnswers.keepBadCheckDigit, "That barcode number is not right. Check the digits."),
        (429, ServerAnswers.keepTooMany, "You have saved your own numbers for 2,000 products, the most an account can."),
    ]
    for row in rows {
        #expect(try refusal(row.status, row.body).message == row.words)
    }
    #expect(try refusal(507, ServerAnswers.keepFull).message.hasPrefix("Snap and Log has run out of storage space"))
}

// ---- the limit's words

@Test func theLimitsWordsAreSaidWholeOnTheLabelScreen() throws {
    let rows: [(status: Int, body: String, line: String)] = [
        (429, ServerAnswers.barcodeTooManyThisMinute, "That is a lot of barcodes in a minute. Wait a minute, or photograph the nutrition label instead."),
        (429, ServerAnswers.barcodeVisitorThisMinute, "A lot of barcodes have been looked up from your network this minute. Wait a minute, or photograph the nutrition label instead."),
        (429, ServerAnswers.barcodeTooManyToday, "You have used all 60 barcode lookups for the last 24 hours. Photograph the nutrition label instead."),
        (503, ServerAnswers.barcodeEveryoneThisMinute, "Everyone is looking up barcodes right now. Try again in a minute, or photograph the nutrition label instead."),
        (503, ServerAnswers.barcodeNotAnswering, "The food databases are not answering right now. Photograph the nutrition label instead, or try again in a few minutes."),
    ]
    for row in rows {
        let error = try refusal(row.status, row.body)
        guard case .notKnown(let notKnown)? = BarcodeOutcome(code: "5901234130097", refusal: error) else {
            Issue.record("\(row.line) did not lead to the label screen")
            continue
        }
        #expect(notKnown.notAskedBecause == error.message)
        let screen = LabelScreen(.notKnown(notKnown))
        #expect(screen.openingError == row.line)
        #expect(screen.offersNoLabel)
        #expect(screen.paragraphs.first?.hasPrefix("Barcode 5901234130097 could not be looked up just now. ") == true)
    }
    // A lookup that asked the databases says no error.
    #expect(LabelScreen(.notKnown(BarcodeNotKnown(barcode: "1", store: nil, notAskedBecause: nil))).openingError == nil)
}
