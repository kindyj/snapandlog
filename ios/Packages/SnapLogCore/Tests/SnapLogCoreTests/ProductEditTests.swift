import Foundation
import SnapLogCore
import Testing

// "Fix the numbers" and the AI's serving guess on the amount screen (#31, C4). The website has no unit
// tests for these. The answers are the server's own, and the expected forms, bodies and screens are the
// page's own, both printed by Node (ProductEditAnswers.swift).

private func decoded(_ json: String) throws -> Product {
    try JSONDecoder().decode(Product.self, from: Data(json.utf8))
}

private func kept(_ answer: String) throws -> Product {
    try JSONDecoder().decode(BarcodeKept.self, from: Data(answer.utf8)).product
}

private func refusal(_ status: Int, _ body: String) throws -> APIError {
    try #require(APIError.from(status: status, body: Data(body.utf8), retryAfter: nil))
}

/// A body as the app sends it: APIRequest's JSON, its keys sorted.
private func sent(_ body: ProductEditBody) throws -> String {
    String(decoding: try #require(try APIRequest.put(ProductEditBody.path("1"), json: body).body), as: UTF8.self)
}

/// The form with these values, in `EditPage.Opened.form`'s order.
private func filled(_ p: Product, _ values: [String]) -> ProductEditForm {
    var form = ProductEditForm(p)
    form.name = values[0]
    form.brand = values[1]
    form.kcal = values[2]
    form.protein = values[3]
    form.carbs = values[4]
    form.fat = values[5]
    form.servingG = values[6]
    form.servingText = values[7]
    form.unit = values[8]
    return form
}

private func fields(_ form: ProductEditForm) -> [String] {
    [form.name, form.brand, form.kcal, form.protein, form.carbs, form.fat, form.servingG, form.servingText, form.unit]
}

private func mode(_ text: String) throws -> Serving.Mode {
    try #require(Serving.Mode(rawValue: text))
}

/// The calories as the page writes them, "1,234 kcal", as a number.
private func calories(_ kcal: String) -> Double? {
    guard kcal.hasSuffix(" kcal") else { return nil }
    return Double(kcal.dropLast(5).replacingOccurrences(of: ",", with: ""))
}

/// The amount screen for this product and amount, checked against the page's.
private func expectScreen(_ p: Product, _ s: Serving.Amount, asking: Bool, _ want: EditPage.Screen, _ name: String) throws {
    #expect(try s.mode == mode(want.mode), "\(name)")
    #expect(s.amount == want.amount, "\(name)")
    #expect(s.exact == want.exact, "\(name)")
    #expect(s.note == want.note, "\(name)")
    #expect(Serving.unitNote(p, s.mode) == want.unitNote, "\(name)")
    let line = ProductAmount.servingLine(p, asking: asking)
    #expect(line == want.servingLine, "\(name)")
    // "Type the serving size" stands under the serving line, whenever there is one.
    #expect((line != nil) == want.typeTheServing, "\(name)")
    #expect(BarcodeScreens.numbersFrom(p) == want.numbersFrom, "\(name)")
    #expect(ProductInfo.per100Line(p) == want.per100, "\(name)")
    if let e = Serving.eaten(p, s) {
        #expect(e.calories == calories(want.kcal), "\(name)")
        #expect(Serving.eatenLine(p, e) == want.detail, "\(name)")
    } else {
        #expect(want.kcal == ProductAmount.enterAmount, "\(name)")
        #expect(want.detail.isEmpty, "\(name)")
    }
}

// ---- the form as it opens

@Test func theFormOpensAsThePagesDoes() throws {
    #expect(!EditPage.opened.isEmpty)
    for row in EditPage.opened {
        let p = try decoded(row.product)
        var form = ProductEditForm(p)
        if row.walk.hasSuffix("grams chosen") {
            // "Measured in" changed after it opened: the words over the numbers and the serving follow.
            #expect(form.unit == "ml")
            form.unit = row.form[8]
        }
        #expect(fields(form) == row.form, "\(row.walk)")
        #expect(form.per100 == row.per100, "\(row.walk)")
        #expect(form.servingLabel == row.servingLabel, "\(row.walk)")
        #expect(form.error == nil)
    }
}

@Test func theFormsWordsAreThePages() {
    #expect(ProductEditForm.title == "Fix the numbers")
    #expect(ProductEditForm.intro == "Type the numbers from your package. They are saved for you alone: the next time you scan it you get these.")
    #expect([ProductEditForm.nameLabel, ProductEditForm.brandLabel, ProductEditForm.measuredIn] == ["Name", "Brand", "Measured in"])
    #expect(ProductEditForm.units.map(\.value) == ["g", "ml"])
    #expect(ProductEditForm.units.map(\.label) == ["Grams", "Millilitres"])
    #expect([ProductEditForm.kcalLabel, ProductEditForm.proteinLabel, ProductEditForm.carbsLabel, ProductEditForm.fatLabel] == ["kcal", "Protein g", "Carbs g", "Fat g"])
    #expect(ProductEditForm.printedLabel == "As printed")
    #expect(ProductEditForm.printedPlaceholder == "e.g. 2 tbsp (32g)")
    #expect(ProductEditForm.save == "Save my numbers")
    #expect(ProductAmount.typeTheServing == "Type the serving size")
    #expect(ProductAmount.theseNumbersAreWrong == "These numbers are wrong")
}

// ---- Save my numbers

@Test func saveSendsWhatThePageSendsAndRefusesWhatItRefuses() throws {
    #expect(EditPage.saves.count == 10)
    for row in EditPage.saves {
        let p = try decoded(row.product)
        let check = filled(p, row.form).check(for: p)
        if let body = row.body {
            guard case .send(let made) = check else {
                Issue.record("\(row.walk): \(check), where the page sent \(body)")
                continue
            }
            #expect(try sent(made) == body, "\(row.walk)")
        } else {
            // The page's own check, said in the form, about no one field.
            #expect(check == .refused(row.refused, nil), "\(row.walk)")
        }
    }
}

@Test func afterASaveTheScreenIsThePages() throws {
    var checked = 0
    for row in EditPage.saves {
        guard let after = row.after, let answer = row.answer else { continue }
        let before = try decoded(row.product)
        let saved = try kept(answer)
        #expect(row.status == 200)
        let amount = Serving.Amount(mode: try mode(row.mode), amount: row.amount, exact: row.exact, note: row.note)
        try expectScreen(saved, Serving.afterServingChange(before: before, product: saved, amount), asking: false, after, row.walk)
        checked += 1
    }
    #expect(checked == 7)
}

@Test func theServersRefusalsAreSaidInItsWords() throws {
    let rows: [(status: Int, body: String, words: String)] = [
        (400, ServerAnswers.saveBlankName, "name: Name the product."),
        (429, ServerAnswers.saveTooMany, "You have saved your own numbers for 2,000 products, the most an account can."),
        (400, ServerAnswers.saveServingTooBig, "serving_g: Too big: expected number to be <=5000"),
    ]
    for row in rows {
        #expect(try refusal(row.status, row.body).message == row.words)
    }
    #expect(try refusal(507, ServerAnswers.saveFull).message.hasPrefix("Snap and Log has run out of storage space"))
    // The blank name's refusal is the server's answer to the body the page sent.
    let blank = try #require(EditPage.saves.first { $0.walk == "pbBlankName" })
    #expect(blank.status == 400)
    #expect(blank.answer == ServerAnswers.saveBlankName)
}

@Test func theRequestsPathsAreThePages() {
    #expect(ProductEditBody.path("0051500255162") == "/api/foods/barcode/0051500255162")
    #expect(ServingGuessRequest.path("0044000001247") == "/api/foods/barcode/0044000001247/serving-guess")
}

// ---- what Safari checks first

@Test func theNumbersAreCheckedAsSafariChecksThem() throws {
    let p = try kept(ServerAnswers.amountPeanutButter)
    let full = ProductEditForm(p)
    // Each field from the top: nothing typed, text that is no number, and below 0.
    let numberFields: [(WritableKeyPath<ProductEditForm, String>, ProductEditForm.Field)] = [
        (\.kcal, .kcal), (\.protein, .protein), (\.carbs, .carbs), (\.fat, .fat),
    ]
    for (path, field) in numberFields {
        var form = full
        form[keyPath: path] = ""
        #expect(form.check(for: p) == .missing(field))
        form[keyPath: path] = "abc"
        #expect(form.check(for: p) == .refused("Enter a number", field))
        form[keyPath: path] = "-1"
        #expect(form.check(for: p) == .refused("Value must be greater than or equal to 0", field))
        form[keyPath: path] = "1e999"
        #expect(form.check(for: p) == .refused("Enter a number", field))
    }
    // The first that fails is the one said, from the top: the name before the numbers, kcal before fat.
    var form = full
    form.name = ""
    form.kcal = ""
    #expect(form.check(for: p) == .missing(.name))
    form.name = "Jif"
    form.fat = "x"
    #expect(form.check(for: p) == .missing(.kcal))
    // One serving may be empty; when typed it is checked as the others.
    form = full
    form.servingG = "abc"
    #expect(form.check(for: p) == .refused("Enter a number", .servingG))
    form.servingG = "-5"
    #expect(form.check(for: p) == .refused("Value must be greater than or equal to 0", .servingG))

    // Read as Safari reads the field: white space around it, a leading "+" and a point at the end go; a
    // lone comma is the point; -0 is 0; an exponent is a number.
    let readings: [(typed: String, sent: Double?)] = [
        (" 30 ", 30), ("+30", 30), ("30.", 30), ("30,5", 30.5), (".5", 0.5), ("1e2", 100), ("007", 7), ("0", nil), ("-0", nil), ("", nil),
    ]
    for row in readings {
        form = full
        form.servingG = row.typed
        guard case .send(let body) = form.check(for: p) else {
            Issue.record("\(row.typed) was not sent")
            continue
        }
        #expect(body.servingG == row.sent, "\(row.typed)")
    }
    form = full
    form.fat = "-0"
    guard case .send(let body) = form.check(for: p) else {
        Issue.record("-0 was not sent")
        return
    }
    #expect(try sent(body).contains(#""fat_100g":0,"#))
    #expect(body.fat100g.sign == .plus)
}

@Test func aNameOfSpacesIsSentAsThePageSendsIt() throws {
    let p = try kept(ServerAnswers.amountPeanutButter)
    var form = ProductEditForm(p)
    form.name = "   "
    guard case .send(let body) = form.check(for: p) else {
        Issue.record("a name of spaces was not sent")
        return
    }
    #expect(body.name == "")
}

@Test func textIsKeptToTheFieldsLength() {
    let long = String(repeating: "a", count: 130)
    #expect(ProductEditForm.limited(long).utf16.count == 120)
    #expect(ProductEditForm.limited("Oats") == "Oats")
    // Counted in UTF-16 units, cut at the end of a whole character.
    let emoji = String(repeating: "a", count: 119) + "\u{1F95C}"
    #expect(ProductEditForm.limited(emoji) == String(repeating: "a", count: 119))
}

@Test func theFormKnowsWhenSomethingTypedWouldBeLost() throws {
    let opened = ProductEditForm(try decoded(#"{"barcode":"0044000001285","name":"Shortbread","brand":"Walkers","kcal_100g":520,"protein_100g":5.5,"carbs_100g":60,"fat_100g":29,"serving_g":null,"serving_text":"3 cookies (34 g)","unit":"g","source":"off","mine":false}"#))
    #expect(!opened.differs(from: opened))
    // Each field typed into, or the unit chosen, is a change.
    let fields: [WritableKeyPath<ProductEditForm, String>] = [\.name, \.brand, \.kcal, \.protein, \.carbs, \.fat, \.servingG, \.servingText]
    for field in fields {
        var typed = opened
        typed[keyPath: field] += "1"
        #expect(typed.differs(from: opened))
    }
    var unit = opened
    unit.unit = "ml"
    #expect(unit.differs(from: opened))
    // What stopped a save is not something typed; typed back as it was, nothing is lost.
    var refused = opened
    refused.error = "That is 5200 calories in 100 g, more than any food has. Check the calories and the serving size."
    #expect(!refused.differs(from: opened))
    var back = opened
    back.name = "Shortbreads"
    back.name = "Shortbread"
    #expect(!back.differs(from: opened))
}

// ---- the AI's serving guess

@Test func theGuessIsAskedForAndSaidAsThePageDoes() throws {
    let oats = try kept(ServerAnswers.amountNoServing)
    #expect(Serving.asksForGuess(oats))
    let start = Serving.productStart(oats)
    try expectScreen(oats, start, asking: true, EditPage.oatsAsking, "asking")

    // The guess comes: one serving of it.
    let guessed = Serving.afterGuess(oats, start, answer: try kept(ServerAnswers.guessOats))
    #expect(guessed.product.guessAsked)
    try expectScreen(guessed.product, guessed.amount, asking: false, EditPage.oatsGuessed, "guessed")
    #expect(!Serving.asksForGuess(guessed.product))

    // No guess: the screen as it was, with its line on what to do.
    let granola = try kept(ServerAnswers.editGranola)
    #expect(Serving.asksForGuess(granola))
    let none = Serving.afterGuess(granola, Serving.productStart(granola), answer: try kept(ServerAnswers.guessGranola))
    try expectScreen(none.product, none.amount, asking: false, EditPage.granolaNone, "none")
    #expect(!Serving.asksForGuess(none.product))
    let oatsNone = try kept(ServerAnswers.guessOatsNone)
    #expect(oatsNone.guessAsked && oatsNone.servingGuess == nil)
    #expect(try kept(ServerAnswers.guessOatsAgain) == oatsNone)

    // Not asked: a product with a serving, the account's own, or one asked about before.
    #expect(!Serving.asksForGuess(try kept(ServerAnswers.amountPeanutButter)))
    #expect(!Serving.asksForGuess(try kept(ServerAnswers.editLabel)))
    #expect(!Serving.asksForGuess(try kept(ServerAnswers.savedGranola)))
    #expect(!Serving.asksForGuess(try kept(ServerAnswers.amountGuess)))
    #expect(try kept(ServerAnswers.guessHasServing) == kept(ServerAnswers.amountPeanutButter))
}

@Test func theGuesssRefusalsAreRead() throws {
    // The screen says none of them, as the page says none: they are read, and the screen stays as it was.
    #expect(try refusal(429, ServerAnswers.guessDayLimit).message == "You have asked the AI for 30 serving sizes today, the most for one day.")
    #expect(try refusal(409, ServerAnswers.guessStore).message
        == "A store's own barcode number can be another food in another store, so the AI is not asked about it.")
    #expect(try refusal(404, ServerAnswers.guessUnknown).message == "No food database knows this barcode.")
}
