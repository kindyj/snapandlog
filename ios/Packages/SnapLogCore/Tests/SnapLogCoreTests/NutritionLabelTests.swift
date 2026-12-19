import Foundation
import SnapLogCore
import Testing

// The nutrition label (#31, C3). The website has no unit tests for its label screens. The answers are the
// server's own and the screens' words the page's own, both printed by Node (LabelAnswers.swift); what the
// form makes of every read and every save is held to the page's by the seeded test at the end of
// ServingTests.swift.

private func refusal(_ status: Int, _ body: String) throws -> APIError {
    try #require(APIError.from(status: status, body: Data(body.utf8), retryAfter: nil))
}

private func read(_ answer: String) throws -> LabelRead {
    try JSONDecoder().decode(LabelAnswer.self, from: Data(answer.utf8)).label
}

private func kept(_ answer: String) throws -> Product {
    try JSONDecoder().decode(BarcodeKept.self, from: Data(answer.utf8)).product
}

/// A body as the app sends it: APIRequest's JSON, its keys sorted.
private func sent(_ request: APIRequest) throws -> String {
    String(decoding: try #require(request.body), as: UTF8.self)
}

/// A notKnown screen from the lookup's refusal, as `lookUpBarcode` opens it.
private func notKnown(_ code: String, _ status: Int, _ body: String) throws -> BarcodeNotKnown {
    guard case .notKnown(let notKnown)? = BarcodeOutcome(code: code, refusal: try refusal(status, body)) else {
        Issue.record("\(code) did not lead to the label screen")
        throw CancellationError()
    }
    return notKnown
}

// ---- the label screen

@Test func eachWayInSaysWhatThePageSays() throws {
    let noBarcode = LabelScreen(.noBarcode)
    #expect(noBarcode.title == LabelPage.noBarcode.title)
    #expect(noBarcode.paragraphs == LabelPage.noBarcode.paragraphs)
    #expect(noBarcode.barcode == nil)
    #expect(noBarcode.openingError == nil)
    #expect(!noBarcode.offersNoLabel)

    let noServing = LabelScreen(.noServing(barcode: "0044000001247"))
    #expect(noServing.title == LabelPage.noServing.title)
    #expect(noServing.paragraphs == LabelPage.noServing.paragraphs)
    #expect(noServing.barcode == "0044000001247")
    #expect(noServing.openingError == nil)
    #expect(!noServing.offersNoLabel)

    // A barcode nobody knows, each way the lookup ends: the page's title, its paragraphs whole, the server's
    // words as the screen's error when the databases were not asked, and "No label?".
    let rows: [(code: String, status: Int, body: String, page: (title: String, first: String, error: String?, photoInstead: Bool), second: String?)] = [
        ("4006381333931", 404, ServerAnswers.barcodeNotKnown, BarcodePage.labelNotKnown, nil),
        ("212345019955", 404, ServerAnswers.barcodeWeighed, BarcodePage.labelWeighed, LabelPage.weighedSecond),
        ("2012345001237", 404, ServerAnswers.barcodeStoreNotKnown, BarcodePage.labelStore, LabelPage.storeSecond),
        ("5901234130097", 429, ServerAnswers.barcodeTooManyThisMinute, BarcodePage.labelTooMany, nil),
        ("5901234123471", 503, ServerAnswers.barcodeNotAnswering, BarcodePage.labelNotAnswering, nil),
    ]
    for row in rows {
        let screen = LabelScreen(.notKnown(try notKnown(row.code, row.status, row.body)))
        #expect(screen.title == row.page.title, "\(row.code)")
        #expect(screen.paragraphs == [row.page.first] + (row.second.map { [$0] } ?? []), "\(row.code)")
        #expect(screen.openingError == row.page.error, "\(row.code)")
        #expect(screen.offersNoLabel == row.page.photoInstead, "\(row.code)")
        #expect(screen.barcode == row.code)
    }

    #expect([
        LabelScreen.labelTitle, LabelScreen.labelHint, LabelScreen.frontTitle, LabelScreen.frontHint, LabelScreen.addPhoto,
        LabelScreen.changePhoto, LabelScreen.remove, LabelScreen.read, LabelScreen.typeItIn, LabelScreen.noLabel,
    ] == LabelPage.words)
    #expect(LabelScreen.reading == "Reading the label…")
}

