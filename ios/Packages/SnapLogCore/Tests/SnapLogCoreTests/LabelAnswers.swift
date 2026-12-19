/// The answers of the real server that the nutrition label meets (#31, C3), printed on 2026-12-19 by
/// `createApp` from server/app.js at commit ac67f9c, run in memory on 127.0.0.1 with the food databases
/// stubbed as test/store-barcode.test.js stubs them (`lookupBarcode`) and the label read stubbed: the fake
/// reader (`fakeLabelReader` in server/analyze.js) for the first two, and a stub giving the reads named for
/// the rest. Asked as the app asks (`Snaplog-App-Version: 1.0` and a bearer token), as ServerAnswers.swift
/// says; the account was an admin, so no allowance stood in the way. None is changed.
/// ios/SnapAndLogUITests/Fixtures/label-answers holds some of the same answers.
extension ServerAnswers {
    /// POST /api/foods/label with a label and no front or barcode, read by the fake reader: 200.
    static let labelFake = #"{"label":{"is_label":true,"name":"","brand":"","serving_text":"2 tbsp (32g)","serving_amount":32,"serving_unit":"g","calories":190,"protein_g":7,"carbs_g":8,"fat_g":16,"notes":"Fake label read: the real AI is switched off, so these are the numbers for peanut butter."},"per_100":{"kcal_100g":593.8,"protein_100g":21.9,"carbs_100g":25,"fat_100g":50}}"#
    /// POST /api/foods/label with a barcode, a label and a front, read by the fake reader: 200, named from the front.
    static let labelFakeFront = #"{"label":{"is_label":true,"name":"Sample peanut butter (fake AI)","brand":"Fake Foods","serving_text":"2 tbsp (32g)","serving_amount":32,"serving_unit":"g","calories":190,"protein_g":7,"carbs_g":8,"fat_g":16,"notes":"Fake label read: the real AI is switched off, so these are the numbers for peanut butter."},"per_100":{"kcal_100g":593.8,"protein_100g":21.9,"carbs_100g":25,"fat_100g":50}}"#
    /// POST /api/foods/label with a barcode and no label: 400.
    static let labelNoPhoto = #"{"error":"label: Add a photo of the nutrition label."}"#
    /// POST /api/foods/label, the photo not of a label, with the AI's words: 200, `is_label: false`.
    static let labelNotALabel = #"{"label":{"is_label":false,"name":"","brand":"","serving_text":"","serving_amount":0,"serving_unit":"g","calories":0,"protein_g":0,"carbs_g":0,"fat_g":0,"notes":"The photo shows the front of a box, not its Nutrition Facts label."},"per_100":null}"#
    /// The same with no words from the AI.
    static let labelNotALabelNoNotes = #"{"label":{"is_label":false,"name":"","brand":"","serving_text":"","serving_amount":0,"serving_unit":"g","calories":0,"protein_g":0,"carbs_g":0,"fat_g":0,"notes":""},"per_100":null}"#
    /// POST /api/foods/label for barcode 4006381333931, with a front: 200, a granola's label with a note.
    static let labelGranola = #"{"label":{"is_label":true,"name":"Crunchy granola","brand":"Hill Farm","serving_text":"2/3 cup (55g)","serving_amount":55,"serving_unit":"g","calories":260,"protein_g":6,"carbs_g":38,"fat_g":10,"notes":"The fat line is partly hidden by a fold; 10 g is read from what shows."},"per_100":{"kcal_100g":472.7,"protein_100g":10.9,"carbs_100g":69.1,"fat_100g":18.2}}"#
    /// POST /api/foods/label for barcode 0044000001247: 200, the oats' label, with no note.
    static let labelOats = #"{"label":{"is_label":true,"name":"Rolled Oats","brand":"Bob's Red Mill","serving_text":"1/2 cup (40g)","serving_amount":40,"serving_unit":"g","calories":150,"protein_g":5,"carbs_g":27,"fat_g":2.5,"notes":""},"per_100":{"kcal_100g":375,"protein_100g":12.5,"carbs_100g":67.5,"fat_100g":6.3}}"#
    /// POST /api/foods/label with no barcode: 200, a bar's label that gives no weight for a serving.
    static let labelBarNoWeight = #"{"label":{"is_label":true,"name":"","brand":"","serving_text":"1 bar","serving_amount":0,"serving_unit":"g","calories":210,"protein_g":10,"carbs_g":24,"fat_g":8,"notes":"The label gives no weight for one bar."},"per_100":null}"#
    /// PUT /api/foods/barcode/4006381333931 with the granola's form as the page sends it: 200, the person's own row.
    static let saveGranola = #"{"product":{"barcode":"4006381333931","name":"Crunchy granola","brand":"Hill Farm","kcal_100g":472.7,"protein_100g":10.9,"carbs_100g":69.1,"fat_100g":18.2,"serving_g":55,"serving_text":"2/3 cup (55g)","unit":"g","source":"label","mine":true}}"#
    /// PUT /api/foods/barcode/0044000001247 with the oats' form: 200.
    static let saveOats = #"{"product":{"barcode":"0044000001247","name":"Rolled Oats","brand":"Bob's Red Mill","kcal_100g":375,"protein_100g":12.5,"carbs_100g":67.5,"fat_100g":6.3,"serving_g":40,"serving_text":"1/2 cup (40g)","unit":"g","source":"label","mine":true}}"#
    /// PUT /api/foods/barcode/212345019955, a store's barcode for food it weighs: 200, kept under the 14 digits.
    static let saveWeighed = #"{"product":{"barcode":"0212345019955","name":"Deli turkey","brand":"","kcal_100g":100,"protein_100g":20,"carbs_100g":2,"fat_100g":1,"serving_g":56,"serving_text":"2 oz (56g)","unit":"g","source":"label","mine":true,"store_barcode":"weighed"}}"#
}

