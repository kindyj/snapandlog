/// The answers of the real server that the amount screen and "Is this your food?" meet (#31, A7b), printed
/// on 2026-12-09 by `createApp` from server/app.js at commit 8a54669, run in memory on 127.0.0.1 with the
/// AI stubbed and the food databases stubbed as test/store-barcode.test.js stubs them (`lookupBarcode`),
/// and asked as the app asks (`Snaplog-App-Version: 1.0` and a bearer token), as ServerAnswers.swift says.
/// None is changed; each limit was reached at its real size. ios/SnapAndLogUITests/Fixtures/barcode-answers
/// holds some of the same answers.
extension ServerAnswers {
    /// The code each lookup below was asked for.
    static let amountCodes: [String: String] = [
        #"peanutButter"#: #"051500255162"#,
        #"cookies"#: #"0044000001230"#,
        #"noServing"#: #"0044000001247"#,
        #"juice"#: #"0044000001254"#,
        #"guess"#: #"0044000001261"#,
        #"question"#: #"00125307"#,
        #"question2"#: #"21111112"#,
        #"badCheckDigit"#: #"051500255163"#,
    ]
    /// 051500255162: GET: 200, a product with a printed serving and a unit of its own (tbsp).
    static let amountPeanutButter = #"{"product":{"barcode":"0051500255162","name":"Creamy Peanut Butter","brand":"Jif","kcal_100g":588,"protein_100g":22,"carbs_100g":22,"fat_100g":50,"serving_g":32,"serving_text":"2 tbsp (32 g)","unit":"g","source":"off","mine":false}}"#
    /// 0044000001230: GET: 200, a product whose printed serving counts its pieces (3 cookies).
    static let amountCookies = #"{"product":{"barcode":"0044000001230","name":"Chocolate Chip Cookies","brand":"Chips Ahoy!","kcal_100g":480,"protein_100g":5.3,"carbs_100g":66.7,"fat_100g":22.1,"serving_g":34,"serving_text":"3 cookies (34 g)","unit":"g","source":"off","mine":false}}"#
    /// 0044000001247: GET: 200, a product with no serving at all.
    static let amountNoServing = #"{"product":{"barcode":"0044000001247","name":"Rolled Oats","brand":"Bob's Red Mill","kcal_100g":375,"protein_100g":12.5,"carbs_100g":67.5,"fat_100g":6.3,"serving_g":null,"serving_text":"","unit":"g","source":"off","mine":false}}"#
    /// 0044000001254: GET: 200, a product in millilitres, from USDA FoodData Central.
    static let amountJuice = #"{"product":{"barcode":"0044000001254","name":"Orange Juice","brand":"Tropicana","kcal_100g":45.8,"protein_100g":0.8,"carbs_100g":10.4,"fat_100g":0,"serving_g":240,"serving_text":"8 fl oz (240 ml)","unit":"ml","source":"usda","mine":false}}"#
    /// 0044000001261: GET: 200, a product with no serving, after this person asked the AI for one on the website (POST .../serving-guess with the AI stubbed): its guess comes with it.
    static let amountGuess = #"{"product":{"barcode":"0044000001261","name":"Butter Cookies","brand":"Royal Dansk","kcal_100g":500,"protein_100g":6,"carbs_100g":64,"fat_100g":24,"serving_g":null,"serving_text":"","unit":"g","source":"off","mine":false,"guess_asked":true,"serving_guess":{"serving_g":35,"serving_text":"3 cookies (35g)"}}}"#
    /// 00125307: GET: 200, a store's own EAN-8 that Open Food Facts knows: the question and the offer's id.
    static let amountQuestion = #"{"question":{"barcode":"00125307","name":"Blueberries","brand":"Trader Joe's","kcal_100g":57,"protein_100g":0.7,"carbs_100g":14.5,"fat_100g":0.3,"serving_g":140,"serving_text":"1 cup","unit":"g","source":"off","mine":false,"store_barcode":"store"},"offer":"8b80be8a-23c5-405a-906e-e78c200f81bc"}"#
    /// 00125307: POST .../keep with that offer: 200, the person's own copy (`mine: true`, `origin: "off"`).
    static let keepYes = #"{"product":{"barcode":"00125307","name":"Blueberries","brand":"Trader Joe's","kcal_100g":57,"protein_100g":0.7,"carbs_100g":14.5,"fat_100g":0.3,"serving_g":140,"serving_text":"1 cup","unit":"g","source":"off","origin":"off","mine":true,"store_barcode":"store"}}"#
    /// 00125307: POST .../keep with the same offer again, after Yes: 409.
    static let keepAgain = #"{"error":"You already have your own numbers for this barcode, so nothing was changed. Scan it again to use them."}"#
    /// 00125307: GET again after Yes: 200, the person's own copy, with no question.
    static let amountAfterYes = #"{"product":{"barcode":"00125307","name":"Blueberries","brand":"Trader Joe's","kcal_100g":57,"protein_100g":0.7,"carbs_100g":14.5,"fat_100g":0.3,"serving_g":140,"serving_text":"1 cup","unit":"g","source":"off","origin":"off","mine":true,"store_barcode":"store"}}"#
    /// 00125307: POST .../keep with the offer of a first lookup, after a second lookup of the same number: 409.
    static let keepChanged = #"{"error":"The food database's answer for this barcode has changed since this screen was shown. Scan it again."}"#
    /// 00125307: POST .../keep by an account the offer was not made to (as after the half hour, or a restart): 409.
    static let keepGone = #"{"error":"That answer is no longer here. Scan the barcode again."}"#
    /// 051500255163: POST .../keep for a number with a wrong check digit: 400.
    static let keepBadCheckDigit = #"{"error":"That barcode number is not right. Check the digits."}"#
    /// 5901234160094: GET: the fifth lookup in a minute from one network, by two accounts: 429 with `label: true`.
    static let barcodeVisitorThisMinute = #"{"error":"A lot of barcodes have been looked up from your network this minute. Wait a minute, or photograph the nutrition label instead.","label":true}"#
    /// 21111112: POST .../keep by an account that holds 2,000 products of its own (LIMITS.products): 429.
    static let keepTooMany = #"{"error":"You have saved your own numbers for 2,000 products, the most an account can."}"#
    /// 00125307: POST .../keep with the database full (`dbFullBytes: 1`): 507.
    static let keepFull = #"{"error":"Snap and Log has run out of storage space, so nothing new can be saved right now. Everything already saved is safe: you can still see it, download it, delete it, and edit it without adding to it."}"#
    /// POST /api/meals with each body the page's "Add it" sent below (`AmountPage.adds`): 201, the first
    /// of them. Every one was answered 201 but `pbTooMuch`'s (`mealTooBig`).
    static let mealAdded = #"{"id":1,"photos_removed":0}"#
    /// POST /api/meals with `pbTooMuch`'s body, 23,520 kcal: 400.
    static let mealTooBig = #"{"error":"items.0.calories: Too big: expected number to be <=20000"}"#
    /// POST /api/meals the 101st meal on one day: 429.
    static let mealDayFull = #"{"error":"A day can hold 100 meals, and this day is full."}"#
    /// POST /api/meals the 301st meal in 24 hours: 429.
    static let mealTooManyToday = #"{"error":"You have logged 300 meals in the last 24 hours, the most an account can. Try again later."}"#
    /// POST /api/meals a meal past the 30,000 an account holds: 429.
    static let mealTooManyInAll = #"{"error":"Your account holds 30,000 meals, the most it can. Delete some old ones to log more."}"#
    /// POST /api/meals with the database full (`dbFullBytes: 1`): 507.
    static let mealStorageFull = #"{"error":"Snap and Log has run out of storage space, so nothing new can be saved right now. Everything already saved is safe: you can still see it, download it, delete it, and edit it without adding to it."}"#
}