@Test func noOnTheQuestionOpensTheStoresLabelScreen() throws {
    let p = Product(
        barcode: "00125307", name: "Mild cheddar", kcal100g: 400, protein100g: 25, carbs100g: 1, fat100g: 33, servingG: nil,
        servingText: "", unit: "g", source: "off", storeBarcode: "store"
    )
    let screen = LabelScreen(.notKnown(.notTheirs(p)))
    #expect(screen.title == "The store's own barcode")
    #expect(screen.paragraphs == [BarcodeScreens.notTheirs, LabelPage.storeSecond])
    #expect(screen.offersNoLabel)
    #expect(screen.openingError == nil)
}

// ---- reading the label

@Test func theReadSendsWhatThePageSends() throws {
    let photo = "data:image/jpeg;base64,/9j/AA=="
    let alone = try APIRequest.post(LabelRequest.path, json: LabelRequest(barcode: nil, label: photo, front: nil))
    #expect(alone.path == "/api/foods/label")
    #expect(alone.method == "POST")
    // `barcode: l.barcode ?? undefined` is left out; no front is null.
    #expect(try sent(alone) == #"{"front":null,"label":"data:image/jpeg;base64,/9j/AA=="}"#)
    let both = try APIRequest.post(LabelRequest.path, json: LabelRequest(barcode: "4006381333931", label: photo, front: photo))
    #expect(try sent(both) == #"{"barcode":"4006381333931","front":"data:image/jpeg;base64,/9j/AA==","label":"data:image/jpeg;base64,/9j/AA=="}"#)
    // It is an AI call: the AI's timeout, and the account asked for again after it.
    #expect(AIUse.mayUse(method: "POST", path: LabelRequest.path))
    #expect(alone.timeout == APIRequest.aiTimeout)
}

@Test func aReadOpensTheFormAsThePageFillsIt() throws {
    let granola = LabelForm(try read(ServerAnswers.labelGranola))
    #expect(granola.name == "Crunchy granola")
    #expect(granola.brand == "Hill Farm")
    #expect(granola.servingText == "2/3 cup (55g)")
    #expect(granola.servingAmount == "55")
    #expect(granola.servingUnit == "g")
    #expect([granola.calories, granola.protein, granola.carbs, granola.fat] == ["260", "6", "38", "10"])
    #expect(granola.notes == "The fat line is partly hidden by a fold; 10 g is read from what shows.")
    #expect(granola.error == nil)

    // The fake reader names nothing without a front.
    let fake = LabelForm(try read(ServerAnswers.labelFake))
    #expect(fake.name == "")
    #expect(LabelForm(try read(ServerAnswers.labelFakeFront)).name == "Sample peanut butter (fake AI)")
    #expect([fake.calories, fake.protein, fake.carbs, fake.fat] == ["190", "7", "8", "16"])
    #expect(LabelForm(try read(ServerAnswers.labelOats)).fat == "2.5")

    // A label with no weight for a serving leaves the amount empty.
    let bar = LabelForm(try read(ServerAnswers.labelBarNoWeight))
    #expect(bar.servingAmount == "")
    #expect(bar.servingText == "1 bar")

    // Only a label opens the form.
    for answer in [ServerAnswers.labelGranola, ServerAnswers.labelFake, ServerAnswers.labelBarNoWeight] {
        #expect(try read(answer).refusal == nil)
    }
}

