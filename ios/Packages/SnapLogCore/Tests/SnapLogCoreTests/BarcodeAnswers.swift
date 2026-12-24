/// The barcode lookup's answers of the real server (#31, A6b), printed on 2026-12-09 by `createApp` from
/// server/app.js at commit 142544b, run in memory on 127.0.0.1 with the AI stubbed and the food databases
/// stubbed as test/store-barcode.test.js stubs them (`lookupBarcode`), and asked as the app asks
/// (`Snaplog-App-Version: 1.0` and a bearer token), as ServerAnswers.swift says. None is changed. Each
/// is the answer to GET /api/foods/barcode/<code>, the code in `barcodeCodes`; the offer's id is the
/// server's own random one. ios/SnapAndLogUITests/Fixtures/barcode-answers holds the same answers.
extension ServerAnswers {
    /// The code each answer below was asked for.
    static let barcodeCodes: [String: String] = [
        "productTyped": "051500255162",
        "productScanned": "0051500255162",
        "productUsda": "0030000010204",
        "question": "00125307",
        "notKnown": "4006381333931",
        "weighed": "212345019955",
        "storeNotKnown": "2012345001237",
        "badCheckDigit": "051500255163",
        "othersLabel": "5901234123457",
        "mine": "5901234123464",
        "notAnswering": "5901234123471",
        "storageFull": "5901234123488",
        "tooManyThisMinute": "5901234130097",
        "tooManyToday": "5901234140997",
        "everyoneThisMinute": "5901234150996",
    ]
    /// 051500255162: a UPC-A as typed (12 digits): 200, Open Food Facts' product, its barcode as the server writes it (13 digits).
    static let barcodeProductTyped = #"{"product":{"barcode":"0051500255162","name":"Creamy Peanut Butter","brand":"Jif","kcal_100g":588,"protein_100g":22,"carbs_100g":22,"fat_100g":50,"serving_g":32,"serving_text":"2 tbsp (32 g)","unit":"g","source":"off","mine":false}}"#
    /// 0051500255162: the same UPC-A as a scanner gives it (13 digits): 200, the same answer.
    static let barcodeProductScanned = #"{"product":{"barcode":"0051500255162","name":"Creamy Peanut Butter","brand":"Jif","kcal_100g":588,"protein_100g":22,"carbs_100g":22,"fat_100g":50,"serving_g":32,"serving_text":"2 tbsp (32 g)","unit":"g","source":"off","mine":false}}"#
    /// 0030000010204: 200, a product from USDA FoodData Central.
    static let barcodeProductUsda = #"{"product":{"barcode":"0030000010204","name":"Old Fashioned Oats","brand":"Quaker","kcal_100g":375,"protein_100g":12.5,"carbs_100g":67.5,"fat_100g":6.25,"serving_g":40,"serving_text":"1/2 cup","unit":"g","source":"usda","mine":false}}"#
    /// 00125307: a store's own EAN-8 that Open Food Facts knows: 200, the question and the offer's id.
    static let barcodeQuestion = #"{"question":{"barcode":"00125307","name":"Blueberries","brand":"Trader Joe's","kcal_100g":57,"protein_100g":0.7,"carbs_100g":14.5,"fat_100g":0.3,"serving_g":140,"serving_text":"1 cup","unit":"g","source":"off","mine":false,"store_barcode":"store"},"offer":"6967a10e-a59b-44d6-b9fd-2b5b40e4e478"}"#
    /// 4006381333931: a barcode no food database knows: 404.
    static let barcodeNotKnown = #"{"error":"No food database knows this barcode. Photograph the nutrition label instead."}"#
    /// 212345019955: a UPC-A starting 2, printed by a store on food it weighed: 404 with `store_barcode: "weighed"`, the databases not asked.
    static let barcodeWeighed = #"{"error":"In the US and Canada, a barcode that starts with 2 is printed by the store on food it weighs and labels itself. It holds the store's own number for the food and the price of this one package, so no food database can know it.","store_barcode":"weighed"}"#
    /// 2012345001237: a store's own EAN-13 (20 to 29) that no food database knows: 404 with `store_barcode: "store"`.
    static let barcodeStoreNotKnown = #"{"error":"No food database knows this barcode. It looks like a store's own number for the food rather than the maker's, and another store can use the same number for something else.","store_barcode":"store"}"#
    /// 051500255163: a UPC-A with a wrong check digit: 400.
    static let barcodeBadCheckDigit = #"{"error":"That barcode number is not right. Check the digits."}"#
    /// 5901234123457: a barcode whose numbers another person read from its label: 200, `source: "label"`, `mine: false`.
    static let barcodeOthersLabel = #"{"product":{"barcode":"5901234123457","name":"Oven roasted turkey","brand":"","kcal_100g":110,"protein_100g":18,"carbs_100g":3,"fat_100g":2,"serving_g":56,"serving_text":"2 oz (56g)","unit":"g","source":"label","mine":false}}"#
    /// The same, printed on 2026-12-23, when the server began to send `label_id` and `reported` with another
    /// person's label, after this person reported it.
    static let barcodeOthersLabelReported = #"{"product":{"barcode":"5901234123457","name":"Oven roasted turkey","brand":"","kcal_100g":110,"protein_100g":18,"carbs_100g":3,"fat_100g":2,"serving_g":56,"serving_text":"2 oz (56g)","unit":"g","source":"label","mine":false,"label_id":7,"reported":true}}"#
    /// 5901234123464: a barcode whose numbers this person read from its label: 200, `mine: true`.
    static let barcodeMine = #"{"product":{"barcode":"5901234123464","name":"Oven roasted turkey","brand":"","kcal_100g":110,"protein_100g":18,"carbs_100g":3,"fat_100g":2,"serving_g":56,"serving_text":"2 oz (56g)","unit":"g","source":"label","mine":true}}"#
    /// 5901234123471: with the food databases not answering: 503 with `label: true`.
    static let barcodeNotAnswering = #"{"error":"The food databases are not answering right now. Photograph the nutrition label instead, or try again in a few minutes.","label":true}"#
    /// 5901234123488: with the database full when the answer is kept: 507.
    static let barcodeStorageFull = #"{"error":"The server's disk is full, so nothing can be saved, changed or deleted right now. What is already saved is still there. Please try again later."}"#
    /// 5901234130097: the account's fourth lookup in a minute: 429 with `label: true`.
    static let barcodeTooManyThisMinute = #"{"error":"That is a lot of barcodes in a minute. Wait a minute, or photograph the nutrition label instead.","label":true}"#
    /// 5901234140997: the account's 61st lookup in 24 hours: 429 with `label: true`.
    static let barcodeTooManyToday = #"{"error":"You have used all 60 barcode lookups for the last 24 hours. Photograph the nutrition label instead.","label":true}"#
    /// 5901234150996: the server's 13th lookup in a minute, from anyone: 503 with `label: true`.
    static let barcodeEveryoneThisMinute = #"{"error":"Everyone is looking up barcodes right now. Try again in a minute, or photograph the nutrition label instead.","label":true}"#
}

