/// The answers of the real server that "Fix the numbers" and the AI's serving guess meet (#31, C4), printed
/// on 2026-12-19 by `createApp` from server/app.js at commit b633982, run in memory on 127.0.0.1 with the
/// food databases stubbed as test/store-barcode.test.js stubs them (`lookupBarcode`) and the AI's serving
/// guess stubbed (`guessServing`: 40 g for the oats, no guess for the granola), and asked as the app asks
/// (`Snaplog-App-Version: 1.0` and a bearer token), as ServerAnswers.swift says. None is changed; each limit
/// was reached at its real size. One account made the walks of `EditPage` in turn, so a product it had
/// corrected by then comes back as its own. ios/SnapAndLogUITests/Fixtures/product-answers holds some of
/// the same answers.
extension ServerAnswers {
    /// 0044000001247: POST .../serving-guess: 200, the product with the AI's guess (`guess_asked`, `serving_guess`).
    static let guessOats = #"{"product":{"barcode":"0044000001247","name":"Rolled Oats","brand":"Bob's Red Mill","kcal_100g":375,"protein_100g":12.5,"carbs_100g":67.5,"fat_100g":6.3,"serving_g":null,"serving_text":"","unit":"g","source":"off","mine":false,"guess_asked":true,"serving_guess":{"serving_g":40,"serving_text":"1/2 cup (40g)"}}}"#
    /// 0044000001292: GET: 200, a product with no serving at all.
    static let editGranola = #"{"product":{"barcode":"0044000001292","name":"Granola","brand":"Nature Valley","kcal_100g":471,"protein_100g":10,"carbs_100g":64,"fat_100g":20,"serving_g":null,"serving_text":"","unit":"g","source":"off","mine":false}}"#
    /// 0044000001292: POST .../serving-guess: 200, asked, and the AI had no guess (`serving_guess: null`).
    static let guessGranola = #"{"product":{"barcode":"0044000001292","name":"Granola","brand":"Nature Valley","kcal_100g":471,"protein_100g":10,"carbs_100g":64,"fat_100g":20,"serving_g":null,"serving_text":"","unit":"g","source":"off","mine":false,"guess_asked":true,"serving_guess":null}}"#
    /// 0044000001247: POST .../serving-guess by another account, the AI with no guess: 200, asked, no guess.
    static let guessOatsNone = #"{"product":{"barcode":"0044000001247","name":"Rolled Oats","brand":"Bob's Red Mill","kcal_100g":375,"protein_100g":12.5,"carbs_100g":67.5,"fat_100g":6.3,"serving_g":null,"serving_text":"","unit":"g","source":"off","mine":false,"guess_asked":true,"serving_guess":null}}"#
    /// 0044000001247: POST .../serving-guess again by that account: 200, as it was, with nothing asked of the AI.
    static let guessOatsAgain = #"{"product":{"barcode":"0044000001247","name":"Rolled Oats","brand":"Bob's Red Mill","kcal_100g":375,"protein_100g":12.5,"carbs_100g":67.5,"fat_100g":6.3,"serving_g":null,"serving_text":"","unit":"g","source":"off","mine":false,"guess_asked":true,"serving_guess":null}}"#
    /// 051500255162: POST .../serving-guess for a product with a printed serving: 200, the product as it is.
    static let guessHasServing = #"{"product":{"barcode":"0051500255162","name":"Creamy Peanut Butter","brand":"Jif","kcal_100g":588,"protein_100g":22,"carbs_100g":22,"fat_100g":50,"serving_g":32,"serving_text":"2 tbsp (32 g)","unit":"g","source":"off","mine":false}}"#
    /// 0700000000306: POST .../serving-guess the 31st time in a UTC day: 429.
    static let guessDayLimit = #"{"error":"You have asked the AI for 30 serving sizes today, the most for one day."}"#
    /// 00125307: POST .../serving-guess for a store's own number: 409.
    static let guessStore = #"{"error":"A store's own barcode number can be another food in another store, so the AI is not asked about it."}"#
    /// 0044000001315: POST .../serving-guess for a barcode no database knows: 404.
    static let guessUnknown = #"{"error":"No food database knows this barcode."}"#
    /// 0044000001285: GET: 200, a product whose only serving is the weight in its printed text.
    static let editShortbread = #"{"product":{"barcode":"0044000001285","name":"Shortbread","brand":"Walkers","kcal_100g":520,"protein_100g":5.5,"carbs_100g":60,"fat_100g":29,"serving_g":null,"serving_text":"3 cookies (34 g)","unit":"g","source":"off","mine":false}}"#
    /// 0044000001308: GET: 200, a label this account saved (`source: "label"`, `mine: true`).
    static let editLabel = #"{"product":{"barcode":"0044000001308","name":"Oven roasted turkey","brand":"","kcal_100g":110,"protein_100g":18,"carbs_100g":3,"fat_100g":2,"serving_g":56,"serving_text":"2 oz (56g)","unit":"g","source":"label","mine":true}}"#
    /// 0051500255162: PUT, `pbWrong`'s Save: 200, the account's own correction (`source: "edit"`, `origin: "off"`).
    static let savedPeanutButter = #"{"product":{"barcode":"0051500255162","name":"Creamy Peanut Butter","brand":"Jif","kcal_100g":600,"protein_100g":22,"carbs_100g":22,"fat_100g":50,"serving_g":30,"serving_text":"2 tbsp (32 g)","unit":"g","source":"edit","origin":"off","mine":true}}"#
    /// 0051500255162: PUT, `pbBlankName`'s Save, a name of spaces: 400.
    static let saveBlankName = #"{"error":"name: Name the product."}"#
    /// 0044000001247: PUT, `oatsGuess`'s Save: 200.
    static let savedOats = #"{"product":{"barcode":"0044000001247","name":"Rolled Oats","brand":"Bob's Red Mill","kcal_100g":375,"protein_100g":12.5,"carbs_100g":67.5,"fat_100g":6.3,"serving_g":40,"serving_text":"1/2 cup (40g)","unit":"g","source":"edit","origin":"off","mine":true}}"#
    /// 0044000001292: PUT, `granolaNone`'s Save: 200.
    static let savedGranola = #"{"product":{"barcode":"0044000001292","name":"Granola","brand":"Nature Valley","kcal_100g":471,"protein_100g":10,"carbs_100g":64,"fat_100g":20,"serving_g":45,"serving_text":"","unit":"g","source":"edit","origin":"off","mine":true}}"#
    /// 0044000001285: PUT, `textOnly`'s Save: 200.
    static let savedShortbread = #"{"product":{"barcode":"0044000001285","name":"Shortbread","brand":"Walkers","kcal_100g":520,"protein_100g":5.5,"carbs_100g":60,"fat_100g":29,"serving_g":34,"serving_text":"3 cookies (34 g)","unit":"g","source":"edit","origin":"off","mine":true}}"#
    /// 0044000001254: PUT, `juiceMl`'s Save, in grams: 200.
    static let savedJuice = #"{"product":{"barcode":"0044000001254","name":"Orange Juice","brand":"Tropicana","kcal_100g":45.8,"protein_100g":0.8,"carbs_100g":10.4,"fat_100g":0,"serving_g":240,"serving_text":"8 fl oz (240 ml)","unit":"g","source":"edit","origin":"usda","mine":true}}"#
    /// 0044000001308: PUT, `labelMine`'s Save: 200, still a label.
    static let savedLabel = #"{"product":{"barcode":"0044000001308","name":"Oven roasted turkey","brand":"Deli","kcal_100g":110,"protein_100g":18,"carbs_100g":3,"fat_100g":2,"serving_g":null,"serving_text":"2 slices","unit":"g","source":"label","mine":true}}"#
    /// 0051500255162: PUT by an account that holds 2,000 products of its own (LIMITS.products): 429.
    static let saveTooMany = #"{"error":"You have saved your own numbers for 2,000 products, the most an account can."}"#
    /// 0051500255162: PUT with the database full (`dbFullBytes: 1`): 507.
    static let saveFull = #"{"error":"Snap and Log has run out of storage space, so nothing new can be saved right now. Everything already saved is safe: you can still see it, download it, delete it, and edit it without adding to it."}"#
    /// 0051500255162: PUT with a serving of 5,001 g, which the page does not check: 400.
    static let saveServingTooBig = #"{"error":"serving_g: Too big: expected number to be <=5000"}"#
}