@Test func aPhotoThatIsNotALabelIsSaidInTheAIsWordsOrThePages() throws {
    #expect(try read(ServerAnswers.labelNotALabel).refusal == "The photo shows the front of a box, not its Nutrition Facts label.")
    #expect(try read(ServerAnswers.labelNotALabelNoNotes).refusal == "The AI could not find a nutrition label in that photo. Try another, or type it in.")
    #expect(LabelScreen.notALabel == "The AI could not find a nutrition label in that photo. Try another, or type it in.")
}

@Test func theReadsRefusalsAreTheServers() throws {
    #expect(try refusal(400, ServerAnswers.labelNoPhoto).message == "label: Add a photo of the nutrition label.")
    // Read pressed with no photo says the server's own reason, without the field's name.
    #expect(LabelScreen.needsPhoto == "Add a photo of the nutrition label.")
    #expect(try refusal(400, ServerAnswers.labelNoPhoto).message.hasSuffix(LabelScreen.needsPhoto))
}

// ---- the form

@Test func theLabelFormsWordsAreThePages() {
    #expect([
        LabelForm.title, LabelForm.checkLine, LabelForm.nameLabel, LabelForm.namePlaceholder, LabelForm.brandLabel, LabelForm.printedLabel,
        LabelForm.printedPlaceholder, LabelForm.amountLabel, LabelForm.unitLabel, LabelForm.units[0].label, LabelForm.units[1].label,
        LabelForm.perServing, LabelForm.kcalLabel, LabelForm.proteinLabel, LabelForm.carbsLabel, LabelForm.fatLabel,
        LabelForm.save(barcode: "4006381333931"), LabelForm.save(barcode: nil),
    ] == LabelPage.formWords)
    #expect(LabelForm.units.map(\.value) == ["g", "ml"])
    let blank = LabelForm()
    let fields = [blank.name, blank.brand, blank.servingText, blank.servingAmount, blank.calories, blank.protein, blank.carbs, blank.fat, blank.notes]
    #expect(fields == Array(repeating: "", count: 9))
    #expect(blank.servingUnit == "g")
}

@Test func theFormStopsWhereSafariStopsFromTheTop() {
    var form = LabelForm()
    #expect(form.check(barcode: nil) == .missing(.name))
    form.name = "   "
    #expect(form.check(barcode: nil) == .missing(.servingAmount))
    form.servingAmount = "30"
    #expect(form.check(barcode: nil) == .missing(.calories))
    form.calories = "abc"
    #expect(form.check(barcode: nil) == .refused(NumberField.notANumber, .calories))
    form.calories = "-1"
    #expect(form.check(barcode: nil) == .refused(ProductEditForm.belowZero, .calories))
    form.calories = "120"
    #expect(form.check(barcode: nil) == .missing(.protein))
    form.protein = "1"
    #expect(form.check(barcode: nil) == .missing(.carbs))
    form.carbs = "2"
    #expect(form.check(barcode: nil) == .missing(.fat))
    form.fat = "3"
    // A name of spaces gets past Safari: with no barcode the page says so; with one, the server does.
    #expect(form.check(barcode: nil) == .refused("Name the product.", nil))
    guard case .save(let body) = form.check(barcode: "4006381333931") else {
        Issue.record("not sent")
        return
    }
    #expect(body.name == "")
}

@Test func aServingOfNothingIsSaidInTheUnitChosen() {
    var form = LabelForm()
    form.name = "Juice"
    form.calories = "110"
    form.protein = "0"
    form.carbs = "26"
    form.fat = "0"
    for zero in ["0", "-0", "0.0"] {
        form.servingAmount = zero
        form.servingUnit = "g"
        #expect(form.check(barcode: nil) == .refused(
            "Enter the grams in one serving. If the label gives none, divide the package's net weight by the number of servings.", nil
        ))
        form.servingUnit = "ml"
        #expect(form.check(barcode: "4006381333931") == .refused(
            "Enter the millilitres in one serving. If the label gives none, divide the package's net weight by the number of servings.", nil
        ))
    }
}