/// What the page shows for those answers: `viewProduct`, `viewQuestion` and `viewLabel` cut out of
/// public/app.js at commit 142544b and run in Node 22 on them, each line of text in order, down to the
/// part the app does not have yet. And `startCamera`'s loop, run there on scripted frames with the clock,
/// the camera and the reader stood in for.
enum BarcodePage {
    /// The product screen's card for `barcodeProductTyped`.
    static let productTyped: (title: String, lines: [String]) = (
        #"Scanned food"#,
        [
            #"Creamy Peanut Butter"#,
            #"Jif"#,
            #"Numbers from Open Food Facts."#,
            #"Per 100 g: 588 kcal, protein 22 g, carbs 22 g, fat 50 g. Serving: 2 tbsp (32 g)."#,
            #"Contains information from Open Food Facts contributors, which is made available here under the Open Database License (ODbL)."#,
            #"Barcode 0051500255162"#,
        ]
    )
    /// The same for `barcodeProductUsda`.
    static let productUsda: (title: String, lines: [String]) = (
        #"Scanned food"#,
        [
            #"Old Fashioned Oats"#,
            #"Quaker"#,
            #"Numbers from USDA FoodData Central."#,
            #"Per 100 g: 375 kcal, protein 12.5 g, carbs 67.5 g, fat 6.25 g. Serving: 1/2 cup."#,
            #"Source: U.S. Department of Agriculture, Agricultural Research Service. FoodData Central."#,
            #"Barcode 0030000010204"#,
        ]
    )
    /// The same for `barcodeOthersLabel`.
    static let othersLabel: (title: String, lines: [String]) = (
        #"Scanned food"#,
        [
            #"Oven roasted turkey"#,
            #"Numbers from a label another person photographed."#,
            #"Nobody has checked these. Compare them with your package before you trust them."#,
            #"Per 100 g: 110 kcal, protein 18 g, carbs 3 g, fat 2 g. Serving: 2 oz (56g)."#,
            #"Barcode 5901234123457"#,
        ]
    )
    /// The same for `barcodeMine`.
    static let mine: (title: String, lines: [String]) = (
        #"Scanned food"#,
        [
            #"Oven roasted turkey"#,
            #"Numbers from a label you photographed."#,
            #"Per 100 g: 110 kcal, protein 18 g, carbs 3 g, fat 2 g. Serving: 2 oz (56g)."#,
            #"Barcode 5901234123464"#,
        ]
    )
    /// "Is this your food?" for `barcodeQuestion`.
    static let question: (title: String, lines: [String]) = (
        #"Is this your food?"#,
        [
            #"This barcode is a store's own number, and another store can use the same number for a different food. Check the name against your package."#,
            #"Open Food Facts lists barcode 00125307 as:"#,
            #"Blueberries"#,
            #"Trader Joe's"#,
            #"Per 100 g: 57 kcal, protein 0.7 g, carbs 14.5 g, fat 0.3 g. Serving: 1 cup."#,
            #"Contains information from Open Food Facts contributors, which is made available here under the Open Database License (ODbL)."#,
        ]
    )
    /// The label screen `lookUpBarcode` opens for `barcodeNotKnown`: its title, first paragraph, error, and whether it offers "No label? Estimate it from a photo instead".
    static let labelNotKnown: (title: String, first: String, error: String?, photoInstead: Bool) = (
        #"New product"#,
        #"No food database knows barcode 4006381333931. Photograph its nutrition label and the AI will read the numbers. You check them, and they are kept for the next time you scan it."#,
        nil,
        false
    )
    /// The label screen `lookUpBarcode` opens for `barcodeWeighed`: its title, first paragraph, error, and whether it offers "No label? Estimate it from a photo instead".
    static let labelWeighed: (title: String, first: String, error: String?, photoInstead: Bool) = (
        #"The store's own barcode"#,
        #"In the US and Canada, a barcode that starts with 2 is printed by the store on food it weighs and labels itself. It holds the store's own number for the food and the price of this one package, so no food database can know it."#,
        nil,
        true
    )
    /// The label screen `lookUpBarcode` opens for `barcodeStoreNotKnown`: its title, first paragraph, error, and whether it offers "No label? Estimate it from a photo instead".
    static let labelStore: (title: String, first: String, error: String?, photoInstead: Bool) = (
        #"The store's own barcode"#,
        #"No food database knows this barcode. It looks like a store's own number for the food rather than the maker's, and another store can use the same number for something else."#,
        nil,
        true
    )
    /// The label screen `lookUpBarcode` opens for `barcodeTooManyThisMinute`: its title, first paragraph, error, and whether it offers "No label? Estimate it from a photo instead".
    static let labelTooMany: (title: String, first: String, error: String?, photoInstead: Bool) = (
        #"New product"#,
        #"Barcode 5901234130097 could not be looked up just now. Photograph its nutrition label and the AI will read the numbers. You check them, and they are kept for the next time you scan it."#,
        #"That is a lot of barcodes in a minute. Wait a minute, or photograph the nutrition label instead."#,
        true
    )
    /// The label screen `lookUpBarcode` opens for `barcodeNotAnswering`: its title, first paragraph, error, and whether it offers "No label? Estimate it from a photo instead".
    static let labelNotAnswering: (title: String, first: String, error: String?, photoInstead: Bool) = (
        #"New product"#,
        #"Barcode 5901234123471 could not be looked up just now. Photograph its nutrition label and the AI will read the numbers. You check them, and they are kept for the next time you scan it."#,
        #"The food databases are not answering right now. Photograph the nutrition label instead, or try again in a few minutes."#,
        true
    )
    /// The camera loop on scripted frames: for each run, the frames (from and to in ms, and the codes in
    /// view, each its page format and text; nothing in view outside them) and what the loop did at each
    /// look, 250 ms apart from 0: "<ms> say <the line it put under the camera>", "<ms> lookUp <code>",
    /// "<ms> labelOffer true".
    static let cameraRuns: [(name: String, frames: [(from: Int, to: Int, codes: [(format: String, text: String)])], events: [String])] = [
        (
            "notesThenAGroceryBarcode",
            [
                (1000, 2000, [("qr_code", "https://example.com/menu")]),
                (2000, 2500, [("qr_code", "https://example.com/menu"), ("itf", "10012345678902")]),
                (2500, 3000, [("itf", "10012345678902"), ("qr_code", "https://example.com/menu")]),
                (5500, 6000, [("data_matrix", "0198765432109879")]),
                (6000, 6500, [("qr_code", "12345678"), ("data_matrix", "0198765432109879")]),
                (6500, 9000, [("qr_code", "https://id.gs1.org/01/04006381333931"), ("ean_13", "0051500255162")]),
            ],
            [
                "0 say Starting the camera…",
                "0 say Loading the barcode reader…",
                "0 say Hold the barcode inside the box.",
                "1000 say That code is a web link, not a product barcode. Look for a barcode with numbers under it, or photograph its Nutrition Facts label.",
                "1000 labelOffer true",
                "2500 say That barcode is for a case or a pack of several, not one item. Scan the barcode on one item instead.",
                "4750 say Hold the barcode inside the box.",
                "5500 say That code is for food sold by weight, which no food database knows. Look for a barcode with numbers under it, or photograph its Nutrition Facts label.",
                "6000 say That code holds no product number. Look for a barcode with numbers under it, or photograph its Nutrition Facts label.",
                "6500 lookUp 0051500255162",
            ]
        ),
        (
            "aProductNumberInAnotherCode",
            [
                (500, 900, [("ean_13", "12345"), ("itf", "1234")]),
                (1000, 2000, [("qr_code", "https://example.com/"), ("data_matrix", "]d2010400638133393110ABC\u{1D}17261231")]),
            ],
            [
                "0 say Starting the camera…",
                "0 say Loading the barcode reader…",
                "0 say Hold the barcode inside the box.",
                "1000 lookUp 4006381333931",
            ]
        ),
        (
            "aUpcE",
            [
                (750, 2000, [("upc_e", "04252614")]),
            ],
            [
                "0 say Starting the camera…",
                "0 say Loading the barcode reader…",
                "0 say Hold the barcode inside the box.",
                "750 lookUp 042100005264",
            ]
        ),
        (
            "aLinkThatGoesAndComesBack",
            [
                (0, 500, [("qr_code", "https://example.com/menu")]),
                (3000, 3500, [("qr_code", "https://example.com/menu")]),
                (4000, 5000, [("databar", "0100012345678905")]),
            ],
            [
                "0 say Starting the camera…",
                "0 say Loading the barcode reader…",
                "0 say Hold the barcode inside the box.",
                "0 say That code is a web link, not a product barcode. Look for a barcode with numbers under it, or photograph its Nutrition Facts label.",
                "0 labelOffer true",
                "2250 say Hold the barcode inside the box.",
                "3000 say That code is a web link, not a product barcode. Look for a barcode with numbers under it, or photograph its Nutrition Facts label.",
                "4000 lookUp 0012345678905",
            ]
        ),
        (
            "aCaseThatStaysThenGoes",
            [
                (0, 3000, [("itf", "10012345678902")]),
                (8000, 8500, [("itf", "10012345678902")]),
            ],
            [
                "0 say Starting the camera…",
                "0 say Loading the barcode reader…",
                "0 say Hold the barcode inside the box.",
                "0 say That barcode is for a case or a pack of several, not one item. Scan the barcode on one item instead.",
                "4750 say Hold the barcode inside the box.",
                "8000 say That barcode is for a case or a pack of several, not one item. Scan the barcode on one item instead.",
                "10250 say Hold the barcode inside the box.",
            ]
        ),
    ]
}