/// What the page shows and sends for those products: `viewProduct`, `viewProductEdit` and `askServingGuess`
/// cut out of public/app.js at commit b633982 (with the serving block, `productName`, the credit,
/// `per100Problem` and `NUMBER_INPUT`) and run in Node 22 over a stand-in for the few DOM calls they make,
/// through the page's own handlers, against that server. The values typed are those Safari's number field
/// gives the page: the app reads what is typed as Safari does first (`ProductEditForm.check`).
enum EditPage {
    /// The amount screen as the page drew it.
    struct Screen {
        let mode: String
        let amount: String
        let exact: Double?
        let note: String
        /// `unitNote`'s line, "" for none.
        let unitNote: String
        /// The line on a serving not known or guessed; nil for none.
        let servingLine: String?
        let numbersFrom: String
        let per100: String
        /// Whether "Type the serving size" was there.
        let typeTheServing: Bool
        let kcal: String
        let detail: String
    }

    /// The form as "These numbers are wrong" or "Type the serving size" opened it.
    struct Opened {
        let walk: String
        /// The product, as the screen held it.
        let product: String
        /// Name, brand, kcal, protein, carbs, fat, one serving, as printed; then the unit chosen.
        let form: [String]
        let per100: String
        let servingLabel: String
    }

    /// One Save my numbers.
    struct Save {
        let walk: String
        /// The product the form was for, as the screen held it.
        let product: String
        /// The amount screen's state under the form.
        let mode: String
        let amount: String
        let exact: Double?
        let note: String
        /// The form at Save, in `Opened.form`'s order.
        let form: [String]
        /// What the page said instead of sending; "" when it sent.
        let refused: String
        /// The body sent, its keys sorted; nil when none was.
        let body: String?
        /// The server's answer.
        let status: Int?
        let answer: String?
        /// The amount screen once the answer was taken; nil when the form stayed open.
        let after: Screen?
    }