@Test func theGranolasFormSendsWhatTheServerKept() throws {
    let form = LabelForm(try read(ServerAnswers.labelGranola))
    guard case .save(let body) = form.check(barcode: "4006381333931") else {
        Issue.record("not sent")
        return
    }
    let request = try APIRequest.put(ProductEditBody.path("4006381333931"), json: body)
    #expect(request.path == "/api/foods/barcode/4006381333931")
    #expect(try sent(request)
        == #"{"brand":"Hill Farm","carbs_100g":69.1,"fat_100g":18.2,"kcal_100g":472.7,"name":"Crunchy granola","protein_100g":10.9,"serving_g":55,"serving_text":"2/3 cup (55g)","source":"label","unit":"g"}"#)
    // What the server kept is what was sent, as the person's own label.
    let saved = try kept(ServerAnswers.saveGranola)
    #expect(saved.kcal100g == body.kcal100g)
    #expect(saved.fat100g == body.fat100g)
    #expect(saved.servingG == 55)
    #expect(saved.source == "label")
    #expect(saved.mine)
    #expect(BarcodeScreens.numbersFrom(saved) == "Numbers from a label you photographed.")
    #expect(BarcodeScreens.uncheckedLine(saved) == nil)
    // The amount screen starts again at one serving of it (`showProduct`).
    #expect(Serving.productStart(saved) == Serving.Amount(mode: .servings, amount: "1", exact: nil))
    #expect(ProductAmount.title(saved) == "Scanned food")

    // The oats with no serving known: the label gives it, and the screen starts at one.
    guard case .save(let oats) = LabelForm(try read(ServerAnswers.labelOats)).check(barcode: "0044000001247") else {
        Issue.record("not sent")
        return
    }
    let savedOats = try kept(ServerAnswers.saveOats)
    #expect([oats.kcal100g, oats.protein100g, oats.carbs100g, oats.fat100g] == [savedOats.kcal100g, savedOats.protein100g, savedOats.carbs100g, savedOats.fat100g])
    #expect(Serving.productStart(savedOats).amount == "1")
    #expect(try kept(ServerAnswers.saveWeighed).storeBarcode == "weighed")
}

@Test func aLabelWithNoBarcodeIsAFoodUsedOnce() throws {
    var form = LabelForm(try read(ServerAnswers.labelFake))
    // The fake read has no name: Safari stops on it.
    #expect(form.check(barcode: nil) == .missing(.name))
    form.name = "  Peanut butter  "
    guard case .food(let food) = form.check(barcode: nil) else {
        Issue.record("not a food")
        return
    }
    #expect(food.barcode == nil)
    #expect(food.name == "Peanut butter")
    #expect(food.mine)
    #expect(food.source == "label")
    #expect(food.servingG == 32)
    #expect(food.servingText == "2 tbsp (32g)")
    #expect([food.kcal100g, food.protein100g, food.carbs100g, food.fat100g] == [593.8, 21.9, 25, 50])
    #expect(ProductAmount.title(food) == "Food from a label")
    #expect(BarcodeScreens.barcodeLine(food) == "It has no barcode, so these numbers are used once and not kept.")
    #expect(BarcodeScreens.numbersFrom(food) == "Numbers from a label you photographed.")
    #expect(Serving.productStart(food) == Serving.Amount(mode: .servings, amount: "1", exact: nil))
    #expect(!Serving.asksForGuess(food))

    // What the server would refuse is said here, as the page says it, for there is no PUT.
    form.servingAmount = "5001"
    #expect(form.check(barcode: nil) == .refused("One serving can be at most 5,000 g. Check the serving size.", nil))
    #expect(form.check(barcode: "4006381333931") != .refused("One serving can be at most 5,000 g. Check the serving size.", nil))
    form.servingAmount = "10"
    #expect(form.check(barcode: nil) == .refused("That is 1900 calories in 100 g, more than any food has. Check the calories and the serving size.", nil))
}
