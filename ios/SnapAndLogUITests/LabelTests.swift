import XCTest

/// The nutrition label (#31, C3; docs/ios.md, "Nutrition label"): read from a photo or typed in, for a food
/// with no barcode, for a barcode nobody knows, and over the amount screen of a product with no serving. The
/// server's answers are in Fixtures/label-answers, then Fixtures/product-answers and Fixtures/barcode-answers;
/// the account and the day come from Fixtures/log-answers: an account with AI uses left, so the photos are
/// offered (BarcodeTests has the label screen of an account with none). `SNAPLOG_TEST_PHOTO=1` stands in
/// for the photo library. The expected words, numbers and bodies are the page's own for the same steps
/// (`LabelPage` and `ServerAnswers` in the core package's tests).
final class LabelTests: ScreenshotTestCase {
    private let token = "a-made-up-token-for-the-ui-tests"
    private let answers = "label-answers"
    private let photoSetting = "SNAPLOG_TEST_PHOTO"

    /// "Label" on the Log screen: the label for a food with no barcode. Read with no photo says what is
    /// missing; a photo that shows no label is said in the AI's words, behind the busy screen, and the
    /// photo stays; read again, the form opens filled, and its checks are the page's. Its Back keeps the
    /// photo; typed in instead, "Next" leads to the amount screen ("Food from a label"), from which "Check
    /// the numbers again" and Back return to the form as typed, the part of the day kept. Added, Today.
    @MainActor
    func testAFoodWithNoBarcode() throws {
        let server = try startServer(answers, "barcode-answers")
        let today = TodayTests.day(0)
        answerTheAccount(server, today)
        server.answer(
            "POST", "/api/foods/label",
            // The first held back long enough to look at the screen while it is out.
            try .fixture("label-not-a-label.json", scenario: answers).delayed(by: 4), try .fixture("label-bar.json", scenario: answers)
        )
        server.answer("POST", "/api/meals", try .fixture("POST api_meals.json", scenario: "barcode-answers"))
        let app = launchApp(server, token: token, environment: [photoSetting: "1"])

        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 30))
        app.buttons["Log a food"].tap()
        let label = app.buttons["Label: read a Nutrition Facts label from a photo"]
        reach(label, app)
        label.tap()
        let opened = app.navigationBars["Nutrition label"].waitForExistence(timeout: 10)
        snap("label-no-barcode", after: 1)
        XCTAssertTrue(opened, "Label did not open the label screen")
        XCTAssertTrue(text(app, noBarcode).exists, "not shown: \(noBarcode)")
        for words in [
            "The nutrition label", "Fill the photo with the label, straight on, so the small print is sharp.",
            "The front of the package (optional)", "It tells the AI the product's name.", "3 of 3 free AI uses left this month.",
        ] {
            XCTAssertTrue(app.staticTexts[words].exists, "not shown: \(words)")
        }
        XCTAssertTrue(app.buttons["Skip the AI and type the label in myself"].exists)
        XCTAssertFalse(app.buttons["No label? Estimate it from a photo instead"].exists, "No label? offered for a food with no barcode")

        // No photo: Read says what is missing, in the server's words, and sends nothing.
        let read = app.buttons["Read the label with AI"]
        reach(read, app)
        read.tap()
        let missing = "Add a photo of the nutrition label."
        XCTAssertTrue(text(app, missing).waitForExistence(timeout: 5), "Read with no photo did not say what is missing")
        XCTAssertTrue(server.requests("POST", "/api/foods/label").isEmpty, "a read with no photo was sent")

        choosePhoto("label-pick-label", app)
        let photo = app.images["label-photo-label"]
        let shown = photo.waitForExistence(timeout: 10)
        reach(photo, app)
        snap("label-photo", after: 1)
        XCTAssertTrue(shown, "the label's photo was not shown")
        XCTAssertFalse(text(app, missing).exists, "the line stayed once a photo was chosen")
        XCTAssertTrue(app.buttons["Remove the photo of the label"].exists)

        // Read: behind the busy screen, with no way back; the photo shows no label, said in the AI's words.
        reach(read, app)
        read.tap()
        let busy = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Reading the label")).firstMatch
        let covered = busy.waitForExistence(timeout: 3)
        snap("label-reading")
        XCTAssertTrue(covered, "the busy screen was not shown")
        let back = app.navigationBars["Nutrition label"].buttons.firstMatch
        XCTAssertTrue(waitFor { busy.exists && !(back.exists && back.isHittable) }, "Back could be pressed while the read was out")
        let notALabel = "The photo shows the front of a box, not its Nutrition Facts label."
        let said = text(app, notALabel).waitForExistence(timeout: 15)
        snap("label-not-a-label", after: 1)
        XCTAssertTrue(said, "the AI's words were not said")
        XCTAssertTrue(app.images["label-photo-label"].exists, "the photo did not stay")
        // The account is asked for again after the read, as the page asks, and says what is left.
        XCTAssertTrue(app.staticTexts["2 of 3 free AI uses left this month."].waitForExistence(timeout: 5), "what is left was not asked for again")

        // Read again: the form, filled from the read, with the AI's note.
        reach(read, app)
        read.tap()
        let form = app.navigationBars["Check the label"].waitForExistence(timeout: 15)
        snap("label-form-read", after: 1)
        XCTAssertTrue(form, "the read did not open the form")
        XCTAssertTrue(text(app, "Check every number against the package before you save. The AI can misread small print.").exists)
        XCTAssertTrue(text(app, "The label gives no weight for one bar.").exists, "the AI's note was not shown")
        expectForm(app, [
            ("label-name", ""), ("label-brand", ""), ("label-printed", "1 bar"), ("label-amount", ""),
            ("label-kcal", "210"), ("label-protein", "10"), ("label-carbs", "24"), ("label-fat", "8"),
        ])
        XCTAssertTrue(unitShown("Grams", app), "the form's unit is not grams")
        // A swipe would leave for the Log screen: on the form it does nothing.
        swipeBackFromTheEdge(app)
        pause(1)
        XCTAssertTrue(app.navigationBars["Check the label"].exists, "a swipe left the form")

        // The name left empty: Next puts the cursor in it and says so. Then the serving, then a serving of 0.
        let next = app.buttons["Next: how much you ate"]
        reach(next, app)
        next.tap()
        let name = app.textFields["label-name"]
        XCTAssertTrue(waitForFocus(name), "Next did not put the cursor in the empty name")
        XCTAssertTrue(app.staticTexts["Type a name."].waitForExistence(timeout: 5), "what is missing was not said")
        snap("label-form-empty-name", after: 1)
        app.typeText("Bar")
        XCTAssertTrue(waitFor { fieldText(name) == "Bar" }, "the name holds \(fieldText(name))")
        putTheKeyboardAway(app)
        reach(next, app)
        next.tap()
        let serving = app.textFields["label-amount"]
        XCTAssertTrue(waitForFocus(serving), "Next did not put the cursor in the empty serving")
        app.typeText("0")
        XCTAssertTrue(waitFor { fieldText(serving) == "0" }, "the serving holds \(fieldText(serving))")
        putTheKeyboardAway(app)
        reach(next, app)
        next.tap()
        let noServing = "Enter the grams in one serving. If the label gives none, divide the package's net weight by the number of servings."
        let refused = text(app, noServing).waitForExistence(timeout: 5)
        snap("label-form-refused", after: 1)
        XCTAssertTrue(refused, "a serving of 0 was not refused in the page's words")

        // Back: the photos, the photo kept, the line gone.
        app.navigationBars["Check the label"].buttons["Back"].tap()
        XCTAssertTrue(app.navigationBars["Nutrition label"].waitForExistence(timeout: 10), "Back did not return to the photos")
        XCTAssertTrue(app.images["label-photo-label"].exists, "the photo was not kept")
        XCTAssertFalse(text(app, noServing).exists, "the form's refusal stayed")

        // Typed in: the form, empty.
        let typeItIn = app.buttons["Skip the AI and type the label in myself"]
        reach(typeItIn, app)
        typeItIn.tap()
        XCTAssertTrue(app.navigationBars["Check the label"].waitForExistence(timeout: 10), "the form did not open empty")
        snap("label-form-empty", after: 1)
        let typed: [(String, String)] = [
            ("label-name", "Protein bar"), ("label-printed", "1 bar"), ("label-amount", "40"),
            ("label-kcal", "210"), ("label-protein", "10"), ("label-carbs", "24"), ("label-fat", "8"),
        ]
        expectForm(app, typed.map { ($0.0, "") } + [("label-brand", "")])
        XCTAssertFalse(app.staticTexts["label-notes"].exists, "the read's note stayed on an empty form")
        for (id, value) in typed {
            let field = app.textFields[id]
            reach(field, app)
            field.tap()
            typeAndWait(value, into: field)
            putTheKeyboardAway(app)
        }
        reach(next, app)
        next.tap()

        let food = app.navigationBars["Food from a label"].waitForExistence(timeout: 10)
        snap("label-food", after: 1)
        XCTAssertTrue(food, "Next did not lead to the amount screen")
        for words in ["Protein bar", "Numbers from a label you photographed.", "It has no barcode, so these numbers are used once and not kept."] {
            XCTAssertTrue(text(app, words).exists, "not shown: \(words)")
        }
        expectStep(app, amount: "1", unit: "Servings", note: "1 serving is 40 g", kcal: "210 kcal", detail: "40 g. Protein 10 g, carbs 24 g, fat 8 g.")
        XCTAssertFalse(app.buttons["These numbers are wrong"].exists, "a food with no barcode offers to fix its numbers")
        XCTAssertFalse(app.buttons["Photograph the label"].exists)

        // Lunch, then "Check the numbers again": the form as typed. Next: the part of the day kept.
        let lunch = app.buttons["Lunch"]
        reach(lunch, app)
        lunch.tap()
        XCTAssertTrue(lunch.isSelected, "Lunch was not pressed")
        let again = app.buttons["Check the numbers again"]
        reach(again, app)
        again.tap()
        XCTAssertTrue(app.navigationBars["Check the label"].waitForExistence(timeout: 10), "Check the numbers again did not return to the form")
        expectForm(app, typed)
        reach(next, app)
        next.tap()
        XCTAssertTrue(app.navigationBars["Food from a label"].waitForExistence(timeout: 10))
        reach(lunch, app)
        XCTAssertTrue(lunch.isSelected, "the part of the day was not kept")

        // Back on the amount screen: the form as typed, and no swipe leaves meanwhile.
        swipeBackFromTheEdge(app)
        pause(1)
        XCTAssertTrue(app.navigationBars["Food from a label"].exists, "a swipe left the amount screen")
        app.navigationBars["Food from a label"].buttons["Back"].tap()
        XCTAssertTrue(app.navigationBars["Check the label"].waitForExistence(timeout: 10), "Back did not return to the form")
        // The same form object as above, so one field from each end says it is as typed.
        expectForm(app, [("label-name", "Protein bar"), ("label-fat", "8")])
        reach(next, app)
        next.tap()
        XCTAssertTrue(app.navigationBars["Food from a label"].waitForExistence(timeout: 10))

        let add = app.buttons["Add it to today"]
        reach(add, app)
        add.tap()
        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 10), "added, the screen did not close back to Today")
        XCTAssertTrue(waitFor { server.requests("GET", "/api/days/\(today)").count == 2 }, "back on Today, the day was not loaded again")

        // Each read sent the photo and no front or barcode, as the page sends them.
        let reads = server.requests("POST", "/api/foods/label")
        XCTAssertEqual(reads.count, 2)
        for request in reads {
            let sent = body(request)
            XCTAssertEqual(Set(sent.keys), ["label", "front"])
            XCTAssertTrue((sent["label"] as? String)?.hasPrefix("data:image/jpeg;base64,") == true, "the label's photo was not sent")
            XCTAssertTrue(sent["front"] is NSNull, "a front was sent with none chosen")
        }
        // The page's body for this food at one serving (`viewProduct`'s add, run on it).
        let meal = try XCTUnwrap(server.requests("POST", "/api/meals").first)
        XCTAssertEqual(
            body(meal) as NSDictionary,
            try json(#"{"day":"\#(today)","items":[{"calories":210,"carbs_g":24,"fat_g":8,"grams":40,"name":"Protein bar","portion":"1 serving (40 g)","protein_g":10}],"note":"","slot":"lunch","source":"manual","title":"Protein bar"}"#)
        )
        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200",
            "POST /api/foods/label 200", "GET /api/me 200", "POST /api/foods/label 200", "GET /api/me 200",
            "POST /api/meals 201", "GET /api/days/\(today) 200",
        ])
    }

    /// A barcode nobody knows: "New product", with both photos (one taken away and chosen again). Read, the
    /// form is filled with the AI's note; the server's refusal of the save is said in the form; saved
    /// behind the busy screen, the amount screen opens on the person's own numbers at one serving. Back from
    /// it is the Log screen.
    @MainActor
    func testABarcodeNobodyKnows() throws {
        let server = try startServer(answers, "product-answers", "barcode-answers")
        let today = TodayTests.day(0)
        answerTheAccount(server, today)
        server.answer("POST", "/api/foods/label", try .fixture("label-granola.json", scenario: answers))
        server.answer(
            "PUT", "/api/foods/barcode/4006381333931",
            try .fixture("save-too-many.json", scenario: "product-answers"), try .fixture("save-granola.json", scenario: answers).delayed(by: 4)
        )
        let app = launchApp(server, token: token, environment: [photoSetting: "1"])

        openTheScanScreen(app)
        lookUp("4006381333931", app)
        let opened = app.navigationBars["New product"].waitForExistence(timeout: 10)
        snap("label-new-product", after: 1)
        XCTAssertTrue(opened, "a barcode nobody knows did not lead to New product")
        let why = "No food database knows barcode 4006381333931. Photograph its nutrition label and the AI will read the numbers. You check them, and they are kept for the next time you scan it."
        XCTAssertTrue(text(app, why).exists, "not shown: \(why)")
        XCTAssertFalse(app.buttons["No label? Estimate it from a photo instead"].exists, "No label? offered for a barcode nobody knows")

        choosePhoto("label-pick-label", app)
        XCTAssertTrue(app.images["label-photo-label"].waitForExistence(timeout: 10), "the label's photo was not shown")
        choosePhoto("label-pick-front", app)
        XCTAssertTrue(app.images["label-photo-front"].waitForExistence(timeout: 10), "the front's photo was not shown")
        let remove = app.buttons["Remove the photo of the front"]
        reach(remove, app)
        snap("label-two-photos", after: 1)
        remove.tap()
        XCTAssertTrue(waitFor { !app.images["label-photo-front"].exists }, "Remove did not take the front away")
        XCTAssertTrue(app.images["label-photo-label"].exists, "Remove took the label away too")
        choosePhoto("label-pick-front", app)
        XCTAssertTrue(app.images["label-photo-front"].waitForExistence(timeout: 10), "the front could not be chosen again")

        let read = app.buttons["Read the label with AI"]
        reach(read, app)
        read.tap()
        let form = app.navigationBars["Check the label"].waitForExistence(timeout: 15)
        snap("label-form-granola", after: 1)
        XCTAssertTrue(form, "the read did not open the form")
        XCTAssertTrue(text(app, "The fat line is partly hidden by a fold; 10 g is read from what shows.").exists, "the AI's note was not shown")
        expectForm(app, [
            ("label-name", "Crunchy granola"), ("label-brand", "Hill Farm"), ("label-printed", "2/3 cup (55g)"), ("label-amount", "55"),
            ("label-kcal", "260"), ("label-protein", "6"), ("label-carbs", "38"), ("label-fat", "10"),
        ])
        let save = app.buttons["Save this product"]
        reach(save, app)
        save.tap()
        let refused = text(app, "You have saved your own numbers for 2,000 products, the most an account can.").waitForExistence(timeout: 10)
        snap("label-save-refused", after: 1)
        XCTAssertTrue(refused, "the server's refusal was not said")
        XCTAssertTrue(app.navigationBars["Check the label"].exists, "a refusal left the form")

        reach(save, app)
        save.tap()
        let busy = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Saving")).firstMatch
        XCTAssertTrue(busy.waitForExistence(timeout: 3), "the busy screen was not shown")
        let saved = app.navigationBars["Scanned food"].waitForExistence(timeout: 15)
        snap("label-saved-product", after: 1)
        XCTAssertTrue(saved, "saved, the amount screen did not open")
        for words in ["Crunchy granola", "Hill Farm", "Numbers from a label you photographed.", "Barcode 4006381333931"] {
            XCTAssertTrue(text(app, words).exists, "not shown: \(words)")
        }
        expectStep(app, amount: "1", unit: "Servings", note: "1 serving is 55 g", kcal: "260 kcal", detail: "55 g. Protein 6 g, carbs 38 g, fat 10 g.")
        backToTheLogScreen(from: "Scanned food", app)

        // The read sent the barcode and both photos; each save, the page's body for the form as read.
        let request = try XCTUnwrap(server.requests("POST", "/api/foods/label").first)
        let sentRead = body(request)
        XCTAssertEqual(Set(sentRead.keys), ["barcode", "label", "front"])
        XCTAssertEqual(sentRead["barcode"] as? String, "4006381333931")
        XCTAssertTrue((sentRead["label"] as? String)?.hasPrefix("data:image/jpeg;base64,") == true, "the label's photo was not sent")
        XCTAssertTrue((sentRead["front"] as? String)?.hasPrefix("data:image/jpeg;base64,") == true, "the front's photo was not sent")
        let expected = try json(#"{"brand":"Hill Farm","carbs_100g":69.1,"fat_100g":18.2,"kcal_100g":472.7,"name":"Crunchy granola","protein_100g":10.9,"serving_g":55,"serving_text":"2/3 cup (55g)","source":"label","unit":"g"}"#)
        let puts = server.requests("PUT", "/api/foods/barcode/4006381333931")
        XCTAssertEqual(puts.count, 2)
        for put in puts {
            XCTAssertEqual(body(put) as NSDictionary, expected)
        }
        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/foods/barcode/4006381333931 404",
            "POST /api/foods/label 200", "GET /api/me 200",
            "PUT /api/foods/barcode/4006381333931 429", "PUT /api/foods/barcode/4006381333931 200",
        ])
    }

    /// "Photograph the label" beside "Type the serving size", for the oats, which have no serving: the
    /// label screen over the amount screen. Its Back, and a swipe down while nothing is chosen, leave the
    /// amount typed as it was; once a photo is chosen, or the form is shown, a swipe down closes nothing.
    /// Saved, the amount screen starts again on the person's own numbers, at one serving.
    @MainActor
    func testPhotographTheLabelOnTheAmountScreen() throws {
        let server = try startServer(answers, "product-answers", "barcode-answers")
        let today = TodayTests.day(0)
        answerTheAccount(server, today)
        server.answer("POST", "/api/foods/barcode/0044000001247/serving-guess", try .fixture("guess-none.json", scenario: "product-answers"))
        server.answer("POST", "/api/foods/label", try .fixture("label-oats.json", scenario: answers))
        server.answer("PUT", "/api/foods/barcode/0044000001247", try .fixture("save-oats.json", scenario: answers))
        let app = launchApp(server, token: token, environment: [photoSetting: "1"])

        openTheScanScreen(app)
        lookUp("0044000001247", app)
        XCTAssertTrue(app.navigationBars["Scanned food"].waitForExistence(timeout: 10), "the product was not shown")
        let line = app.staticTexts["amount-serving"]
        let noServing = "No serving size is known for this product, so there is no amount to start from. Type how much you ate, or give the serving size from the package."
        XCTAssertTrue(waitFor { line.exists && line.label == noServing }, "not said: \(noServing)")
        let amount = app.textFields["amount-field"]
        amount.tap()
        amount.typeText("80")
        XCTAssertTrue(waitFor { amount.value as? String == "80" }, "the amount holds \(String(describing: amount.value))")
        putTheKeyboardAway(app)
        let photograph = app.buttons["Photograph the label"]
        reach(photograph, app)
        XCTAssertTrue(app.buttons["Type the serving size"].exists)
        snap("label-amount-offer", after: 1)

        photograph.tap()
        let opened = app.navigationBars["New product"].waitForExistence(timeout: 10)
        snap("label-sheet", after: 1)
        XCTAssertTrue(opened, "Photograph the label did not open the label screen")
        let why = "The food database has no serving size for this product. Photograph its nutrition label and the AI will read the numbers and the serving size. You check them, and they are kept for you alone, for the next time you scan it."
        XCTAssertTrue(text(app, why).exists, "not shown: \(why)")
        XCTAssertFalse(app.buttons["No label? Estimate it from a photo instead"].exists)

        // Back: the amount screen as it was.
        app.navigationBars["New product"].buttons["Back"].tap()
        XCTAssertTrue(waitFor { !app.navigationBars["New product"].exists }, "Back did not close the label screen")
        XCTAssertEqual(amount.value as? String, "80", "the amount was not kept")

        // A swipe down closes it while nothing in it would be lost.
        reach(photograph, app)
        photograph.tap()
        XCTAssertTrue(app.navigationBars["New product"].waitForExistence(timeout: 10))
        swipeTheSheetDown("New product", app)
        XCTAssertTrue(waitFor { !app.navigationBars["New product"].exists }, "a swipe down did not close the label screen with nothing chosen")
        XCTAssertEqual(amount.value as? String, "80", "the amount was not kept")

        // With a photo chosen it does not.
        reach(photograph, app)
        photograph.tap()
        XCTAssertTrue(app.navigationBars["New product"].waitForExistence(timeout: 10))
        choosePhoto("label-pick-label", app, inASheet: true)
        XCTAssertTrue(app.images["label-photo-label"].waitForExistence(timeout: 10), "the label's photo was not shown")
        swipeTheSheetDown("New product", app)
        pause(2)
        snap("label-sheet-held")
        XCTAssertTrue(app.navigationBars["New product"].exists, "a swipe down threw the photo away")
        XCTAssertTrue(app.images["label-photo-label"].exists, "the photo was not kept")

        tapInTheSheet(app.buttons["Read the label with AI"], app)
        let form = app.navigationBars["Check the label"].waitForExistence(timeout: 15)
        snap("label-sheet-form", after: 1)
        XCTAssertTrue(form, "the read did not open the form")
        expectForm(app, [
            ("label-name", "Rolled Oats"), ("label-brand", "Bob's Red Mill"), ("label-printed", "1/2 cup (40g)"), ("label-amount", "40"),
            ("label-kcal", "150"), ("label-protein", "5"), ("label-carbs", "27"), ("label-fat", "2.5"),
        ])
        XCTAssertFalse(app.staticTexts["label-notes"].exists, "a read with no note shows one")
        swipeTheSheetDown("Check the label", app)
        pause(2)
        XCTAssertTrue(app.navigationBars["Check the label"].exists, "a swipe down threw the form away")

        tapInTheSheet(app.buttons["Save this product"], app)
        XCTAssertTrue(waitFor(timeout: 15) { !app.navigationBars["Check the label"].exists }, "saved, the label screen did not close")
        let restarted = waitFor { amount.value as? String == "1" }
        snap("label-sheet-saved", after: 1)
        XCTAssertTrue(restarted, "the amount screen did not start again at one serving")
        XCTAssertTrue(text(app, "Numbers from a label you photographed.").exists, "the person's own numbers are not shown")
        expectStep(app, amount: "1", unit: "Servings", note: "1 serving is 40 g", kcal: "150 kcal", detail: "40 g. Protein 5 g, carbs 27 g, fat 2.5 g.")
        XCTAssertFalse(app.staticTexts["amount-serving"].exists, "the serving read from the label was said to be unknown")
        XCTAssertFalse(app.buttons["Photograph the label"].exists, "Photograph the label stayed with a serving known")

        // The read sent the barcode and no front; the save, the page's body for the form as read.
        let sentRead = body(server.requests("POST", "/api/foods/label").first)
        XCTAssertEqual(sentRead["barcode"] as? String, "0044000001247")
        XCTAssertTrue(sentRead["front"] is NSNull, "a front was sent with none chosen")
        let put = server.requests("PUT", "/api/foods/barcode/0044000001247")
        XCTAssertEqual(put.count, 1)
        XCTAssertEqual(
            body(put.first) as NSDictionary,
            try json(#"{"brand":"Bob's Red Mill","carbs_100g":67.5,"fat_100g":6.3,"kcal_100g":375,"name":"Rolled Oats","protein_100g":12.5,"serving_g":40,"serving_text":"1/2 cup (40g)","source":"label","unit":"g"}"#)
        )
        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/foods/barcode/0044000001247 200",
            "POST /api/foods/barcode/0044000001247/serving-guess 200", "POST /api/foods/label 200", "GET /api/me 200",
            "PUT /api/foods/barcode/0044000001247 200",
        ])
    }

    // MARK: Helpers

    /// `LabelPage.noBarcode`'s paragraph.
    private let noBarcode = "Photograph the Nutrition Facts label and the AI will read the numbers. You check them, then say how much you ate. This food has no barcode, so the numbers are not kept for next time."

    /// The account with 3 of 3 AI uses left, then 2 once a read has been made, and the phone's today, empty.
    @MainActor
    private func answerTheAccount(_ server: StubServer, _ today: String) {
        do {
            server.answer(
                "GET", "/api/me",
                try .fixture("me-monthly.json", scenario: "log-answers"), try .fixture("me-monthly-after.json", scenario: "log-answers")
            )
            server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "log-answers"))
        } catch {
            XCTFail("log-answers: \(error)")
        }
    }

    /// From Today or the Log screen, the scan screen.
    @MainActor
    private func openTheScanScreen(_ app: XCUIApplication) {
        if !app.navigationBars["Log a food"].exists {
            XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 30))
            app.buttons["Log a food"].tap()
        }
        let barcode = app.buttons["Barcode: scan a packaged food"]
        reach(barcode, app)
        barcode.tap()
        XCTAssertTrue(app.navigationBars["Scan a barcode"].waitForExistence(timeout: 10), "Barcode did not open the scan screen")
    }

    /// Types the number and looks it up.
    @MainActor
    private func lookUp(_ code: String, _ app: XCUIApplication) {
        let field = app.textFields["scan-typed"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        let typed = (field.value as? String) ?? ""
        replaceText(in: field, deleting: typed.count, with: code)
        putTheKeyboardAway(app)
        let button = app.buttons["Look it up"]
        reach(button, app)
        button.tap()
    }

    /// "Add a photo" (or "Change photo") on the card with this identifier, then "Choose a photo". In a
    /// sheet the page is scrolled with upward swipes only: a downward one could pull the sheet closed.
    @MainActor
    private func choosePhoto(_ id: String, _ app: XCUIApplication, inASheet: Bool = false) {
        let pick = app.buttons[id]
        if inASheet {
            tapInTheSheet(pick, app)
        } else {
            reach(pick, app)
            pick.tap()
        }
        let choose = app.buttons["Choose a photo"]
        XCTAssertTrue(choose.waitForExistence(timeout: 5), "the photo was not asked for")
        choose.tap()
    }

    /// Taps an element of a sheet, scrolled to with upward swipes only.
    @MainActor
    private func tapInTheSheet(_ element: XCUIElement, _ app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(element.waitForExistence(timeout: 10), "\(element) is not there", file: file, line: line)
        for _ in 0..<5 {
            if element.isHittable { break }
            app.swipeUp()
        }
        element.tap()
    }

    /// A swipe down on the sheet, from its title bar to the foot of the screen.
    @MainActor
    private func swipeTheSheetDown(_ title: String, _ app: XCUIApplication) {
        putTheKeyboardAway(app)
        let bar = app.navigationBars[title]
        bar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)), withVelocity: .fast, thenHoldForDuration: 0)
    }

    /// The keyboard's Done, when the keyboard is up.
    @MainActor
    private func putTheKeyboardAway(_ app: XCUIApplication) {
        let done = app.toolbars.buttons["Done"]
        if done.exists { done.tap() }
    }

    /// Back from a screen the lookup led to: the Log screen.
    @MainActor
    private func backToTheLogScreen(from title: String, _ app: XCUIApplication) {
        app.navigationBars[title].buttons.firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Log a food"].waitForExistence(timeout: 10), "Back from \(title) was not the Log screen")
    }

    /// What a field holds: "" for an empty one, which may read as its placeholder.
    @MainActor
    private func fieldText(_ field: XCUIElement) -> String {
        let value = (field.value as? String) ?? ""
        return value == field.placeholderValue ? "" : value
    }

    /// The form's fields hold these, by identifier.
    @MainActor
    private func expectForm(_ app: XCUIApplication, _ want: [(String, String)], file: StaticString = #filePath, line: UInt = #line) {
        for (id, value) in want {
            let field = app.textFields[id]
            XCTAssertTrue(field.waitForExistence(timeout: 5), "no field \(id)", file: file, line: line)
            XCTAssertEqual(fieldText(field), value, id, file: file, line: line)
        }
    }

    /// A unit menu shows this unit: the amount screen's, or the label form's. A menu is shown to the tests
    /// as a button named for its choice, which may not carry the picker's identifier.
    @MainActor
    private func unitShown(_ unit: String, _ app: XCUIApplication) -> Bool {
        let units = ["Servings", "Tbsp", "Grams", "Ounces", "Millilitres", "Bars", "Cups"]
        let menu = app.buttons.matching(NSPredicate(format: "identifier IN %@ OR label IN %@", ["amount-unit", "label-unit"], units)).firstMatch
        return menu.waitForExistence(timeout: 5) && (menu.label.contains(unit) || (menu.value as? String)?.contains(unit) == true)
    }

    /// The amount screen shows this: the field's text, the unit, the line on what one of it weighs, the
    /// calories, and the grams and macros under them.
    @MainActor
    private func expectStep(
        _ app: XCUIApplication, amount: String, unit: String, note: String, kcal: String, detail: String,
        file: StaticString = #filePath, line: UInt = #line
    ) {
        let field = app.textFields["amount-field"]
        XCTAssertTrue(
            waitFor(timeout: 5) { field.value as? String == amount },
            "the field holds \(String(describing: field.value)), not \(amount)", file: file, line: line
        )
        XCTAssertTrue(unitShown(unit, app), "the unit shown is not \(unit)", file: file, line: line)
        XCTAssertTrue(app.staticTexts[note].exists, "not shown: \(note)", file: file, line: line)
        XCTAssertEqual(app.staticTexts["amount-kcal"].label, kcal, file: file, line: line)
        XCTAssertEqual(app.staticTexts["amount-detail"].label, detail, file: file, line: line)
    }

    /// A JSON object, for comparing a body sent with the one expected.
    private func json(_ text: String) throws -> NSDictionary {
        try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(text.utf8)) as? NSDictionary)
    }

    /// A text by its words, however long (a subscript query of more than 128 characters throws).
    @MainActor
    private func text(_ app: XCUIApplication, _ words: String) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label == %@", words)).firstMatch
    }
}