    static let opened: [Opened] = [
        Opened(
            walk: #"pbWrong"#, product: #"{"barcode":"0051500255162","name":"Creamy Peanut Butter","brand":"Jif","kcal_100g":588,"protein_100g":22,"carbs_100g":22,"fat_100g":50,"serving_g":32,"serving_text":"2 tbsp (32 g)","unit":"g","source":"off","mine":false}"#,
            form: [#"Creamy Peanut Butter"#, #"Jif"#, #"588"#, #"22"#, #"22"#, #"50"#, #"32"#, #"2 tbsp (32 g)"#, #"g"#],
            per100: #"In 100 g:"#, servingLabel: #"One serving (g)"#
        ),
        Opened(
            walk: #"oatsGuess"#, product: #"{"barcode":"0044000001247","name":"Rolled Oats","brand":"Bob's Red Mill","kcal_100g":375,"protein_100g":12.5,"carbs_100g":67.5,"fat_100g":6.3,"serving_g":null,"serving_text":"","unit":"g","source":"off","mine":false,"guess_asked":true,"serving_guess":{"serving_g":40,"serving_text":"1/2 cup (40g)"}}"#,
            form: [#"Rolled Oats"#, #"Bob's Red Mill"#, #"375"#, #"12.5"#, #"67.5"#, #"6.3"#, #""#, #""#, #"g"#],
            per100: #"In 100 g:"#, servingLabel: #"One serving (g)"#
        ),
        Opened(
            walk: #"granolaNone"#, product: #"{"barcode":"0044000001292","name":"Granola","brand":"Nature Valley","kcal_100g":471,"protein_100g":10,"carbs_100g":64,"fat_100g":20,"serving_g":null,"serving_text":"","unit":"g","source":"off","mine":false,"guess_asked":true,"serving_guess":null}"#,
            form: [#"Granola"#, #"Nature Valley"#, #"471"#, #"10"#, #"64"#, #"20"#, #""#, #""#, #"g"#],
            per100: #"In 100 g:"#, servingLabel: #"One serving (g)"#
        ),
        Opened(
            walk: #"textOnly"#, product: #"{"barcode":"0044000001285","name":"Shortbread","brand":"Walkers","kcal_100g":520,"protein_100g":5.5,"carbs_100g":60,"fat_100g":29,"serving_g":null,"serving_text":"3 cookies (34 g)","unit":"g","source":"off","mine":false}"#,
            form: [#"Shortbread"#, #"Walkers"#, #"520"#, #"5.5"#, #"60"#, #"29"#, #"34"#, #"3 cookies (34 g)"#, #"g"#],
            per100: #"In 100 g:"#, servingLabel: #"One serving (g)"#
        ),
        Opened(
            walk: #"juiceMl"#, product: #"{"barcode":"0044000001254","name":"Orange Juice","brand":"Tropicana","kcal_100g":45.8,"protein_100g":0.8,"carbs_100g":10.4,"fat_100g":0,"serving_g":240,"serving_text":"8 fl oz (240 ml)","unit":"ml","source":"usda","mine":false}"#,
            form: [#"Orange Juice"#, #"Tropicana"#, #"45.8"#, #"0.8"#, #"10.4"#, #"0"#, #"240"#, #"8 fl oz (240 ml)"#, #"ml"#],
            per100: #"In 100 ml:"#, servingLabel: #"One serving (ml)"#
        ),
        Opened(
            walk: #"juiceMl grams chosen"#, product: #"{"barcode":"0044000001254","name":"Orange Juice","brand":"Tropicana","kcal_100g":45.8,"protein_100g":0.8,"carbs_100g":10.4,"fat_100g":0,"serving_g":240,"serving_text":"8 fl oz (240 ml)","unit":"ml","source":"usda","mine":false}"#,
            form: [#"Orange Juice"#, #"Tropicana"#, #"45.8"#, #"0.8"#, #"10.4"#, #"0"#, #"240"#, #"8 fl oz (240 ml)"#, #"g"#],
            per100: #"In 100 g:"#, servingLabel: #"One serving (g)"#
        ),
        Opened(
            walk: #"labelMine"#, product: #"{"barcode":"0044000001308","name":"Oven roasted turkey","brand":"","kcal_100g":110,"protein_100g":18,"carbs_100g":3,"fat_100g":2,"serving_g":56,"serving_text":"2 oz (56g)","unit":"g","source":"label","mine":true}"#,
            form: [#"Oven roasted turkey"#, #""#, #"110"#, #"18"#, #"3"#, #"2"#, #"56"#, #"2 oz (56g)"#, #"g"#],
            per100: #"In 100 g:"#, servingLabel: #"One serving (g)"#
        ),
    ]

    static let saves: [Save] = [
        Save(
            walk: #"pbWrong"#, product: #"{"barcode":"0051500255162","name":"Creamy Peanut Butter","brand":"Jif","kcal_100g":588,"protein_100g":22,"carbs_100g":22,"fat_100g":50,"serving_g":32,"serving_text":"2 tbsp (32 g)","unit":"g","source":"off","mine":false}"#,
            mode: #"servings"#, amount: #"2"#, exact: nil, note: #""#,
            form: [#"Creamy Peanut Butter"#, #"Jif"#, #"950"#, #"22"#, #"22"#, #"50"#, #"32"#, #"2 tbsp (32 g)"#, #"g"#],
            refused: #"That is 950 calories in 100 g, more than any food has. Check the calories and the serving size."#,
            body: nil,
            status: nil, answer: nil,
            after: nil
        ),
        Save(
            walk: #"pbWrong"#, product: #"{"barcode":"0051500255162","name":"Creamy Peanut Butter","brand":"Jif","kcal_100g":588,"protein_100g":22,"carbs_100g":22,"fat_100g":50,"serving_g":32,"serving_text":"2 tbsp (32 g)","unit":"g","source":"off","mine":false}"#,
            mode: #"servings"#, amount: #"2"#, exact: nil, note: #""#,
            form: [#"Creamy Peanut Butter"#, #"Jif"#, #"588"#, #"22"#, #"22"#, #"101"#, #"32"#, #"2 tbsp (32 g)"#, #"g"#],
            refused: #"That is more than 100 g of protein, carbs or fat in 100 g. Check the numbers and the serving size."#,
            body: nil,
            status: nil, answer: nil,
            after: nil
        ),
        Save(
            walk: #"pbWrong"#, product: #"{"barcode":"0051500255162","name":"Creamy Peanut Butter","brand":"Jif","kcal_100g":588,"protein_100g":22,"carbs_100g":22,"fat_100g":50,"serving_g":32,"serving_text":"2 tbsp (32 g)","unit":"g","source":"off","mine":false}"#,
            mode: #"servings"#, amount: #"2"#, exact: nil, note: #""#,
            form: [#"Creamy Peanut Butter"#, #"Jif"#, #"600"#, #"22"#, #"22"#, #"50"#, #"30"#, #"2 tbsp (32 g)"#, #"g"#],
            refused: #""#,
            body: #"{"brand":"Jif","carbs_100g":22,"fat_100g":50,"kcal_100g":600,"name":"Creamy Peanut Butter","protein_100g":22,"serving_g":30,"serving_text":"2 tbsp (32 g)","source":"edit","unit":"g"}"#,
            status: 200, answer: #"{"product":{"barcode":"0051500255162","name":"Creamy Peanut Butter","brand":"Jif","kcal_100g":600,"protein_100g":22,"carbs_100g":22,"fat_100g":50,"serving_g":30,"serving_text":"2 tbsp (32 g)","unit":"g","source":"edit","origin":"off","mine":true}}"#,
            after: Screen(
                mode: #"servings"#, amount: #"2"#, exact: nil, note: #"The serving is now 30 g, so 2 servings is 60 g."#, unitNote: #"1 serving is 30 g"#,
                servingLine: nil,
                numbersFrom: #"Numbers from your own correction of Open Food Facts."#, per100: #"Per 100 g: 600 kcal, protein 22 g, carbs 22 g, fat 50 g. Serving: 2 tbsp (32 g)."#,
                typeTheServing: false, kcal: #"360 kcal"#, detail: #"60 g. Protein 13.2 g, carbs 13.2 g, fat 30 g."#
            )
        ),
        Save(
            walk: #"pbBlankName"#, product: #"{"barcode":"0051500255162","name":"Creamy Peanut Butter","brand":"Jif","kcal_100g":600,"protein_100g":22,"carbs_100g":22,"fat_100g":50,"serving_g":30,"serving_text":"2 tbsp (32 g)","unit":"g","source":"edit","origin":"off","mine":true}"#,
            mode: #"servings"#, amount: #"1"#, exact: nil, note: #""#,
            form: [#"   "#, #"Jif"#, #"600"#, #"22"#, #"22"#, #"50"#, #"30"#, #"2 tbsp (32 g)"#, #"g"#],
            refused: #""#,
            body: #"{"brand":"Jif","carbs_100g":22,"fat_100g":50,"kcal_100g":600,"name":"","protein_100g":22,"serving_g":30,"serving_text":"2 tbsp (32 g)","source":"edit","unit":"g"}"#,
            status: 400, answer: #"{"error":"name: Name the product."}"#,
            after: nil
        ),
        Save(
            walk: #"oatsGuess"#, product: #"{"barcode":"0044000001247","name":"Rolled Oats","brand":"Bob's Red Mill","kcal_100g":375,"protein_100g":12.5,"carbs_100g":67.5,"fat_100g":6.3,"serving_g":null,"serving_text":"","unit":"g","source":"off","mine":false,"guess_asked":true,"serving_guess":{"serving_g":40,"serving_text":"1/2 cup (40g)"}}"#,
            mode: #"servings"#, amount: #"1"#, exact: nil, note: #""#,
            form: [#"Rolled Oats"#, #"Bob's Red Mill"#, #"375"#, #"12.5"#, #"67.5"#, #"6.3"#, #"40"#, #"1/2 cup (40g)"#, #"g"#],
            refused: #""#,
            body: #"{"brand":"Bob's Red Mill","carbs_100g":67.5,"fat_100g":6.3,"kcal_100g":375,"name":"Rolled Oats","protein_100g":12.5,"serving_g":40,"serving_text":"1/2 cup (40g)","source":"edit","unit":"g"}"#,
            status: 200, answer: #"{"product":{"barcode":"0044000001247","name":"Rolled Oats","brand":"Bob's Red Mill","kcal_100g":375,"protein_100g":12.5,"carbs_100g":67.5,"fat_100g":6.3,"serving_g":40,"serving_text":"1/2 cup (40g)","unit":"g","source":"edit","origin":"off","mine":true}}"#,
            after: Screen(
                mode: #"servings"#, amount: #"1"#, exact: nil, note: #""#, unitNote: #"1 serving is 40 g"#,
                servingLine: nil,
                numbersFrom: #"Numbers from your own correction of Open Food Facts."#, per100: #"Per 100 g: 375 kcal, protein 12.5 g, carbs 67.5 g, fat 6.3 g. Serving: 1/2 cup (40g)."#,
                typeTheServing: false, kcal: #"150 kcal"#, detail: #"40 g. Protein 5 g, carbs 27 g, fat 2.5 g."#
            )
        ),
        Save(
            walk: #"granolaNone"#, product: #"{"barcode":"0044000001292","name":"Granola","brand":"Nature Valley","kcal_100g":471,"protein_100g":10,"carbs_100g":64,"fat_100g":20,"serving_g":null,"serving_text":"","unit":"g","source":"off","mine":false,"guess_asked":true,"serving_guess":null}"#,
            mode: #"grams"#, amount: #""#, exact: nil, note: #""#,
            form: [#"Granola"#, #"Nature Valley"#, #"471"#, #"10"#, #"64"#, #"20"#, #"45"#, #""#, #"g"#],
            refused: #""#,
            body: #"{"brand":"Nature Valley","carbs_100g":64,"fat_100g":20,"kcal_100g":471,"name":"Granola","protein_100g":10,"serving_g":45,"serving_text":"","source":"edit","unit":"g"}"#,
            status: 200, answer: #"{"product":{"barcode":"0044000001292","name":"Granola","brand":"Nature Valley","kcal_100g":471,"protein_100g":10,"carbs_100g":64,"fat_100g":20,"serving_g":45,"serving_text":"","unit":"g","source":"edit","origin":"off","mine":true}}"#,
            after: Screen(
                mode: #"servings"#, amount: #"1"#, exact: nil, note: #""#, unitNote: #"1 serving is 45 g"#,
                servingLine: nil,
                numbersFrom: #"Numbers from your own correction of Open Food Facts."#, per100: #"Per 100 g: 471 kcal, protein 10 g, carbs 64 g, fat 20 g."#,
                typeTheServing: false, kcal: #"212 kcal"#, detail: #"45 g. Protein 4.5 g, carbs 28.8 g, fat 9 g."#
            )
        ),
        Save(
            walk: #"textOnly"#, product: #"{"barcode":"0044000001285","name":"Shortbread","brand":"Walkers","kcal_100g":520,"protein_100g":5.5,"carbs_100g":60,"fat_100g":29,"serving_g":null,"serving_text":"3 cookies (34 g)","unit":"g","source":"off","mine":false}"#,
            mode: #"unit"#, amount: #"12"#, exact: 136, note: #""#,
            form: [#"Shortbread"#, #"Walkers"#, #"520"#, #"5.5"#, #"60"#, #"29"#, #"34"#, #"3 cookies (34 g)"#, #"g"#],
            refused: #""#,
            body: #"{"brand":"Walkers","carbs_100g":60,"fat_100g":29,"kcal_100g":520,"name":"Shortbread","protein_100g":5.5,"serving_g":34,"serving_text":"3 cookies (34 g)","source":"edit","unit":"g"}"#,
            status: 200, answer: #"{"product":{"barcode":"0044000001285","name":"Shortbread","brand":"Walkers","kcal_100g":520,"protein_100g":5.5,"carbs_100g":60,"fat_100g":29,"serving_g":34,"serving_text":"3 cookies (34 g)","unit":"g","source":"edit","origin":"off","mine":true}}"#,
            after: Screen(
                mode: #"unit"#, amount: #"12"#, exact: 136, note: #""#, unitNote: #"1 cookie is 11.3 g"#,
                servingLine: nil,
                numbersFrom: #"Numbers from your own correction of Open Food Facts."#, per100: #"Per 100 g: 520 kcal, protein 5.5 g, carbs 60 g, fat 29 g. Serving: 3 cookies (34 g)."#,
                typeTheServing: false, kcal: #"707 kcal"#, detail: #"136 g. Protein 7.5 g, carbs 81.6 g, fat 39.4 g."#
            )
        ),
        Save(
            walk: #"juiceMl"#, product: #"{"barcode":"0044000001254","name":"Orange Juice","brand":"Tropicana","kcal_100g":45.8,"protein_100g":0.8,"carbs_100g":10.4,"fat_100g":0,"serving_g":240,"serving_text":"8 fl oz (240 ml)","unit":"ml","source":"usda","mine":false}"#,
            mode: #"oz"#, amount: #"8.115"#, exact: 240, note: #""#,
            form: [#"Orange Juice"#, #"Tropicana"#, #"45.8"#, #"0.8"#, #"10.4"#, #"0"#, #"240"#, #"8 fl oz (240 ml)"#, #"g"#],
            refused: #""#,
            body: #"{"brand":"Tropicana","carbs_100g":10.4,"fat_100g":0,"kcal_100g":45.8,"name":"Orange Juice","protein_100g":0.8,"serving_g":240,"serving_text":"8 fl oz (240 ml)","source":"edit","unit":"g"}"#,
            status: 200, answer: #"{"product":{"barcode":"0044000001254","name":"Orange Juice","brand":"Tropicana","kcal_100g":45.8,"protein_100g":0.8,"carbs_100g":10.4,"fat_100g":0,"serving_g":240,"serving_text":"8 fl oz (240 ml)","unit":"g","source":"edit","origin":"usda","mine":true}}"#,
            after: Screen(
                mode: #"oz"#, amount: #"8.466"#, exact: 240, note: #""#, unitNote: #"1 oz is 28.3 g"#,
                servingLine: nil,
                numbersFrom: #"Numbers from your own correction of USDA FoodData Central."#, per100: #"Per 100 g: 46 kcal, protein 0.8 g, carbs 10.4 g, fat 0 g. Serving: 8 fl oz (240 ml)."#,
                typeTheServing: false, kcal: #"110 kcal"#, detail: #"240 g. Protein 1.9 g, carbs 25 g, fat 0 g."#
            )
        ),
        Save(
            walk: #"labelMine"#, product: #"{"barcode":"0044000001308","name":"Oven roasted turkey","brand":"","kcal_100g":110,"protein_100g":18,"carbs_100g":3,"fat_100g":2,"serving_g":56,"serving_text":"2 oz (56g)","unit":"g","source":"label","mine":true}"#,
            mode: #"servings"#, amount: #"1.5"#, exact: nil, note: #""#,
            form: [#"Oven roasted turkey"#, #" Deli "#, #"110"#, #"18"#, #"3"#, #"2"#, #"0"#, #"  2 slices  "#, #"g"#],
            refused: #""#,
            body: #"{"brand":"Deli","carbs_100g":3,"fat_100g":2,"kcal_100g":110,"name":"Oven roasted turkey","protein_100g":18,"serving_g":null,"serving_text":"2 slices","source":"label","unit":"g"}"#,
            status: 200, answer: #"{"product":{"barcode":"0044000001308","name":"Oven roasted turkey","brand":"Deli","kcal_100g":110,"protein_100g":18,"carbs_100g":3,"fat_100g":2,"serving_g":null,"serving_text":"2 slices","unit":"g","source":"label","mine":true}}"#,
            after: Screen(
                mode: #"grams"#, amount: #"84"#, exact: 84, note: #""#, unitNote: #""#,
                servingLine: #"No serving size is known for this product, so there is no amount to start from. Type how much you ate, or give the serving size from the package."#,
                numbersFrom: #"Numbers from a label you photographed."#, per100: #"Per 100 g: 110 kcal, protein 18 g, carbs 3 g, fat 2 g. Serving: 2 slices."#,
                typeTheServing: true, kcal: #"92 kcal"#, detail: #"84 g. Protein 15.1 g, carbs 2.5 g, fat 1.7 g."#
            )
        ),
        Save(
            walk: #"pbUnitsKept"#, product: #"{"barcode":"0051500255162","name":"Creamy Peanut Butter","brand":"Jif","kcal_100g":600,"protein_100g":22,"carbs_100g":22,"fat_100g":50,"serving_g":30,"serving_text":"2 tbsp (32 g)","unit":"g","source":"edit","origin":"off","mine":true}"#,
            mode: #"oz"#, amount: #"2.116"#, exact: 60, note: #""#,
            form: [#"Creamy Peanut Butter"#, #"Jif"#, #"600"#, #"22"#, #"22"#, #"50"#, #"30"#, #"2 tbsp (32 g)"#, #"g"#],
            refused: #""#,
            body: #"{"brand":"Jif","carbs_100g":22,"fat_100g":50,"kcal_100g":600,"name":"Creamy Peanut Butter","protein_100g":22,"serving_g":30,"serving_text":"2 tbsp (32 g)","source":"edit","unit":"g"}"#,
            status: 200, answer: #"{"product":{"barcode":"0051500255162","name":"Creamy Peanut Butter","brand":"Jif","kcal_100g":600,"protein_100g":22,"carbs_100g":22,"fat_100g":50,"serving_g":30,"serving_text":"2 tbsp (32 g)","unit":"g","source":"edit","origin":"off","mine":true}}"#,
            after: Screen(
                mode: #"oz"#, amount: #"2.116"#, exact: 60, note: #""#, unitNote: #"1 oz is 28.3 g"#,
                servingLine: nil,
                numbersFrom: #"Numbers from your own correction of Open Food Facts."#, per100: #"Per 100 g: 600 kcal, protein 22 g, carbs 22 g, fat 50 g. Serving: 2 tbsp (32 g)."#,
                typeTheServing: false, kcal: #"360 kcal"#, detail: #"60 g. Protein 13.2 g, carbs 13.2 g, fat 30 g."#
            )
        ),
    ]

    /// The oats while the AI is asked, as the screen opens.
    static let oatsAsking = Screen(
        mode: #"grams"#, amount: #""#, exact: nil, note: #""#, unitNote: #""#,
        servingLine: #"No serving size is known for this product. Asking the AI for the usual one…"#,
        numbersFrom: #"Numbers from Open Food Facts."#, per100: #"Per 100 g: 375 kcal, protein 12.5 g, carbs 67.5 g, fat 6.3 g."#,
        typeTheServing: true, kcal: #"Enter how much you ate."#, detail: #""#
    )
    /// The oats once `guessOats` came: one serving of the guess.
    static let oatsGuessed = Screen(
        mode: #"servings"#, amount: #"1"#, exact: nil, note: #""#, unitNote: #"1 serving is 40 g"#,
        servingLine: #"This serving size is the AI's guess, not what is printed: 1/2 cup (40g). Check it against the package, or give the real one."#,
        numbersFrom: #"Numbers from Open Food Facts."#, per100: #"Per 100 g: 375 kcal, protein 12.5 g, carbs 67.5 g, fat 6.3 g."#,
        typeTheServing: true, kcal: #"150 kcal"#, detail: #"40 g. Protein 5 g, carbs 27 g, fat 2.5 g."#
    )
    /// The granola once `guessGranola` came, with no guess.
    static let granolaNone = Screen(
        mode: #"grams"#, amount: #""#, exact: nil, note: #""#, unitNote: #""#,
        servingLine: #"No serving size is known for this product, so there is no amount to start from. Type how much you ate, or give the serving size from the package."#,
        numbersFrom: #"Numbers from Open Food Facts."#, per100: #"Per 100 g: 471 kcal, protein 10 g, carbs 64 g, fat 20 g."#,
        typeTheServing: true, kcal: #"Enter how much you ate."#, detail: #""#
    )
}