/// What the page shows on the label screen: `showLabel`, `viewLabel` and `viewLabelForm` cut out of
/// public/app.js at commit ac67f9c (with `blankLabelForm`, `aiOut`, `aiLeftLine`, `NUMBER_INPUT` and
/// `boundInput`) and run in Node 22 over a stand-in for `h()`, opened each way the page opens it.
enum LabelPage {
    /// `showLabel(null, "compose")`: "Label" on the Log screen, or "Photograph the label" under the camera.
    static let noBarcode: (title: String, paragraphs: [String]) = (
        #"Nutrition label"#,
        [#"Photograph the Nutrition Facts label and the AI will read the numbers. You check them, then say how much you ate. This food has no barcode, so the numbers are not kept for next time."#]
    )
    /// `showLabel("0044000001247", "compose", null, false, true)`: "Photograph the label" on the amount screen.
    static let noServing: (title: String, paragraphs: [String]) = (
        #"New product"#,
        [#"The food database has no serving size for this product. Photograph its nutrition label and the AI will read the numbers and the serving size. You check them, and they are kept for you alone, for the next time you scan it."#]
    )
    /// The second paragraph under a store's own number: the label kept under it.
    static let storeSecond = #"If the package has a nutrition label, photograph it and the AI will read the numbers, or type them in. They are kept for you alone, for the next time you scan this barcode."#
    /// The second paragraph under a store's barcode for food it weighs.
    static let weighedSecond = #"If the package has a nutrition label, photograph it and the AI will read the numbers, or type them in. They are kept for you alone, under this barcode. A package with another price has another barcode."#
    /// The two photos' cards, the button and the links, in the page's order (`photoCard` and the stack).
    static let words = [
        #"The nutrition label"#, #"Fill the photo with the label, straight on, so the small print is sharp."#,
        #"The front of the package (optional)"#, #"It tells the AI the product's name."#,
        #"Add a photo"#, #"Change photo"#, #"Remove"#, #"Read the label with AI"#, #"Skip the AI and type the label in myself"#,
        #"No label? Estimate it from a photo instead"#,
    ]
    /// `viewLabelForm`'s words: the title, the line under it, the fields (with the two placeholders), the
    /// line over the numbers, and the button with a barcode and with none.
    static let formWords = [
        #"Check the label"#, #"Check every number against the package before you save. The AI can misread small print."#,
        #"Product name"#, #"e.g. Creamy peanut butter"#, #"Brand"#, #"Serving size as printed"#, #"e.g. 2 tbsp (32g)"#,
        #"One serving is"#, #"measured in"#, #"Grams"#, #"Millilitres"#, #"In one serving:"#, #"kcal"#, #"Protein g"#, #"Carbs g"#,
        #"Fat g"#, #"Save this product"#, #"Next: how much you ate"#,
    ]
}