/// What the page shows and sends for those products: `viewProduct` and `viewQuestion` cut out of
/// public/app.js at commit 8a54669 (with the serving block, `productName`, the credit and
/// `addToDayText`) and run in Node 22, through the page's own handlers. Its `dayLabel` stood in as
/// "Today" for 2026-12-09, "Yesterday" for 2026-12-08 and "Mon, Dec 7" for any other day.
enum AmountPage {
    /// The amount card as a product's screen opens: the field, the units offered (their values and
    /// words), the lines under them, the calories, the line under the calories, and the Add button.
    struct Start {
        /// The server's answer for the product.
        let product: String
        let mode: String
        let amount: String
        let values: [String]
        let choices: [String]
        let lines: [String]
        let kcal: String
        let detail: String
        let add: String
        let top: [String]
    }

    static let starts: [Start] = [
        Start(
            product: ServerAnswers.amountPeanutButter, mode: #"servings"#, amount: #"1"#,
            values: [#"servings"#, #"unit"#, #"grams"#, #"oz"#],
            choices: [#"Servings"#, #"Tbsp"#, #"Grams"#, #"Ounces"#],
            lines: [#"1 serving is 32 g"#],
            kcal: #"188 kcal"#, detail: #"32 g. Protein 7 g, carbs 7 g, fat 16 g."#, add: #"Add it to today"#,
            top: [#"Creamy Peanut ButterJif"#, #"Numbers from Open Food Facts."#, #"Per 100 g: 588 kcal, protein 22 g, carbs 22 g, fat 50 g. Serving: 2 tbsp (32 g)."#, #"Contains information from Open Food Facts contributors, which is made available here under the Open Database License (ODbL)."#, #"Barcode 0051500255162"#]
        ),
        Start(
            product: ServerAnswers.amountCookies, mode: #"servings"#, amount: #"1"#,
            values: [#"servings"#, #"unit"#, #"grams"#, #"oz"#],
            choices: [#"Servings"#, #"Cookies"#, #"Grams"#, #"Ounces"#],
            lines: [#"1 serving is 34 g"#],
            kcal: #"163 kcal"#, detail: #"34 g. Protein 1.8 g, carbs 22.7 g, fat 7.5 g."#, add: #"Add it to today"#,
            top: [#"Chocolate Chip CookiesChips Ahoy!"#, #"Numbers from Open Food Facts."#, #"Per 100 g: 480 kcal, protein 5.3 g, carbs 66.7 g, fat 22.1 g. Serving: 3 cookies (34 g)."#, #"Contains information from Open Food Facts contributors, which is made available here under the Open Database License (ODbL)."#, #"Barcode 0044000001230"#]
        ),
        Start(
            product: ServerAnswers.amountNoServing, mode: #"grams"#, amount: #""#,
            values: [#"grams"#, #"oz"#],
            choices: [#"Grams"#, #"Ounces"#],
            lines: [#"No serving size is known for this product, so there is no amount to start from. Type how much you ate, or give the serving size from the package."#],
            kcal: #"Enter how much you ate."#, detail: #""#, add: #"Add it to today"#,
            top: [#"Rolled OatsBob's Red Mill"#, #"Numbers from Open Food Facts."#, #"Per 100 g: 375 kcal, protein 12.5 g, carbs 67.5 g, fat 6.3 g."#, #"Contains information from Open Food Facts contributors, which is made available here under the Open Database License (ODbL)."#, #"Barcode 0044000001247"#]
        ),
        Start(
            product: ServerAnswers.amountJuice, mode: #"servings"#, amount: #"1"#,
            values: [#"servings"#, #"grams"#, #"oz"#],
            choices: [#"Servings"#, #"Millilitres"#, #"Fluid ounces"#],
            lines: [#"1 serving is 240 ml"#],
            kcal: #"110 kcal"#, detail: #"240 ml. Protein 1.9 g, carbs 25 g, fat 0 g."#, add: #"Add it to today"#,
            top: [#"Orange JuiceTropicana"#, #"Numbers from USDA FoodData Central."#, #"Per 100 ml: 46 kcal, protein 0.8 g, carbs 10.4 g, fat 0 g. Serving: 8 fl oz (240 ml)."#, #"Source: U.S. Department of Agriculture, Agricultural Research Service. FoodData Central."#, #"Barcode 0044000001254"#]
        ),
        Start(
            product: ServerAnswers.amountGuess, mode: #"servings"#, amount: #"1"#,
            values: [#"servings"#, #"unit"#, #"grams"#, #"oz"#],
            choices: [#"Servings"#, #"Cookies"#, #"Grams"#, #"Ounces"#],
            lines: [#"1 serving is 35 g"#, #"This serving size is the AI's guess, not what is printed: 3 cookies (35g). Check it against the package, or give the real one."#],
            kcal: #"175 kcal"#, detail: #"35 g. Protein 2.1 g, carbs 22.4 g, fat 8.4 g."#, add: #"Add it to today"#,
            top: [#"Butter CookiesRoyal Dansk"#, #"Numbers from Open Food Facts."#, #"Per 100 g: 500 kcal, protein 6 g, carbs 64 g, fat 24 g."#, #"Contains information from Open Food Facts contributors, which is made available here under the Open Database License (ODbL)."#, #"Barcode 0044000001261"#]
        ),
        Start(
            product: ServerAnswers.keepYes, mode: #"servings"#, amount: #"1"#,
            values: [#"servings"#, #"unit"#, #"grams"#, #"oz"#],
            choices: [#"Servings"#, #"Cups"#, #"Grams"#, #"Ounces"#],
            lines: [#"1 serving is 140 g"#],
            kcal: #"80 kcal"#, detail: #"140 g. Protein 1 g, carbs 20.3 g, fat 0.4 g."#, add: #"Add it to today"#,
            top: [#"BlueberriesTrader Joe's"#, #"Numbers from Open Food Facts."#, #"Per 100 g: 57 kcal, protein 0.7 g, carbs 14.5 g, fat 0.3 g. Serving: 1 cup."#, #"Contains information from Open Food Facts contributors, which is made available here under the Open Database License (ODbL)."#, #"Barcode 00125307"#]
        ),
    ]

    /// An amount entered on a product's screen (its unit, and the field's text), on a day and a part of
    /// the day: the calories, the line under them, the Add button's words, and the body "Add it" sends,
    /// its keys sorted. No body where the page's Add is disabled.
    struct Add {
        let name: String
        let product: String
        let mode: String
        let typed: String
        let day: String
        let slot: String
        let kcal: String
        let detail: String
        let add: String
        let body: String?
    }

    static let adds: [Add] = [
        Add(
            name: #"pbStart"#, product: ServerAnswers.amountPeanutButter, mode: #"servings"#, typed: #"1"#, day: #"2026-12-09"#, slot: #"lunch"#,
            kcal: #"188 kcal"#, detail: #"32 g. Protein 7 g, carbs 7 g, fat 16 g."#, add: #"Add it to today"#,
            body: #"{"day":"2026-12-09","items":[{"calories":188,"carbs_g":7,"fat_g":16,"grams":32,"name":"Creamy Peanut Butter","portion":"1 serving (32 g)","protein_g":7}],"note":"","slot":"lunch","source":"manual","title":"Creamy Peanut Butter"}"#
        ),
        Add(
            name: #"pbTwoServings"#, product: ServerAnswers.amountPeanutButter, mode: #"servings"#, typed: #"2"#, day: #"2026-12-09"#, slot: #"dinner"#,
            kcal: #"376 kcal"#, detail: #"64 g. Protein 14.1 g, carbs 14.1 g, fat 32 g."#, add: #"Add it to today"#,
            body: #"{"day":"2026-12-09","items":[{"calories":376,"carbs_g":14.1,"fat_g":32,"grams":64,"name":"Creamy Peanut Butter","portion":"2 servings (64 g)","protein_g":14.1}],"note":"","slot":"dinner","source":"manual","title":"Creamy Peanut Butter"}"#
        ),
        Add(
            name: #"pbHalfServing"#, product: ServerAnswers.amountPeanutButter, mode: #"servings"#, typed: #"0.5"#, day: #"2026-12-09"#, slot: #"breakfast"#,
            kcal: #"94 kcal"#, detail: #"16 g. Protein 3.5 g, carbs 3.5 g, fat 8 g."#, add: #"Add it to today"#,
            body: #"{"day":"2026-12-09","items":[{"calories":94,"carbs_g":3.5,"fat_g":8,"grams":16,"name":"Creamy Peanut Butter","portion":"0.5 servings (16 g)","protein_g":3.5}],"note":"","slot":"breakfast","source":"manual","title":"Creamy Peanut Butter"}"#
        ),
        Add(
            name: #"pbTbsp"#, product: ServerAnswers.amountPeanutButter, mode: #"unit"#, typed: #"3"#, day: #"2026-12-08"#, slot: #"breakfast"#,
            kcal: #"282 kcal"#, detail: #"48 g. Protein 10.6 g, carbs 10.6 g, fat 24 g."#, add: #"Add it to yesterday"#,
            body: #"{"day":"2026-12-08","items":[{"calories":282,"carbs_g":10.6,"fat_g":24,"grams":48,"name":"Creamy Peanut Butter","portion":"3 tbsp (48 g)","protein_g":10.6}],"note":"","slot":"breakfast","source":"manual","title":"Creamy Peanut Butter"}"#
        ),
        Add(
            name: #"pbGrams"#, product: ServerAnswers.amountPeanutButter, mode: #"grams"#, typed: #"50"#, day: #"2026-12-07"#, slot: #"snack"#,
            kcal: #"294 kcal"#, detail: #"50 g. Protein 11 g, carbs 11 g, fat 25 g."#, add: #"Add it to Mon, Dec 7"#,
            body: #"{"day":"2026-12-07","items":[{"calories":294,"carbs_g":11,"fat_g":25,"grams":50,"name":"Creamy Peanut Butter","portion":"50 g","protein_g":11}],"note":"","slot":"snack","source":"manual","title":"Creamy Peanut Butter"}"#
        ),
        Add(
            name: #"pbOunces"#, product: ServerAnswers.amountPeanutButter, mode: #"oz"#, typed: #"1.5"#, day: #"2026-12-09"#, slot: #"lunch"#,
            kcal: #"250 kcal"#, detail: #"42.5 g. Protein 9.4 g, carbs 9.4 g, fat 21.3 g."#, add: #"Add it to today"#,
            body: #"{"day":"2026-12-09","items":[{"calories":250,"carbs_g":9.4,"fat_g":21.3,"grams":42.5,"name":"Creamy Peanut Butter","portion":"1.5 oz (42.5 g)","protein_g":9.4}],"note":"","slot":"lunch","source":"manual","title":"Creamy Peanut Butter"}"#
        ),
        Add(
            name: #"pbEmpty"#, product: ServerAnswers.amountPeanutButter, mode: #"servings"#, typed: #""#, day: #"2026-12-09"#, slot: #"lunch"#,
            kcal: #"Enter how much you ate."#, detail: #""#, add: #"Add it to today"#,
            body: nil
        ),
        Add(
            name: #"pbZero"#, product: ServerAnswers.amountPeanutButter, mode: #"grams"#, typed: #"0"#, day: #"2026-12-09"#, slot: #"lunch"#,
            kcal: #"Enter how much you ate."#, detail: #""#, add: #"Add it to today"#,
            body: nil
        ),
        Add(
            name: #"pbComma"#, product: ServerAnswers.amountPeanutButter, mode: #"servings"#, typed: #"1,5"#, day: #"2026-12-09"#, slot: #"lunch"#,
            kcal: #"Enter how much you ate."#, detail: #""#, add: #"Add it to today"#,
            body: nil
        ),
        Add(
            name: #"pbPoint"#, product: ServerAnswers.amountPeanutButter, mode: #"servings"#, typed: #"1.5"#, day: #"2026-12-09"#, slot: #"lunch"#,
            kcal: #"282 kcal"#, detail: #"48 g. Protein 10.6 g, carbs 10.6 g, fat 24 g."#, add: #"Add it to today"#,
            body: #"{"day":"2026-12-09","items":[{"calories":282,"carbs_g":10.6,"fat_g":24,"grams":48,"name":"Creamy Peanut Butter","portion":"1.5 servings (48 g)","protein_g":10.6}],"note":"","slot":"lunch","source":"manual","title":"Creamy Peanut Butter"}"#
        ),
        Add(
            name: #"pbTooMuch"#, product: ServerAnswers.amountPeanutButter, mode: #"grams"#, typed: #"4000"#, day: #"2026-12-09"#, slot: #"lunch"#,
            kcal: #"23,520 kcal"#, detail: #"4000 g. Protein 880 g, carbs 880 g, fat 2000 g."#, add: #"Add it to today"#,
            body: #"{"day":"2026-12-09","items":[{"calories":23520,"carbs_g":880,"fat_g":2000,"grams":4000,"name":"Creamy Peanut Butter","portion":"4000 g","protein_g":880}],"note":"","slot":"lunch","source":"manual","title":"Creamy Peanut Butter"}"#
        ),
        Add(
            name: #"cookiesTwo"#, product: ServerAnswers.amountCookies, mode: #"unit"#, typed: #"2"#, day: #"2026-12-09"#, slot: #"snack"#,
            kcal: #"109 kcal"#, detail: #"22.7 g. Protein 1.2 g, carbs 15.1 g, fat 5 g."#, add: #"Add it to today"#,
            body: #"{"day":"2026-12-09","items":[{"calories":109,"carbs_g":15.1,"fat_g":5,"grams":22.7,"name":"Chocolate Chip Cookies","portion":"2 cookies (22.7 g)","protein_g":1.2}],"note":"","slot":"snack","source":"manual","title":"Chocolate Chip Cookies"}"#
        ),
        Add(
            name: #"cookiesServing"#, product: ServerAnswers.amountCookies, mode: #"servings"#, typed: #"1"#, day: #"2026-12-09"#, slot: #"snack"#,
            kcal: #"163 kcal"#, detail: #"34 g. Protein 1.8 g, carbs 22.7 g, fat 7.5 g."#, add: #"Add it to today"#,
            body: #"{"day":"2026-12-09","items":[{"calories":163,"carbs_g":22.7,"fat_g":7.5,"grams":34,"name":"Chocolate Chip Cookies","portion":"1 serving (34 g)","protein_g":1.8}],"note":"","slot":"snack","source":"manual","title":"Chocolate Chip Cookies"}"#
        ),
        Add(
            name: #"noServingEmpty"#, product: ServerAnswers.amountNoServing, mode: #"grams"#, typed: #""#, day: #"2026-12-09"#, slot: #"breakfast"#,
            kcal: #"Enter how much you ate."#, detail: #""#, add: #"Add it to today"#,
            body: nil
        ),
        Add(
            name: #"noServing50"#, product: ServerAnswers.amountNoServing, mode: #"grams"#, typed: #"50"#, day: #"2026-12-09"#, slot: #"breakfast"#,
            kcal: #"188 kcal"#, detail: #"50 g. Protein 6.3 g, carbs 33.8 g, fat 3.2 g."#, add: #"Add it to today"#,
            body: #"{"day":"2026-12-09","items":[{"calories":188,"carbs_g":33.8,"fat_g":3.2,"grams":50,"name":"Rolled Oats","portion":"50 g","protein_g":6.3}],"note":"","slot":"breakfast","source":"manual","title":"Rolled Oats"}"#
        ),
        Add(
            name: #"noServingOz"#, product: ServerAnswers.amountNoServing, mode: #"oz"#, typed: #"2"#, day: #"2026-12-09"#, slot: #"breakfast"#,
            kcal: #"213 kcal"#, detail: #"56.7 g. Protein 7.1 g, carbs 38.3 g, fat 3.6 g."#, add: #"Add it to today"#,
            body: #"{"day":"2026-12-09","items":[{"calories":213,"carbs_g":38.3,"fat_g":3.6,"grams":56.7,"name":"Rolled Oats","portion":"2 oz (56.7 g)","protein_g":7.1}],"note":"","slot":"breakfast","source":"manual","title":"Rolled Oats"}"#
        ),
        Add(
            name: #"juiceServing"#, product: ServerAnswers.amountJuice, mode: #"servings"#, typed: #"1"#, day: #"2026-12-09"#, slot: #"breakfast"#,
            kcal: #"110 kcal"#, detail: #"240 ml. Protein 1.9 g, carbs 25 g, fat 0 g."#, add: #"Add it to today"#,
            body: #"{"day":"2026-12-09","items":[{"calories":110,"carbs_g":25,"fat_g":0,"grams":null,"name":"Orange Juice","portion":"1 serving (240 ml)","protein_g":1.9}],"note":"","slot":"breakfast","source":"manual","title":"Orange Juice"}"#
        ),
        Add(
            name: #"juiceFlOz"#, product: ServerAnswers.amountJuice, mode: #"oz"#, typed: #"12"#, day: #"2026-12-09"#, slot: #"breakfast"#,
            kcal: #"163 kcal"#, detail: #"354.9 ml. Protein 2.8 g, carbs 36.9 g, fat 0 g."#, add: #"Add it to today"#,
            body: #"{"day":"2026-12-09","items":[{"calories":163,"carbs_g":36.9,"fat_g":0,"grams":null,"name":"Orange Juice","portion":"12 fl oz (354.9 ml)","protein_g":2.8}],"note":"","slot":"breakfast","source":"manual","title":"Orange Juice"}"#
        ),
        Add(
            name: #"juiceMl"#, product: ServerAnswers.amountJuice, mode: #"grams"#, typed: #"330"#, day: #"2026-12-09"#, slot: #"breakfast"#,
            kcal: #"151 kcal"#, detail: #"330 ml. Protein 2.6 g, carbs 34.3 g, fat 0 g."#, add: #"Add it to today"#,
            body: #"{"day":"2026-12-09","items":[{"calories":151,"carbs_g":34.3,"fat_g":0,"grams":null,"name":"Orange Juice","portion":"330 ml","protein_g":2.6}],"note":"","slot":"breakfast","source":"manual","title":"Orange Juice"}"#
        ),
        Add(
            name: #"guessServing"#, product: ServerAnswers.amountGuess, mode: #"servings"#, typed: #"1"#, day: #"2026-12-09"#, slot: #"snack"#,
            kcal: #"175 kcal"#, detail: #"35 g. Protein 2.1 g, carbs 22.4 g, fat 8.4 g."#, add: #"Add it to today"#,
            body: #"{"day":"2026-12-09","items":[{"calories":175,"carbs_g":22.4,"fat_g":8.4,"grams":35,"name":"Butter Cookies","portion":"1 serving (35 g)","protein_g":2.1}],"note":"","slot":"snack","source":"manual","title":"Butter Cookies"}"#
        ),
        Add(
            name: #"guessCookies"#, product: ServerAnswers.amountGuess, mode: #"unit"#, typed: #"4"#, day: #"2026-12-09"#, slot: #"snack"#,
            kcal: #"233 kcal"#, detail: #"46.7 g. Protein 2.8 g, carbs 29.9 g, fat 11.2 g."#, add: #"Add it to today"#,
            body: #"{"day":"2026-12-09","items":[{"calories":233,"carbs_g":29.9,"fat_g":11.2,"grams":46.7,"name":"Butter Cookies","portion":"4 cookies (46.7 g)","protein_g":2.8}],"note":"","slot":"snack","source":"manual","title":"Butter Cookies"}"#
        ),
        Add(
            name: #"keptServing"#, product: ServerAnswers.keepYes, mode: #"servings"#, typed: #"1"#, day: #"2026-12-09"#, slot: #"snack"#,
            kcal: #"80 kcal"#, detail: #"140 g. Protein 1 g, carbs 20.3 g, fat 0.4 g."#, add: #"Add it to today"#,
            body: #"{"day":"2026-12-09","items":[{"calories":80,"carbs_g":20.3,"fat_g":0.4,"grams":140,"name":"Blueberries","portion":"1 serving (140 g)","protein_g":1}],"note":"","slot":"snack","source":"manual","title":"Blueberries"}"#
        ),
    ]

    /// BarcodeTests.testHowMuchYouAte's steps on `amountPeanutButter`, through the page's own handlers:
    /// the field's text, the unit chosen, the lines under them, the calories and the line under them.
    static let steps: [(label: String, amount: String, unit: String, lines: [String], kcal: String, detail: String)] = [
        (#"start"#, #"1"#, #"Servings"#, [#"1 serving is 32 g"#], #"188 kcal"#, #"32 g. Protein 7 g, carbs 7 g, fat 16 g."#),
        (#"typed 2"#, #"2"#, #"Servings"#, [#"1 serving is 32 g"#], #"376 kcal"#, #"64 g. Protein 14.1 g, carbs 14.1 g, fat 32 g."#),
        (#"grams"#, #"64"#, #"Grams"#, [], #"376 kcal"#, #"64 g. Protein 14.1 g, carbs 14.1 g, fat 32 g."#),
        (#"ounces"#, #"2.258"#, #"Ounces"#, [#"1 oz is 28.3 g"#], #"376 kcal"#, #"64 g. Protein 14.1 g, carbs 14.1 g, fat 32 g."#),
        (#"emptied"#, #""#, #"Ounces"#, [#"1 oz is 28.3 g"#], #"Enter how much you ate."#, #""#),
        (#"typed 3, dinner"#, #"3"#, #"Ounces"#, [#"1 oz is 28.3 g"#], #"500 kcal"#, #"85 g. Protein 18.7 g, carbs 18.7 g, fat 42.5 g."#),
    ]
    /// What "Add it" sent after the last step, its keys sorted.
    static let stepsBody = #"{"day":"2026-12-09","items":[{"calories":500,"carbs_g":18.7,"fat_g":42.5,"grams":85,"name":"Creamy Peanut Butter","portion":"3 oz (85 g)","protein_g":18.7}],"note":"","slot":"dinner","source":"manual","title":"Creamy Peanut Butter"}"#

    /// "Is this your food?" for `amountQuestion`: its buttons (with the page's Back), the small lines.
    static let questionButtons = [#"‹ Back"#, #"Yes, that is what I have"#, #"No, it is something else"#]
    static let questionWords = [#"Per 100 g: 57 kcal, protein 0.7 g, carbs 14.5 g, fat 0.3 g. Serving: 1 cup."#, #"Contains information from Open Food Facts contributors, which is made available here under the Open Database License (ODbL)."#, #"Yes keeps these numbers for you alone, for the next time you scan this barcode."#]
    /// Yes: the request it sends, then the product screen it opens with the answer.
    static let yesPath = #"/api/foods/barcode/00125307/keep"#
    static let yesBody = #"{"offer":"8b80be8a-23c5-405a-906e-e78c200f81bc"}"#
    /// No: the label screen `showLabel` opens, with the store's kind and the reason it gives.
    static let noKind = #"store"#
    static let noWhy = #"This barcode is a store's own number, and another store can use the same number for a different food. So the food database's answer is for someone else's food."#
}
