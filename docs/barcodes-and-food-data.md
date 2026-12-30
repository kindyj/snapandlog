# Barcodes and food data

Scanning a barcode, a store's own numbers, reading a label, the outside food databases (Open Food Facts and USDA) and the limits on asking them, the credit and the ODbL, and the vendored barcode reader with its licence notices. How these rules were arrived at is in `docs/history/barcodes-and-food-data.md`.

The routes are in `server/barcode-routes.js` (`registerBarcodes`): the barcode routes, the answers held for a store's own number (`offers`), the limits on asking the outside databases, the AI's guess at a serving size and the label read. The lookups themselves, and the barcode arithmetic, are in `server/barcode.js`; the limits' numbers are in `LIMITS` in `server/app.js`.

## Files

- `test/barcode.test.js` drives the USDA half of the barcode lookup with both food databases stubbed: `makeBarcodeLookup` takes a `fetch` for tests; the server never passes one.
- `test/barcode-network.test.js` drives the real lookup, both halves, against a stubbed network that fails every way (timeout, 500, not JSON, dropped connection, redirect, huge answer, 429/503 back-off, the key never logged).
- `test/outside-lookups.test.js` drives the barcode route's remembered misses and limits with a stubbed lookup and the app's clock moved by the test, store numbers (issue #99) included. Its barcodes are EAN-13s starting 5, because a key starting 000000 is a store's EAN-8.
- `test/store-barcode.test.js` checks which barcodes are a store's own number (`storeBarcode`, issue #99) in each form, and runs the barcode routes on a server of its own with the outside databases and the clock stubbed.
- `test/scan-codes.test.js` checks what the scanner takes from a code (`readScannedCode` in `public/app.js`, issue #100), cut out of the page's source as `test/analyze.test.js` does: Digital Link addresses and their qualifiers, GS1 element strings against GS1's lengths and characters (every AI of predefined length is tried one short and one long), bare digits in a QR Code, cases' and weighed items' numbers, and hostile text.
- `test/off-products.test.js` checks Open Food Facts' rows kept apart (issue #120): a database shaped as before carried over at start, rows written after a rollback put right, a label the older code saves losing its origin, what the barcode routes write, a shared row the older code caches in `products` during a deploy (read, given its serving, and never a 500), the export, and the page's credit for a correction.
- `test/serving-size.test.js` checks the serving-size reader and the amount screen's units (`readServingText`, `productServing` and the rest of that block in `public/app.js`, issue #212), cut out of the page's source.
- The USDA serving borrowed for a product with none is in `test/barcode.test.js` (the lookup) and `test/serving-borrow.test.js` (the route: cached rows, what is remembered, the request counts).

## Scanning a barcode

- A packaged food can be scanned by its barcode (issue #29), from "Log a meal" or from "Use up the N left". The browser reads the barcode from the camera, or the person types the number.
- `GET /api/foods/barcode/:code` answers in this order:
  1. the person's own row;
  2. the catalogue row cached from an outside database;
  3. Open Food Facts, then USDA FoodData Central (a hit is cached as a catalogue row);
  4. only then the newest row another person read from a label.
- The order is so that one account's entry can never override an outside database's or another person's own, and a stranger's label is used only when nothing else exists.
- A correction (source `edit`) is never shown to anyone else.
- Numbers are per 100 g (or 100 ml).
- A person's own rows live in `products`. The shared rows cached from the databases are Open Food Facts' in `off_products` and USDA's in `products` with a NULL `user_id` (issue #120: see "Open Food Facts' rows, kept apart" below).
- Barcodes are stored as the 14-digit GTIN, zero-padded, so a UPC-A and its EAN-13 form are the same product.
- A number whose check digit is wrong is refused before any outside database is asked.
- A UPC-E is expanded to its UPC-A in the browser, because the databases know products by the UPC-A.

### A store's own numbers (issue #99)

- **A barcode a store or company made up for its own use is not treated as a product's** (issue #99). GS1 calls these Restricted Circulation Numbers: they mean one thing only inside the store, company or country that made them.
- `storeBarcode` in `server/barcode.js` tells them from the stored key by the ranges in the GS1 General Specifications, release 26.0 (January 2026: tables 1-4 to 1-6, sections 2.1.11 and 2.1.12.2).
- For either of its two kinds, `GET /api/foods/barcode/:code` uses only the person's own row: no catalogue row is written for one, a catalogue row cached before is skipped when read (not deleted), and another person's label row is never used.
- A product, question or 404 about one carries `store_barcode` with the kind (a product's own number has no such field).
- **`weighed`**: a UPC-A starting 2 (GS1 Prefix 02).
  - The layout GS1 US sets for it in North America (section 2.1.12.2) is food weighed and labelled in the store (deli, meat, cheese): a 2, the store's item number, a price check digit, then that package's price.
  - The outside databases are never asked. With no own row the answer is a 404 that says why, as the US and Canada rule.
  - The label screen shows it with a way out besides the label: "No label? Estimate it from a photo instead", or from "Use up the N left", "No label? Name the food instead".
  - The person's row is kept under the whole number, so it finds the same package again (or one at the same price) but not one with another price. Each one saved is a row of its own toward the 2,000.
- **`store`**: an EAN-13 starting 20 to 29, which each country's GS1 office may give to weighed food or to a company's fixed-weight packs (section 2.1.11.4), so the app does not say it was weighed; a UPC-A starting 4; an EAN-8 starting 0 or 2; and the UPC-As of a store's own UPC-E codes (GS1's local assigned and retailer zero-suppression codes).
  - With no own row the outside databases are still asked, because a chain can print these on its own-brand food: in a sample of 100 Trader Joe's products on Open Food Facts (2026-12-01), 92 carry 8-digit numbers starting 00 (evidence: `docs/history/barcodes-and-food-data.md`).
- **A database's answer for a `store` number is never cached and never shown as fact.** The GET answers `{ question }` in place of `{ product }`, and the page asks "Is this your food?", naming what the database lists, with its numbers per 100 g and its credit.
  - Yes (`POST /api/foods/barcode/:code/keep`) saves it as the person's own row with the database's source (`off` or `usda`), so the product screen and "Use up" still show the credit. Their next scan of it is answered from that row with no outside call.
  - The numbers saved are the server's own copy of the answer, never what the page sends: `offers` in `server/barcode-routes.js`, by person and barcode, for `pendingAnswerMs` (30 minutes), in memory. After a restart Yes answers 409 "Scan the barcode again".
  - The question carries the answer's id (`offer`, a random UUID), and Yes must send it back. A new scan of the barcode, in another tab say, replaces the held answer and its id. Yes on the older screen then answers 409 "has changed since this screen was shown" and cannot save an answer the person never saw (Open Food Facts resting and USDA answering can give two answers for one number).
  - Yes never replaces a row the person already has. Saving their own numbers by any route drops the answer held for that barcode (`saveOwnProduct`, the one place an own row is saved).
  - `/keep` answers 409 "You already have your own numbers for this barcode, so nothing was changed" when they have one, as after Yes on a second tab or a label saved after No.
  - Yes is held to the 2,000 own products like any save.
  - No goes to the label screen with the store wording and the same ways out.
  - "Use up the N left" asks the same question before it works out the amount.
  - So each new person's first scan of such a number is one outside lookup.
  - A later correction of the kept row ("These numbers are wrong") is saved with source `edit` and keeps the database's credit through its `origin`, as any correction of a database's product does (issue #120).
- With no own row and no database answer, a `store` number is a 404 saying it looks like a store's own number, and the label screen offers the same ways out.
- **How they meet the limits on outside lookups and the miss memory** (see "Asking the outside food databases is limited and remembered" below):
  - A `weighed` number is answered before the outside step, so it is never refused, counted or remembered.
  - A `store` number goes through the outside step like any barcode. A limit, back-off or a failing source gives that reply (429 or 503, with the label path and, as on every label screen reached that way, the "No label?" way out), never the store-number 404 (`throw outsideProblem ?? storeMiss(store)`).
  - A clean miss is remembered in `outside_misses` for everyone, since the databases' answer does not depend on who asked.
  - A hit is neither cached nor remembered, so each new person's first scan of it is one outside lookup counted against their limits. So is a person's scan again after No if they saved nothing.
  - Yes (`/keep`) asks nobody and is counted against nothing. It saves only an answer the server itself received in a lookup made for that person in the last 30 minutes.
  - The held answers (`offers`) are one per person and barcode, each made by a lookup that went out and was counted, so the limits bound them (60 per person a day, 12 a minute across the server).
  - Expired ones are swept, oldest first, whenever one is added, and past `pendingAnswers` (2,000) the oldest go (only the FAKE_AI lookup, which the limits do not count, could get there).
  - Tests hold the keying by person, the cap, the sweep and the own-products limit on Yes.
- **The item digits of a weighed barcode are not used** to find the person's numbers for the next package (issue #127). GS1 US's layout is a 2, five item digits, a price check digit, four price digits and the check digit, but scales in common US use print four layouts that differ in the middle digit, and one label cannot tell them apart. Tills take item numbers of 4 to 6 digits, and two stores can give one item number to two foods (evidence: `docs/history/barcodes-and-food-data.md`).
- **Not counted as a store's number:** coupons (GS1 Prefixes 99 and 981 to 983), refund receipts (980), books (978 and 979), and a UPC-A starting 5 (US coupons until GS1 DataBar replaced them in 2011, section 2.6.3.6; the prefix is now reserved). None of these is a food, and none is a store's own label.
- A UPC-E typed by hand whose seventh digit (the one before the check digit) is 5 to 9 is also a valid EAN-8 starting 0, so it is looked up as a store's EAN-8; typed UPC-Es are #36.
- **Rows saved for such numbers before stay in the database and are no longer shown:** catalogue rows for either kind, and other people's label rows.
  - Production may hold some catalogue rows, because every Open Food Facts or USDA hit used to be cached for everyone and Trader Joe's numbers are in Open Food Facts. Production was not read to find out.
- **What has been seen.** Tried with typed numbers in desktop browsers at 400 px wide with `FAKE_AI=1`, 2026-12-01 (details in `docs/history/barcodes-and-food-data.md`).
  - Not seen: the camera scanner, an iPhone, and a real store label.
  - No real store label has been scanned (the shelf survey, #98, is where to).

### Reading a label

- When no database knows a barcode, the person photographs the nutrition label, and optionally the front of the package for its name.
- `POST /api/foods/label` has Claude transcribe the label per serving. It is a Claude call, so it counts toward the daily cap and the usage total, and it saves nothing.
- The person checks the numbers, and `PUT /api/foods/barcode/:code` saves them per 100 g as their own row. The same PUT saves "These numbers are wrong" corrections.
- They can also type the label in without the AI.
- **A food with no barcode** (issue #207), such as a meal-delivery tray whose Nutrition Facts panel sits beside a QR code that holds no product number: the same label screen with `barcode: null`, titled "Nutrition label".
  - It is reached from the "Photograph the label" button under the scanner's no-product line (text, link and weighed codes, not "case"; from both Log a meal and "Use up the N left"). Once offered, the button stays until the camera is started again, so it can still be tapped after the code leaves the view.
  - It is also reached from the "Label" button in the row on Log a meal (the row is two by two below 420 px wide).
  - The read is the same `POST /api/foods/label` with no `barcode` (it was always optional): same prompt, same daily cap, same `ai_calls` row, same photo checks and 8 MB body line. There is no server change and no new write.
  - The checked numbers are not sent to `PUT /api/foods/barcode/:code`. The page builds the product in memory (`mine`, source `label`, `barcode: null`) and goes to the product screen's amount step, which saves an ordinary meal with `POST /api/meals`, exactly as for a scanned product.
  - Nothing lands in `products`; the next tray is read again.
  - Because no PUT checks the numbers, the page does it itself with `productProblem` (name, lengths, serving size) and `per100Problem`. `test/label-no-barcode.test.js` holds those bounds to the route's `ProductEdit`: change one and the test says if they have drifted.
  - "Check the numbers again" (and Back) return to the filled form. From "Use up the N left" it fills that screen as a scanned product does.
  - Remembering such a food under a name instead is not built (#207's second option; the `products` table is keyed by barcode).

### Reporting another person's label, and removing one (2026-12-23)

App Review guideline 1.2 asks for a way to report what other people wrote and a way to act on it. The owner's decision (2026-12-23): the name and brand stay shown, there is no word filter, and a reported label stays visible to others until an admin removes it.

- **What can be reported:** the row another person read from a label (step 4 of "Scanning a barcode"). Only on one, the product carries `label_id` (the row's id) and `reported` (whether this person has reported it).
- **"Report these numbers"** is on the product's screen, under "Nobody has checked these", and on "Use up the N left", which shows the same name and numbers: `labelReport` in `public/app.js`, `LabelReportControl` in the iPhone app. Once made, "You reported these numbers. We will look at them." stands in its place, now and at each later scan.
- **`POST /api/foods/barcode/:code/report`** with `{label_id}` writes one row of `label_reports` (person, label, time). A second report answers the same and changes nothing. `label_id` says which label was on the screen, as a newer one may have come since; it must be a shared label of that barcode, not one's own and not removed, or the answer is a 404. The limits are in `docs/limits-and-storage.md`.
- **The admin's list** is on the website's Settings (`labelsCard` in `admin/admin.js`): `GET /api/admin/labels`, the last reported first, 100 at most with the total, each with its count. It names neither the saver nor the reporters. A label its saver has since turned into a correction is shown to nobody, so it is not listed.
- **Removing one** (`DELETE /api/admin/labels/:id`) sets `products.unshared_at` and deletes the label's reports.
  - The saver keeps the row as it was: their scans still show it, and they can still change it. Only the sharing stops. They are not told; the time is in their data export.
  - It stays stopped when they save over the row, so a removed name cannot be put back by saving it again.
  - It lasts only as long as the saver's account, as the mark is on their row. Someone who deletes their account, signs up again and saves the same label has it shown to others again; it can be reported and removed again.
  - The next person to scan the barcode gets the newest label of anyone else, or the label screen.
  - Only a label with a report can be removed. A row's id is given out again after its account is deleted, and a new row has no reports, so an old list cannot remove the wrong label.
- **Not built:** dismissing a report whose label is fine (it stays in the list), undoing a removal, and telling the saver or the reporter what came of it.
- `test/label-report.test.js` covers the routes, the page's control and the admin's card.

## The amount screen and serving sizes (issue #212)

- The "How much you ate" screen starts at one serving when a serving can be known, and otherwise with the amount empty.
- It never starts at 100 g. For a product with no serving, such as barcode 0194346570744 ("Chocolate Chip Sandwich Cookies"), 100 g was 600 kcal against a real serving of 35 g and 210 kcal.
- The package's `quantity` (15 oz for those cookies) is never used as a serving.
- `productServing` in `public/app.js` says what a serving is: the record's `serving_g` first and never changed; else the weight read from its printed text; else none.
- **`readServingText`** reads a weight from the printed text when the gram field is missing, in the page and not in the server. It works when the product is shown, so a row saved before with `serving_g` null needs no rewriting, and it also covers a label read with no barcode, a kept row and an edit.
  - It takes exactly one weight in g or ml with an optional count and unit name before it ("3 cookies (34 g)", "2 tbsp (32g)", "1 bar 40 g", "30 g") or after it in parentheses ("34 g (3 cookies)").
  - It gives nothing for: two weights, ounces only, ranges, "each", "x", "per", "or", "and", commas and other punctuation, nested parentheses, "2 servings (60 g)", a package, box or carton, a count it cannot read, text over 120 characters, and a weight in the other unit than the product's (ml numbers are not read as grams).
  - A name is letters only, at most two words of 2 to 14 characters, and is shown as text. No pattern in it can backtrack.
  - `test/serving-size.test.js` holds it to real Open Food Facts texts, USDA-style household texts and hostile ones.
- **The label's own measure.** When the text names a count and its weight agrees with the serving (within 2 percent), the screen offers it. "Counted in" is servings, the label's unit ("Cookies": one unit is the serving's weight divided by the count), grams (or millilitres), and ounces (fluid ounces for a drink), in that order.
  - Changing the unit converts the amount shown.
  - The portion saved says what was entered ("2 cookies (22.7 g)"). The meal item's `grams` is what "log again" (`itemGrams`) reads, so no schema or server change was needed.
  - "Use up the N left" shows its answer in the label's unit when there is one ("or 3.2 cookies at 11.3 g each"). It asks for calories, not an amount, so it has no unit choice of its own.
  - The label-with-no-barcode route (#207) ends on the same screen and has the same choices.
- With no serving known the screen says so and gives two routes:
  - "Type the serving size": the same form as "These numbers are wrong", saved as the person's own row, so their next scan starts at one serving;
  - for a product with a barcode, "Photograph the label": the label screen, saved the same way.
  - A serving typed into that form with a printed text is read for the label's measure like any other.
- **A second source for the serving.** When Open Food Facts has no serving at all (no `serving_g` and no serving text) and a USDA key is set, `borrowServing` in `server/barcode.js` asks USDA for the same barcode and takes only its serving (and its text). Open Food Facts' numbers and credit stay.
  - It is taken only when USDA's calories per 100 g are within 15 percent of Open Food Facts', the unit is the same, and the serving is at least 2 g (`MIN_SERVING_G`; a drink-mix stick of 3 g is real, a record's 0.1 g is a mistake).
  - **The text rule:** when Open Food Facts has any serving text, USDA is not asked, whether the page can read the text or not. The reader (`readServingText`) lives in the page, and a second copy in the server would drift. A USDA weight beside a text that says another ("2 bars (80 g)" against USDA's 40 g) is worse than the page's reading of its own text.
  - The cost: a vague text ("about 3 cookies") gets no borrowed serving, so that product starts with the amount empty.
  - **A cached row:** the lookup that first finds a product asks USDA for the serving inside that request. A catalogue row cached with no serving (such as barcode 0194346570744, saved before this) gets the same question on the next scan by anyone, as one more outside lookup. It is counted against the account, visitor and server limits and held to the same back-off, and a limit simply leaves the row as it is.
  - A serving found is written only to the shared row and only where its `serving_g` is still null. A person's own row and a row with a serving are never touched.
  - **What is remembered:** USDA answering with no serving that fits is kept in `outside_misses` for the miss period (24 hours), shared by everyone, so the same product costs one USDA request a day however often it is scanned.
  - A USDA failure, timeout, 403, 429 or back-off is not remembered, so the next scan after the back-off asks again. Each such ask is an outside lookup, so one account causes at most 3 USDA requests a minute and 60 a day.
  - `test/serving-borrow.test.js` counts these: a scan every 20 seconds for an hour gives 1 USDA request when USDA has nothing and 60 when it keeps failing.
  - The `outside_misses` row for a barcode that has a catalogue row is only read by this check, since the miss memory is otherwise read only when a barcode has no row. No new table.
  - Not seen against the real USDA.
- **The order a serving is looked for** (issue #213):
  1. the product's own `serving_g`;
  2. the page's reading of its serving text (`readServingText`);
  3. the USDA borrow at lookup time (above);
  4. last, for a database's product only (never the person's own row, never a store's own number), the AI's guess for this person (`serving_guess`, kept in `serving_guesses`), marked as a guess on the amount screen and never saved onto the shared product. The page asks for it after the product is shown. See `docs/ai-calls.md`.
- **Switching the unit does not change the weight:** the exact grams stay behind the field (`switchUnit` in `public/app.js`). So 100 g with a 34 g serving shows 2.94 servings and goes back to 100 g, and 120 g with a 500 g serving shows 0.24 servings.
  - The amount is shown with the fewest digits that make the shown amount times the unit's weight equal the grams to 0.05 g (`amountText`), and the portion saved says the same ("2.94 servings (100 g)").
  - Typing a number takes a new exact amount.
- **The reader gives no weight under 2 g**, and none for a number with a dot and three or more digits ("1.000 g" is 1 g to some readers and 1,000 g to others), nor with a comma.
  - The one exception (#215): a weight padded to three decimals after two or more whole digits ("34.500 g", "30.000 g") is read as written, because a thousands mark there would make a serving of 10,000 g or more, which the reader never takes. "1.500 g", "5.000 g" and "9.250 g" stay unread.
  - A count of three decimals ("0.125 cup (30 g)") has no reading, but the weight beside it does, so the serving is kept and no unit is offered (not for a package word or "servings").
  - The record's own `serving_g` is not held to the floor.
  - The Oreo record (serving_quantity 3 g against a serving of three cookies) is wrong in Open Food Facts and is not handled.

## Codes other than grocery barcodes (issue #100)

- The scanner asks the reader for the four grocery barcodes (`BARCODE_FORMATS`: EAN-13, EAN-8, UPC-A, UPC-E) and also for QR, Micro QR, Data Matrix, GS1 DataBar (omnidirectional, expanded, limited) and ITF (`MORE_FORMATS`). `readScannedCode` in `public/app.js` decides what each read holds.
- A Micro QR Code is read as a QR Code is.
- The four grocery barcodes are taken as they were before #100, and are preferred when a frame holds several codes.
- **A product number (GTIN) is taken from a GS1 Digital Link address:** the path segment after a segment `01`, with only key qualifiers after it, and any path of the brand's own before it, such as `https://example.com/some/path/01/09506000134352/10/ABC?17=261231`.
  - This is the GS1 Digital Link URI Syntax standard, release 1.7.0 (ratified August 2026, read at ref.gs1.org/standards/digital-link/uri-syntax/ on 2026-12-02). The GTIN is 14 digits (4.5), and 8, 12 and 13 digits are older forms that only existing systems are asked to keep reading (4.1); they are taken and padded.
  - A `01` in the query string, in the fragment or inside a longer segment is not a GTIN. Each segment is percent-decoded first.
  - The qualifiers come in the one order 4.5 allows: `22`, then `10`, then `21`, each at most once and each optional; or `235` alone, straight after the GTIN. GS1's Barcode Syntax Dictionary (below) writes the same rule for AI `01` as `dlpkey=22,10,21|235`. An address with them in another order, one twice, or `235` beside another is not taken.
  - Each qualifier's value is what GS1 defines for that AI: 1 to 20 characters of GS1's set of 82 (`235`: 1 to 28), once percent-decoded. An empty value, a longer one, or one holding a space, `#`, `€` and the like is not taken.
  - No other segment `01` may come before the GTIN, so `/01/<one GTIN>/01/<another>` and a brand's path holding `01` are not taken.
  - Text holding a tab, a line break, a space, any other control character, or a backslash is not taken. The URL parser drops tabs and line breaks anywhere, drops spaces and control characters at either end, and reads `\` as `/`, so the path it would read is not the text in the code (the test shows the parser alone would take each such address).
  - Not taken: the `/gtin/` convenience alpha (removed in release 1.3.0), and compressed addresses (a separate GS1 standard; issue #206).
- **A product number is taken from a GS1 element string**, as a reader passes on a GS1 Data Matrix, GS1 DataBar or GS1 QR Code: AI `01` and its 14 digits among other elements, with or without a symbology identifier or a leading GS.
  - The elements are separated by GS (ASCII 29) after any whose length GS1 does not predefine (section 7.8.4 says the separator is always passed on as GS).
  - The printed form with each AI in parentheses, `(01)09506000134352(17)261231`, is read too.
  - What is checked, element by element:
    - Each AI is one GS1 defines. Its first two digits fix how many digits the AI has (2, 3 or 4); an AI GS1 has not assigned (14, 04, 26, 50 to 69, 88 and so on) makes the string not GS1.
    - Its data has the length and characters GS1 defines for that AI: digits where the AI is numeric, GS1's set of 82 characters where it is alphanumeric (the set of 39 for `8010`, base64url for the signature `8030`), and each part of an AI made of parts at its own length (`8008` is a date, an hour, then optional minutes and seconds).
    - An AI whose length GS1 predefines (table 7-6, such as `01`, `11` to `17`, `20` and `3100` to `3695`) takes exactly that many characters and needs no GS after it. Any other runs to the next GS or the end, at no more than its maximum.
    - No AI appears twice, one is `01`, and every other is one GS1 ties to a GTIN: one whose entry requires `01` among the AIs it may go with, such as a batch (`10`), a serial (`21`), dates (`11` to `17`), a weight (`310n`) or a price (`392n`).
    - So a code that is GS1 about something other than one product is not read as a product: a company's own data (`90` to `99`), a customer's order number (`400`), a shipment's SSCC (`00`), a carton's contents (`02`, `37`), places (`410` to `417`), coupons (`8110`, `8112`).
    - The cost: a GS1 code that carries one of those beside its GTIN is told it holds no product number, and the person scans the item's ordinary barcode.
    - The only symbology identifiers taken are those of the codes read: `]d2` (GS1 Data Matrix), `]Q3` (GS1 QR Code) and `]e0` (GS1 DataBar). Any other `]` start makes the string not GS1.
    - Not checked: whether a date is a real date, the check digit of any key but the GTIN, and the pairs GS1 forbids between two AIs that are each tied to a GTIN (`21` with `235`, two net weights in different units).
  - **The AI table's source.** The AIs, their lengths and their characters are GS1's Barcode Syntax Dictionary (github.com/gs1/gs1-syntax-dictionary, file `gs1-syntax-dictionary.txt`, read 2026-12-02, Apache-2.0), which restates section 3 of the General Specifications 26.0.
    - `GS1_AI_TABLE` in `public/app.js`, and the same table in the iPhone app's `GS1.swift`, is derived from that file, not a copy of it: rewritten in a compact form, and reduced to each AI's number or range, whether its length is predefined, whether it requires `01`, and, for each of its parts, the length, the characters and whether it may be left off at the end. The dictionary's other checks are left out.
    - The table of predefined lengths is table 7-6 of the General Specifications, read through a copy at cli.im that links the original (the original PDF was too large to fetch). The dictionary's predefined-length flag agrees with it for every AI it assigns.
- **Bare digits in a QR Code are not taken for GS1, though in a Data Matrix they are.**
  - The vendored reader passes a GS1 QR Code and a GS1 Data Matrix on as the same bare digits a plain code with that text would give: in its `Plain` text mode the first FNC1 is dropped (seen in Chromium for both, 2026-12-02).
  - `detect()` in `barcode-detector.js` sets that mode itself and returns only the text, the format and the corners, so the page cannot ask whether a code was in GS1 mode.
  - A Data Matrix's and a DataBar's text is therefore taken as it comes (DataBar holds only GS1 data, and refusing bare digits in a Data Matrix would refuse every GS1 Data Matrix).
  - A QR Code's or Micro QR Code's element string is taken only when it says what it is: the identifier `]Q3`, a GS first, or each AI in parentheses. QR Codes on packages hold all kinds of text (a meal-kit tray's holds a lot code), so bare digits there are not trusted.
  - The cost: a GS1 QR Code that holds an element string rather than a Digital Link address is told, with the vendored reader, that it holds no product number. How many food packages carry one was not looked into.
  - A Digital Link address is read from a QR Code as before.
- **How often text that is not GS1 is read as a product's number** (measured 2026-12-02 with `readScannedCode` as `test/scan-codes.test.js` cuts it out of the page, a seeded million strings of each kind; the table is in `docs/history/barcodes-and-food-data.md`):
  - In a QR Code, none of the kinds of text tried.
  - In a Data Matrix, at most 0.043% of each kind, except `01` and 14 random digits: 0.985% looked up, 9.04% told case or weighed.
  - That first kind cannot go lower in a Data Matrix: `01` and 14 digits is exactly what a GS1 Data Matrix holding only a GTIN gives, so the only checks left are the GTIN's check digit (1 in 10 pass) and its first digit being 0 (1 in 10).
  - That is taken as acceptable: such text is either GS1 or made to look like it, and a lookup saves nothing, since the product's name is shown and the amount asked before anything is logged, so a wrong product is seen.
- A GTIN of all zeros is no product's number (it would go to the server as the EAN-8 `00000000`), wherever it comes from.
- **The first digit of a GTIN-14 (GS1's indicator) decides whether it is looked up.**
  - 0 is a single item, sent as the server's `displayBarcode` writes it (8 digits for an EAN-8, else 13, so a UPC-A goes as the same 13 digits the vendored reader gives for one), and looked up as a scanned UPC is.
  - 1 to 8 name a case or pack of identical items (General Specifications 2.1.7.2) and 9 an item sold by weight that never crosses a till (2.1.10). Neither is looked up, because no food database knows a case's number and the unit's number cannot be worked out from it. The person is told which it is.
- The check digit is checked in the page for these, so a code with a wrong one is never sent. The server is unchanged and still takes only 8 to 14 digits with a right check digit, and the limits on outside lookups apply to these lookups as to any.
- **A code that holds no product number is said once**, in the line under the camera, and the camera keeps looking, so a barcode brought into view next is looked up as usual:

  | Line | When |
  | --- | --- |
  | "That code is a web link, not a product barcode." | text starting `http://`, `https://` or `www.` |
  | "That code holds no product number." | any other text, bare digits in a QR Code, a DataBar coupon, an element string that breaks GS1's rules above or whose GTIN has a wrong check digit, a GTIN of all zeros |
  | "That barcode is for a case or a pack of several, not one item." | an ITF-14, or a GTIN-14 starting 1 to 8 |
  | "That code is for food sold by weight, which no food database knows." | a GTIN-14 starting 9 |

  - The first two and the last go on "Look for a barcode with numbers under it, or photograph its Nutrition Facts label", with a "Photograph the label" button under the line (see "A food with no barcode" above). "Use up the N left" says the same sentence.
  - The case one says to scan the barcode on one item.
  - Once no such code has been in view for 2 seconds (`NOTE_CLEAR_MS`), the line goes back to "Hold the barcode inside the box.", so the next one is told afresh, even of the same kind.
  - An ITF read that is not 14 digits with a right check digit is passed over, since ITF is easily misread from part of another barcode.
- **What a code holds is a stranger's text.**
  - It is cut at 2,048 characters before anything reads it (longer is "no product number").
  - It is walked a character at a time with no regular expression that could backtrack, and split by the browser's URL parser only to read the path (nothing is opened or fetched).
  - It is never shown: not as a link, not as text, not even the address's host.
  - The loop that splits an element string moves on at least one character a pass whatever it finds, and is also held to no more passes than characters, so a later mistake in it gives "not GS1" rather than a hung page.
  - Only digits leave `readScannedCode`, and only they go to the server.
  - `test/scan-codes.test.js` checks the hostile cases (other paths, query strings, longer numbers, wrong check digits, percent-encoding, case, control characters, very long and non-ASCII text, other formats).
- **What each reader can report**, as tested on 2026-12-02 in headless Chromium 148 and Edge 158 on Windows, against generated images (how: `docs/history/barcodes-and-food-data.md`).
  - The vendored reader (barcode-detector 3.2.5 with zxing-wasm 3.1.8) read UPC-A (reported as `ean_13`, 13 digits), EAN-13, QR, Data Matrix, DataBar omnidirectional (reported as `databar_omni` when asked for `databar`, as `01` and 14 digits) and ITF-14 (reported as `itf`).
  - In its `Plain` text mode a GS1 code's first FNC1 is dropped and the separators come as GS.
  - Its `getSupportedFormats` also lists `databar_expanded` and `databar_limited`, which were not tested (no encoder was written for them).
  - The browser's own reader: neither Chromium 148 nor Edge 158 on Windows has `BarcodeDetector` (tested).
  - By MDN's compatibility data (read 2026-12-02), Chrome has it on Android, macOS and ChromeOS, Edge on macOS, Firefox nowhere, and Safari (macOS and iOS) only behind a preference that is off by default, so an iPhone uses the vendored reader.
  - The W3C draft (21 November 2026) lists no DataBar format, so a browser with its own reader cannot be asked for DataBar, and the scanner then reads it on no such phone (issue #205).
  - What a phone's own reader passes on for a GS1 Data Matrix (GS, `]d2`, parentheses) was not seen; the parsing takes each of those forms.
- **Time per frame.** With the vendored reader on this Windows desktop (`detect()` on a 1280 x 720 video, headless Chromium 148), the median per frame was 11.7 to 12.4 ms before the new formats and 18.0 to 19.3 ms with them. The loop waits 250 ms between frames. A phone is slower than this desktop by an amount not measured.
  - QR and Data Matrix cost most of the difference (DataBar and ITF add about 1 ms).
  - One reader asks for everything: a second reader on alternate frames was no cheaper, because each `detect()` copies and prepares the frame again (figures: `docs/history/barcodes-and-food-data.md`).
- **Seen in a browser** (2026-12-02, headless Chromium 148 at 400 px wide, `FAKE_AI=1`, a canvas camera): each kind of code gave its line or its lookup, and no request left the site (details in `docs/history/barcodes-and-food-data.md`). Not seen: a phone, an iPhone, a real package in front of a camera, and a browser with its own reader.
- **The code on a meal-kit tray**, decoded from a photo by the vendored reader: a QR code holding 38 characters of the shape `#AAA-999999-9-999_9999-99#AAA#99999999`, which looks like a maker's production or lot code. It is not a web address and holds no GTIN. Its print is coarse, with gaps in the modules, so it fails to read in some framings.

## The outside food databases

- **USDA is asked only when `FDC_API_KEY` is set** (a free api.data.gov key).
  - Its search finds a product only by the barcode as USDA wrote it in `gtinUpc`, and USDA writes it five ways: 12 digits mostly, also 13, 14, 8 (a UPC-E) and 11 (a UPC-A without its check digit).
  - So one search carries every form (`usdaBarcodeForms` in `server/barcode.js`), up to 10 results are read, and a result counts only when its barcode is one of those forms; of several, the newest by `publishedDate` (issue #96). Checked against the live API on 2026-12-01 with products written each of the five ways.
- Both food databases are sent the User-Agent in `FOOD_API_USER_AGENT`, default `SnapAndLog/0.1 (https://snapandlog.com)`.
- A database that is down, slow (6 s) or answers with nonsense counts as a miss for that source and is logged. It never fails the request (see "What the person is told" below for what it means for the person).
- Data from Open Food Facts and USDA must be credited, with the licence named for Open Food Facts (see "The credit and the ODbL" below).
- **Asking the outside food databases is limited and remembered** (issues #35 and #83). Numbers are in `LIMITS` in `server/app.js`; the tests use their own. Everything below is held in the route `GET /api/foods/barcode/:code`, in this order: the person's own row, a catalogue row, then the outside step, then (only if the outside step said "not here") another person's label read.
  - **What is remembered.** A barcode is kept in `outside_misses` (barcode and time by the app's clock, no person on it) for 24 hours (`outsideMissMs`) only when every source asked gave its documented "not found" answer, and nothing looser.
    - Open Food Facts: a JSON answer whose `status` is 0 (HTTP 404 or 200). A 404 `application/json` `{"status":0,"status_verbose":"product not found"}` for an unknown barcode, and a 200 `status` 0 for an invalid code, were both seen live on 2026-12-01.
    - USDA: a JSON 200 whose `foods` is a list with none of this barcode, with no `error` field, and with `totalHits` no more than the number of results read. We read one page of 10, and the search is full text, so with more hits than results the product may be on a later page. A `totalHits` that is missing counts as unknown.
    - Anything else, such as a USDA 404, a 200 `{}`, an error object, an HTML maintenance page, a non-JSON content type, or a `foodNutrients` that is not a list, sets `outcome.unreliable` and is not remembered.
    - A product found with no calorie figure, or with implausible numbers, is remembered as a miss.
    - Rows older than 24 hours are deleted whenever a new one is written.
    - 24 hours is a guess: long enough to stop a loop, short enough that a product added to Open Food Facts shows up the next day.
    - A miss is also remembered when USDA was not asked because no key is set, so adding the key does not reach those barcodes until they expire.
  - **Another person's label read** is returned only when the outside step really ran and said "not here", or a remembered miss stands in for it.
    - When the step was refused by a limit, skipped by back-off or failed, the person gets that refusal (429, or 503 "not answering") with the label path, not a stranger's row.
    - This keeps the order "a stranger's label is used only when nothing else exists" true, and stops someone who has planted label rows (#34) from serving them to everyone during an outage.
  - **Limits on lookups sent**, in memory (a restart forgets them), counted by the app's clock, first come first served. `test/outside-lookups.test.js` pins the four values:

    | Limit | In `LIMITS` | Value |
    | --- | --- | --- |
    | per account, a minute | `outsidePerMinute` | 3 |
    | per account, the last 24 hours | `outsidePerDay` | 60 |
    | per visitor (`clientAddress(req).key`, the key sign-in counts failures by), a minute | `outsideVisitorPerMinute` | 4 |
    | the whole server, a minute | `outsideAllPerMinute` | 12 |

    - Several accounts on one address share the visitor's limit.
    - There is deliberately no daily limit per visitor: one would let two accounts on a shared address (an office, a campus, a carrier's NAT) lock everyone else on it out for a day (evidence: `docs/history/barcodes-and-food-data.md`).
    - Only a lookup that is sent counts. Own rows, catalogue rows, remembered misses and back-off (`lookupBarcode.available()` is false while every source is being left alone) cost nobody a place.
    - The counters that have nothing left in their window are forgotten once more than `outsideSweepAt` (1,000) accounts or visitors are held.
    - `FAKE_AI=1`'s fake lookup is exempt (`fakeBarcodeLookup.free`).
    - Sizing: a real person at a shelf logs about 3 products the app has never seen a minute, so 3 per account and 4 per visitor still allow a dozen new items in 4 minutes.
  - **The server's minute.**
    - A reserve of places for the quiet was tried and removed: it refused honest people (evidence: `docs/history/barcodes-and-food-data.md`).
    - The way past the server's minute is not a limit but a local copy of Open Food Facts (#123), so that fewer lookups go outside.
  - **Known and left as it is.** At a limit, or while the server's minute is full, a remembered miss (and a stranger's label behind it) is refused although answering it would cost nothing outside: that order is what closes the free oracle ("did someone miss this barcode?"). Below the limits a remembered miss still answers faster than a fresh lookup, which tells a person only what the lookup order already shows.
  - **The databases' own limits.** Open Food Facts' own documentation (read 2026-12-01: openfoodfacts.github.io/openfoodfacts-server/api) says 15 product reads a minute per IP address, a global limit that answers 503, and that going over can mean an IP ban.
    - USDA (fdc.nal.usda.gov/api-guide, same date): 1,000 requests an hour, over which the key is blocked for an hour with a 429. USDA is asked only after an Open Food Facts miss, so 12 a minute cannot reach it.
    - Neither figure was exercised against the live services.
    - "The server is one address" is not true: Azure App Service lists 5 outbound addresses for this app (22 possible, read with `az webapp show --query outboundIpAddresses` on 2026-12-01, changing nothing). Microsoft says apps in the same deployment unit share the same set of addresses, so Open Food Facts may count them together with other people's traffic.
    - Whether it does was not verified; 12 a minute is therefore a cautious number, not a measured one.
  - **Back-off**, in memory, by the clock passed to `makeBarcodeLookup`; a shorter wait never cuts a longer one already in force.
    - A 429 or 503 leaves that source alone for its `Retry-After` (seconds or an HTTP date; kept between 30 seconds and an hour; `0` is the 30-second minimum) or 5 minutes.
    - A 403 (possibly a ban) leaves it alone for 5 minutes, and for an hour if the first request after that is refused again. Both are logged as `Outside food database refusing us:`.
    - Five connections in a row that were refused, reset or unreachable (`ECONNREFUSED`, `ECONNRESET`, `ENOTFOUND`, `EHOSTUNREACH`, `ENETUNREACH`, `EAI_AGAIN`) leave it alone for 10 minutes, logged the same way.
    - Timeouts neither count nor clear the count, because a stall of this server's own event loop (a big account being deleted blocks it for seconds) looks like a timeout.
    - The other source is still asked. While every source is being left alone the person is told the databases are not answering.
  - **What the person is told.** A limit is a 429 (the server-wide one a 503), and "the databases are not answering" a 503, each with `label: true` in the body and a message that says to photograph the nutrition label.
    - `lookUpBarcode` in `public/app.js` then opens the label screen with that message, and the screen says the barcode "could not be looked up just now" instead of "No food database knows" (`notAsked`).
    - Not tried in a browser or on a phone.
  - **An outside answer is read at most 1,000,000 bytes** once decompressed. A declared `Content-Length`, which is the compressed size, is also refused above that, and the bytes are counted as they arrive.
    - A redirect is followed only to the same host and port over https, at most 3 times, and its address is never logged (it may carry the key).
    - A body that stops arriving is cut at the 6-second timeout and logged as that.
    - Logged lines carry the barcode and the kind of failure, never the address, so never the USDA key (a test gives every failure an error that contains the key).
    - A real Open Food Facts read was made once through the lookup on 2026-12-01 to confirm the answer's shape; USDA was not called.

## The credit and the ODbL

- **The credit** (issue #37). Open Food Facts' terms of use (world.openfoodfacts.org/terms-of-use) say re-users "have to mention the licence and to attribute the authorship to Open Food Facts" with a link to its site or the product page. The ODbL's example notice (section 4.3) is "Contains information from DATABASE NAME, which is made available here under the Open Database License (ODbL)", both names as links.
  - So `creditParts` in `public/app.js` gives, for an Open Food Facts product, that sentence with "Open Food Facts contributors" linked to the product page (the barcode as digits only) and the licence to opendatacommons.org/licenses/odbl/1-0/.
  - For a USDA product it gives "Source: U.S. Department of Agriculture, Agricultural Research Service. FoodData Central", linked.
  - USDA's API guide (fdc.nal.usda.gov/api-guide) says its data are public domain, CC0 1.0, needing no permission, but "we request that users list FoodData Central as the source". It also asks, when possible, to be told of products that use the data, which has not been done.
  - `foodCredit` draws it as text nodes and links on the product screen and in "Use up the N left". `test/analyze.test.js` checks the parts, including a hostile barcode.
  - A person's correction of a database's product keeps that database's credit (issue #120): the product's `origin` says where it began, `creditSource` in `public/app.js` credits by it, and the product screen says "Numbers from your own correction of Open Food Facts." See "Open Food Facts' rows, kept apart" below.
  - Not done, on purpose or for lack of data:
    - (b) A meal saved from a scanned product carries no credit: `meals.source` is only `photo` or `manual`, so the app does not know which meals came from a product. One product's name and numbers in a person's own log is probably not "a Substantial part" of the database, which the ODbL's "Produced Work" notice (4.3) is about; this is a reading, not advice.
    - (c) The data export has no licence or credit text.
- **Open Food Facts rows and the ODbL** (read 2026-12-01; a reading of the texts by an agent, not legal advice; what Josh decided on it, and what was built, is the next section).
  - The ODbL (opendatacommons.org/licenses/odbl/1-0/) makes a "Derivative Database" of "a database based upon the Database", including "Extracting or Re-utilising the whole or a Substantial part of the Contents in a new Database" (section 1), where "the repeated and systematic Extraction or Re-utilisation of insubstantial parts of the Contents may amount to the Extraction or Re-utilisation of a Substantial part".
  - A Derivative Database that is "Publicly Use[d]" must be under the ODbL or a compatible licence (4.4), with the whole database or a file of the alterations offered to recipients free over the internet (4.6).
  - Not caught: a "Collective Database" (the unmodified database as one part of a collection of independent ones, 4.5a), and a "Produced Work" made by a query, which owes only the 4.3 notice (4.5b).
  - The app caches one product's record when someone scans it, so the table holds only what people have scanned, and a handful of rows is not plainly "Substantial".
  - Conservative reading: the cached `source = 'off'` rows are Open Food Facts contents re-utilised in a new database; once there are many they are a Derivative Database; showing them to other people of the app is probably "Publicly Use" (the word "Publicly" means persons other than the licensee); and keeping them in the same table as people's own label reads and edits risked making the whole table one.

## Open Food Facts' rows, kept apart (issue #120)

- **Josh's decision (2026-12-02, on #120):** "Option 2: Open Food Facts rows go in their own table, apart from people's own entries, and a corrected row records where it began." And: "Nothing is sent back to Open Food Facts. No label reads and no photos." The app only reads from Open Food Facts (one GET per product in `server/barcode.js`); it sends nothing back, and that is now the rule.
- **Where rows live.** Open Food Facts' shared rows are in `off_products` (barcode as the key, the same numbers as `products`, no person and no `source` on them).
  - People's own rows are in `products`: label reads, corrections, and answers kept for a store's own number.
  - USDA's shared rows stay in `products` with a NULL `user_id`, because USDA's data is public domain (CC0) and the decision is about Open Food Facts.
  - `catalogueProduct` in `server/barcode-routes.js` reads `off_products` first, then the shared row in `products`. That row is USDA's, or Open Food Facts' cached there by the code from before this, which cannot see `off_products`.
  - That older code runs beside this during every deploy (two processes overlap, see `docs/accounts-and-sign-in.md`) and alone after a rollback, and its row is read until the next start moves it. Were it not read, a USDA answer for its barcode would fail on `products_barcode_user`, and every scan of it would answer 500 until that start.
  - A lookup caches into one table or the other by the answer's source, only when neither has the barcode yet (read and written with nothing awaited between).
  - Another process can still write between the two, so the insert gives way to a row already there (`ON CONFLICT DO NOTHING`), and the row read after it is the one served.
  - Each table has at most one shared row for a barcode; should both have one, Open Food Facts' table is read.
  - The USDA serving borrow (#212) fills in the row where it is, in either table.
- **Where a person's row began.** `products.origin` is the food database ('off' or 'usda') a person's numbers began as, or NULL when they began with none. It is set by the server, not sent by the page:
  - a label (`source: 'label'`, the person's own package) is NULL;
  - a kept answer (`/keep`) is its database;
  - a correction (`source: 'edit'`) began where the row the person was shown did: their own row's origin if they have one, else the shared row's database (never for a store's own number, whose shared rows are not shown), else NULL (another person's label).
  - The product's JSON carries `origin` when it is not NULL, and so does the person's data export.
  - As before, whether a save is a label or a correction is the browser's word (#34), so a dishonest client can save Open Food Facts' numbers as a label with no origin. Its rows are its own and are never shown to anyone else.
  - A correction made while a shared row has appeared since the person's screen was drawn (only possible after the 24-hour miss memory runs out) is marked as that database's.
- **Publishing, if it is ever needed.** What came from Open Food Facts is `off_products` and the rows of `products` whose `origin` is 'off'. Nothing is published, and whether people's corrections would have to be (they are tied to a person) has not been looked into.
- **Carried over at start** (`keepOffApart` in `server/db.js`, one transaction). Every start moves any Open Food Facts shared row still in `products` to `off_products`: all of them the first time, after that only those that code from before this caches after a rollback (it knows nothing of `off_products`). Where `off_products` already has the barcode, its row stands.
  - The first start adds `origin`.
  - Rows saved before kept no record of where they began, so a correction (`edit`) is given the database of the shared row its barcode has, the row the product screen showed before anything else, or NULL when there is none. That is an inference, not a record.
  - Known gaps in it: a correction of a kept answer for a store's own number with no shared row gets NULL (it began at a database, which one is not known), and a correction of another person's label for a barcode that a database learned later gets that database.
  - Kept answers (source 'off' or 'usda') get their source, at every start, so ones saved after a rollback are put right too. A correction saved by the older code after a rollback gets NULL.
  - A label the older code saves over a row that has an origin (a correction, or a kept answer) loses the origin as it is written. The older code knows nothing of `origin` and would leave it, so the product screen and the export would credit Open Food Facts for the person's own package.
  - The trigger `products_label_no_origin`, made at start, does this. Because it lives in the database the older code fires it too, as it does `photo_tags_follow`. A start could not put it right afterwards: once that code has also corrected the label, the row looks like a correction of the database's numbers.
  - The log says `Moved N Open Food Facts products from products to their own table, off_products (issue #120).` and, the first time, how many corrections were marked.
  - How many rows production holds was not read.
- **Not built:** sending anything to Open Food Facts (decided against), and the full local copy of Open Food Facts (#123, which this table is the start of; where it will live is #152).

## The vendored barcode reader and its licence notices

- `public/vendor/` holds two third-party files for reading barcodes in browsers that cannot: barcode-detector 3.2.5 (`barcode-detector.js`, its IIFE build, MIT) and the zxing-wasm 3.1.8 WebAssembly it runs (`zxing_reader.wasm`).
- The page loads them only when the browser has no barcode reader of its own.
- They must be committed, because a deploy is a `git archive` of the repo.
- **Licence notices for those files** (issue #37) sit beside them: `zxing-cpp.LICENSE.txt` (Apache-2.0 and the copyright holders named in zxing-cpp's source; the project has no NOTICE file), `zxing-wasm.LICENSE.txt` and `barcode-detector.LICENSE.txt` (MIT), and `THIRD-PARTY-NOTICES.txt` for what is compiled inside the .wasm.
- `gs1-syntax-dictionary.LICENSE.txt` (Apache-2.0, with the three copyright lines of the Dictionary's own header) is the licence of GS1's Barcode Syntax Dictionary, from which the table of GS1 Application Identifiers in `public/app.js` and in the iPhone app's `GS1.swift` is derived (#377). Apache-2.0 section 4(a) asks that whoever gets the Work or a Derivative Work gets a copy of the licence, 4(b) that a changed file says so, and 4(c) that the Source form keeps the copyright notices. The website serves this file and `licenses.html` links it. The iPhone app carries the same file as a resource (`ios/project.yml` adds it from `public/vendor/`, so there is one copy) and shows it in "Acknowledgements and licences", reached from Settings and the sign-in screen (`LicencesView`, test `LicencesTests`), with the page's food-data credits but not its barcode reader's notices, which the app has no use for. Both comments beside the table repeat the copyright lines and say how the table was changed.
- `public/licenses.html` names them, the GS1 Barcode Syntax Dictionary, the food-data sources, and the app's own licence with the "Source code" link, and is linked from Settings and the sign-in screen.
- Replacing a vendored file means re-reading these notices. `.github/vendored.json` pins the two files' versions and sha256 hashes (change them with the file; `docs/dependencies.md`), but not the notices.
- How each third-party entry was established is written in `THIRD-PARTY-NOTICES.txt` itself, in three grades:
  - seen as text in the binary (stb_image's error strings; libc++'s mangled `NSt3__2`, 35 times);
  - named in the reader's build files (zxing-wasm 3.1.8's `src/cpp/CMakeLists.txt` builds the reader from `ZXingWasm.cpp` and `StbImage.cpp`, links `stb::stb`, and compiles musl's `memset.c`; zxing-cpp at f66b8ab builds libzueci when readers are on);
  - or assumed because Emscripten links it by default (libc++abi, compiler-rt, the rest of musl, the allocator).
  - The binary is minified, so no string for a C function proves nothing. The .wasm was searched for text, never disassembled.
- Not established:
  - the exact stb version (zxing-cpp fetches it unpinned);
  - the year range of zint's copyright when libzueci was adapted from it (libzueci's own files say only "Copyright (C) 2022 gitlost" and `BSD-3-Clause`, with no licence text in the repo, so the standard text is given);
  - whether the Unicode and Haible mapping tables libzueci's character tables come from impose any condition (the table files carry no notice);
  - which allocator the build uses and dlmalloc's own terms.
- **`licenses.html` has its own policy**, `default-src 'none'; style-src 'self'; img-src 'self'; frame-ancestors 'none'`, set by `STATIC_PAGES` in `server/front-end-routes.js` before the static handler (every other static file gets the deny-all policy, which would block its stylesheet). The three legal pages share it; see "The legal pages" in `docs/front-end.md`.
  - Its trailing-slash, percent-encoded and capitalised spellings redirect (308) to `/licenses.html`, because its relative stylesheet would not load from them.
  - Looked at only through `fetch` in tests, never in a browser or on a phone.

## The amount screen's unit list (issue #215)

- **The closed "Counted in" list holds only a short word:** Servings, the label's unit name (Cookies; cut at 16 characters with an ellipsis, the reader allows 24), Grams or Millilitres, Ounces or Fluid ounces.
  - What a unit weighs is a line of ordinary text under the two fields ("1 serving is 28 g", "1 cookie is 11.3 g", "1 oz is 28.3 g"; nothing for grams) that wraps.
  - The reason: an iPhone draws a closed select with its own padding and arrows, and cut "Servings of 28 g" to "Servings of 28" (seen on the live site, 2026-12-02).
  - `unitChoices` and `unitNote` in `public/app.js` make both.
  - In `public/style.css` the amount and the list sit side by side while the list has 12em, and one above the other when it has not. `select` has `text-overflow: ellipsis`, so a name that still does not fit ends in an ellipsis and never widens the page.
  - The two buttons of the no-serving state wrap the same way.
  - Headless Chromium cannot show what an iPhone draws: Safari's own padding and arrow width were not measured.
- **Unit names (`servingUnitNames`):** a plural is made only for a single regular word.
  - "1 cup dry" and "1 cup prepared" stay as printed (the noun is not the last word), and a word whose plural is irregular (loaf, potato, fish, leaf) stays as printed.
  - A plural whose one cannot be made from the word alone (potatoes, loaves), or a two-word name printed as many with no plural last word ("2 cups dry"), gives no label unit.
  - A name printed as a plural beside a count of 1 ("1 cookies") is singularised, so the portion reads "1 cookie".
  - "Use up the N left" says "1 cookie", not "1 cookies", for a product's unit (the AI lookup's own unit name has only the plural and is unchanged).
- **A household text with a count and a name and no weight** ("3 cookies") beside the record's `serving_g` offers that unit: one cookie is `serving_g` divided by the count (`readCountText`).
  - Only that shape: no other digit, no punctuation, no package word, no "each", "or" or "and", a count of at most 200, a name of at most two words.
  - A text with a weight is the other reader's.
- **Changing the serving while an amount is entered** (`afterServingChange`, after "These numbers are wrong" or "Type the serving size"):
  - grams and ounces typed stay as typed;
  - an amount converted from grams (the grams were what was meant) keeps its grams and the number shown is redone;
  - servings or the label's unit typed stay as a count, so the grams follow the new serving, and a line says so ("The serving is now 40 g, so 2 servings is 80 g.");
  - a unit that no longer exists keeps the grams;
  - with nothing entered the screen starts where a new scan does (one serving, or empty).
- "Photograph the label" from a product's amount screen, then Back, returns to that product.
- Accepted, not changed (#215, items 7 and 8): scans of stored products with no serving share the outside-lookup budget, once per product a day; the exact grams and the amount shown can differ by up to 0.04 g (99.96 g shown as 100).
