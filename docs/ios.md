# iPhone app

The iPhone app is native Swift (SwiftUI), built with no Mac (Josh, 2026-12-06, #31). It lives in `ios/`. Its Xcode project is a text file. A GitHub Actions macOS runner builds it, and parallel macOS jobs run its tests in the iPhone simulator and keep screenshots that can be downloaded and looked at from Windows (issue #280, and kindyj/snapandlog#2 for the parallel jobs). So far it signs in with a password or with Apple, makes an account with Apple, shows Today a day at a time, opens a meal to correct or delete it, logs a food from a photo, words or both through the AI or by typing the numbers, scans a packaged food's barcode or takes its number typed, looks it up and adds how much was eaten to the day, with the AI asked for the serving of a product with none and the product's numbers corrected as the person's own (a barcode no food database knows waits for C3), logs a weigh-in for a day with its chart and weigh-in log, shows the road to the goal weight with the special dates and clothing sizes behind its Edit, and has a Settings with changing the account's name, Sign out and deleting the account ("The app's frame", "Sign in with Apple and deleting the account", "Today and the meal editor", "Log a food", "Scan a barcode" and "Weight" below). A second workflow, started by hand, signs it and uploads it to TestFlight ("TestFlight" below).

**Pure logic goes in `ios/Packages/SnapLogCore`, with tests; the app target (`ios/SnapAndLog/`) holds only what needs SwiftUI or UIKit.** The package imports Foundation only, so a Linux runner tests it with `swift test` at a tenth of a macOS minute's price ("The core package" below).

## The project is text: XcodeGen

- `ios/project.yml` is the whole Xcode project. In `ios/`, `xcodegen generate` writes `SnapAndLog.xcodeproj`, which `ios/.gitignore` keeps out of git. Change the yml, never a generated project, and never commit one. Its keys are XcodeGen's `Docs/ProjectSpec.md` at the pinned version (2.49.0). From 2.49.0 a key XcodeGen does not know is a `Warning: Unknown key` in the log of the workflow's "Generate the Xcode project" step, not an error, so read that step after changing the yml.
- A new Swift file in `ios/SnapAndLog/` or `ios/SnapAndLogUITests/` joins its target at the next generate. There is no file list to update.
- `packages:` names the local package `SnapLogCore` (`path: Packages/SnapLogCore`), and the app target lists it under `dependencies:` as `- package: SnapLogCore`. A new file in the package joins it by SwiftPM's own rule (everything under `Sources/SnapLogCore/`), with no change to `project.yml`.
- Targets:
  - `SnapAndLog`: the app. Bundle ID `com.snapandlog.app` (registered by Josh, 2026-12-07); the name under the icon is "Snap and Log" (`INFOPLIST_KEY_CFBundleDisplayName`); iPhone only (`TARGETED_DEVICE_FAMILY: "1"`); Swift 6 language mode; Xcode generates the Info.plist from the `INFOPLIST_KEY_` settings.
  - `SnapAndLogUITests`: the UI tests. `Support/` holds the stand-in server and `ScreenshotTestCase`, and `Fixtures/` the canned answers ("Writing a UI test with canned answers" below). The scheme `SnapAndLog` builds every target and runs both test targets.
  - `SnapAndLogTests`: unit tests of app-target code that needs Apple's frameworks, so cannot be tested on Linux (`PhotoShrinkTests`, `PhotoLoaderTests`). It is not hosted in the app: it compiles the files it tests itself (listed under its `sources:`) and links SnapLogCore. So it needs neither the app running nor a second copy of SnapLogCore beside the app's. A file it tests must not lean on the app target's main-actor default ("Default main-actor isolation" below).
- Keep `INFOPLIST_KEY_UILaunchScreen_Generation: "YES"`. Without a launch screen, iOS runs the app letterboxed at an old iPhone's screen size.
- **Export compliance:** `INFOPLIST_KEY_ITSAppUsesNonExemptEncryption: "NO"`. Apple's "Complying with encryption export regulations": set it to NO if the app "only uses forms of encryption that are exempt", and "the use of encryption that's built into the operating system—for example, when your app makes HTTPS connections using URLSession—is exempt". Without the key, each TestFlight build waits as "Missing Compliance" until the questions are answered in App Store Connect. Revisit it if the app ever brings its own cryptography.
- **The app icon** is `SnapAndLog/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png`, named by `ASSETCATALOG_COMPILER_APPICON_NAME: AppIcon`.
  - One 1024 by 1024 PNG with no alpha channel. Xcode makes the smaller sizes from it ("auto-generate all icon variations from a single 1024×1024 pixel image", Apple's "Configuring your app icon"). App Store Connect refuses an icon with an alpha channel (error ITMS-90717; Apple has no page for the code, only forum reports).
  - It is `public/icon.svg` without the background's rounded corners (`rx="28"`): iOS rounds the corners itself, and the Human Interface Guidelines say to "provide square layers so the system can apply rounded corners".
  - Made on Windows: the SVG at 1024 px in headless Edge (`msedge --headless=new --window-size=1024,1024 --force-device-scale-factor=1 --screenshot=...`), then saved as RGB with Pillow (`Image.open(p).convert("RGB").save(...)`). A run on 2026-12-08 found the compiled 1024 rendition `Opaque` and the smaller icons with no alpha.
  - A dark or tinted icon, or an Icon Composer `.icon`, can come later.
- **Dark by default**, as the website is: `.preferredColorScheme(.dark)` on the root view in `SnapAndLogApp.swift`. A light choice can replace it later; `UIUserInterfaceStyle` in the Info.plist would lock the app to dark.
- **Lowest iOS: 26.0**, by Josh's decision on #31 (2026-12-07). It is set once, in `options.deploymentTarget` in `project.yml`, and both targets take it from there. Apple counts 79% of all iPhones, and 86% of those introduced in the last four years, on iOS 26 (measured 2026-06-07, developer.apple.com/support/app-store).
- Why XcodeGen (decided on #280, 2026-12-07):
  - It is plain YAML, written and read on Windows with no Swift or Xcode.
  - It is one binary, pinned by version and sha256 in the workflow.
  - The `.xcodeproj` never enters git, so there are no `project.pbxproj` merge conflicts.
  - Not Tuist: its manifests are Swift files that the tuist CLI compiles and runs, so nothing about them can be checked here before a Mac run.
  - Not a Swift package with a thin app target: SwiftPM cannot make an iOS `.app`, its Info.plist or a UI test target, so that still needs an Xcode project. The app's logic is a local package instead (next section).

## The core package: SnapLogCore

`ios/Packages/SnapLogCore` is a Swift package (tools version 6.2, Swift 6 language mode) that imports Foundation only.

- **What goes in it:** logic that needs no screen: arithmetic, parsing, the website's rules, and later the models. It takes the clock and the time zone as arguments (`in timeZone: TimeZone = .current`) instead of reading them, so a test can fix them.
- **What stays in the app target:** views, anything from SwiftUI or UIKit, and formatting dates for people. Foundation on Linux formats dates differently from iOS, so a test of that on Linux would prove nothing.
- **Layout:** `Sources/SnapLogCore/<Area>.swift`, tested by `Tests/SnapLogCoreTests/<Area>Tests.swift` with Swift Testing (`import Testing`).
- **Call a mutating method outside `#expect`:** `let opens = today.tapped(2)`, then `#expect(opens)`. The macro takes `today.tapped(2)` apart into a closure over an immutable copy, and Swift 6.3.3 refuses it: "cannot use mutating member on immutable value: '$0' is immutable" (2026-12-08).
- **A port from the website keeps its behaviour exactly, odd cases included.** Where the JavaScript looks wrong, port it anyway and say so in the pull request; fix the two together, later. JavaScript's own rules that differ from Swift's are in `JavaScript.swift`. Use them in a port, not their Swift lookalikes:
  - `JS.number(text)` for `Number(text)`, not `Double(text)`, which takes "nan", "inf" and hex floats and refuses "" and spaces around the number;
  - `JS.round(x)` for `Math.round`, not `x.rounded()`: -2.5 is -2 in JavaScript and -3 in Swift;
  - `JS.string(x)` for a number put into text, not `"\(x)"`: 350, not 350.0;
  - `JS.trim(text)` for `trim()`;
  - `JS.toFixed(x, digits)` for `x.toFixed(digits)`, not `String(format:)`, which rounds a tie to even: `(0.125).toFixed(2)` is "0.13" in JavaScript and "0.12" from `printf` (in `JavaScriptToFixed.swift`);
  - `JS.decodeURIComponent(text)` for `decodeURIComponent`, and `JS.urlPath` for the path of `new URL(text)` (both in `JavaScriptURL.swift`), not Foundation's `URL` or `URLComponents`, which follow RFC 3986 rather than the WHATWG URL Standard the page's parser follows;
  - text compared, cut and counted as UTF-16 units (`text.utf16`), as JavaScript does, not with `==`, `hasPrefix` or `count` on a String: Swift takes canonical equivalents as equal (the Kelvin sign is "K", the Greek question mark is ";") and counts an emoji as one, where JavaScript sees other characters and two units.
- **A length is counted in UTF-16 units** (`text.utf16.count`), as JavaScript's `length` and the server's zod count it, not in `Character`s: an emoji is 2, "e" with a combining accent is 2.
- **Test tables:** the cases are a table at the top of each test file, in the order of the JavaScript test they come from, which the file names. Rows the JavaScript tests lack come after a `// ---- not in the JavaScript tests` line. Where no JavaScript test covers a function, the expected values were read from Node 22 running the function cut out of `public/app.js` (as `fromAppJs` in `test/analyze.test.js` does), with `TZ` set to the row's zone. The same order lets both suites share one table later. A port with many odd cases can also run seeded inputs through both and pin the page's answers as digests: `Scripts/serving-digests.mjs` makes them for `ServingTests.swift`, and is run again after a change to the page's serving code or to "Fix the numbers" (`openEdit`, `viewProductEdit`'s `save`, `per100Problem`).
- **Ported so far** (from `public/app.js` unless named):

  | Swift | JavaScript |
  | --- | --- |
  | `Days.localDay`, `parseDay`, `shiftDay` | `localDay`, `parseDay`, `shiftDay` |
  | `Slots.all`, `ends`, `slotForTime`, `groupBySlot` | `SLOTS`, `SLOT_ENDS`, `slotForTime`, `groupBySlot` |
  | `Numbers.round`, `round1`, `round2`, `num` | `round`, `round1`, `round2`, `num` |
  | `FoodWeight.units`, `maxGrams`, `weightInGrams`, `weightMismatch` | `WEIGHT_UNITS`, `WEIGHT_MAX_G`, `weightInGrams`, `weightMismatch` |
  | `Nutrients.totals` | `totals` |
  | `AppVersion` (`init?` and `<`) | `appVersion` and `versionBefore` in `server/app-helpers.js` |
  | `ScanCodes.readScannedCode`, `gtinOutcome`, `upcEToUpcA`, `noProductNote`, `barcodeFormats`, `moreFormats`, `codeTextMax`, `scanHint`, `noteClear` | `readScannedCode`, `gtinOutcome`, `upcEToUpcA`, `noProductNote`, `BARCODE_FORMATS`, `MORE_FORMATS`, `CODE_TEXT_MAX`, `SCAN_HINT`, `NOTE_CLEAR_MS` |
  | `ScanCodes.typedNumber`, `typedNumberError` | the check of a typed number in `viewScan` |
  | `GS1.gtinFromElementString`, `gtinFromDigitalLink`, and the AI table and checks behind them | `gtinFromElementString`, `gtinFromDigitalLink`, `gtinOfElements`, `gs1DataFits`, `gtinCheckDigitOk`, `GS1_AI_TABLE`, `GS1_AIS`, `GS1_AI_LENGTH`, `GS1_CHARSETS`, `GTIN_QUALIFIERS`, `GS1_SYMBOLOGY_IDS` |
  | `JS.decodeURIComponent`, `JS.urlPath` | `decodeURIComponent`, and `new URL(text).pathname` for an http or https address |
  | `AIUse.mayUse` | `AI_USE` and the test beside it in `api()` |
  | `APIError.from`'s message, `APIError.noConnection` | `api()`'s `data?.error \|\| "Request failed (<status>)."` and "No connection to the server." |
  | `StaleAnswer` and the client's `epoch` | `StaleAnswer` and `accountEpoch` in `api()` |
  | `APIError.message(for:)` | `run()`'s `if (!err.stale) state.error = err.message` |
  | `Photo.forAI`, `Photo.thumbnail`, `Photo.pixelSize` | the two `toJpeg` calls in `addPhoto`, and `toJpeg`'s canvas size |
  | `Photo.dataURL` | `canvas.toDataURL("image/jpeg", quality)`'s text |
  | `Photo.thumbURL` | `thumbUrl` |
  | `Photo.problem(aiPhoto:field:)`, `Photo.problem(thumb:)` | `Meal.thumb` in `server/meal-routes.js`, and `ImageDataUrl`, `MAX_IMAGE_BASE64` and `bytesMatchType` in `server/app-helpers.js`, in the server's words |
  | `JS.encodeURIComponent` (in `JavaScriptURIEncode.swift`) | `encodeURIComponent` |
  | `AccountName.limited` | the name field's `maxlength="30"` |
  | `AppleSignUpForm` (`missing`, `body`, `asksForTheCode`) | `viewSignup`'s `required` fields, its body and `askCode`; the name is not required for Apple (#336) |
  | `AccountRenameForm` (`missing`, `body`, `asksForThePassword`, `done`) | `nameCard`'s `required` fields, its body, `u.has_password` and its note |
  | `ConsentForm` (`body`, `show`), `ConsentRefusal` | `viewConsent`'s boxes and `signupBoxesBody` |
  | `AccountDeletion.way`, `AccountDeletion.goodbye` | which card `deleteAccountCard` shows, and `AUTH_WORDS.deleted` |
  | `SHA256Hex.of` | `nonceClaim` in `server/apple.js` (`crypto.createHash("sha256")`) |
  | `Serving.readServingText`, `readCountText`, `servingCount`, `servingUnitNames`, `minServingG` | `readServingText`, `readCountText`, `servingCount`, `servingUnitNames`, `MIN_SERVING_G` |
  | `Serving.productServing`, `productStart`, `gramsPer`, `amountText`, `amountGrams`, `switchUnit`, `typeAmount`, `lineNumber`, `unitChoices`, `unitNote`, `afterServingChange`, `productPortion`, `labelBackView`, `mlPerFlOz`, `gPerOz` | the same names, `ML_PER_FLOZ`, `G_PER_OZ` |
  | `Serving.eaten`, `item`, `eatenLine` | in `viewProduct`: `eaten()`, the item "Add it" sends, the line under the calories |
  | `Serving.asksForGuess`, `afterGuess` | `askServingGuess`: whether it asks, and its `done` |
  | `ProductInfo.productName`, `sourceText`, `creditParts`, `creditSource`, `credit`, `per100Problem`, `productProblem` | the same names; `credit` is what `foodCredit` draws |
  | `ProductInfo.per100Line` | the "Per 100 g" line of `viewProduct` and `viewQuestion` |
  | `JS.toFixed` | `Number.prototype.toFixed` |
  | `JS.mathMin`, `JS.mathMax` (in `JavaScriptMath.swift`) | `Math.min`, `Math.max`, which give NaN when either is NaN and put -0 below +0; Swift's `min` and `max` do neither |
  | `UseUp.split`, `UseUp.typed` | `useUpSplit`, `useUpTyped` |
  | `UseUp.Several` (`answer`, `type`, `leave`, `keep`, `slide`, `sliderAt`) | `useUpAnswer`, `useUpSettle`, `useUpType`, `useUpLeave`, `useUpKeep`, `useUpSlide`, `useUpSliderAt` |
  | `UseUp.Several` (`shown`, `items`, `hint`, `slider`, `gramsLabel`, `keepLabel`), `UseUp.One` (`answer`, `ofName`, `detail`, `canAdd`, `items`, `title`), and the words | what `viewFinish`'s `refresh` draws and its Add saves, for several foods and for one |
  | `UseUp.offered`, `UseUp.button` | Today's `round(left) > 0` and "Use up the N left" |
  | `Product`, `ServingGuess` | `productOut` and `guessFor` in `server/barcode-routes.js` |
  | `WeightsAnswer`, `WeighIn`, `WeightSummary` | `loadWeights`'s reading of GET /api/weights, and `weightReport` in `server/plan.js` |
  | `WeightsAnswer.waist`, `shirt`, `specialDates`; `WaistPair`, `ShirtPair`, `SpecialDate` | `state.waist`, `state.shirt` and `state.specialDates` from GET /api/weights (`waistProjection` and `shirtProjection` in `server/plan.js`) |
  | `NumberField.check` (`fromVisible`, `isNumber`, `offTheStep`), `NumberField.weight`, `NumberField.waist` | what Safari checks of a required number field before the form's `save` runs, from WebKit's source: `logRow`'s weight and the size forms' weight (`min="20" max="1500" step="0.1"`), and the waist (`min="20" max="100" step="0.5"`) |
  | `WeighInRow.badDay`, `dayWord`, `typed`, `firstDay` | `badLogDay`, `pickedDay`, `String(w.weight_lb)` in `weighInLog`'s Change, `FIRST_DAY` |
  | `WeighInLog.noun`, `newestShown`, `average`, `weight`, `changeLabel`, `deleteLabel` | the words of `weighInLog` |
  | `WeightChart` | `weightChart`: its points, `aria-label`, "Low" and "High", and legend |
  | `Road` | `road` in GET /api/weights: `roadToGoal` in `server/plan.js` |
  | `RoadLead` (`averageSentence`) | `leadCard` and `averageSentence`: the big line and the sentences under it |
  | `RoadBar` | `roadBar`: the fill, the ticks, the next milestone's label and where it is anchored, the two ends, the `aria-label` |
  | `RoadCard` (`words`, `showsYear`, `aheadShown`, `showAll`) | `roadCard` and `roadRow`: the fold's words, the rows and what each says, "Show all", the notes; `roadDay`'s rule for the year |
  | `RoadEditor` (`nothingAdded`, `listed`, `note`) | `editPanel`: its words and the dates listed; `roadCard`'s last note and when it shows |
  | `SpecialDateForm` (`check`, `pick`, `suggestions`, `limited`, `firstDay`, `lastDay`), `SpecialDateBody` | `dateFormView`: its words, what Safari checks of its `required` name and day and the day's `min` and `max`, a holiday's `onclick`, `dayMin`, `DATE_NAME_CHARS`, and its body |
  | `SpecialDateEntry` (`when`, `changeLabel`, `removeLabel`) | `dateEntry`: the line under the name and the buttons' `aria-label`s |
  | `USHolidays` (`all`, `suggestions`, `Holiday.day(in:)`) | `US_HOLIDAYS`, `holidaySuggestions`, `ymd`, `weekdayOf`, `nthWeekday`, `lastWeekday`, `easter` |
  | `SizeKind`, `SizeShown`, `SizeForm` (`check`), `SizeBody` | `SIZE_CARDS`, `SHIRT_SIZES` and `sizeEntry`: the words, the form and what Safari checks of it, and the body |
  | `RoadEditRefusal` | the `catch` of each action in `dateFormView`, `dateEntry` and `sizeEntry` |
  | `BarcodeScan.Watch` (`look(at:now:)`, `labelOffer`), `BarcodeScan.tick` | `startCamera`'s `tick`: which code in view is looked up (a grocery barcode first, then a product number in another code), a code with no product number said once, the hint back after `NOTE_CLEAR_MS`, `s.labelOffer` |
  | `BarcodeScan.Symbology` (`format`), `BarcodeScan.Code` (`reading`) | the reader's format names, as `readScannedCode` takes them |
  | `BarcodeScan.noProductNote`, `starting`, `CameraProblem` | `noProductNote` without its label clause (until C3), `setScanNote("Starting the camera…")`, `cameraProblem` and `giveUp` ("Scan a barcode" below) |
  | `BarcodeScan.typed`, `typedMax`, `typedLimited`, `lookUpPath` | `lookUpTyped`, the field's `maxlength="20"`, and `lookUpBarcode`'s request |
  | `BarcodeAnswer`, `BarcodeOutcome`, `BarcodeNotKnown` (`title`, `opening`, `offersPhotoInstead`) | `lookUpBarcode`'s answer and where each goes: `viewProduct`, `viewQuestion`, or `viewLabel` with its title, its first paragraph without the label sentence, and "No label?" |
  | `BarcodeScreens` (`questionLine`, `listsAs`, `numbersFrom`, `uncheckedLine`, `barcodeLine`) | the words of `viewQuestion` and of `viewProduct`'s top card |
  | `APIError.storeBarcode` | `store_barcode` on the barcode lookup's 404 |
  | `BarcodeNotKnown.notAskedLine` | the server's words on a lookup not made, as `viewLabel` shows them, without their clause on photographing the label (until C3) |
  | `BarcodeKeep`, `BarcodeKept`, `BarcodeNotKnown.notTheirs`; `BarcodeScreens` (`yes`, `no`, `yesKeeps`, `notTheirs`) | `viewQuestion`'s `yes` (POST /api/foods/barcode/:code/keep with the answer's `offer`) and `no` (`showLabel` with the store's kind and the page's reason), and their words |
  | `ProductAmount` (`typed`, `servingLine`, `addLabel`, `body`, and the words) | `viewProduct`'s amount card: the field's `typeAmount`, the lines on a serving not known, being asked for or guessed, `addToDayText`, the meal "Add it" POSTs, and the words of "Type the serving size" and "These numbers are wrong" |
  | `ProductEditForm` (`init`, `check`, `limited`, and the words), `ProductEditBody`, `ServingGuessRequest` | `viewProduct`'s `openEdit`, and `viewProductEdit`: the form, what Safari checks of it, `save`'s body and `per100Problem` on it, and PUT /api/foods/barcode/:code; `askServingGuess`'s POST …/serving-guess |
  | `Numbers.withPoint` | none: the app's own rule that a lone comma typed is the decimal point, which `MealDraft.number` and the amount screen's field share ("Today and the meal editor", "Scan a barcode") |

  `dayLabel` is not ported: it formats a date for people, and the app target's `DayName` writes it, for Today's heading and the amount screen's "Add it to". Of the amount screen, `itemGrams` is the log-again unit's, and the DOM is the app's: `foodCredit`'s nodes, taking the note's line off the screen, and the calories' thousands separator (`toLocaleString`).
- **Odd behaviour kept on purpose** (a test pins each):
  - `parseDay` goes through a JavaScript Date at local midnight. "2026-02-30" is 2026-03-02; a year from 0 to 99 is 1900 to 1999 ("0026-12-07" is 1926-12-07); each part is read by `Number` ("0x7EA-0xC-0x7" is 2026-12-07); a missing part gives "NaN-NaN-NaN".
  - In a zone that skipped a whole day, that day cannot be reached. Samoa (`Pacific/Apia`) skipped 2011-12-30, so there `shiftDay("2011-12-31", -1)` is 2011-12-31.
  - `weightMismatch` writes the weight to one decimal place, so a weight the field accepts, from 0.01 to 0.04 g, is said as "You gave 0 g".
  - `readServingText` rounds the weight to a tenth before its 2 g floor and 5,000 g ceiling: "1.95 g" is 2 g and "5000.04 g" is 5,000 g. It reads "2 cookie servings (60 g)" (only a name that starts "serv" must have a count of 1) though not "2 servings (60 g)", and passes over a group after the weight when a count is before it ("2 tbsp (32 g) (hello)" is 32 g).
  - `readCountText` drops "about" and any white space after it before its character check, so "about" and a no-break space before "3 cookies" is read, where `readServingText` refuses a no-break space.
  - `servingUnitNames`: "quizzes" is one "quizz"; "tortillas" stays as printed for one and many; "potato chip" with a count of 1 has no plural.
  - `productPortion` chooses "serving" by the amount, not by what it writes: 0.99999 servings is "1 servings (34 g)". An amount of 0.04 g is a meal of 0 g and 0 kcal.
  - `afterServingChange` with no serving before or after turns 2 servings into 2 g, and its note quotes the amount as typed (" 1 " gives "so  1  serving is 40 g.").
  - `sourceText` of a correction whose origin is "label" or "edit" says "your own correction of a label another person photographed" and "of your own correction".
  - `per100Problem` writes the calories rounded, so 900.0000001 is refused as "That is 900 calories". `productProblem` takes U+180E as a name: JavaScript's `trim` keeps it.
  - A typed barcode number keeps only the ASCII digits 0 to 9, so digits typed in another script (Arabic-Indic, full-width) are dropped like spaces: twelve of them get "A barcode number has 8 to 14 digits".
  - A read the reader calls `upc_e` that is not 8 digits starting 0 or 1 (6 digits, or a first digit 2) is looked up as it comes, not expanded.
  - Every segment of a Digital Link address's path is percent-decoded, the brand's own included, so a broken escape anywhere in it (`/%/01/…`) makes the address a web link. Dot segments are resolved first, as the URL parser does, so `/01/../01/<GTIN>` is read.
  - `https:/` with one slash is text, not a web link.
  - A meal's `thumb` that is not the server's pattern, or is over 300,000 characters, is refused in zod's own English, which the page shows as it comes: "thumb: Invalid string: must match pattern /…/" and "thumb: Too big: expected string to have <=300000 characters". `PhotoShrink`'s thumbnails never meet either.
- **Where the app differs from the page,** because it cannot do what the page does:
  - **A domain that needs UTS 46** (one holding a character that is not ASCII, or a label starting `xn--`) is refused only for a forbidden ASCII character or U+FFFD; Unicode's IDNA tables are not in the package. The page's parser also refuses, for example, a soft hyphen alone, a full-width "#", Punycode that does not decode to an allowed label (`xn--a`), and a non-ASCII domain that ends in a number (`例え.123`), and calls the code a web link where the app reads its GTIN. `JavaScriptURLTests.swift` pins each. The GTIN still has to pass every Digital Link rule and its check digit, and a lookup shows the product before anything is logged.
  - Rows of `test/scan-codes.test.js` that cannot be written in Swift are left out and said so in `ScanCodesTests.swift`: a value that is not a string (`42`, `{}`), `noProductNote` for a kind `readScannedCode` never gives, the server's `normalizeBarcode`, and what the browser's own URL parser makes of text with a tab or a backslash.
- **The calendar is always the Gregorian one,** as JavaScript's is. Do not use `Calendar.current` for a day: on a phone set to the Buddhist or Japanese calendar it gives another year.
- **The app uses it:** Settings shows the app's version only if `AppVersion` reads it, as the server reads the `Snaplog-App-Version` header.

## Talking to the server: `APIClient`

How the server treats the app's requests (the token, the version, `app_too_old`) is in `docs/accounts-and-sign-in.md`, "The iPhone app's sign-in".

- **Where it is.** The client is in the core package, so everything but the network call is tested on Linux:
  - `APIClient.swift`: the actor, and the two things the app gives it, `HTTPTransport` and `TokenStore`.
  - `APIRequest.swift`: a request as it is sent.
  - `APIError.swift`: what an answer means.
  - `AIUse.swift`: which requests may use an AI use.
  - `Models/Account.swift`: `User`, `AIAllowance`, `UserAnswer`, `SignedIn`.
  - `Models/Config.swift`: `Config`.
  - `Models/Apple.swift`: the bodies and answers of Sign in with Apple and of deleting the account.

  The app target's `ios/SnapAndLog/Networking/` holds the rest: `APIClient.live()` (the base URL, the version and the token store), `URLSessionTransport` (the network call) with `RedirectRefusal`, `KeychainTokenStore`, and the Debug build's `LaunchTokenStore`.
- **Every request goes through `APIClient.send`, never URLSession directly.** `send` is what adds `Snaplog-App-Version` (without it a request with a token is a 400), finds `app_too_old`, forgets a dead token, and throws away a late answer. A screen's call is an `extension APIClient` method in its feature folder that calls `send(_:as:)`, or `send(_:)` when the body of a success is not needed. `sendForBody(_:)` is the same path for an answer that is not JSON, a meal's photo, and only `PhotoLoader` uses it.
- **Sign in with `signIn(name:password:)` and sign out with `signOut()`, never with `send` to `/api/login` or `/api/logout`.** Each keeps the token itself, which `send` cannot do safely:
  - `signIn` keeps the new token in the same turn of the actor as it reads the answer, with nothing awaited in between, so no other answer is read before the client holds the new session.
  - A 401 to it means a wrong name or password ("Wrong name or password."), never that the session held has ended. The server checks the password before it ends the session the request presented, so that session goes on. Through `send`, the same 401 would end it.
  - `signIn` sends the token held, if any. The server ends that session when the new one starts (`startSession` in `server/auth.js`), so a phone never holds two.
  - **Sign in with Apple has its own two, on the same private path:** `signInWithApple` (POST /api/apple/signin) keeps a known account's token exactly as `signIn` does, or gives back the sign-up to finish and keeps nothing; `signUpWithApple` (POST /api/apple/signup) keeps the new account's token. Through `send`, the sign-up's token could not be kept.
  - **Delete the account with `deleteAccount(_:)`, never with `send`.** Once the server says it is done, it lets go of the token and the store forgets it, in the same turn of the actor, and sends no logout (the session is gone with the account). A refusal ends nothing unless it is a plain 401.
- **A route's body and answer are types in the core package** (`Models/<Area>.swift`). Each is tested by decoding the server's own answer, kept in `Tests/SnapLogCoreTests/ServerAnswers.swift`. Print a new answer the way that file says, from `createApp` run in memory as `test/app-token.test.js` runs it; do not write it by hand. When a route's answer changes on the server, print it again.
- **Every JSON key is named in `CodingKeys`, as the server spells it.** The decoder and encoder have no key strategy, for two reasons:
  - The server's keys are mostly snake_case but not all: sign-up's invite code is `familyCode`.
  - `.convertFromSnakeCase` turns `thumb_url` into `thumbUrl`, not `thumbURL`, and the property then fails to decode as a missing key.
- **A text field whose values the server may add to is a `RawRepresentable` struct, not an enum.** Examples: `User.Role`, `AIAllowance.Period`, `Config.SignupMode`. An enum makes an app that has shipped fail to read the whole answer the day the server adds a value.
- **What an answer means** (`APIError.from`):
  1. `app_too_old: true` comes first, on any status, even a success.
  2. Then the status decides, whatever the body. So a Cloudflare page still has a kind, with the message "Request failed (<status>).", as on the website.

  | Kind | Answer | What the app does |
  | --- | --- | --- |
  | `appTooOld` | any status | "Update the app" |
  | `notSignedIn` | 401 | The session is over. At sign-in (`signIn`) the same 401 means the name or password was wrong, and the session held goes on. |
  | `wrongPassword` | 401 with `wrong_password` | The session goes on; show the message on the card. |
  | `appleFailed` | 401 with `apple_failed` | The server could not check a Sign in with Apple, at sign-in or at deletion. The session goes on; show the message. |
  | `needsEmail` | 403 with `needs_email` | Point to the email address in Settings. |
  | `conflict` | 409 | At sign-up or "Before you go on", 409 means the consent's wording changed: fetch `/api/config` again. |
  | `tooLarge` | 413 | Show the message. |
  | `tooMany` | 429 | `retryAfter` is the wait in seconds when the server sent `Retry-After`. Only the number form is read, which is the only form the server sends. |
  | `unavailable` | 503 | As 429. |
  | `storageFull` | 507 | Show the message. |
  | `refused` | any other failure, a redirect included | Show the message. |
  | `unreadable` | a success whose body is not the answer asked for | Show the message. |
  | `noConnection` | no answer | Show the message. |

  `label` is the barcode routes' `label: true`, and `storeBarcode` the barcode lookup's `store_barcode` ("weighed" or "store").
- **The app acts on three events, whichever screen sent the request.** `AppModel` sets the one handler with `onEvent`, at launch; no screen sets another. The client awaits it before it returns the answer or throws.
  - `.appTooOld`: show "Update the app".
  - `.sessionEnded`: forget the account's data and show sign-in. The client has already forgotten the token. It sends this only for a 401 to a request that carried the token it still holds.
  - `.aiUseAnswered`: after a request that may have used an AI use, answered or refused. When the signed-in user's `ai` is not nil, call `me()` and keep the answer, as `api()` in `public/app.js` does (issue #65).
- **A late answer is thrown away (`StaleAnswer`)**, as `accountEpoch` and `StaleAnswer` do in `public/app.js` (the review of #319, follow-up 1).
  - Which answers: a request carried a token, and before its answer came, the client let go of that token, by `signOut()`, a 401 that ended the session, or another sign-in. The answer belongs to an account the app no longer shows. Without the rule, a screen still open could draw it into the next account's view.
  - Where: `exchange` in `APIClient.swift` throws `StaleAnswer` before it reads anything else from the answer. So a 401 to an old session cannot end the one held now, and a second 401 to the same token ends nothing. It is checked again after `.aiUseAnswered`, whose `me()` may have found the session over.
  - What is kept: a request sent with no token holds nothing of an account, and its answer is never thrown away. `/api/config` asked while signed out is kept even if a sign-in happens meanwhile. A sign-in's own answer is never thrown away: it is the account the person asked for.
  - What a screen does: shows nothing. Show a failure with `APIError.message(for: error)`, which is nil for `StaleAnswer` and `CancellationError` and the message otherwise, as `run()` in `public/app.js` shows `err.message` except for a stale answer.
  - The website has a way out for the routes that open an emailed link (`anyAccount`). The app opens no emailed link yet. A route whose answer holds nothing of the account signed in needs the same way out when it comes.
- **Redirects are refused** (the review of #319, follow-up 2). `URLSessionTransport`'s session has a delegate, `RedirectRefusal`, that answers every redirect with nil. Apple's reference for `urlSession(_:task:willPerformHTTPRedirection:newRequest:completionHandler:)` says nil refuses "the redirect and return[s] the body of the redirect response", for tasks in default and ephemeral sessions. The 3xx is then read as `refused`, "Request failed (3xx).", and ends nothing. No API route redirects, so this matters only if a redirect is ever put in front of one, such as a Cloudflare rule. Followed, it could reach the server without the token (CFNetwork drops `Authorization` on a redirect, WebKit bug 230935), and the 401 would end the session; or the token could follow it to another host. A Linux test pins how the client reads the 3xx; the delegate itself runs only on iOS and has not been seen refusing a real redirect.
- **The token.**
  - `signIn` (and Apple's two) keep it; `signOut()` and `deleteAccount(_:)` forget it. No screen ever sees it.
  - `signOut()` forgets the token at once, then sends POST /api/logout with the token it forgot, and does not wait for the answer. Whatever the server says, or if it says nothing, the phone is signed out. The website does wait, and stays signed in when no answer comes. The app does not wait because its token is gone from the phone either way, and a session the server never heard about ends after its 30 days.
  - **A sign-out holds even when the Keychain refuses it.** The app's store is `SignOutKeepingStore` (core) over `KeychainTokenStore`. When the Keychain refuses a change, it sets a mark in UserDefaults (`DefaultsSignOutMark`, which holds nothing of the token). While the mark is set, a launch reads no token, tries the removal again and starts signed out; a change the Keychain takes clears it. Without it, a token the Keychain kept at sign-out was read back at the next launch, signed in again when the logout had not reached the server either. So: if the Keychain refuses a new token, this launch stays signed in and the next asks the person to sign in; if it refuses to remove one at sign-out, the next launch is signed out all the same. Tested on Linux: `aSignOutTheStoreCannotKeepIsKeptByTheMarkAtTheNextLaunch` and `theMarkIsClearedBySigningInAndSetByATokenTheStoreRefuses`.
  - Keep it nowhere else: not in UserDefaults, not in a file.
  - `KeychainTokenStore` keeps it as one generic password, `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` and not synchronizable. It never goes to iCloud and never moves to another device from a backup (Guideline 5.1.3(ii)). It can be read after the phone's first unlock, so a request made in the background still signs in.
- **Cookies and caching.** Every request sends no cookie and keeps none: `httpShouldHandleCookies = false`, and the session has no cookie storage. The server reads no cookie from the app and sets none for it. The session also has no cache, because every API answer is `no-store`.
- **How long a request waits:** `APIRequest.timeout`, the time with no bytes from the server before it gives up: 130 s for a request that may use an AI use (`AIUse.mayUse`), 60 s for every other.
  - The AI's 130: Cloudflare's Proxy Read Timeout is 125 s (developers.cloudflare.com/fundamentals/reference/connection-limits, read 2026-12-08). After it, Cloudflare answers 524 itself. So a slow AI call ends in the server's answer or that 524. The app never gives up first while the server goes on and counts the use.
  - Every other route's 60: twice the longest the server is silent outside an AI call, a meal saved with a photo (up to 10 s signing in to Blob Storage and 20 s uploading, `PHOTO_TIMEOUTS` in `server/photos.js`). So sign-in, the check at launch and Today say "No connection to the server." after a minute on a dead connection, not after two. A new route that keeps the server silent longer, other than an AI call, needs its own wait here.
  - URLSession treats a request's 60 s as "unset" and uses the session's `timeoutIntervalForRequest` instead (developer.apple.com/forums/thread/43311). So `URLSessionTransport.makeSession()` sets the session's to `APIRequest.defaultTimeout` too, and an AI request carries its 130 on the request.
- **Pointing a Debug build at another server:** the launch environment's `SNAPLOG_BASE_URL`, such as `http://127.0.0.1:8080`, for the UI tests' stand-in server (F3).
  - It is read only under `#if DEBUG`. XcodeGen's Debug preset defines `DEBUG` (`SWIFT_ACTIVE_COMPILATION_CONDITIONS`), and the Release preset does not.
  - It must be an http or https address with nothing after the host and port. Anything else stops the app with `fatalError`, so a test never reaches the live site by mistake.
  - Plain http to 127.0.0.1 also needs an App Transport Security exception. A Debug build has one for that address alone ("The app's side" under "Writing a UI test with canned answers").
- **Starting a Debug build signed in or out:** the launch environment's `SNAPLOG_TOKEN`.
  - Set, the client keeps its token in memory for that launch only (`LaunchTokenStore`), starting with that token, or with none when it is "". The Keychain is neither read nor written, so a UI test's token never outlives its launch and never replaces a real sign-in on the device.
  - It is read only under `#if DEBUG`, and `LaunchTokenStore` exists only in a Debug build.
  - Both settings are read in `APIClient.live()` alone, which every part of the app uses.
- **Checked on the live site, 2026-12-08** (curl through Cloudflare, generic user agent):
  - `GET /api/config` with `Snaplog-App-Version: 1.0` answered 200 with the app's JSON.
  - `GET /api/me` with a made-up bearer token answered the app's own 401, `{"error":"Please sign in."}`, with no `Set-Cookie`.
  - The same request without the version answered the 400 that names the header. So the server saw `Authorization`, which is what made the request the app's.

  Not checked: a request from URLSession itself. Cloudflare's bot settings see a different client than curl. The first run against the live site (F7 or TestFlight) shows it.

## The app's frame

`ios/SnapAndLog/` is laid out as #31's plan says (section 4):

- `App/`: the entry point, `AppModel`, `RootView`, `Theme` and "Update the app".
- `Networking/`: the client's iOS half.
- `Shared/`: small views used by more than one screen: `Page`, `ScreenTitle`, `Card`, `SavingToDay`, `ErrorLine`, `BusyOverlay`, `PrimaryButton`, `WideButton`, `DangerButton`, `LabelledField`, `CheckBox`, `LegalLinks`; and `SwipeBackLock` and `withTimeInTheBackground` ("Leaving a screen with something to lose", "Switching apps while a request is out").
- `Features/<Feature>/`: one folder per screen.

**The root states** (`AppModel.phase`, drawn by `RootView`):

| State | When | Shows |
| --- | --- | --- |
| `checking` | At launch, with a token kept from before: GET /api/me says whether it still signs in | The app's name and a spinner |
| `checkFailed` | That check got no answer, or one that says nothing about the sign-in (a 503, a Cloudflare page) | The message, "Try again" and "Sign out". The token is kept |
| `signedOut` | No token, or the session ended | Sign-in |
| `signedIn` | `user` is set | The tabs: Today, Weight and Settings |

- "Update the app" (`updateNeeded`) is drawn over every state once any answer says `app_too_old`. It offers Sign out while a token is held, so the phone can be handed on.
- **With no token kept, launch sends one request: GET /api/config, from the sign-in screen,** to learn whether Sign in with Apple is on. A failure says nothing and shows no Apple button; signing in with a password needs no config, so `LaunchTests` runs with no server (its address is one nothing listens on). The sign-in screen asks again when the app comes back to the screen, if it had none. Keep any other screen before sign-in free of requests.
- **A failed check at launch never signs the person out.** A phone with no signal at launch would otherwise lose its sign-in. Only the 401, through `.sessionEnded`, does. The website drops to sign-in instead and keeps its cookie, which the app cannot copy: it would have to keep a token it is not using.
- **`needs_consent`:** while it is true, every tab but Settings shows "Before you go on" (`Features/Consent/ConsentNeededView.swift`), as `render()` in `public/app.js` does. Settings stays open past it, with "Delete my account…". A new tab goes behind the same gate in `SignedInView` (`App/RootView.swift`).
  - **The screen asks in the app; it never sends the person to the website to agree** (#335). Why: an account that signs in only with Apple cannot sign in on the website, so the app is its only way to agree.
  - It is `viewConsent`, with its words: the two boxes, the consent in `/api/config`'s own words and version (`ConsentForm`), and "Agree and go on", which sends POST /api/me/consent. The account in the answer goes to `model.update(_:)`, and the tab shows Today.
  - Each refusal is the server's sentence (`ConsentRefusal`), but a 409's says to reload the page, which the app has not got. A 409 asks for `/api/config` again, and what is said then is `ConsentForm.afterConflict`, as on "Finish signing up":
    - a new wording is shown with its box unticked, with `ConsentForm.newWording`;
    - if `/api/config` cannot be had, `ConsentForm.wordingNotChecked` says to check the connection and try again, the boxes as they were; pressing the button again sends the POST and asks again;
    - the same wording keeps the server's sentence: on "Finish signing up" the 409 was then a name taken or an Apple account linked.
  - `/api/config` is asked for when the screen first shows, and again after a 409. A failure on the first is said with "Try again", and "Agree and go on" shows only once there are words to agree to.
  - Apple does not document whether a tab's state is kept while another tab is shown. If it is not, a trip to Settings and back asks for `/api/config` again and loses the ticks, where the page keeps them in `state.consentForm`. `ConsentTests` allows either; which one happens is not verified, on the simulator or a phone. If the ticks are lost on a phone, keep them in the model.
  - Its last line is "If you do not agree, Settings is where you can delete your account." The website's also names downloading the data, which the app's Settings cannot do yet (C9 of #31): put the website's sentence back when it can.
  - The server answers the app's GET /api/config, POST /api/me/consent and both deletion routes while the consent is out of date, as it answers the page's (`test/apple.test.js`).
  - Tested: `ConsentTests` (screenshots `consent-needed`, `consent-wording-not-checked`, `consent-new-wording`, `consent-agreed-today`).

**A new screen:**

- **Where it goes:** a screen goes in `Features/<Feature>/`, and its calls go in an `extension APIClient` in the same folder. A unit replaces any placeholder file it owns rather than adding cases to `App/`. It reads the model with `@Environment(AppModel.self)` and makes its calls through `model.api`, the one client, so every answer goes through the same events and the same late-answer rule.
- **A route that answers with the account (`{ user }`) hands it to `model.update(_:)`,** as the page's `state.user = (await api(...)).user`. It keeps the account only while that account is the one signed in.
- **Account data is forgotten in one place.** Data a screen holds in its own `@State` goes with the screen. Anything of the account kept beyond a view, such as a cache or a draft, is cleared in `AppModel.forgetAccount()`. That runs when a session ends and when one begins, as `forgetAccountData` in `public/app.js` does, so nothing of one account is shown for the next. The one thing it keeps is the photos on disk, at the check at launch with the token an earlier launch kept ("Photos" below).
- **On `.sessionEnded` a screen does nothing.** The model has already forgotten the account and shows sign-in, with "Please sign in." when it happened during use. The screen's own request throws `notSignedIn`, or `StaleAnswer`, which shows nothing.
- **Show a failure with `APIError.message(for:)`,** in an `ErrorLine` under what it is about. Put up `BusyOverlay` while the request is out, as `run()` in `public/app.js` puts up its overlay.
- **Do not disable a `PrimaryButton` to say a field is empty.** At the half opacity of `button:disabled`, its dark words on the brand colour cannot be read; the first screenshot of the sign-in screen showed it. Check in the button's action instead, as sign-in does for its two `required` fields: it sends nothing and puts the cursor in the first empty one, as a browser does.
- **The words on screen are the website's,** from `public/app.js`, and a failure's words are the server's own message. Where the app has a screen the website lacks ("Update the app", the failed check), its words are the server's where it has some.
- **Colours come from `Theme`,** under the names of `public/style.css`. `Theme` holds the dark set only, and `.preferredColorScheme(.dark)` in `SnapAndLogApp` keeps the system's own controls dark to match. The light set comes with the light choice (#226).
- **Write a View, not a ViewModifier or ButtonStyle,** for a shared piece of styling, as `PrimaryButton` is. Under default main-actor isolation, a conformance to a protocol the SDK does not mark main-actor would need an isolated conformance, and the project does not turn on their inference ("Default main-actor isolation" below).

## Sign in with Apple and deleting the account

Issue #51, step 2: the app's half of the routes under "Sign in with Apple" in `docs/accounts-and-sign-in.md` (PR #332). The real sheet is checked only on a phone, through TestFlight; nothing here has shown it.

- **Where it is:**
  - `Features/Auth/SignInView.swift`: the button and the sign-in.
  - `Features/Auth/AppleSignUpView.swift`: "Finish signing up".
  - `Features/Auth/AppleAuthorization.swift`: the sheet behind the `AppleAuthorizing` protocol.
  - `Features/Auth/AppleStandIn.swift`: the Debug build's stand-in.
  - `Features/Auth/AppleButton.swift`: Apple's button.
  - `Features/Auth/AppleAPI.swift`: the two nonce routes.
  - `Features/Settings/DeleteAccountCard.swift`: deleting the account.
  - `Features/Settings/LicencesView.swift`: the licence of GS1's Barcode Syntax Dictionary, in a sheet from Settings' "Acknowledgements and licences". The text is `public/vendor/gs1-syntax-dictionary.LICENSE.txt`, added to the app as a resource by `project.yml` (one copy, the website's), as Apache-2.0 section 4(a) asks of an app carrying the derived table. Tested: `LicencesTests` (screenshots `licences*`).
  - `Features/Settings/RenameCard.swift` and `SettingsAPI.swift`: changing the account's name (#336).
  - In the core package: `Models/Apple.swift`, `AppleSignIn.swift` (the name, the form, the refusals, the way to delete), `AccountRename.swift` (#336) and `SHA256Hex.swift`, tested on Linux with the server's own answers (`AppleAnswers.swift`, `RenameAnswers.swift`).
- **The button shows only when `/api/config` says `apple: true`,** which the server says once `APPLE_CLIENT_ID` is set. A server from before it says nothing, which reads as off.
- **The button is Apple's own, `ASAuthorizationAppleIDButton`, white, titled "Continue with Apple",** as Apple's Human Interface Guidelines ask (#51's research): the system button, one of its three titles used everywhere, a style that stands out on the background, never smaller than another sign-in button, and reachable without scrolling. Its height is at least the Sign in button's 46 points, growing with the text size past that (`AppleButton`); its title is drawn by Apple and stays the same size with larger text (seen at the accessibility size L, 2026-12-08). `AppleSignInTests` checks the size against Sign in and that it can be tapped without scrolling on the simulator's 402-point iPhone 17 at the default text size.
- **Not SwiftUI's `SignInWithAppleButton`:** its request is filled in as it is tapped, with no chance to await anything, so the nonce would have to be fetched before the tap. A nonce lasts 10 minutes, is spent by one try, and is void after the server restarts. So the UIKit button only calls the screen, which asks for a nonce, then shows the sheet through SwiftUI's `AuthorizationController` (`@Environment(\.authorizationController)`, `performRequest`).
- **The flow:** POST /api/apple/nonce; the sheet, its request carrying `AppleNonce.claim` (the nonce's SHA-256 in lower-case hex, `SHA256Hex`, as `nonceClaim` in `server/apple.js`) and asking for the name and email; then POST /api/apple/signin with the identity token, the nonce as it came, and the given name when Apple gave one.
  - A known account is signed in as a password signs one in (`AppModel.signInWithApple`).
  - An Apple account nobody here has opens "Finish signing up". Apple gives the name at the first authorization only, so the sign-in screen keeps it for a sign-up started again.
  - Closing the sheet says nothing. Any other failure of the sheet says "Sign in with Apple did not finish. Try again."
- **"Finish signing up"** is `viewSignup` in `public/app.js`, with its words: the name (suggested from Apple's, and not required: see the next bullet but one), the invite code unless sign-up is open, "I am 18 or older.", the consent in `/api/config`'s own words and version, the three policy links, and "Create account". Never a password and never an email address: Apple's address is only shown. Above "Back to sign-in", a sentence the website's screen lacks tells someone who has an account with a password to go back and sign in with it: an Apple account is not linked to one, so signing up here makes a second, empty account.
  - Each refusal is the server's own sentence (`AppleSignUpRefusal`). An unticked box is sent, and refused in the server's words, as a browser would refuse it before sending.
  - A 409 asks for `/api/config` again: if the consent's wording changed, its new words are shown, the box is unticked, and the screen says so in its own sentence, since the server's says to reload the page. What it says is `ConsentForm.afterConflict`, as on "Before you go on", so a config that cannot be had gets `ConsentForm.wordingNotChecked` too.
  - A 410 (the sign-up ran out after 15 minutes, or is spent) goes back to sign-in, its words under the button, to start again from it.
- **The name may be left empty** (#336, Josh 2026-12-09). Apple gives the name only at the first authorization, so anyone who has signed in to the app before, an App Review tester among them, would meet an empty required field; developers report rejections under guideline 4.0 for asking for a name after Sign in with Apple. So "Create account" goes on with the field empty (`AppleSignUpForm.missing` asks only for the code), a line under the field says the app makes one up, and the server makes it ("Sign in with Apple" in `docs/accounts-and-sign-in.md`). The person changes it in Settings (below). An older build, which requires a name, still works: the server takes a name as before.
- **Changing the name** (`Features/Settings/RenameCard.swift`, with `SettingsAPI.swift`; `nameCard` in `public/app.js`, with its words), in Settings under "Signed in as". It sends PUT /api/me/name with the name, and the password only for an account that has one (`AccountRenameForm`); an empty field sends nothing and puts the cursor in it. A refusal is the server's own sentence, the name typed kept (`AccountRenameRefusal`), the 429 of the account's 3 tries a UTC day included; a wrong password ends nothing. The answer's `user` replaces the account the app holds (`AppModel.update`, as the consent screen's answer does), so "Signed in as" changes at once. `RenameTests` covers both kinds of account.
- **Deleting the account** (`DeleteAccountCard`, Settings' last card, with the website's words). App Review asks for it in any app where an account can be made (guideline 5.1.1(v)). The way is the one the server takes (`AccountDeletion.way`):
  - An account with Apple and no password: an alert says everything is deleted and cannot be undone, then a nonce from POST /api/me/delete/apple/nonce, the sheet, and POST /api/me/delete/apple.
  - An account with a password: the website's second step in the card, the password and "Delete everything for good", which sends DELETE /api/me.
  - Only Google: deleted on the website, which the card links to. An admin: not here.
  - A 409 (the account changed meanwhile, such as a password added on the website) says the server's words and asks for /api/me again, so the card offers the way that works.
  - Deleted: `AppModel.deleteAccount` forgets everything of the account through `forgetAccount()`, the photos on disk too, and sign-in says "Your account was deleted, with everything in it." with the client holding no token.
- **The stand-in for the sheet** (Debug builds only, the whole file under `#if DEBUG`, as `SNAPLOG_TEST_PHOTO` is): the launch environment's `SNAPLOG_TEST_APPLE`, a comma list of what each showing comes to, in turn, the last repeating: `cancel`, `fail`, or a made-up account name such as `pat`, whose token is `fake:pat:<claim>`, the one `fakeApple` in `server/apple.js` takes. `SNAPLOG_TEST_APPLE_NAME` is the given name it hands over with its first sign-in. `AppleAuthorization.current` chooses it only under `#if DEBUG`; a Release build has no path that skips Apple's sheet.
- **The entitlement:** `com.apple.developer.applesignin = ["Default"]` in `ios/SnapAndLog.entitlements`, named by `CODE_SIGN_ENTITLEMENTS` in `project.yml`. It sits outside `SnapAndLog/`, as the Debug Info.plist does. The simulator build is signed to run locally and builds with it. TestFlight's archive is unsigned, so `testflight.yml` signs it ad hoc with the file before export, and checks the App Store-signed app carries it before uploading ("What a run does" under "TestFlight").
- **What a TestFlight build with it needs, both done on 2026-12-08:** Sign in with Apple switched on for the App ID `com.snapandlog.app`, as a primary App ID, by hand at developer.apple.com (without it the export's profile cannot carry the entitlement); and the server's `APPLE_CLIENT_ID` set (`docs/hosting.md`), without which the button never shows. A new App ID that needs the capability needs it switched on the same way: whether `-allowProvisioningUpdates` would do it by itself is not verified.
- **Not checked anywhere yet:** Apple's real sheet; the identity token it gives against the live server; the name and email scopes on a real first authorization; the export keeping the entitlement (`testflight.yml` checks it on the signed app, but no run has reached that check yet).

## Today and the meal editor

A3 and A4 of #31: `viewToday` and `viewMeal` in `public/app.js`, with their words.

- **Where it is:**
  - Core: `Models/Meal.swift` (`DayAnswer`, `DayPlan`, `Meal`, `MealItem`, `MealSaved`), `DaySummary.swift` (the summary card's arithmetic, `TodayDay`, the storage-full notice), `MealDraft.swift` (`MealDraft`, `MealBody`). Tested on Linux in `MealTests.swift`, on the server's own answers in `MealAnswers.swift`.
  - App: `Features/Today/TodayView.swift` and `TodayAPI.swift` (GET /api/days/:day), `Features/Meal/MealEditorView.swift` and `MealAPI.swift` (PUT or POST /api/meals, DELETE /api/meals/:id), `Shared/SlotChooser.swift` (the parts of the day, shared with the Log screen).
  - Tests: `SnapAndLogUITests/TodayTests.swift`, on `Fixtures/today-answers` and `Fixtures/today-signed-in`.
- **Today:** back and forward a day at a time, never past today, and "Back to today"; the day's calories against its goal, the macros and the protein line; the storage-full notice; the four parts of the day and "Earlier entries", each meal with its photo (`MealThumb`); pull to refresh; "Nothing logged for this day."; a failed load with "Try again". "Log a food", and the heading of a part of the day, push the Log screen (`TodayView.Route.log`) with the day shown and that part, or nil ("Log a food" below).
- **Navigation:** Today's `NavigationStack(path:)` holds the screens over it, as `TodayView.Route`: none, the Log screen, "Scan a barcode" over the Log screen (`.barcode`), or the editor (`.meal(draft)`). The Log screen, and the scan screen over it, open the editor in their place (`path = [.meal(draft)]`), so Back from the editor is Today, as on the page.
- **Not here yet:** "Use up the N left", the line about a calculated goal, the admins' warnings, the AI notice, and in the editor "Ask the AI again", "Log this again in a different amount" and the admins' comparison of models.
- **The editor** is one view over a `MealDraft`: a new meal's photo (`meal-photo`, from its data URL; a saved meal's through `MealThumb`), the part of the day, the name, the note, and each food's name, portion, grams and four numbers, with the totals kept up to date at the foot. Save sends `MealDraft.body()`, PUT for a draft with an `id`, POST without. A refusal is the server's own words (`APIError.message(for:)`), above Save; 507, 413 and 429 carry the server's words as any refusal does, as `api()` shows them.
- **"Delete meal" asks first, where the website does not.** A `confirmationDialog` says "Delete this meal?" and "It cannot be undone." (the page's words for the account's deletion), with Delete in the destructive role and Cancel; nothing is sent until Delete. It is attached to the button: iOS 26 shows it as a popover pointing at the view it is attached to, without its Cancel, and a tap outside it cancels. Why: on a phone, Delete sits just under Save, and a mis-tap loses the meal and its photo for good. A deliberate difference from the website, decided by the coordinator of #31 on 2026-12-08; Josh may overturn it. Tested: `TodayTests.testDeletingAMeal` (screenshot `meal-delete-confirm`).
- **The totals card is pinned to the foot on the page's own colour** (a bottom `safeAreaInset` with an opaque background down through the home indicator's strip), so the last food scrolls fully above it and nothing shows around it.

**The rules later screens follow:**

- **A day is asked for as `Days.localDay`, and an answer for a day no longer shown is dropped.** Why: the server never works out the day (CLAUDE.md), and a slow answer for the day just left must not be drawn on the next.
- **Today loads the day again whenever the screens over it close (the Log screen or the editor), saved, deleted or not,** as the page's `go("today")` does. Why: the editor works on a copy, so Today must not patch its list by hand; the server's answer is the truth. A screen that changes a day's meals ends by closing back to Today (`path = []`).
- **Back in the foreground, every time, the day shown is asked for again.** On a new day, a Today left on today moves to the new today and one left on another day stays on it (`TodayDay.onReturn`). Why: a phone left on Today overnight would otherwise log the morning's breakfast to yesterday, and the person may have changed the day on the website or another phone meanwhile.
  - "Back in the foreground" is from `.background` only, not from `.inactive` (a glance at the app switcher or Control Center), so a launch asks for nothing more.
  - **The day is fresh only once a load asked for after the last return is answered** (`TodayFreshness` in the core, tested on Linux in `MealTests.swift`). A return while a load is out makes Today load again when that load is answered, so two quick returns end in two loads.
  - **A meal tapped before that answer comes opens once it has, on the fresh copy, once, and only if Today is still on screen** (not covered by the Log screen or the editor, nor behind another tab); a meal gone from it opens nothing. "Log a food", another day and a failed load forget the tap. Why: saving the copy shown before the return writes its old foods over a newer edit, or over a newer meal that took its id; and a meal that opened over the Log screen the person had moved on to would take its place.
    - "Still on screen" is read when the answer comes, from state the app sets: the tab selected (`AppTab`, the `TabView`'s selection in `RootView`) is Today, and nothing is pushed over it (`path` is empty). It is not kept with `onAppear` and `onDisappear`, since Apple does not document when those are called around tabs and a trip to the background.
    - Tested: `TodayTests.testComingBackLoadsTheDayAgainAndOpensTheFreshCopy`, with the stand-in's day answers held back (`delayed(by:)`): a return, a tap, a second return, and the meal opens once, after the second load; then a tap followed by "Log a food", and a tap followed by the Settings tab, which open nothing. Each tap follows a request the app sent after it came back, so the app is known to have taken the return before the tap lands.
  - An editor already open when the app comes back keeps the copy it opened with, as a website tab does.
- **Numbers are typed as text and read when used, by `MealDraft.number`,** the page's `num`, with one difference: a lone comma is the decimal point. Why: the decimal keyboard types a comma in a region that writes decimals with one, and `num` would read "12,5" as 0. The page's weight field already reads the comma so (`weightInGrams`).
- **A whole number on screen is rounded half up (`Numbers.round`) before it is formatted,** and grouped ("1,196") only where the page uses `toLocaleString`: the calories and goal on the summary card and a group's total. A meal's own calories and the macros are written without grouping, as the page writes them. Why: Swift's formatter rounds half to even, so 0.5 would read 0 where the page reads 1.
- **Delete is hidden while the keyboard is up.** Why: at the foot of the editor it sits just above the keyboard, where a thumb reaching for the keyboard lands; the confirmation is a second guard, not a reason to show it.
- **What scrolls up past the top of a page goes under a strip of the page's colour,** from the top of the screen down to where the page begins (the top `safeAreaInset` in `Page`, so every screen has it). On a screen with a navigation bar it lies under the bar's title and Back; on one without, under the clock. Why: iOS 26's bars are see-through, and the screenshots after a scroll showed a meal's photo under the Log screen's title, the foods under "Edit meal", and on Today the day's calories under the clock (the review of #326). Seen fixed in `log-scrolled-photo`.
- **A screen pushed from a tab that has its own actions at the foot hides the tab bar** (`.toolbar(.hidden, for: .tabBar)`, as the editor does). Why: iOS 26's floating tab bar sat just under the totals and Save, crowding the foods.
- **Each meal card is `meal-<id>`, a food's name field `food-<n>-name`, the editor's name field `meal-title`** (accessibility identifiers), for the UI tests.

**An unsaved meal** is a `MealDraft` with no id, made by the screen that leads to the editor: `MealDraft(estimate:...)` or `MealDraft.numbers(...)` ("Log a food" below). The heading is then "Check the estimate" or "New meal", Save is "Save meal" and POSTs, and there is no Delete. `weightNote` says when the foods' grams differ from the weight given.

**Only on a phone:** the refresh on coming back on a new day (the simulator's clock cannot be moved in a UI test); how the decimal keyboard and the comma behave in a region that writes decimals with one; the pull to refresh's feel; the editor with a large text size.

## Leaving a screen with something to lose

- **Back asks before it throws away what cannot be had again** (`MealDraft.discardQuestion(opened:)`, tested on Linux in `MealTests.swift`). The website's Back asks nothing; on a phone, iOS 26's swipe back from anywhere on a scrolling page is easy to make by mistake.
  - An unsaved estimate always asks, "Discard this estimate?", changed or not: it cost an AI use.
  - A new meal from Numbers asks, "Discard this meal?", once anything differs from how it opened; with nothing typed, Back leaves at once.
  - A saved meal asks, "Discard your changes?", once it has changes not saved; with none, Back leaves at once.
  - The question is an `.alert` with "Discard" (destructive), which leaves, and "Keep editing", which stays. A food added and removed again, or a change typed and undone, leaves nothing to lose.
- **How it is done:** SwiftUI's `NavigationStack` has no way to ask before Back or a swipe leaves a screen (Apple documents none; `navigationBarBackButtonHidden` only hides the button). So while there is something to lose, the editor hides the system's Back, puts its own in the same place (`chevron.backward`, labelled "Back") that asks, and turns both swipes off with `SwipeBackLock` (`Shared/SwipeBackLock.swift`).
  - The two swipes are `UINavigationController`'s `interactivePopGestureRecognizer` (from the leading edge) and, new in iOS 26, `interactiveContentPopGestureRecognizer` (from anywhere in the content, "in cases that are not covered by" the first, Apple's reference). `SwipeBackLock` sets `isEnabled` on both, on the navigation controller its screen is in, and turns them back on when the lock lifts, when its screen goes and when it is removed. Apple documents no link between hiding the Back button and either swipe; forum reports say hiding it stops the edge swipe, and say nothing of the content swipe, so the lock does not rely on it.
  - While "Saving…", "Deleting…" or "Estimating your meal…" shows, neither Back nor a swipe leaves the screen (the editor and the Log screen hold both while `busy`).
  - Tested: `TodayTests.testLeavingAnEditedMealAsksFirst` (both swipes go back from an unedited meal, which also shows the test's swipes are ones iOS acts on; neither leaves once it is edited; screenshot `meal-discard-changes`), `LogTests.testAPhotoAndWordsAreEstimatedAndSaved` (no swipe leaves while estimating or from the estimate; screenshot `log-discard-estimate`), `LogTests.testNoUsesLeftTodayThenNumbers` ("Discard this meal?").
  - Not covered: VoiceOver's escape gesture (two fingers drawing a Z) still goes back without asking.

## Switching apps while a request is out

- **An estimate, a save and a delete ask iOS for time to finish** (and a scanned food's "Yes, that is what I have" and "Add it to today"), if the person switches apps or locks the phone while they are out: `withTimeInTheBackground` (`Shared/BackgroundTime.swift`) begins a background task (`UIApplication.beginBackgroundTask(withName:expirationHandler:)`) before the request and ends it when the request ends, however it ends. Its expiration handler ends the task too. Why: without it iOS suspends the app a few seconds after it leaves the screen, the answer is lost, and trying again spends a second AI use or saves the meal twice.
  - Apple's rules for it (UIKit reference and "Extending your app's background execution time", read 2026-12-08): begin it before the work, not when the app is already leaving; balance every begin with an end, or the system kills the app; the handler (typed `@MainActor @Sendable`) is called before the time runs out, and also when the system cannot give the time at all.
  - **What it does not guarantee.** Apple's DTS notes "UIApplication Background Task Notes" (developer forums thread 85066, revised 2023): "On current systems you can expect about 30 seconds", "the amount of time you actually get depends on the state of the system", and "The system does not guarantee _any_ background task execution time"; the time is the app's, not each task's. An AI call can take up to 125 s (Cloudflare's limit, "Talking to the server"), so it can outlast it: when the time is up the task ends, the app is suspended, and the request may then fail as "No connection to the server." though the server answered it and counted the use (a free AI call that times out still costs a use). Do not read `backgroundTimeRemaining` to decide anything: Apple calls basing behaviour on it "the number two cause of background task problems on iOS".
  - A new request whose answer would be costly to lose goes through it too: `try await withTimeInTheBackground("…") { try await model.api.… }`.
  - Only on a phone: how long iOS gives in practice, and what the request does when the time runs out. The simulator's tests do not leave the app in the background long enough to see it.

## Log a food

A5 of #31: `viewCompose` and `sendToAi` in `public/app.js`, with their words, and the editor they lead to.

- **Where it is:**
  - Core: `Models/Estimate.swift` (`EstimateRequest`, `EstimateAnswer`, `Estimate`, `Comparison`, and `MealDraft(estimate:day:slot:thumb:note:weightG:)`, the port of `draftFromEstimate`, and `MealDraft.numbers`), `LogFood.swift` (what the screen offers, the two notices, `AIAllowance.isOut` and `outText`, `FoodWeight.fieldLine` and the unit kept), `MealDraft.ComparisonLink`. Tested on Linux in `LogFoodTests.swift`, on the server's own answers in `LogAnswers.swift`.
  - App: `Features/Log/LogFoodView.swift` and `LogAPI.swift` (POST /api/analyze).
  - Tests: `SnapAndLogUITests/LogTests.swift`, on `Fixtures/log-answers`; `SnapAndLogTests/AppModelTests.swift` for the photos at launch.
- **The screen:** the part of the day (from a part's "+ Add", or the clock's, `Slots.slotForTime`); the photo, through `PhotoPicker`, shown whole once chosen, with "Change photo" and "Remove" under it, as on the page; before a photo, the page's dashed target, the whole of it one button, which asks "Take a photo" or "Choose a photo" (a confirmation dialog, standing in for the chooser Safari shows for the page's file input) or opens the library at once on a phone with no camera. Two buttons side by side, "Choose a photo" and "Take a photo", were tried first and did not fit a phone set to larger text: do not go back to them; the words; the weight with its unit and the line "= 399.73 g will be sent" or why not; "Estimate with AI" and what is left (`left_text`) at the foot; "Or without the AI" and Numbers.
  - The unit is kept on the phone (`UserDefaults`, `FoodWeight.unitKey`), as the page keeps it in the browser.
  - "Estimate with AI" is never greyed out: with neither a photo nor words it sends nothing and puts the cursor in the words; a weight that is not one is said above the button.
- **The estimate:** POST /api/analyze with `{"image": <forAI data URL or null>, "note": <the words as typed>, "weight_g": <grams, only when given>}` (`EstimateRequest`), with the AI's wait of 130 s.
  - No day goes with it: the server has no such field. The day goes with the meal, and is the one Today showed, not the clock's: logging from yesterday logs to yesterday.
  - While it is out, `BusyOverlay` says "Estimating your meal…", Back is hidden and the swipe back is off (`SwipeBackLock`), so it cannot be sent twice; and iOS is asked to keep the app running until the answer comes ("Switching apps while a request is out").
  - A refusal (400, 403 for an address not confirmed, 422, 429, 503) is shown in the server's words above the button, with the photo, words and weight kept.
  - After any answer the client's `.aiUseAnswered` has the model ask for /api/me again when the account has an allowance, so what is left is the server's.
  - Then the editor takes the Log screen's place, "Check the estimate", with the photo's small copy shown; Save POSTs it and closes back to Today, which loads the day again.
- **`MealDraft(estimate:...)` saves as the website saves:** with a photo, `source: .photo` and `thumb` the small copy's data URL (at most 300,000 characters); with words alone, `source: .manual` and `thumb: null`, as the page's `source: image ? "photo" : "manual"` (the app has a photo's small copy exactly when it has the AI's).
  - The title is the AI's, or "" when it saw no food; the foods are the AI's, with a weight not above 0 made null (`grams > 0 ? grams : null`), or one blank food when there are none.
  - The note is the words, trimmed; `weightG` is the grams sent, for `weightNote`.
  - For example, words alone: `MealDraft(estimate: answer, day: "2026-12-08", slot: "breakfast", thumb: nil, note: "two scrambled eggs on toast", weightG: nil)` saves `{"day":"2026-12-08","source":"manual","thumb":null,...}`; with a photo, pass `thumb: photo.thumbnail.dataURL` and it saves `"source":"photo","thumb":"data:image/jpeg;base64,..."`.
- **An admin's estimate carries `comparison`** (`{id, results: [...]}`, `results[0]` the usual model's, whose estimate is the main one). The app decodes its `id` and each result's `model` (`Comparison`), and nothing else of it.
  - Save then sends `comparison_id` and `picked_model` = `results[0].model`, what the website sends when the admin picks no other model: the server links the comparison to the meal and records the usual model as picked. Only on a new meal.
  - Without the two fields the server saves the meal all the same (201) and leaves the comparison unlinked (`meal_id` null); captured from the real server, 2026-12-08.
  - Not carried: the comparison screen (each model's estimate, time and cost side by side, and picking another).
- **The notices** (`LogFood.ai(for:)`), shown where the photo and words would be, with Numbers kept:
  - `ai_needs_email`: "The AI is not on for this account yet", worded from /api/config's `mail` and `google` (asked for only then), as `aiLockedNotice` is.
  - No use left (`left` 0, `shared_out` or `paused`): "No AI uses left for now" and the server's `out_text`, its `{date}` written from `renews_at` in the phone's time ("December 31 at 7:00 PM", as `localWhen`).
  - The page's "Go to Settings" is left out: the app's Settings has no email address or Google account yet.
  - The line under both is "Meanwhile you can log by barcode or by typing the numbers." (`LogFood.meanwhile`): the website's "Meanwhile you can log by barcode, by typing the numbers, or by logging a past meal again." with only what the app can do. A past meal goes back with Again, not built yet. **When Again is built, put the website's sentence back** (and its tests in `LogFoodTests.swift` and `LogTests.swift`).
- **Numbers** opens the editor on `MealDraft.numbers(day:slot:note:)`: "New meal", one blank food, the words as its note, no photo.
- **The day the meal will be saved to is said whenever it is not the phone's today:** "Saving to Monday, December 7" at the top of the Log screen and of a new meal's editor (`LogFood.dayToName`, the date written by the app; `SavingToDay`). The phone's today is looked at again each time the app comes to the front.
  - Why: the Log screen keeps the day Today showed when "Log a food" was pressed. Opened before midnight and used the next morning, it saves to yesterday while Today has moved on to the new day, and the meal looks lost. The website does the same (`draftFromEstimate` and the other routes save to `state.day`, which only the day arrows move, and nothing moves on a return), so the app keeps the day, as a port should, and says it. The website says nothing; that difference is on purpose.
  - It is also said when the person chose another day on purpose (logging from yesterday), which does no harm.
  - Tested: `TodayTests.testADayOverItsGoal` (screenshot `log-saving-to-yesterday`); `LogTests.testTheEmptyLogScreen` (none on today).
- **Barcode and Numbers sit side by side under "Or without the AI",** in the page's order (its `.routes` row, which on a phone puts its four buttons two by two), and one under the other when the row does not fit (`ViewThatFits`); at AccessibilityL they still fit in a row (screenshot `log-routes-accessibility-l`). The weight field and its unit menu stack at the accessibility text sizes (`isAccessibilitySize`, as the amount row does), `testTheWeightRowInLargerText` (#365). Barcode opens "Scan a barcode" over the Log screen with its part of the day ("Scan a barcode" below). Back from it is the Log screen, with its photo and words kept.
- **Not here yet:** Label, Again, the comparison screen, and "Use up the N left".

**The rules later screens follow:**

- **A new way to log (Label, Again) is a button on the Log screen that ends in `openEditor(draft)`,** which puts the editor in the Log screen's place. A way with screens of its own pushes them over the Log screen as a `TodayView.Route`, as Barcode does, and ends the same way, which puts the editor in place of all of them; or, when it saves the meal itself, as the amount screen does, by emptying the path (`BarcodeView`'s `onAdded`), which is Today. Why: Back from the editor is then Today, and Today loads the day when the path empties.
- **An estimate's photo is sent as `forAI` and kept as `thumbnail`** ("Photos" below); the thumbnail is shown in the editor from its data URL, since it is not on the server until Save.

**Only on a phone:** the camera (its permission prompt, a photo taken, "camera off"), and the photo library's own picker (the tests use `SNAPLOG_TEST_PHOTO`); the real AI's time to answer; the units menu with VoiceOver; the keyboard's Done bar on a small phone; a Log screen left open overnight saying "Saving to" yesterday the next morning (the simulator's clock cannot be moved); switching apps while an estimate is out ("Switching apps while a request is out").

## Scan a barcode

A6b, A7b and C4 of #31: `viewScan`, the camera loop of `startCamera`, `lookUpBarcode`, `viewQuestion`, `viewProduct` and `viewProductEdit` in `public/app.js`, with their words. Barcode on the Log screen opens it. A code the camera reads, or the number typed under the barcode, is looked up, and the screen shows where the answer leads, in its own place, as the page does: the amount screen, which adds the food to the day; "Is this your food?", whose Yes keeps the answer and leads to the amount screen; or a barcode no food database knows, whose screen is a stand-in until C3 (the label screen).

- **Where it is:**
  - Core: `BarcodeScan.swift` (the codes asked for, `Watch`, the notes, `CameraProblem`, the typed number, the request's path), `BarcodeLookup.swift` (`BarcodeAnswer`, `BarcodeOutcome`, `BarcodeNotKnown`, `BarcodeScreens`, and the question's Yes, `BarcodeKeep` and `BarcodeKept`) `ProductAmount.swift` (the amount screen's words, its field, and the meal Add sends) and `ProductEdit.swift` ("Fix the numbers": the form, what Safari checks of it, the body it PUTs, and the serving guess's path), with the arithmetic in `Serving.swift`. Tested on Linux in `BarcodeScanTests.swift`, against `BarcodeAnswers.swift`: the server's answers, printed from `createApp` asked as the app asks, and the page's own words and camera loop, printed by Node running `viewScan`, `viewProduct`, `viewQuestion`, `viewLabel` and `startCamera` on stand-ins. The amount screen and the question's answers are tested in `ProductAmountTests.swift`, against `AmountAnswers.swift`: the server's answers to Yes and to Add, and `viewProduct` and `viewQuestion` run in Node through a run of typing, unit changes and Add, with the bodies the page sent. "Fix the numbers" and the guess are tested in `ProductEditTests.swift`, against `ProductEditAnswers.swift`: the server's answers to the PUT and the guess, and `viewProduct`, `viewProductEdit` and `askServingGuess` run in Node through opening the form from each kind of product, saving, the page's refusals and the screen after; and 2,000 seeded forms opened and saved by both, pinned as digests in `ServingTests.swift`. What one code holds stays in `ScanCodes` and `GS1`.
  - App: `Features/Barcode/BarcodeView.swift` (the screen, and the question's Yes and No), `BarcodeScanner.swift` (VisionKit's scanner), `ProductAmountView.swift` (the amount screen, and the AI's guess), `ProductEditView.swift` ("Fix the numbers", a sheet over it), `ProductEditAPI.swift` (PUT /api/foods/barcode/:code, POST /api/foods/barcode/:code/serving-guess), `BarcodeOutcomeViews.swift` (the question, a barcode nobody knows, and the product's card), `BarcodeAPI.swift` (GET /api/foods/barcode/:code, POST /api/foods/barcode/:code/keep) and `ScanStandIn.swift` (Debug only: the UI tests' camera). `TodayView.Route.barcode` pushes the screen over the Log screen.
  - Tests: `SnapAndLogUITests/BarcodeTests.swift`, on `Fixtures/barcode-answers`, with the account and the day of `log-answers` answered in code. `testTypingANumber` (no camera; nothing typed; a short number; a 400 and a 507 under the number; the busy screen holding Back and both swipes; a product, on the amount screen), `testWhereEachAnswerLeads` (a barcode nobody knows, one weighed in the store, a store's own number, a lookup the limit stopped, the question and its No, Numbers), `testHowMuchYouAte` (a product with no serving, once the AI has none; peanut butter typed, changed to grams and ounces, emptied, refused for a full day, then added), `testIsThisYourFood` (Yes refused, then kept and added), `testTheCamerasCodes` (the stand-in camera: a web link, "Use the camera again" after a refusal, a case, then a grocery barcode beside a QR Code), `testTheCameraStopsInTheBackground` (the home button and back: the camera starts again and its frames play from the first). `SnapAndLogUITests/ProductExtrasTests.swift`, on `Fixtures/product-answers` then `barcode-answers`: `testTheAIsGuessThenTypeTheServingSize` (the AI asked, its guess, "Type the serving size", the busy screen holding Back, the screen after), `testTheseNumbersAreWrong` (a number field selecting what it holds, Back keeping nothing, empty calories, 950 refused, the server's 429, then saved, with the servings' new weight).
- **The screen:** the camera's picture, 4:3 and rounded, dimmed but for the page's aiming box; the line under it (identifier `scan-note`); "Use the camera again" when the camera is off and this device can scan; "Or type the number under the barcode" (`scan-typed`, the number pad) with "Look it up"; a refusal under them.
  - The camera starts with the screen: "Starting the camera…", then "Hold the barcode inside the box." once the scanner is looking. iOS asks for the camera the first time, with the purpose string in `project.yml`.
  - Every 250 ms the codes in view are looked at (`BarcodeScan.Watch`, the page's `tick`): a grocery barcode first, then a product number in another code (a GS1 Digital Link in a QR Code, a DataBar, a Data Matrix). A code with no product number (a web link, a case, food sold by weight, text) is said once, and the hint comes back two seconds after it leaves. A code found gives a tap (`sensoryFeedback(.impact)`, the page's `navigator.vibrate(60)`).
  - A typed number: nothing typed puts the cursor in the field; anything but 8 to 14 digits is said (`ScanCodes.typedNumberError`) with the camera still looking; otherwise it is looked up. The field keeps at most 20 UTF-16 units, as `maxlength="20"`.
  - A lookup stops the camera and covers the screen with "Looking up the barcode…"; Back and both swipes are held (`SwipeBackLock`). It does not ask iOS for time in the background ("Switching apps while a request is out"): the GET is cheap to send again.
  - The camera stops when the app goes to the background and starts again when it comes back to this screen, as the page's `visibilitychange` does (`testTheCameraStopsInTheBackground`).
- **Where each answer leads** (`BarcodeOutcome`), drawn in this screen's place; Back from any of them is the Log screen:

  | Answer | Title | What it shows (the label screen's part a stand-in until C3) |
  | --- | --- | --- |
  | 200 with `product` | "Scanned food" | The page's top card (`ProductCard`: the name and brand, whose numbers they are, the warning on numbers nobody has checked, the numbers per 100 g, the credit with its links, the barcode); then the amount screen (below). |
  | 200 with `question` (a store's own number a food database knows) | "Is this your food?" | The page's line and card (whose list it is, the name and brand, per 100 g, the credit); then "Yes, that is what I have", "No, it is something else", and "Yes keeps these numbers for you alone, for the next time you scan this barcode." Yes POSTs /api/foods/barcode/:code/keep with the answer's `offer`, behind "Saving…", and opens the amount screen on the copy the server sends back; a refusal (409 for an answer gone, changed or already kept; 429 past the 2,000 products an account keeps; 507) is said above Yes in the server's words. No opens "The store's own barcode" with the page's reason, "This barcode is a store's own number, and another store can use the same number for a different food. So the food database's answer is for someone else's food." |
  | 404 | "New product", or "The store's own barcode" when `store_barcode` is set | "No food database knows barcode X.", or the server's words for a store's number; "Reading a nutrition label is not in the app yet. Meanwhile you can log it by typing the numbers." and Numbers; for a store's number, the page's "No label? Estimate it from a photo instead", which goes back to the Log screen. |
  | 429 or 503 with `label: true` | "New product" | "Barcode X could not be looked up just now.", the server's words in the warning colour without their clause on photographing the label, the same words and Numbers, and "No label? Estimate it from a photo instead". |
  | Any other refusal (400 for a wrong check digit, 507, a 429 or 503 without `label`, no connection) | stays "Scan a barcode" | The server's words under the number, with the camera off and "Use the camera again". |

  Numbers opens the editor on `MealDraft.numbers(day:slot:note: "")`, with the Log screen's day and part of the day, in place of the Log screen and this one, so Back from it is Today.
- **The amount screen** (`ProductAmountView`; `viewProduct` under its top card), titled "Scanned food":
  - "How much you ate" (`amount-field`, the decimal pad) and "Counted in" (a menu, `amount-unit`: Servings, the label's own unit such as Tbsp or Cups, Grams or Millilitres, Ounces or Fluid ounces, each where it is known), side by side, and one under the other at the accessibility text sizes; what one of the unit weighs ("1 serving is 32 g"); the calories, large, with "64 g. Protein 14.1 g, carbs 14.1 g, fat 32 g." under them, or "Enter how much you ate." with no amount; the part of the day; "Add it to today" ("yesterday", or a date such as "Mon, Dec 7").
  - It starts at 1 serving, or empty and in grams when no serving is known, with the line "No serving size is known for this product, so there is no amount to start from. Type how much you ate, or give the serving size from the package." (`ProductAmount.servingLine`). A serving the AI guessed says so: "This serving size is the AI's guess, not what is printed: 1 cup. Check it against the package, or give the real one."
  - **The AI's guess:** a product a food database gave with no serving, not yet asked about (`Serving.asksForGuess`), has the AI asked for its usual serving as the screen opens, as the page's `askServingGuess`: POST /api/foods/barcode/:code/serving-guess, with nothing over the screen and the line "No serving size is known for this product. Asking the AI for the usual one…" meanwhile. The server holds it to its own limits and gives up after 8 seconds (`docs/ai-calls.md`, `docs/barcodes-and-food-data.md`). A guess starts an amount still empty at one serving of it (`Serving.afterGuess`); no guess, a refusal or a failure leaves the screen as it was and says nothing, as on the page. It is asked once each time the screen opens. As on the page, it does not load the account's uses left again.
  - **"Type the serving size"**, a wide button under the serving line whenever the line shows (no serving, a guess, or the AI being asked), and **"These numbers are wrong"**, a link under the card for a product with a barcode, open **"Fix the numbers"** (`ProductEditView`, the page's `viewProductEdit`) as a sheet over the screen, with "Back". In the page's words (`ProductEditForm`): its opening line, Name, Brand, "Measured in" (Grams, Millilitres), "In 100 g:" ("In 100 ml:"), kcal, Protein g, Carbs g, Fat g, "One serving (g)", "As printed" with "e.g. 2 tbsp (32g)", and "Save my numbers". It is filled as the page's `openEdit` fills it: the product's numbers, its serving in grams, and no serving for a guess. A number field selects what it holds when it gets the cursor.
  - Save checks first what Safari checks (`ProductEditForm.check`): the name or a number left empty sends nothing and takes the cursor; a number Safari refuses (below 0, or not a number) is said in Safari's words, with the cursor in it. Then the page's own check on the numbers together (`per100Problem`), in its words, such as "That is 950 calories in 100 g, more than any food has. Check the calories and the serving size." Then PUT /api/foods/barcode/:code with the page's body (`ProductEditBody`: `name`, `brand`, `unit`, the four numbers in 100 g, `serving_g` null unless above 0, `serving_text`, and `source`, "label" for the person's own label read and "edit" otherwise), behind "Saving…", with iOS asked for time to finish; Back and the swipe down are held meanwhile. A refusal (400, a 429 past the products an account holds, 507) is said in the form, in the server's words, and the form stays as typed.
  - Saved, the form closes and the screen shows the person's own numbers ("Numbers from your own correction of Open Food Facts."), with the amount as the page's `afterServingChange` leaves it (`Serving.afterServingChange`, from the product the form was for): grams and ounces stay as typed, servings stay and the note says what they weigh now ("The serving is now 30 g, so 2 servings is 60 g."), and a serving given starts an empty amount at 1.
  - The field selects what it holds when it gets the cursor, as the page's `onfocus: select()` does, so a "2" typed replaces the "1" (`TextField(text:selection:)`, iOS 18). The totals follow each keystroke. A change of unit converts the amount and keeps its grams (`Serving.switchUnit`): 2 servings of peanut butter become 64 grams, then 2.258 ounces.
  - Add POSTs /api/meals as the page does (`ProductAmount.body`): `{"day", "slot", "source": "manual", "title": <the product's name>, "note": "", "items": [one food: its name, a portion such as "3 oz (85 g)", grams (null for a product in millilitres), calories, protein_g, carbs_g, fat_g]}`, behind "Saving…", with iOS asked for time to finish. Then the screen closes back to Today, which loads the day again. A refusal (400, a full day or account, 507) is said above the part of the day, in the server's words, and the screen stays as it was.
  - The day is the Log screen's, the one Today showed; the part of the day starts as the Log screen's.

**The rules later units follow:**

- **C3 replaces the part of `BarcodeNotKnownView` after its opening with the label screen.** It is given the barcode, the store's kind and reason, and the server's words when the databases were not asked. No on the question reaches it as a store's own number with the page's reason (`BarcodeNotKnown.notTheirs`), as the page's `no` calls `showLabel` with `{kind, why}`. `ProductCard`, `ProductName` and `FoodCredit` stay. Why: the screen, the camera and the routing are done, and each later unit changes one view.
- **When C3 lands,** the notes take back "or photograph its Nutrition Facts label" (`BarcodeScan.noProductNote` gives way to `ScanCodes.noProductNote`). The opening of a barcode nobody knows takes back its sentence on photographing the label (`viewLabel`'s first paragraph, kept whole in `BarcodePage` in `BarcodeAnswers.swift`), and the server's limit words take back their clause (`notAskedLine` gives way to `notAskedBecause`). The amount screen gets "Photograph the label" beside "Type the serving size", for a product with a barcode.
- **C3's "Photograph the label" under the camera follows the page's code, not its comment.** It shows once any watch has set `Watch.labelOffer` (a code with no product number that is not a case), and stays until the person leaves the scan screen, with the camera on or off. The page resets `s.labelOffer` only in `startScan`; "Use the camera again" and a return from the background call `startCamera`, which keeps it. So the app keeps the offer in `BarcodeView`, set when the watch sets it and not reset when the camera starts again (each start makes a new `Watch`). The page's comment on the line that sets it says "it stays until the camera starts again", which its code does not do; which of the two the website should do is Josh's call, and the app follows the code until he decides.
- **A product saved from the amount screen goes through `took(_:before:)` in `ProductAmountView`,** which applies `Serving.afterServingChange` from the product as it was before. "Fix the numbers" hands it its answer that way, and C3's label read, saved from this screen, hands it its answer the same way, as the page's label read ends in `afterServingChange` too. "Check the numbers again", which C3 shows under the card for a food with no barcode, goes where the comment in `ProductAmountView` marks.
- **The camera's stand-in, `SNAPLOG_TEST_SCAN`** (Debug only, `ScanStandIn.swift`; `LaunchSetting.scan` in the UI tests): a JSON array of frames, each an array of `[symbology, text]` pairs, the symbology as `BarcodeScan.Symbology` names it, such as `[[["qr","https://example.com/menu"]],[["ean13","0051500255162"]]]`. With it set the screen takes the camera to be there and allowed, and from each start of the camera shows each frame for 2 s, then nothing. Without it the simulator has no camera, and the screen says "No camera was found. Type the number instead." Why: the simulator has no camera, and the loop's choices are the part worth testing.
- **A new kind of code goes in `BarcodeScan.Symbology` and in its `vision` switch in `BarcodeScanner.swift` together,** with the page's format name for it. Why: Apple documents no raw strings for `VNBarcodeSymbology`, so the switch is what ties the two, and a wrong name does not compile.

**What was read of Apple's documentation** (the DocC JSON behind developer.apple.com, 2026-12-09):

- `DataScannerViewController`: its `init(recognizedDataTypes:qualityLevel:recognizesMultipleItems:isHighFrameRateTrackingEnabled:isPinchToZoomEnabled:isGuidanceEnabled:isHighlightingEnabled:)`; `RecognizedDataType.barcode(symbologies:)`; `startScanning()` throws; `stopScanning()`; `isSupported` (an A12 Bionic or later, false in visionOS) and `isAvailable` (the person allowed the camera and nothing restricts it).
- `DataScannerViewControllerDelegate`: `didAdd`, `didUpdate` and `didRemove` each hand over `allItems`; `becameUnavailableWithError` with `ScanningUnavailable` (`.cameraRestricted`, `.unsupported`). All on the main actor.
- `RecognizedItem.barcode` with `payloadStringValue` and `observation.symbology`; the constants of `VNBarcodeSymbology`, which has no UPC-A.
- SwiftUI's `SensoryFeedback.impact`.
- Apple's "How to download iOS 26" lists iPhone 11 and iPhone SE (2nd generation) as the oldest iPhones on iOS 26, both A13.

**Where the app differs from the page, and why** (decided in A6b; Josh may overturn each):

- **VisionKit reads the codes, with no second scanner.** The page reads video frames with the browser's `BarcodeDetector` or the vendored reader. VisionKit needs an A12 Bionic or later, and every iPhone on iOS 26 has an A13 or later. Where `isSupported` is false, the screen says "This device cannot read barcodes with its camera. Type the number instead.", and typing works.
- **No "Loading the barcode reader…":** VisionKit has no reader to load.
- **The codes asked for are the page's, less two.** Vision has no UPC-A, which it reads as an EAN-13; `readScannedCode` takes the 12 or 13 digits either way. Of the Interleaved 2 of 5 codes, only ITF-14 is asked for, the one ITF `readScannedCode` says anything about (a case's barcode).
- **The scanner's own guidance and highlighting are off,** and `recognizesMultipleItems` is on. The line under the camera says what to do, in the page's words, and the screen chooses among the codes in view as the page does. With it off, VisionKit hands over only the item nearest its point of interest.
- **The notes leave out "or photograph its Nutrition Facts label", and there is no "Photograph the label" button,** until C3: the app cannot read a label yet.
- **The camera turned off or restricted** says "The camera is turned off for Snap and Log. Turn it on in Settings, under Privacy & Security, Camera, or type the number instead.", the photo camera's words, where the page names the browser's settings. A scanner that would not start says the page's "The camera would not start. Type the number instead."; one that stopped says the page's "The barcode reader stopped working. Type the number instead." The page's "Another app is using the camera" has no case here: VisionKit reports no such error.
- **"Use the camera again" is not offered on a device that can never scan** (no camera, or VisionKit unable to scan). The page offers it wherever the browser has a camera API.
- **The server's limit words** (429 or 503 with `label`) are shown without their clause on photographing the label, which the app cannot do until C3: "That is a lot of barcodes in a minute. Wait a minute, or photograph the nutrition label instead." is "That is a lot of barcodes in a minute. Wait a minute." (`BarcodeNotKnown.notAskedLine`, a test for each of the five). A server sentence the cut does not know is shown as it comes.

**Where the amount screen and the question differ from the page, and why** (decided by Claude in A7b; Josh may overturn each):

- **A lone comma typed in the amount is the decimal point,** so "1,5" is 1.5 servings, where the page's field gives no amount for it. Why: the decimal pad types a comma on a phone set to a region that writes decimals with one, and every number the app reads takes it so.
- **"1." typed in the amount is 1,** as it is in the numbers of "Fix the numbers" (decided in C4). The decimal pad types it, and Safari reads it so too: WebKit's `Locale::convertFromLocalizedNumber` (`PlatformLocale.cpp`, read 2026-12-19) drops a point at the end of a text of two characters or more. The HTML standard's rule for a number field gives no value for it, so a browser that follows the rule to the letter gives no amount. The page's field was not tried in Safari by hand.
- **"Add it" is never greyed out.** With no amount it sends nothing and puts the cursor in the field, where the page disables the button. Why: the app's rule for every required field; a greyed-out button does not say what is missing.
- **Yes and "Add it" ask iOS for time to finish** if the person switches apps. Why: tried again after a lost answer, Yes is refused as already done and Add puts the food on the day twice.
- **The part of the day chosen on the amount screen stays there.** On the page `state.slot` is one for every screen, so a part chosen there is the Log screen's after Back. Why: in the app each screen holds its own, and Back from the amount screen is the Log screen as it was left.
- **Back from the amount screen asks nothing,** as on the page: an amount is cheap to type again.
- **What the app cannot do yet is left out, not offered:** the limit words' clause above, and the buttons C3 brings ("Photograph the label", "Check the numbers again").

**Where "Fix the numbers" and the guess differ from the page, and why** (decided by Claude in C4; Josh may overturn each):

- **"Fix the numbers" is a sheet over the amount screen,** where the page draws it in the screen's place. Its leaving button is "Back", without the page's "‹". Back, or a swipe down, closes it and keeps nothing typed, as the page's Back does; while the numbers are saved, neither is offered. Why: the scan screen's title, its Back and its busy screen stay as they are, and the sheet's own busy screen holds its exits.
- **Safari's words for a number it refuses are said in the form's error line,** with the cursor in that field, where Safari shows them in a bubble on the field. The page's own check on the numbers takes the cursor from every field, as the page's form drawn again does.

**Only on a phone:** the simulator has no camera, so nothing the camera reads has been seen. Scan, on an iPhone:

- a UPC-A (12 digits, most US groceries): what Vision hands over (12 digits, or 13 with a leading 0) and that it is looked up;
- an EAN-13 and an EAN-8;
- a UPC-E (small packages): Vision's digits, and that it is looked up as its UPC-A;
- a deli or bakery label starting with 2 (weighed in the store), and a store's own number;
- a QR Code holding a GS1 Digital Link, and a QR Code holding a plain web link (its note);
- a case's ITF-14 (its note);
- a GS1 DataBar (produce stickers, fresh meat) and a Data Matrix: how Vision writes their element strings (with or without the `]e0` or `]d2` symbology identifier, and the group separator), and that the product number is read;
- two barcodes in view at once: the grocery barcode chosen;
- the camera's first prompt; "Don't Allow", then the turned-off line; the camera turned on in Settings, then "Use the camera again";
- the scanner starting (the hint), its picture filling the 4:3 box under the aiming box, and pinch to zoom;
- the app sent to the background while scanning and brought back: the camera starts again;
- the tap felt when a code is found;
- the screen at the larger text sizes, and with VoiceOver;
- on the amount screen: the field selecting its "1" when tapped, with VoiceOver too; the decimal pad's comma on a phone set to a region that writes decimals with one (Germany, France), "1,5" giving 1.5 servings; the unit menu with VoiceOver; switching apps while Yes or "Add it" is out;
- the AI's guess on a real network, which can take up to 8 seconds, landing while the person types an amount or has "Fix the numbers" open;
- "Fix the numbers": the sheet's look and its swipe down, held while saving; the decimal pad over its error line and Save; each number selecting what it holds when tapped; the four numbers side by side at the larger text sizes; switching apps while the numbers are saved.

## Weight

A8, C5 and C6 of #31: `viewWeight`, `logRow`, `leadCard`, `roadCard`, `editPanel`, `weightChart` and `weighInLog` in `public/app.js`, with their words: log a weigh-in, the lead card, the road to the goal and the special dates and sizes behind its Edit, the chart, and the weigh-in log.

- **Where it is:**
  - Core: `Models/Weights.swift` (`WeightsAnswer`, `WeighIn`, `WeightSummary`, `WeighInBody`) and `WeightLog.swift` (`WeighInRow`, the top row's checks and its day; `WeighInLog`, the log's words; `WeightChart`, the chart's points). Tested on Linux in `WeightTests.swift`, on the server's own answers in `WeightAnswers.swift`. The road: `Models/Road.swift` (`Road`) and `WeightRoad.swift` (`RoadLead`, `RoadBar`, `RoadCard`), tested in `RoadTests.swift` on `RoadAnswers.swift`. The editor behind Edit: `RoadEditor.swift` (`RoadEditor`, `SpecialDateForm`, `SpecialDateEntry`, `USHolidays`, `SizeKind`, `SizeForm`, `RoadEditRefusal`), with the answers' sizes and dates in `Models/Weights.swift` and the number fields' check in `NumberField` (`WeightLog.swift`), tested in `RoadEditorTests.swift` on `EditorAnswers.swift`.
  - App: `Features/Weight/WeightView.swift`, `WeightRoadView.swift` (`RoadLeadCard`, `RoadBarView`, `RoadCardView`, and `FoldButton`, the page's `foldButton`, which the weigh-in log uses too), `WeightEditorView.swift` (`RoadEditorView`, the editor, and `WeightField`, the screen's one focus), `WeightChartView.swift` and `WeightAPI.swift` (GET /api/weights?today=, PUT and DELETE /api/weights/:day, POST /api/special-dates, PUT and DELETE /api/special-dates/:id, PUT and DELETE /api/waist and /api/shirt). The tab sits between Today and Settings, behind the consent gate.
  - Tests: `SnapAndLogUITests/WeightTests.swift`, on `Fixtures/weight-answers`, reached from Today's empty day in `today-answers`. `testTheRoadToTheGoal` and `testTheLeadCardsOtherFaces` are the road's, on `weights-road-*.json`; the second selects the Weight tab again for each answer, so five states cost one launch. `testSpecialDates` and `testSizes` are the editor's, each one launch through a run of saves, refusals and removes answered in turn. The road's answers keep the days they were printed with, so the tests work out "Was due", "Today" and the year from the date of the run (`ahead`, `dateWord`, `roadWord`). `testSavingToAPickedDay` runs the app in `Pacific/Kiritimati` (UTC+14, `TZ` in the launch environment), steps the calendar back a month with its "Previous Month" button, picks the 15th, and checks the row's word and that the PUT goes to that day, each worked out in that zone by the app's rules; `dayCell` finds a day's button by the month and day as the phone writes them ("November 15"), since Apple does not document the calendar's labels. Why a fixed day of last month: yesterday is in another month on every 1st and, on January 1, in another year, where the row writes a date with its year instead of "Yesterday". Why Kiritimati: the simulator runs in UTC, where a day worked out in UTC instead of the phone's zone would pass.
- **One selection of the tab starts the screen once, which `started` in `WeightView` holds it to.** Without it, selecting the tab again ran the `onChange(of: tab, initial: true)` action twice in a row and asked for the weigh-ins twice (seen in the simulator, Xcode 26.6, 2026-12-09; the first selection ran it once). Which of the two runs is the `initial` one is not established. `testTheLeadCardsOtherFaces` counts the requests.
- **Switching to the tab from another starts the screen again,** as `go("weight")` does: the row on today with no weight, the road's two folds and the log closed, nothing said, and the weigh-ins asked for. `WeightView` watches the `TabView`'s selection (`AppTab.weight`), not `onAppear`, for the reason Today does. Tapping the Weight tab while it is already shown does not change the selection, so it starts nothing again: the row, the log and what is said stay as they were. The website's Weight button runs `go("weight")` on every tap, so there a second tap empties the row and closes the log.
- **The weight is checked as Safari checks the page's `<input type="number" min="20" max="1500" step="0.1" required>`,** before anything is sent, in WebKit's order (not a number, below 20, above 1500, off the step of 0.1 from 20) and in WebKit's own words, which end with no full stop: "Value must be greater than or equal to 20" (`WeighInRow.check`, which is `NumberField.weight.check`; `NumberField`'s comment names the WebKit files). Why: those are the words the website's user sees on an iPhone, and the server's own refusal of the same weight is worded for developers (`weight_lb: Too small: expected number to be >=20`).
  - What is typed is first read as Safari reads it for the page's English (`NumberField.fromVisible`, WebKit's `convertFromLocalizedNumber`): spaces around it, a leading "+" and a point at the end are dropped, so " +150. " is 150 in both, and a number with an exponent ("1e2") is left as typed.
  - Two differences on purpose: nothing typed sends nothing and puts the cursor in the field, as every required field in the app does, where Safari says "Fill out this field"; and a lone comma is the decimal point, as in every number the app reads, so "181,6" is 181.6 (and "1,500" is 1.5, too small).
  - On the website a comma goes another way. Since WebKit's commit 6c84234e57 (2025-08-13), Safari drops a comma typed or pasted into a number field whose language writes decimals with a point, as the page's "en" does (`NumberInputType::handleBeforeTextInsertedEvent`). So there "181,6" becomes 1816 ("Value must be less than or equal to 1500"), and "1,500" becomes 1500 and is saved. A WebKit without that commit keeps the comma and says "Enter a number". Which iOS release first carries the commit is unverified; read from WebKit's source, not run. Checking it on an iPhone, and the website's fix, is #357.
- **The day is a word ("Today", "Yesterday", "Wed, Dec 2", with the year when it is not this year's) that opens a calendar,** a graphical `DatePicker` in a popover (`.presentationCompactAdaptation(.popover)`), from Jan 1, 2000 to today. A day picked becomes the row's and closes it. Save checks the day again against the phone's date at that moment, in the page's words (`WeighInRow.badDay`).
- **Save puts up "Saving…"; Delete, Remove and the loads put up nothing,** as `run("Saving…")` and `run("")` do. Change asks nothing, as on the page. One save, delete or remove is out at a time.
- **Delete asks first, where the website does not:** a `confirmationDialog`, "Delete the weigh-in for Yesterday, 185.3 lb?" (`WeighInLog.deleteQuestion`: the entry's day as the log writes it, and its weight) and "It cannot be undone.", with Delete in the destructive role and Cancel, as the meal editor asks before "Delete meal"; nothing is sent until Delete. It hangs from the whole entry, since Delete is drawn in both of the entry's layouts. On iOS 26 it is a popover with no Cancel, which can cover the entry above the one it is about, so its title names the weigh-in; a tap outside it cancels. Why: Delete sits a thumb's width from Change, sends at once and cannot be undone, and a weight from weeks ago is seldom one the person can type in again. Decided by the manager of #31 on 2026-12-09; Josh may overturn it. Tested: `WeightTests.testTheLogOpen` (screenshot `weight-delete-confirm`).
- **After a save or a delete the log is loaded again;** the screen never patches the list itself. A save also starts the row again on today. The log stays open.
- **What the top row says is every failure on the screen but the editor's,** as the page's `state.error` is: a refusal, a failed load, a failed delete. The editor's are said in it, as the page's are ("The editor behind Edit" below). Before the first answer the screen says "Loading…", and a failed first load adds "Try again" where the log would be. The website says "No weights logged yet." then; the app says it only once the server has.
- **Back in the foreground the weigh-ins are asked for again,** and a row left on today moves to the new today (`TodayDay.onReturn`), as Today does. The website does neither.
- **The chart is drawn with `Path` from `WeightChart`'s points, not with Swift Charts.** Why: the page's scale is ported exactly and tested on Linux against Node running the page's own `weightChart`: from the lowest point to the highest, 8 in from each edge of a 300 by 120 box, and across by each day's local midnight, so a day with a change of clocks is an hour longer or shorter. Swift Charts would choose its own axes and padding. The box is stretched to the card's width at 120 points high with each line keeping its width, as the page's `preserveAspectRatio="none"` and `non-scaling-stroke` do. VoiceOver reads it as one image with the page's `aria-label`.
- **The server works out the road; the app only draws it,** as the page does. `road` in GET /api/weights is `roadToGoal` in `server/plan.js`, from the day the app asks with (`?today=`). The app does no arithmetic on it beyond the page's: the gap in the average's sentence, how far the goal weight is above the average while gaining, and percentages to two places for the bar.
  - `RoadLead`, `RoadBar` and `RoadCard` hold every word and every choice (which rows are passed, ahead or the goal; the first four ahead; where the next milestone's label is anchored), so they are tested on Linux. Their expected words were read from Node running the page's own `leadCard`, `roadBar`, `roadCard` and `roadRow` on the same answers, with `h()` building a plain tree.
  - A day is written by the app (`written` in `WeightRoadView.swift`), since a phone and Linux write a date differently; the core says only whether its year is written (`RoadCard.showsYear`: when it is not in today's).
  - **A road this version cannot read is kept apart from the rest of the answer** (`WeightsAnswer.roadUnreadable`): a new `kind` of row, a new `state`, or a `road` that is not an object. There is then no lead card, and the road's card says "This version of the app cannot show your road. Update the app to see it." (`RoadCard.unreadable`, the app's own words) beside its Edit; the weigh-ins, the chart and the editor show as ever. Why: the road is one part of the screen, and failing the whole answer on it would hide the weigh-ins too. So a new kind or state in `roadToGoal` does not by itself need `MIN_APP_VERSION` raised; raise it when the app should not be used without the change. An app built before C6 still fails the whole answer on it. Anything else wrong with the answer fails the whole of it, as before. Tested on Linux (`aRoadThisVersionCannotReadIsKeptApart`) and at the end of `testTheLeadCardsOtherFaces`, on `weights-several.json` with its road's state changed to "paused" (screenshot `weight-road-unreadable`).
  - **The road is written against the day its answer was asked for** (`answerDay` in `WeightView`), not against the phone's date when it is drawn: the server worked out "Was due", "Today" and the rest for that day, and the screen's date can move on before the next answer comes.
- **"Set a goal weight" is a line that sends the person to the website,** "Set a goal weight in Settings on the website, at snapandlog.com.", where the page has a button that opens Settings at the goal weight. Why: the app's Settings has no calorie goal yet (A9). An account that cannot sign in on the website (no password and no Google: one made with Sign in with Apple alone) is told "The app cannot set a goal weight yet." instead (`onWebsite` in `WeightView`; `testNoGoalWeightOnAnAppleOnlyAccount`). When A9 lands, make it the page's button for everyone. The road's note "Choose a weekly pace above zero in Settings to see dates." keeps the page's words, and is true of the app only from A9.
- **The editor behind Edit** (`editPanel`): Edit in the road's head, which VoiceOver reads as "Edit your special dates and sizes", puts the editor in the road card's place; Done puts the road back, with every form closed and nothing said; selecting the tab again does the same (`go("weight")`). While nothing has been added (no special date, no waist, no shirt) and there is a road, its last note is "Add your own dates, such as a holiday or a trip, and your clothing sizes, with Edit." (`RoadEditor.nothingAdded`).
  - The words, the lists and every check are in the core (`RoadEditor`, `SpecialDateForm`, `SpecialDateEntry`, `SizeKind`, `SizeForm`), tested on Linux against Node running the page's own `editPanel`, `dateEntry`, `dateFormView` and `sizeEntry` on the server's answers (`EditorAnswers.swift`, printed by `createApp` in memory with the app's headers). The app writes the dates: a date that repeats as "Dec 25, every year" (`monthDay` in `WeightRoadView.swift`), any other as the road writes a day.
  - **Save checks the form as Safari checks the page's, then sends.** A date: the name, then the day, are `required`; nothing typed in the name puts the cursor there, and no day opens the calendar. A day before the field's first (2000-01-01, or 1900-01-01 with "Repeats every year" ticked) or after 2100-12-31 is refused in WebKit's words, "Value must be greater than or equal to 2000-01-01", which only a day picked while the box was ticked and kept after unticking it can reach. A name of spaces is sent, as Safari sends it, and the server's "Give the date a name." comes back. A size: the waist as `NumberField.waist` (20 to 100 in steps of 0.5), the shirt's "Choose" refused in WebKit's words, "Select an item in the list", then the weight as the top row's. Where Safari shows its words in a bubble at the field, the app says them in the form's error line, where the server's refusals go, and puts the cursor in the field when it has one.
  - The name is cut at 60 UTF-16 units as it is typed, as the page's `maxlength="60"` does (`SpecialDateForm.limited`), and is shown as plain text (`Text(verbatim:)`).
  - **The day is a word that opens a calendar,** as the top row's does, from the field's first day to 2100-12-31. It says "Choose a day" (the app's words: the page's field is the browser's own date field) until the calendar is first opened, which puts today in: the graphical calendar always has a day chosen, and a tap on the chosen day changes nothing, so today could not be picked otherwise. Decided by Claude (C6); Josh may overturn it.
  - **"Add a date" offers the next four US holidays** (`USHolidays`, the page's `US_HOLIDAYS` and `holidaySuggestions`, worked out from the phone's date, names already used left out), as buttons that only fill the form; Change offers none. Ported as pure code and tested on Linux: `test/road.test.js`'s cases, a table of 27 todays read from Node running the page's functions, every holiday from 1900 to 2200 against a digest of the page's output, and the moving ones from 2000 to 2100 checked again with Foundation's calendar and Gauss's Easter.
  - **Saved, the form closes and the answer is asked for again;** the editor never patches its lists. A refusal is said in the form, which keeps what was typed. A 404 to a date's save (the date was removed meanwhile, in another tab or on another phone) closes the form, says the server's words over the editor and asks again. Remove sends at once with nothing over the screen; a refusal is said over the editor; the answer is asked for again either way. What is said over the editor stays until Done or Edit, as the page's `ui.editError` does.
  - **Remove asks nothing, as on the page, where a weigh-in's Delete asks first.** Why: a date or a size is typed again in seconds; an old weigh-in seldom can be. Decided by Claude (C6); Josh may overturn it.
  - A size's form opens with the size given and its weight, or for a new one with no size and the 7-day average as the weight (`SizeForm(kind:answer:)`). A lone comma in the waist is the decimal point, as in every number the app reads.
  - **A form shown while an optional holds it gets its binding from `openForm` (`WeightEditorView.swift`), never from `Binding($optional)`.** That binding force-unwraps, and SwiftUI reads the form's view once more after a save has set the optional to nil: the app stopped in `BindingOperations.ForceUnwrapping.get` on the first save of a date and of a size (crash reports of the simulator run of 2026-12-09, iOS 26.5). `openForm` reads the form as last drawn once it is gone, and writes nothing then.
- **The bar is one image to VoiceOver,** with the page's `aria-label` (`RoadBar.spoken`); "Start 248 lb" and "Goal 198 lb" under it are part of it, so a UI test cannot find them as texts. The label over the next tick is placed by an alignment guide: its middle at the tick, or its start or end there when the tick is in the first or last 15% of the bar.
- **A row's name and weight are two texts and its day a third;** the next row's name is one text, "Next Pants size 43". A special date's name is shown as plain text (`Text(verbatim:)`), never as Markdown.
- **Accessibility identifiers, for the UI tests:** `weigh-in-day`, `weigh-in-weight`, `weigh-in-log` and `weight-chart` (a fold says "Expanded" or "Collapsed" as its value, the page's `aria-expanded`); for the road, `road-big` (the lead card's number with its unit), `road-bar`, `road-set-goal-weight`, `road-passed` (the fold), `road-show-all` and `road-edit`; in the editor, `road-edit-done`, `holiday-0` and on, `date-name`, `date-day`, `date-yearly`, `date-cancel`, `waist-size`, `waist-weight`, `waist-cancel`, `shirt-size` (the menu, which iOS may not keep it on), `shirt-weight` and `shirt-cancel`. Each weigh-in's buttons carry the page's labels, "Change the weight for 2026-12-08" and "Delete weight for 2026-12-08", and so do the editor's: "Change Christmas Day", "Remove your waist size".

**Only on a phone:** the road with VoiceOver, row by row; the lead card and the bar's label at the accessibility text sizes; the editor with VoiceOver and at the accessibility text sizes (the holidays two to a line, an entry's buttons under its words, a size form's two fields stacked); the shirt menu with VoiceOver; the date calendar from 1900; the decimal keyboard's comma in a region that writes decimals with one; the calendar's feel, and VoiceOver in it; the top row at the accessibility text sizes, where it stacks; a row left on today moving to the new today on a return (the simulator's clock cannot be moved).

## Photos

Choosing, taking, shrinking and loading meal photos (F5 of #31). Today and the meal editor show each meal's photo with `MealThumb`; the Log a food screen uses the rest.

- **Where it is:**
  - Core: `Photos.swift` (`Photo`, `PhotoProblem`: sizes, the data URL, the server's checks, `thumbURL`), `JPEG.swift` (`JPEG.withoutMetadata`), `JavaScriptURIEncode.swift`.
  - App: `Networking/PhotoShrink.swift`, `Networking/PhotoLoader.swift`, `Shared/PhotoPicker.swift` (with `PhotoCamera`), `Shared/PhotoMealThumb.swift` (`MealThumb`), and `Shared/PhotoTestImage.swift`, which is Debug only.
  - Tests: `PhotosTests.swift`, `JPEGTests.swift`, `JavaScriptURIEncodeTests.swift` and `APIClientBodyTests.swift` on Linux; `SnapAndLogTests/PhotoShrinkTests.swift` and `SnapAndLogTests/PhotoLoaderTests.swift` in the simulator.

### The rules a screen follows

- **Every photo that leaves the phone goes through `PhotoShrink`**, or through `PhotoPicker`, which uses it. Never send a file from the library or the camera, or a `UIImage.jpegData`, as it comes.
  - Why: `PhotoShrink` makes the website's two JPEGs, and it is what takes out where the photo was taken. An iPhone photo's file records the time and the camera, and where it was taken when the Camera app may use the location.
  - A meal: `forAI.dataURL` is `image` on `/api/analyze`; `thumbnail.dataURL` is `thumb` on `POST` and `PUT /api/meals`.
  - A label: `forAI.dataURL` is `label` or `front` on `/api/foods/label`; the page makes only that one for a label. The server reads at most 8 MiB of body, so two label photos must stay under it together; `Photo.problem(aiPhoto:)` checks one photo.
- **A meal photo's address is built only by `Photo.thumbURL(id:thumbV:)`, and fetched only by `PhotoLoader`.** `MealThumb` does both for a list.
  - Why: a meal's id is given out again once the meal is deleted, so an address of the id alone can name another person's photo. The tag names one photo, which is also what lets the cache keep it for good (`docs/meals-photos-export.md`, "Photos").
  - `theAppBuildsAPhotosAddressInOnePlace` in `PhotosTests.swift` fails on any other line of the app's code that holds "/thumb", as `test/api.test.js` does for the page. It runs with the package's tests, so a change to the app target alone does not run it.
- **`PhotoLoader.clear()` is called in one place, `AppModel.forgetAccount()`.** That runs at sign-out (whatever the server answers), on `.sessionEnded`, when the account is deleted (`AppModel.deleteAccount`), and when an account begins, as "The app's frame" says, with one exception: the check at launch keeps them when the token it checked is the one an earlier launch kept (`APIClient.checkSignIn()` gives `sameAsEarlierLaunch`, from `TokenStore.outlivesTheLaunch`). "Sign out everywhere", when it is built, must end through it too. Do not call `clear()` anywhere else, and do not add a way to forget an account that skips `forgetAccount()`.
  - Why: the photos are on disk and outlive the session, and the next person to sign in on the phone must not find the last one's. `docs/accounts-and-sign-in.md` asks this of the app.
  - `clear()` takes effect when it returns, from the main actor, with nothing awaited: it raises a count at once, and the loader empties memory and disk before it does anything else. A photo asked for before it is kept nowhere and handed to nobody (`CancellationError`).
  - A photo for an account the client has let go of while it was on its way is thrown away by the client itself (`StaleAnswer`, "Talking to the server"), so the loader never sees it.
  - So the copies on disk last from one launch to the next while the same sign-in holds, and are emptied at sign-out, when a session ends, at every sign-in (to the same account or another), and at a launch whose token is new to it (a Debug build's `SNAPLOG_TOKEN`, `LaunchTokenStore`). Why the launch may keep them: a token names one account, and every way to another account (sign-out, a 401, a sign-in) empties them first. The privacy policy draft says so; change it with this.
  - Tested: the four `checkSignIn` tests in `APIClientTests.swift` on Linux; `AppModelTests` in the simulator (kept with a kept token, emptied with a launch's own token, at a sign-in and at sign-out).
  - Tested: `aPhotoForAnAccountSignedOutWhileItWasOutIsThrownAway` and `aFourOhOneToAPhotoEndsTheSessionAsAnyRequestsDoes` on Linux; `PhotoLoaderTests` in the simulator, which compiles `PhotoLoader.swift` into `SnapAndLogTests`.
- **One `PhotoLoader` for the app:** `AppModel.photos`, made with `api`, and given to every view at the root (`.environment(\.photoLoader, model.photos)` in `SnapAndLogApp`). Without one, `MealThumb` shows its plain tile.

### What `PhotoShrink` does

- **The same JPEGs as the website.** 1568 pixels on the longest edge at quality 0.85 for the AI, and 320 at 0.7 for the thumbnail. Each side is rounded as `toJpeg` rounds it (`Photo.pixelSize`, tested against the page's own function). A photo is never made larger.
  - On an iPhone the website's JPEGs come from the same encoder: WebKit's canvas writes JPEG with ImageIO's `CGImageDestination`, setting `kCGImageDestinationLossyCompressionQuality` to the quality asked for (`Source/WebCore/platform/graphics/cg/ImageUtilitiesCG.cpp`, read 2026-12-08). Chrome and Firefox on a computer use other encoders, so the same quality number gives other bytes there.
- **Upright, by the photo's EXIF orientation.** ImageIO turns the picture as it decodes it (`kCGImageSourceCreateThumbnailWithTransform`), and the sizes are worked out from the turned size, as `createImageBitmap(file, { imageOrientation: "from-image" })` gives it to the page.
- **Drawn in sRGB on black.** A transparent part comes out black, as a canvas's JPEG does.
- **Never decoded whole.** A 48-megapixel photo is decoded straight to the AI's size (`CGImageSourceCreateThumbnailAtIndex`), and both JPEGs are drawn from that. It runs off the main actor (`@concurrent`).
- **The server's limits are checked before sending,** in the server's words (`Photo.problem`), so a refusal reads the same from the phone as from the server.
- **How the output is known to carry no location, and no other metadata:**
  1. The pixels are drawn into a new bitmap, so nothing from the file comes with them but the picture.
  2. ImageIO's JPEG then goes through `JPEG.withoutMetadata`. It keeps only what draws the picture: the start, a JFIF header with no thumbnail, Adobe's colour marker, the tables, the frame, the scans and the end. Everything else goes: EXIF and XMP (APP1), ICC profiles and MPF (APP2), IPTC (APP13), every other APPn, comments, and anything after the end. `JPEGTests.swift` pins it on hand-built files. Do not drop this step because step 1 seems enough: ImageIO writes an EXIF block (APP1: colour space and size) and an APP13 of its own even for a picture drawn in code (`testWhatImageIOWritesBeforeItIsCleaned` prints them; seen in the simulator, Xcode 26.6, 2026-12-08).
  3. `PhotoShrinkTests` starts from `PhotoTestImage`, a JPEG with orientation 6, a GPS location, an EXIF time and a TIFF camera name. It checks the two outputs' sizes and that they are upright. It checks there is no APP1 to APP13, APP15 or comment segment, by walking the bytes itself. It checks ImageIO finds no GPS, EXIF, TIFF or IPTC block.
- **Where the app's words differ from the page's:**
  - "This phone could not open that photo." for the page's "This browser could not open that photo.": in the app it is the phone that opens it.
  - Two buttons, "Choose a photo" and "Take a photo", for the page's one "Take or choose a photo", which lets the browser offer both.
  - "The camera is turned off for Snap and Log. …" when the camera is denied: a browser handles that itself.

### Choosing and taking

- **Choosing needs no permission.** `PhotosPicker` is the system's photo picker, which runs in its own process and gives the app only the photo picked. Apple, WWDC22 "What's new in the Photos picker" (the session that introduces `PhotosPicker`): "The picker runs out of process, so your app doesn't need to request any library access to use it." So there is no `NSPhotoLibraryUsageDescription`. `preferredItemEncoding: .current` takes the photo as it is kept, HEIC or JPEG, without converting it first.
- **Taking** uses `UIImagePickerController`, shown only where `isSourceTypeAvailable(.camera)`. The simulator has none. A photo just taken is written as a JPEG at full quality, with its orientation, and shrunk as a file is.
- **The camera's purpose string** is `INFOPLIST_KEY_NSCameraUsageDescription` in `ios/project.yml`. Guideline 5.1.1(ii) asks it to say plainly and completely what the camera is for. It names meals, labels and barcodes, the AI's maker, Anthropic, and what is kept. The barcode scanner (A6b) will use the same camera permission. Change the string when what the camera is used for changes.
- **`SNAPLOG_TEST_PHOTO=1`** in a Debug build's launch environment makes "Choose a photo" hand back `PhotoTestImage` at once, for the UI tests: the simulator in CI cannot drive the system's picker reliably. `PhotoTestImage` is a picture drawn in code, 2000 by 1500 in four coloured quarters, not a bundled file. The whole file is inside `#if DEBUG`, so a Release build holds neither it nor the flag. With the flag on, the target asks "Take a photo" or "Choose a photo" though the simulator has no camera, so the tests see what a phone shows; "Take a photo" then does nothing. `-UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityL` as launch arguments (`launchApp(arguments:)`) runs a test in larger text, as `testThePhotoAreaInLargerText` does: the first phone the app ran on was set so, and rows that fit at the default size did not fit there.

### Loading: `PhotoLoader` and `MealThumb`

- `PhotoLoader` is an actor. It fetches `/api/meals/<id>/thumb?v=<tag>` through `APIClient.sendForBody`, which is `send`'s own path: the request carries the token and the version, a 401 ends the session, and a late answer is thrown away, as for any request.
- It keeps each photo in memory (`NSCache`, 32 MB) and on disk, keyed by the tagged address. An address without a tag is fetched and kept nowhere, since the server answers it `no-cache`. Two views asking for one photo at once share one request.
- On disk: `Library/Caches/MealPhotos`, one file per address, named by the address's SHA-256. Apple's File System Programming Guide: the contents of Caches "are not backed up by iTunes or iCloud", and iOS may empty it when the phone is short of space, never while the app runs. The folder is also marked excluded from backup. The files are written with `completeFileProtectionUntilFirstUserAuthentication`, as the Keychain token is kept.
- `MealThumb(path:)` shows one, 64 points square, rounded by 10, as `.meal img` in `public/style.css`, or at `size:`. Hidden from VoiceOver, as the page's `alt=""` is. Today's cards use it at 64; the editor at 120, filled and cropped square, where the page shows the whole photo (`.preview`, 60% of the screen's height at most).

### Only on a phone

- The camera: its permission prompt, the "camera off" message, and a photo taken.
- A real library photo: a 48-megapixel HEIC, an HDR photo, a Live Photo, a photo still in iCloud with no connection. Their orientation and colour, and the time and memory shrinking takes.
- Whether ImageIO reports a HEIC's orientation as `PhotoShrink` expects. If it ever disagrees with the turned picture about which side is longer, `PhotoShrink` goes by the picture.

## Use up the N left: the split

C2a of #31: the arithmetic and the words of the page's "Use up what's left" (`useUpSplit`, the pins block and `viewFinish` in `public/app.js`; what the page does is in `docs/meals-photos-export.md`, "Use up the N left"). Core only. The screen, and the lookup, recent lookups, barcode and label that fill it, are C2b's.

- **Where it is:** `UseUp.swift` (`UseUp.split`, `UseUp.typed`), `UseUpScreen.swift` (`UseUp.Several`, `UseUp.One`, `UseUp.offered`, `UseUp.button`, the words), `JavaScriptMath.swift` (`JS.mathMin`, `JS.mathMax`). Tested on Linux in `UseUpTests.swift` (the cases of `test/analyze.test.js`, and the walks of `test/use-up-page.test.js` driven a key at a time) and `UseUpDigestTests.swift`.
- **Proved against the page by digests:** `Scripts/use-up-digests.mjs` runs the page's own `useUpSplit` and pins block on seeded inputs: the six seeded tests of `test/analyze.test.js` (which check only that each answer keeps the rules), odd inputs (zeros of both signs, NaN, infinities, pins out of range), and walks over two to four foods. It writes out every answer, the unrounded grams and the weights and pins after each step included, and prints a digest per block for the Swift test to pin. So a port that adds the same numbers in another order fails. Run it after a change to the page's split or pins.
- **How the screen uses it:**
  - Today offers the button when `UseUp.offered(left:)` is not nil, worded `UseUp.button(left:)` with the number written with grouping. "Calories to use" starts as `JS.string` of that number.
  - Every function takes `kcalToUse`, the text of "Calories to use" as it is now, read as the page's `num` reads it ("" and "abc" are 0). The screen passes `Numbers.withPoint(text)`, for it and for each grams field's text, so a lone comma is the decimal point, as in every number the app reads.
  - Several foods: `UseUp.Several(title:foods:weights:)` from a lookup's answer, the title `title`, or `name` when it has none; each food its name, its calories, protein, carbs and fat per 100 g, and `unit_plural` and `unit_g`; the weights its foods' `share`s through `Numbers.num`. Every change is one call: `type(i, text)` at each key in food `i`'s grams field, `leave()` when that field loses the cursor, `keep(i)` on Keep (the cursor may still be in a field: `keep` leaves it), `slide(to:)` while the slider is dragged. After each, draw `shown(kcalToUse:)`: a row's `field` is nil while its field has the cursor, which then keeps what was typed. Set the slider to `sliderAt(kcalToUse:current:)` after every change but a drag. The slider and its words are there only for two foods (`slider`).
  - One food (a lookup of one, a barcode's product, a label typed in): `UseUp.One`, whose three fields hold what is typed. Food name is the name; Calories is `JS.string` of the calories in Grams, which is "100" for a lookup's numbers per 100 g. Draw the grams with `ofName`, then `detail(answer, calories:)` with the calories written with grouping, or `UseUp.One.noAnswer` with no answer.
  - Add saves `items(kcalToUse:)` (each food at 1 g or more, from the answer the screen shows) titled `Several.title` trimmed or `One.title`, with `source` "manual", `note` "", and the lookup's `lookup_id`, which `MealBody` does not carry yet: C2b adds it. `canAdd` says whether there is anything to save; the page greys Add out otherwise.
  - The page writes some numbers with `toLocaleString`: a card's grams and calories, the unused calories, Today's button. Here they are numbers, for the app to write with grouping.
- **Where the core differs from the page,** decided by Claude in C2a (Josh may overturn each):
  - `type` and `keep` given an index that is not a food's do nothing. The page is never asked for one.
  - `Several` drops a weight past its last food, and `typing` is nil, not -1, when no field has the cursor.
  - The page's `useUpSplit` also takes one pin as an object; `UseUp.split` takes a list.

## Default main-actor isolation in the app target

- `SWIFT_DEFAULT_ACTOR_ISOLATION: MainActor` is set on the `SnapAndLog` target only, as in a new Xcode 26 project. The name and value are from Apple's build settings reference ("Default Actor Isolation"). It cuts the Swift 6 concurrency errors in screen code, which only a macOS run finds.
  - The UI test target and the core package keep the default, nonisolated.
  - A build setting XcodeGen passes on is not checked by name, by XcodeGen or by Xcode. A misspelt one does nothing and warns nowhere. To see it working, look for `-default-isolation MainActor` in the compile lines of the "Build the app and its UI test" step.
- **What must say `nonisolated`:** a type in the app target that has to run off the main actor, such as the networking types. Swift does not make a type main-actor if its declaration conforms to a `Sendable` protocol, which `HTTPTransport` and `TokenStore` are (SE-0466). The networking types say `nonisolated` anyway, so that this does not hang on that rule.
- The methods of an `extension APIClient` in the app target are isolated to the client's actor, not the main actor: an actor's members take its isolation.
- **A value type in the app target that conforms to `Equatable`, `Hashable` or another protocol the SDK does not mark main-actor says `nonisolated`,** as `AppModel.Phase` and `Theme` do. Without it the type is main-actor, and so is its `==`. SE-0470 gives the error: "main-actor-isolated static function '==' cannot satisfy non-isolated requirement 'Equatable.=='". The proposal's way round, inferring an isolated conformance, needs the `InferIsolatedConformances` feature, which `project.yml` does not turn on.

## The Linux job: `.github/workflows/ios-core.yml`

- **When it runs:** a pull request or a push to `main` that touches `ios/Packages/**` or the workflow file, and by hand (`workflow_dispatch`).
- **What it runs:** `swift test` in `ios/Packages/SnapLogCore` on `ubuntu-latest`, in the official image `swift:6.3.3-noble`, pinned by digest. The first run took 51 s (2026-12-08): one billed Linux minute, 0.006 USD.
- **Its Swift is Xcode's:** Swift 6.3.3, the Swift in Xcode 26.6, which `ios.yml` builds with. Swift.org's "Announcing Swift 6.3.3" says "Xcode 26.6 contains Swift 6.3.3"; the "Select Xcode" step of `ios.yml` prints what Xcode has.
- **What a Linux pass does not prove:** Linux has the open-source Foundation and its own time zone data, so iOS can differ where those do; formatting above all, which is why it stays in the app. `ios.yml` compiles the package for iOS but runs none of its tests.
- **Iterate here, not on macOS.** Every push to a pull request that touches `ios/` runs the macOS job. For work in the package, push a branch with no pull request yet, run `gh workflow run ios-core.yml --ref <branch>` and read `gh run list --workflow ios-core.yml --branch <branch>`; open the pull request once it is green. `workflow_dispatch` works once this workflow is on `main`.
- **To update the image,** when `ios.yml` moves to another Xcode, and only then: a newer Swift on its own would test the package with a Swift the app is not built with.
  1. Read the Swift version in the "Select Xcode" step of a macOS run.
  2. `curl -s https://hub.docker.com/v2/repositories/library/swift/tags/<version>-noble` (for example `6.3.3-noble`) and take the top-level `digest`, the one for every platform, not one under `images`.
  3. Set the tag and the digest in `image:`, and the version in its comment.

## The workflow: `.github/workflows/ios.yml`

- **When it runs:** a push to `main` or a pull request that touches `ios/**` or the workflow file, and by hand (`workflow_dispatch`). Other pushes start no macOS job. `ios/**` takes in `ios/Packages/**`, so a change to the core package is built into the app here as well as tested on Linux.
  - On a pull request GitHub compares the whole pull request with its base. So once a pull request touches `ios/`, every push to it runs the workflow, even a push that changes only a doc.
  - A newer push to a pull request cancels the older run.
- **Runner:** `macos-26` (arm64; GitHub's standard 3-core M1 runner). `XCODE_APP` selects Xcode 26.6 by path, so a later change of the image's default Xcode does not change the build. The build's "Select Xcode" step prints `xcrun swift --version`, the Swift the Linux job must match. Since 2026-04-28 Apple takes uploads only from Xcode 26 or later with an iOS 26 SDK, so this Xcode also serves for TestFlight. The installed Xcodes and simulators are in GitHub's runner-images readme for macOS 26 arm64 (`images/macos/macos-26-arm64-Readme.md` in `actions/runner-images`). On images 20261130 to 20261215 the newest runtime for Xcode 26.6 was iOS 26.5, with an iPhone 17.
- **The app is built once and its tests run in parallel jobs (shards), each with a simulator of its own** (kindyj/snapandlog#2, the public repository's issue). Why: one job ran the tests one after another, and the whole suite outgrew its 20-minute limit; on the public repository the standard runners cost nothing, so the limit on a run is the time a person waits. The jobs:
  1. **"Choose the tests"** (`plan`, Linux, seconds). It reads which tests to run ("Running only some classes" below), finds every UI test method, and deals them out to the shards ("How the tests are dealt out" below). A name on the `ios-tests:` line that is not a class fails here, before any macOS job starts.
  2. **"Warm the simulator"** (`warm`, macOS, after the plan). It boots one new iPhone 17 twice, waits after each boot for the runner to quieten, and keeps the simulator's `data` folder in the Actions cache; each shard copies that folder into its own new simulator, so its boot starts where the warm job's left off ("The simulator's first boots" in "What a run costs"). Most runs find the folder already in the cache and end in seconds. The shards wait for this job, so a run that has to make the folder takes about three quarters of an hour instead of 17 minutes, but its shards start warm ("When a run makes the folder" in "What a run costs"). When this job fails, or is skipped, the shards still run: from `main`'s folder if the cache has it, or cold, with a warning, and a cold shard's early tests often fail on XCTest's own timeouts. This job's failure is a red check of its own and does not turn "simulator" red; a shard's does.
  3. **"Build"** (`build`, macOS). Downloads XcodeGen's release zip, checks its sha256, generates the project, and runs `xcodebuild build-for-testing` for `generic/platform=iOS Simulator` with `ARCHS=arm64`. It hands `Build/Products` to the shards as one tar in the artifact `ios-build-products` (kept a day).
     - A generic destination, so the build needs no simulator device: one run's runner listed none, and xcodebuild stopped with "Unable to find a device matching the provided destination specifier" (an image sometimes comes without its simulators, actions/runner-images#12948). A generic destination names no architecture, so Debug then builds x86_64 too (the app came out "x86_64 arm64", `lipo -archs` in the log); `ARCHS=arm64` builds only what the arm64 runners run.
     - `Build/Products` holds the app, the UI test runner, both test bundles and the `.xctestrun` file. The `.xctestrun` names every bundle by a path under `__TESTROOT__`, the folder it sits in, so the folder can move to another runner; the shards unpack it at the same path all the same.
     - A tar, because an artifact keeps no file permissions (actions/upload-artifact's README: "File permissions are not maintained during zipped artifact upload"), and an app's executable needs its own.
     - Simulator builds sign themselves ad hoc ("Sign to Run Locally" in the log), so no Apple team, certificate or secret is involved, and the products run on any runner.
  4. **"Tests N of M"** (`test`, macOS, one job per shard). It makes a new simulator of its own (`xcrun simctl create`): the iPhone 17 on the newest iOS runtime no newer than the selected Xcode's SDK, never one the image made, since an image sometimes has none. It copies the warmed `data` folder into it from the cache, when there is one, and starts booting it in the background (`xcrun simctl bootstatus <id> -b`). Meanwhile it downloads and unpacks the build products; then it waits for the boot and runs `xcodebuild test-without-building -xctestrun <file>` on that simulator by its id, with the shard's `-only-testing:` or `-skip-testing:` arguments. It keeps its test list and its screenshots as `ios-shard-<n>` (a day), and, when a test failed, its result bundle as `ios-xcresult-<n>` (7 days). `fail-fast` is off, so every shard runs to its end.
  5. **"simulator"** (Linux, seconds). The one result for the run, under the name the single job had: it fails unless the plan, the build and every shard succeeded, so a shard that failed, timed out or never ran turns it red. It puts the shards' screenshots together as `ios-screenshot`, prints how long each test took, and runs "Check each named test ran".
- **How the tests are dealt out:** each `func test...()` in `ios/SnapAndLogUITests` belongs to the class or extension declared above it in its file. The methods are dealt out in turn, so a class's slow tests land in different shards: one shard for every `TESTS_PER_SHARD` (3) tests or part of that, and at most `SHARDS_MAX` (4) shards. Seven tests make three shards, of three, two and two.
  - **Every test (no names):** the first three shards run their methods (`-only-testing:SnapAndLogUITests/<Class>/<method>`), and the last runs everything they do not (`-skip-testing:` for each of theirs). So a test the reading misses still runs, in the last shard, with the unit tests of `SnapAndLogTests`.
  - **Named tests:** a class is run as its methods, spread over the shards like any others; `Class/method` is run as named. Each shard runs only its own (`-only-testing:`), and the first also runs `-only-testing:SnapAndLogTests`, because a filter leaves out every target it does not name.
  - A named class cannot be run as "the class except the methods another shard has": xcodebuild's man page says "-only-testing has precedence over -skip-testing". So a test method in a named class that the reading misses would not run on that pull request; it still runs on `main`, in the last shard. A class with no method found is run whole, in one shard.
  - **The guard on the reading:** "Choose the tests" also counts, in each file, every `func test...(` outside a comment, whatever comes before it on the line, and compares that with what it read. When they differ, a run that names tests fails, printing both counts; a run of every test only warns, since its last shard runs the missed method anyway. A method written as `nonisolated func testX()` is the kind of thing it catches. It does not catch a method read under the wrong class, such as one after a nested type; no test file has a nested type.
  - **Four shards at most, because an account runs at most five macOS jobs at once** (GitHub's "Actions limits", for Free and Pro alike), across every repository and run of the account. A full run holds the warm job and the build, then four shards, which start once both have finished; the warm job ends in seconds unless it has a folder to make (about half an hour). A second run meanwhile, from any branch, waits for a free runner, so two pull requests' runs at once each take longer. More shards would each spend minutes starting a simulator to save less.
- **What the tests keep, and where it goes:**
  1. Each UI test keeps its screenshots as PNG attachments (`lifetime = .keepAlways`). `LaunchTests.testLaunchShowsAppName` launches the app signed out and with no server: `SNAPLOG_TOKEN` is "", and `SNAPLOG_BASE_URL` is `http://127.0.0.1:9`, where nothing listens, so a request sent by mistake fails at once instead of reaching the live site. It waits for the Sign in button, keeps `launch-screen`, then checks that the button and the text "Snap and Log" are on screen. The screenshot is taken before the checks, so a failed run keeps a picture of what was there instead. Then it presses Sign in with both fields empty, which sends nothing and puts the cursor in Name, and keeps `sign-in-keyboard`: the fields with the keyboard up. Last, it checks that the fields carry the labels VoiceOver reads, "Name" and "Password". A second test, `testAFailedCheckAtLaunchKeepsTheSignIn`, launches with a made-up `SNAPLOG_TOKEN` and the same address. It keeps `check-failed`, checks that the check's failure offers "Try again" with "No connection to the server.", then checks that Sign out leads to sign-in with no network. The unit tests of `SnapAndLogTests` run in one shard, always, in its simulator, and take under a second.
  2. Each shard lists the tests it ran with `xcrun xcresulttool get test-results tests --path <bundle>` (Xcode 16 and later): a tree under `testNodes`, each test a node of `nodeType` "Test Case" under its class's "Test Suite", with `nodeIdentifier` "Class/method()", a `result` ("Passed", "Failed", "Skipped", "Expected Failure") and a `duration`. Chromium's Xcode 16 parser (`ios/build/bots/scripts/xcode_log_parser.py`) reads the same keys; Apple publishes no schema for it. The step prints the command's help and each test it found, so a change of shape shows in the log.
  3. `xcrun xcresulttool export attachments --path <bundle>.xcresult --output-path <dir>` takes the attachments out of the result bundle, with a `manifest.json`. This command is Xcode 16's; since Xcode 16 the older `xcresulttool get` needs `--legacy`. Each PNG is copied as `<attachment name>.png`: the manifest's `suggestedHumanReadableName` is `<name>_<index>_<UUID>.png`, and the step cuts off the last two parts.
  4. The last job ("simulator") puts every shard's PNGs into one `ios-screenshot` artifact (kept 14 days), as the single job did. A name kept twice in a run gets "-2" and a warning, in a shard or across shards. When a test fails, its shard's whole result bundle is kept as `ios-xcresult-<n>` (7 days).
     - Each shard's artifact holds one folder named for the shard, and the last job downloads them with `merge-multiple`. Why: without it, download-artifact puts several artifacts each in a folder of its name, but a lone one straight into the path (`artifacts.length === 1` in its `src/download-artifact.ts`), so a run of one shard found no screenshot and failed.
  5. "Check each named test ran", in the last job, when tests were named: each name on the `ios-tests:` line, a class or `Class/method`, must have run at least one test, passed or failed, in some shard; skipped does not count. Otherwise it fails with `ios-tests: <name> ran no test`. Why: xcodebuild runs nothing and passes for an `-only-testing:` name that matches no test, such as a method misspelt.
- **Time limits, set from the runs of 2026-12-18 with room above the longest seen,** because the same shard's time varied by half from one run to the next on the same day:
  - "Choose the tests" 5 minutes and "simulator" 10: each takes seconds.
  - "Build" 10 minutes: it took 1.5 to 3.5.
  - "Warm the simulator" 60 minutes: two boots that may each wait 20 minutes (`SETTLE_MAX_S`) for the runner to quieten, the boots themselves, the tar and the save come to about 50 at worst; making the folder took 27. With the folder in the cache it takes seconds. The shards wait for it, so a run that makes the folder could take about an hour and a half at worst (60 and 35), and usually about three quarters of an hour.
  - "Tests N of M" 35 minutes: the shards took 12 to 21. Inside it, "Wait for the simulator" stops at 10 minutes (the boot took 50 s to 4 minutes) and "Run the tests in the simulator" at 25 (it took 9 to 16). A step's limit stops a hung boot or test well inside the job's.
  - Before raising a limit, read in the log what took the time: "What used the processor" at the end of each shard lists the processes that used the most processor time.
- **To update XcodeGen:**
  1. Read the new release's notes.
  2. Set `XCODEGEN_VERSION`, and `XCODEGEN_SHA256` from `gh api repos/yonaskolb/XcodeGen/releases --jq '.[0].assets[] | select(.name=="xcodegen.zip") | .digest'`.
  3. Raise `minimumXcodeGenVersion` in `project.yml` if the spec needs the new version.

  Dependabot keeps the four pinned actions current (checkout, cache, upload-artifact, download-artifact), but it cannot see XcodeGen.

## Run it by hand and look at the screenshots

`workflow_dispatch` works only once the workflow file is on `main`.

```sh
gh workflow run ios.yml --ref main                       # every UI test
gh workflow run ios.yml --ref <branch> -f tests="HarnessTests"
gh run list --workflow ios.yml --limit 3
gh run watch <run id> --exit-status
gh run download <run id> -n ios-screenshot -D <an empty folder>
```

The folder then holds one `<name>.png` for each screenshot the tests kept, from every shard, such as `launch-screen.png`, which Claude's Read tool, or any image viewer, opens. To fetch the screenshots of a pull request's run, take the run id from `gh run list --workflow ios.yml --branch <branch>`. Name the artifact (`-n ios-screenshot`): without it, `gh run download` also fetches each shard's own `ios-shard-<n>` while they are kept (a day).

A run by hand on a branch other than `main` skips "Warm the simulator": when the folder is not in the cache, it would spend half an hour of a macOS runner making one that only that branch could use. Its shards still use `main`'s folder when `main` has one, and boot cold when not, with a warning; a cold shard's early tests often fail on XCTest's own timeouts ("When a run makes the folder" in "What a run costs").

## Writing a UI test with canned answers

A UI test can feed the app answers from a stand-in server inside the test runner, so a screen is photographed in any state the server can put it in, with no live site, no account and no AI spend. The stand-in and the base class are in `ios/SnapAndLogUITests/Support/`.

### The recipe

1. Make a scenario folder, `ios/SnapAndLogUITests/Fixtures/<scenario>/`, with one file for each request the screen makes, named by the rule below. Take each body from the server's own answer (`Tests/SnapLogCoreTests/ServerAnswers.swift` in the core package, or print a new one the way that file says); do not write one by hand.
2. Write one test class per screen, `ios/SnapAndLogUITests/<Feature>Tests.swift`:

   ```swift
   final class TodayTests: ScreenshotTestCase {
       @MainActor
       func testEmptyDay() throws {
           let server = try startServer("today-answers", "today-signed-in")
           // The app asks for the phone's own date: answer that path in code (Traps, below).
           server.answer("GET", "/api/days/\(Self.day(0))", try .fixture("day-empty.json", scenario: "today-answers"))
           let app = launchApp(server, token: "a-made-up-token")
           let shown = app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30)
           snap("today-empty")
           XCTAssertTrue(shown)
           let request = try XCTUnwrap(server.waitForRequest("GET", "/api/days/\(Self.day(0))"))
           XCTAssertEqual(request.header("Authorization"), "Bearer a-made-up-token")
           XCTAssertEqual(server.waitForAnswers().map(\.description), ["GET /api/me 200", "GET /api/days/\(Self.day(0)) 200"])
       }
   }
   ```
3. Put `ios-tests: TodayTests` on a line of its own in the pull request's description, so its runs run only that class.
4. Fetch the screenshots ("Run it by hand" above) and open each PNG to check it shows what its name says.

### What a test has

- `startServer("today-empty", "signed-in")` starts the stand-in on 127.0.0.1, at a port the system chooses. The scenarios are searched in the order given, so a shared one can come last. When the test ends the stand-in stops, and the test fails once for each request it could not answer, naming the file it lacked.
- `launchApp(server, token:, environment:)` launches the app with `SNAPLOG_BASE_URL` pointing at the stand-in, and `SNAPLOG_TOKEN` when a token is given. `LaunchSetting` in `ScreenshotTestCase.swift` names these settings, once for every test. With a token, the app starts signed in: it asks GET /api/me first, so a signed-in scenario has that fixture (`today-signed-in`).
- `snap("today-empty")` keeps a full-screen PNG named exactly that, which the workflow saves as `today-empty.png`. A name is letters, digits, `.`, `-` and `_`, and is unique across the run. Snap before the checks, so a failed test keeps a picture of what was there.
- `server.answer("GET", "/api/me", first, second)` sets answers in code: each once, in turn, then the last for every later request. They come before the fixture files, and one set for a path without a query also answers it with any query. Set them before `launchApp`, as the app may ask while it starts. `StubAnswer.json(text, status:)`, `StubAnswer.text(text, status:)` and `StubAnswer.fixture("file.json", scenario:)` (a fixture file of any name) make an answer.
- `server.requests`, `server.requests("GET", "/api/me")` and `server.waitForRequest("GET", "/api/me")` give what the app sent: `method`, `target` (path and query), `path`, `query`, `header(_:)` in any case, `body` and `bodyText`.
- `server.answered` is each answer handed to the network, in that order, as "METHOD target status" (`SentAnswer.description`). `server.waitForAnswers()` waits until there are as many as requests, so comparing it with the list a launch should make proves each request was answered and nothing else was asked; a request the app cut off before its answer went is missing from it. `sent(server)` on `ScreenshotTestCase` does that and checks nothing failed; `TodayTests` and `LogTests` end every test so. Wait first for a request the screen makes after a step (`waitFor { server.requests(...).count == 2 }`), or it is not in the list yet.
- `answer.delayed(by: seconds)` sends an answer that many seconds after its request comes (Traps, below). `waitFor { ... }` and `pause(seconds)` are on `ScreenshotTestCase` too.

### The fixture naming rule

**`<METHOD> <target>.json`: the target is the path and query as the app sends them, without the leading `/`, with `/` written `_` and `?` written `@`.** `_`, `@` and the characters Windows refuses in a file name (`\ : * " < > |` and control characters) are written `%XX` in upper-case hex; a percent-escape the app sent, such as `%20`, stays as it is.

| Request | Fixture file |
| --- | --- |
| GET /api/config | `GET api_config.json` |
| PUT /api/weights/2026-12-08 | `PUT api_weights_2026-12-08.json` |
| GET /api/meals/recent?q=egg | `GET api_meals_recent@q=egg.json` |
| GET /api/meals/12/thumb?v=a_b | `GET api_meals_12_thumb@v=a%5Fb.json` |

- In each scenario, the file for the whole request is used first, then the file for its path without the query. So `GET api_meals_12_thumb.json` answers every `?v=` tag.
- A request with no answer gets a 500 whose body names the exact file, and the test step's log says it at once (`StubServer: No fixture for ...`). Copy the name from there.
- `FixtureName.of(method:target:)` in `StubServer.swift` is the rule; `HarnessTests.testFixtureNames` pins it.
- Windows compares names without regard to case, so two fixtures that differ only in case are one file there.

### A fixture file

```json
{
  "status": 200,
  "headers": { "Cache-Control": "no-store" },
  "body": {"google":false,"mail":true,"signup":"invite","consent":{"version":"2026-12-06","text":"I agree (cut short)"}}
}
```

- `status` is 200 when left out. `headers` are strings.
- A `body` that is an object, an array, a number, `true`, `false` or `null` is sent exactly as written, byte for byte, with `Content-Type: application/json; charset=utf-8` unless `headers` gives one. It is not decoded and encoded again, which could reorder its keys or write 160.2 as 160.19999999999999.
- A `body` that is a string is sent as that text: an answer that is not JSON, such as Cloudflare's error page.
- `bodyFile` instead of `body` names a file in the same folder, sent as its bytes: a meal photo, say.
- Any other key is refused, so a misspelt `header` fails the test instead of being ignored.

### What the stand-in does

- HTTP/1.1, with `Content-Length` bodies up to 32 MB (a photo upload is base64 JSON of a few MB). A chunked body is answered 501 and fails the test. URLSession sends `Content-Length` for a body set on the request, as `APIClient` does.
- Every answer says `Connection: close`, and the connection is closed after it, so each request comes on a connection of its own. URLSession reads the header and opens a new one for the next request.
- It listens on 127.0.0.1 only, never on the network.

### The app's side

All of it is Debug only; a Release build, and so TestFlight and the App Store, has none of it.

- **App Transport Security.** From iOS 17, ATS refuses plain http to an IP address (Apple's `NSAllowsLocalNetworking` page). `ios/SnapAndLog-Debug-Info.plist` allows it for `127.0.0.1` and nothing else: one `NSExceptionDomains` entry with `NSExceptionAllowsInsecureHTTPLoads`. Apple's `NSExceptionDomains` page allows an IP address as the key from iOS 17. This is narrower than `NSAllowsLocalNetworking`, which would allow every IP address, `.local` name and unqualified name.
  - `project.yml` makes it the app target's `INFOPLIST_FILE` for Debug only. Xcode merges that file into the Info.plist it generates from the `INFOPLIST_KEY_` settings (Apple's build settings reference, "Info.plist File").
  - The file is outside `SnapAndLog/` because XcodeGen adds any `.plist` in a source folder, other than one named `Info.plist`, to the app as a resource.
  - If Release ever needs a key that no `INFOPLIST_KEY_` setting gives, add a base `INFOPLIST_FILE`, and make Debug's file that file plus the exception.
- **The test runner needs no exception.** It only accepts connections; ATS governs the connections an app makes.
- **No local network alert.** Apple's TN3179 says listening for and accepting TCP connections needs no local network access; a local network is one on a broadcast-capable interface, which loopback is not; and the simulator does not apply local network privacy at all.
- **The whole path is proved by `TodayTests`:** each launch asks the stand-in for /api/me, the day and a meal's photo, with the version and the token, and the test checks the list of answers sent. The app has no code of its own for the tests beyond the two launch settings, `SNAPLOG_TEST_PHOTO`, `SNAPLOG_TEST_APPLE` with `SNAPLOG_TEST_APPLE_NAME` ("Sign in with Apple and deleting the account"), and `SNAPLOG_TEST_SCAN` ("Scan a barcode").

### Running only some classes

- **A pull request:** a line starting `ios-tests:` in the description, then classes, or `Class/method`, separated by spaces, such as `ios-tests: TodayTests HarnessTests`. Without the line, every test runs. With it, the unit tests of `SnapAndLogTests` run as well. The line is read when a run starts, from the description as it was then, so change it before pushing; editing the description starts no run, and re-running a run reads the old description again (GitHub keeps each run's event as it was). To run with a new line and no push, close the pull request and reopen it, which starts a run.
- **By hand:** `gh workflow run ios.yml --ref <branch> -f tests="TodayTests"`.
- A push to `main` runs every UI test.
- "Choose the tests" refuses a name that is not a class in `ios/SnapAndLogUITests`, so a misspelt class fails in seconds, before any macOS job starts, instead of running no test. A misspelt method gets past it; "Check each named test ran" then fails naming it.
- A named class's methods are spread over the shards (a shard for every three, four shards at most), so naming one large class does not mean waiting for it in one simulator. A pull request that names its own classes waits for its own screens only.

### Traps

- Keep the `XCUIApplication` that `launchApp` returns in the test method, not in a property of the test class. A forum report has `xcodebuild` hanging on a failed assertion under Xcode 26 when it is kept in a property (developer.apple.com/forums/thread/818688); not seen here.
- Mark a test method that touches the app `@MainActor`, as `LaunchTests` does. The stand-in's methods can be called from any thread.
- **A screen that asks for today asks for the phone's date, not the fixture's.** The fixtures keep the day they were printed on (2026-12-08), which the app never reads from an answer. So answer the day's path in code, `server.answer("GET", "/api/days/\(TodayTests.day(0))", ...)`, with `TodayTests.day(offset)` working out the date as `Days.localDay` does. A fixture file named for a date answers only on that date.
- **A test whose days matter must pass on any date the run falls on.** Work out each day, and each word a day is written as, from the date of the run by the app's rules; never take a nearby day to be in this month or this year. Why: on the 1st, yesterday is in the calendar's previous month, and on January 1 the Weight row writes it as a date with its year, not "Yesterday"; a push to `main` runs every UI test, so a test that fails on one date turns every iOS run red that day. `WeightTests.testSavingToAPickedDay` picks the 15th of last month for this reason.
- **To run the app in another time zone, set `TZ` in `launchApp`'s environment,** `launchApp(server, token:, environment: ["TZ": "Pacific/Kiritimati"])`, and work out its days in that zone, not with `TodayTests.day`, which uses the runner's zone (UTC on the CI runner). Foundation reads `TZFILE`, then `TZ`, for `TimeZone.current` (`findCurrentTimeZone` in swift-foundation's `TimeZone_Cache.swift`, which has a branch for the iOS simulator).
- **Before querying an element by a long text, use a predicate:** `app.staticTexts.matching(NSPredicate(format: "label == %@", text)).firstMatch`, not `app.staticTexts[text]`. A subscript query of more than 128 characters throws `NSInternalInconsistencyException` ("exceeds maximum length of 128 characters") and ends the test before its screenshot; the server's refusals are often that long (Xcode 26.6, 2026-12-08).
- **Each test starts with no photos on disk.** `SNAPLOG_TOKEN`'s token is new to each launch (`LaunchTokenStore.outlivesTheLaunch` is false), so the check at launch empties the photo store, and each test's first look at a photo asks the stand-in for it; later looks in the same launch do not.
- **Before tapping something on a page with a pinned foot (the editor's totals, the Log screen's Estimate bar), scroll it clear of the foot,** as `scrollAboveTheTotals` in `TodayTests` does. Why: the foot's background takes the tap, but XCUITest still calls the element under it hittable, so the tap does nothing and the test fails later, far from the cause (2026-12-08, "+ Add a food" under the totals).
- **On iOS 26 a `confirmationDialog` is a popover with no Cancel button.** Cancel it with a tap outside it, at a spot nothing else answers, such as the page's left margin (`app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.3))`). In the run that found this, a tap on "Delete meal" while the popover was up closed it and did not open it again.
- **A test that photographs a screen while a request is out holds its answer back:** `server.answer("POST", "/api/analyze", try .fixture("estimate-photo.json", scenario: "log-answers").delayed(by: 5))`. The request is recorded when it comes, so `server.requests` has it at once, and `server.answered` gets it only once it is sent. Leave the delay long enough for the test's own steps (a screenshot and a check take about a second each), and wait for what follows with `waitForExistence`.
- `project.yml` leaves `Fixtures` out of the UI test target's sources and adds it again as one folder reference. Added file by file, the fixtures would all land in the bundle's top level, where two scenarios' files of the same name collide.
- The app keeps its token in the Keychain, which survives relaunching the app in the same simulator. A test that signs in through the app's screens with `SNAPLOG_TOKEN` unset can leave the next test signed in. With `SNAPLOG_TOKEN` set, even to "", the Keychain is neither read nor written (`LaunchTokenStore`), so set it in every test: "" to start signed out. `launchApp` always sets it; a test that launches the app itself, as `LaunchTests` does, must too.

## What a run costs

**Nothing in money on this public repository, and about 17 minutes of waiting for a run of every test.** GitHub's standard runners are free on a public repository (the prices below), so the cost is the time until "simulator" reports, and the macOS runners the run holds meanwhile. Measured on 2026-12-18 (UTC): `macos-26` arm64 images 20261207 and 20261215, Xcode 26.6, iPhone 17 on iOS 26.5, 51 UI tests and the unit tests in four shards.

| Every test, four shards | With the warmed folder | Cold: no folder, and the shards not waiting for one (as they did then) |
| --- | --- | --- |
| "Choose the tests", then "Warm the simulator" | 6 s, then 13 s (folder found) | 6 s, then 27 min making the folder, beside the rest |
| "Build" | 1 min 30 s | 1 min 25 s |
| A shard, from its start to its first test | 3.2 to 4.4 min | 4.8 to 6.1 min |
| ... of which xcodebuild, from its start to its first test | 73 to 85 s | 127 to 196 s |
| A shard's tests, added up | 6.3 to 10.0 min | 8.2 to 12.8 min |
| A shard, whole | 11.9 to 15.1 min | 15.8 to 20.7 min |
| **The run, until "simulator" reports** | **17 min 11 s**, every test passed | **22 min 36 s**, two shards each failed one test on an XCTest timeout |

- **Before, one job ran every test in turn,** and on 2026-12-18 it was cancelled at its 20-minute limit in 5 of 12 runs. The UI tests alone, added up, took about 41 minutes on that day's runners; on 2026-12-09, 43 of them had taken 16.5 minutes.
- **The runner sets the pace, not the app.** A shard's runner has three cores, and its load average stayed between 100 and 450 while the tests ran. Two of the simulator's own daemons used the most processor time in every shard: `diagnosticd`, which carries the simulator's logs out to xcodebuild (with the host's own, a third to a half of a core), and `apsd`, the push service (a tenth to a sixth of a core). The same test took up to twice as long from one run to the next on the same day.
- **The simulator's first boots.** A new simulator's first boot migrates its data (1.5 to 4 minutes until `bootstatus` returns), then for 10 to 15 minutes renders widgets and wallpapers, indexes and runs shortcuts, at a load average of 250 to 600. Its second boot takes 30 s, then runs `mediaanalysisd` at two cores for about six minutes. A UI test that runs during either crawls, or fails inside XCTest rather than in its own checks: "Failed to get screenshot: Timed out while requesting screenshot.", "Timed out while acquiring background assertion", "Accessibility error kAXErrorIPCTimeout". actions/runner-images#15553 reports the same on macOS 26 with iOS 26.5.
  - So the warm job does both boots once, waits after each for the load average to stay under `SETTLED_LOAD` (25) for four readings 15 s apart, and keeps the folder. A boot that has not settled within `SETTLE_MAX_S` (1,200 s) fails the job and nothing is kept, since a folder kept mid-burst would carry the burst into every shard until the key changed; the next run tries again. On 2026-12-18 the two boots settled after 877 and 661 s. A shard copies it into a new simulator and boots it a third time, in 65 to 75 s. In the runs above, each shard with the folder reached its first test 1.5 to 2 minutes sooner and its tests took a fifth less in all.
  - Copied after the first boot only, the folder saved the boot but not the time: `mediaanalysisd` then ran at the start of every shard instead.
- **The folder in the cache:** 2.1 GB, 1.2 GB stored; 20 to 35 s to restore and 15 to 25 s to unpack into the new simulator. It holds the simulator's own state only: the warm job installs no app and signs in to nothing, and each shard installs the app from its own build.
  - Its key names the device type, the runtime, the runtime's build and CoreSimulator's version (`ios-simulator-2-<type>-<runtime>-<build>-coresimulator-<version>`), so an image with a new runtime build or CoreSimulator gets a new folder, made by the first run after it. Raise the number after `ios-simulator-` when the way the folder is made changes.
  - A run can restore a cache saved on its own branch or pull request, or on `main` (GitHub's "Dependency caching reference": "Workflow runs can restore caches created in either the current branch or the default branch"). So once `main` has the folder, every pull request uses it; after a new image, each pull request that runs before `main` does makes one of its own. A repository keeps 10 GB of caches and, past that, deletes them in order of last access.
- **When a run makes the folder:** the shards wait for "Warm the simulator", so a run that finds no folder takes about three quarters of an hour: the warm job about 27 minutes, then the shards as usual.
  - That happens on the first run in a cache scope that has neither a folder of its own nor `main`'s: the first push to `main` with this workflow, or a pull request that runs before `main` has made a new image's folder. It happens again after an image changes the key, and after the folder goes unused for a week ("GitHub will remove any cache entries that have not been accessed in over 7 days", the same page).
  - Why the shards wait: every full run of 2026-12-18 whose shards booted cold had early tests fail on XCTest's own timeouts (three of three; the "Cold" column above is one), and every run from the folder passed.
  - A shard that does run cold (the warm job failed, or a run by hand off `main` found no folder of `main`'s) says so in a warning at "Start the simulator". If its failures are those timeouts, the runner is the cause, not the app: read "What used the processor" at the end of its log, and run it again once a folder is in the cache.
- **One class:** `ios-tests: LogTests`, seven tests in three shards, took 10 min 11 s until "simulator" reported, every test passing; before, one job ran it in 18 to 19 minutes. A shard took 3 to 6 minutes to reach its first test, after a build of 1.5 to 3.5, so a run of one test (`ios-tests: TodayTests/testADayUnderItsGoal`) still took 8.5 to 10 minutes.
- **On a private repository** every job is billed, each rounded up to a whole minute: a run of every test would be about 55 to 85 macOS minutes, 3.4 to 5.3 USD at 0.062 USD a minute, and one whose warm job makes the folder about 30 more (the cold run in the table above would have billed 102). Read `actions_macos` in GitHub's billing usage summary; the run's `timing` endpoint (`gh api repos/<owner>/<repo>/actions/runs/<id>/timing`) said 0 billable ms for a billed run.

Prices, read 2026-12-07 from each vendor's own page:

| Service | Included | After that | Source |
| --- | --- | --- | --- |
| GitHub Actions | Private repos: a dollar amount a month shared by all runners: Free 12 USD, Pro 18 USD. Public repos: standard runners free. | macOS 3 or 4 core 0.062 USD a minute; Linux 2 core 0.006 USD a minute | docs.github.com/en/billing/reference/actions-runner-pricing and docs.github.com/en/billing/reference/product-usage-included |
| Codemagic | 500 macOS M2 minutes a month, one user, one build at a time | M2 0.095 USD a minute, M4 0.114 USD a minute; or 3,990 USD a year flat (M2) | codemagic.io/pricing |
| Xcode Cloud | 25 compute hours a month with the Apple Developer Program | 100 hours 49.99 USD a month, 250 hours 99.99, 1,000 hours 399.99 | developer.apple.com/xcode-cloud |

- On a private repository its macOS minutes are billed; on a public one, standard runners are free (the table above). `gh repo view --json visibility` says which this one is.
- In a private repository each job is charged at its runner's price once the plan's included amount is used: a macOS minute costs about 10 times a Linux one (0.062 USD against 0.006; GitHub's "Actions runner pricing" page). In a public repository standard GitHub-hosted runners are free.
- Why GitHub Actions and not the others (#280, 2026-12-07):
  - The repo and its CI are already there. It needs no new account, no third party with access to the repository, and no secret for the simulator build.
  - Codemagic's free 500 minutes would cost less at this volume, but its page does not say whether they cover private repos.
  - Xcode Cloud's 25 included hours are the cheapest at volume, but Apple's page says to start by configuring a workflow in Xcode, which needs a Mac once.

  Either can be weighed again for the TestFlight workflow if macOS minutes become the cost that matters.

## TestFlight: `.github/workflows/testflight.yml`

It signs the app for the App Store and uploads it to App Store Connect, where it becomes a TestFlight build (#280). It first uploaded a build on 2026-12-08 ("The first upload" below).

### Starting it

```sh
gh workflow run testflight.yml
gh run list --workflow testflight.yml --limit 3
gh run watch <run id> --exit-status
```

- **By hand only, from `main`.** It never runs on a push or a pull request: `ios.yml` builds pull-request code and must never see a secret.
- **The `testflight` environment** holds the three secrets and the variable, and must have a deployment branch rule that allows only `main`. GitHub's docs say a job that names an environment proceeds only once the environment's protection rules pass, so a run started on any other branch (`--ref`) should stop before its first step, and a workflow edited on a branch cannot read the key (not yet tried). A change to the signing steps can therefore be tried only after it is merged.
  - **Only `testflight.yml` names this environment, and never a workflow started by `pull_request_target`.** For that trigger GitHub checks the branch rule against `main`, so the job would pass the rule while running for a pull request.
  - The repository needs it made: the `testflight` environment, limited to `main`, with its three secrets and the `APPLE_TEAM_ID` variable ("What Josh sets once" below). It is made with `gh api -X PUT repos/<owner>/<repo>/environments/testflight` and the body `{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}`, then `gh api -X POST .../environments/testflight/deployment-branch-policies` with `{"name":"main","type":"branch"}`.
  - Environment secrets in a private repository need GitHub Pro or above (GitHub's "Deployments and environments" page).
- **A re-run keeps its run number, so it keeps its build number.** Re-run only a run that failed before "Upload to App Store Connect". After a run that reached that step, start a new run.

### What Josh sets once

Josh puts these in himself, from his own terminal. They never go in a conversation, an issue or a commit. The steps, click by click, are on #280.

| Name | Kind | What |
| --- | --- | --- |
| `APP_STORE_CONNECT_KEY_ID` | environment secret | The key's ID: 10 capital letters and digits, such as `2X9R4HXF34` (Apple's example). |
| `APP_STORE_CONNECT_ISSUER_ID` | environment secret | The issuer ID at the top of the Integrations tab: a UUID. |
| `APP_STORE_CONNECT_PRIVATE_KEY` | environment secret | The text of the `AuthKey_<key ID>.p8` file. |
| `APPLE_TEAM_ID` | environment variable | The team ID, under Membership details at developer.apple.com/account. Not a secret. |

```powershell
Get-Content -Raw "<path>\AuthKey_<key ID>.p8" | gh secret set APP_STORE_CONNECT_PRIVATE_KEY --env testflight
gh secret set APP_STORE_CONNECT_KEY_ID --env testflight
gh secret set APP_STORE_CONNECT_ISSUER_ID --env testflight
gh variable set APPLE_TEAM_ID --env testflight --body <team ID>
gh secret list --env testflight
gh variable list --env testflight
```

- PowerShell has no `<` redirection, hence `Get-Content -Raw ... |`. From Git Bash, `gh secret set APP_STORE_CONNECT_PRIVATE_KEY --env testflight < <path>` does the same.
- `gh secret set NAME` with no value asks "Paste your secret:" and hides what is typed (`Prompter.Password` in gh's `pkg/cmd/secret/set/set.go`, v2.87.3). A value piped in is read whole. Neither puts the value in the shell's history.

### The key: a team key with the Admin role

- **A team key, not an individual one.** Apple's "Creating API keys for App Store Connect API": "Individual keys aren't able to use Provisioning endpoints", and Xcode makes the App Store profile through them. An individual key also has no issuer ID ("Generating tokens for API requests"), which xcodebuild requires.
- **The Admin role.** Apple, WWDC21 session 10204 "Distribute apps in Xcode with cloud signing": "Anyone with an Admin or Account Holder role on App Store Connect can cloud sign for App Store Connect distribution by default". Other users need "Access to Cloud Managed Distribution Certificate" ticked on their account, and an API key has no such box: forum thread 698117 (2022, not Apple staff) reports an App Manager or Developer key failing with "Cloud signing permission error", and only an Admin key working.
- The Admin role can do almost anything in App Store Connect, such as managing users. That is why the key sits in an environment only `main` can use, and why the file it is written to is deleted at the end of every run.

### What a run does

1. **Checks the three secrets and the variable are set**, and names only what is missing. Each secret reaches this step only as true or false.
2. **Selects Xcode 26.6 and installs XcodeGen 2.49.0** with its sha256, as `ios.yml` does. Change the two workflows together.
3. **Archives, unsigned:** `xcodebuild archive` in Release for `generic/platform=iOS`, with `CODE_SIGNING_ALLOWED=NO`, `CURRENT_PROJECT_VERSION` set to the run number and `DEVELOPMENT_TEAM` to the team ID.
   - Not signed while archiving, because under automatic signing that is development signing. Apple gives a development profile only to a team with a registered device, and each fresh runner would make a new development certificate. Two public repositories that signed while archiving hit one each: "Your team has no devices from which to generate a provisioning profile" (`ethanteng/homebase` #109), and the cap on development certificates (`sarbloc/ardaas-app` #145).
   - An unsigned archive carries no entitlements, and both those repositories report that the signature put on at export keeps only the entitlements it finds.
4. **Checks the archived `Info.plist`:** bundle ID `com.snapandlog.app`, the build number, `ITSAppUsesNonExemptEncryption` false, and the icon `AppIcon`.
5. **Gives the archived app its entitlements** (Sign in with Apple, #51): `codesign --force --sign - --timestamp=none --generate-entitlement-der --entitlements ios/SnapAndLog.entitlements` on the app, as `ethanteng/homebase` does, then reads them back with `codesign -d --entitlements - --xml` and stops unless `com.apple.developer.applesignin` is `Default`. A new capability goes in that file. Run 48199066853 signed and uploaded build 7 this way on 2026-12-09; it did not check that the App Store signature kept the entitlement, which step 9 now does. `ethanteng/homebase` uses the same steps (unsigned archive, ad hoc entitlements, export through a team key) and uploaded with `aps-environment` on 2026-12-08, on the same runner image and Xcode build as ours.
6. **Writes the key** to `$RUNNER_TEMP/asc/AuthKey.p8` under `umask 077`, with any CR removed, and checks that the key looks like a PEM and the IDs look like IDs.
7. **Writes the export options** with `plutil`, two files that differ only in `destination`:
   - `method` `app-store-connect`, `destination` `export` or `upload`, `signingStyle` `automatic`, `teamID`;
   - `manageAppVersionAndBuildNumber` NO, so Xcode keeps the run number instead of choosing its own (it "Defaults to YES").
8. **Signs for the App Store** into an `.ipa` (`destination` `export`): `xcodebuild -exportArchive` with `-allowProvisioningUpdates`, `-authenticationKeyPath`, `-authenticationKeyID` and `-authenticationKeyIssuerID`.

   Xcode 26.6's `xcodebuild -help` (printed on the runner, 2026-12-08) says `-allowProvisioningUpdates` "Requires a developer account to have been added in Xcode's Accounts settings or an App Store Connect authentication key", and of `signingStyle`: "If your archive is manually signed and you choose to automatically sign when distributing, then Xcode will create provisioning profiles and managed cloud signing certificates as necessary". An unsigned archive has no style to default to, hence `signingStyle` is given.
9. **Checks the signed app before it is uploaded:** `codesign --verify --deep --strict`, then its entitlements: `application-identifier` ends in `.com.snapandlog.app`, the team is `APPLE_TEAM_ID`, and `com.apple.developer.applesignin` is `Default`. The App Store signature keeps only the entitlements that are both in the app and in the profile, so a capability that is off for the App ID shows here, and nothing is uploaded.
10. **Uploads** with the same command and `destination` `upload`, which signs the archive again and sends it. xcodebuild uploads only from an archive, so the `.ipa` just checked is not itself the one sent; the second signature comes from the same archive, certificate and profile. Sending the checked `.ipa` with `altool` was not taken: on Xcode 26 it needs the app's numeric Apple ID (`--apple-id`), or it can upload to another app whose bundle ID shares the prefix (Apple's answer quoted on forum thread 803105).
11. **When signing or upload failed, shows what Apple answered, without tokens** (step "Show what Apple answered, without tokens"). xcodebuild prints only the errors. Each export also writes a log bundle, `SnapAndLog_<time>.xcdistributionlogs` in the runner's temporary folder, with each step and each request to Apple. Those files can hold live tokens: a `ContentDelivery.log` posted on Apple's forums (attachment `fb0e1fe0-0700-411e-b84c-13995f05e541`) logs whole HTTP headers, with session cookies that are JWTs and signed upload addresses. So the step never prints or keeps a file. From each `.log` it cuts every query string and the key's two IDs, keeps only short facts (step names, addresses, HTTP statuses, error domains and codes, Apple's error messages), and shows a file's facts only when no check finds in them a JWT (`eyJ`, or any three dot-separated base64url parts), `private key`, `x-amz-` or `signature=` from a signed address, a bearer token, Apple's session cookies `myacinfo` or `dqsid`, or either ID. Every check but `eyJ` is made on the lower-cased facts, so ignores case; a file is shown only when each grep answers "none found", so a grep that fails hides it. Tried on made-up logs with each such token (2026-12-09); not yet run on a real failure.
12. **Deletes the key file**, in an `if: always()` step.

- The key ID and issuer ID are on xcodebuild's command line, which xcodebuild prints ("Command line invocation:"); GitHub masks them in the log because they are secrets. The private key is only ever a file.
- `timeout-minutes: 30`. `concurrency` lets one run at a time and never cancels one that may be mid-upload.

### Build and version numbers

- **Build number:** `github.run_number`, given as `CURRENT_PROJECT_VERSION`, which Apple's build settings reference says sets `CFBundleVersion` and "must be a integer or floating point number". `project.yml` keeps "1" for the simulator builds.
- Apple's TN2420 "Version Numbers and Build Numbers": "For iOS apps, build numbers must be unique within each release train" and must be "in ascending sequential order". A run number only goes up.
- **Version:** `MARKETING_VERSION` "0.1.0" in `project.yml`. Once a version is approved for the App Store, its train closes and takes no more builds: raise `MARKETING_VERSION` then.

### Getting it onto an iPhone

- Apple's "Add a new app": "Before uploading a build of your app to App Store Connect, first create an app record". Josh made it on 2026-12-07 (#280).
- After an upload, "the build needs to be processed in Apple's system before it appears in App Store Connect. You'll receive an email when this process is complete" (Apple's "Upload builds").
- Internal testers are App Store Connect users, up to 100, in a group under the app's TestFlight tab. With "Enable automatic distribution" ticked, each new build goes to the group by itself. Testers get an email and install through the TestFlight app. "Internal testers can download and test all builds for 90 days." (Apple's "Add internal testers".) Internal testing needs no Beta App Review; external testers do (#31's plan).

### The first upload, 2026-12-08

Run 48127494493 signed and uploaded build 2 of version 0.1.0 from `main` at d7af66e: `Upload succeeded`, `EXPORT SUCCEEDED`.

- **Shown by it:** a team key passes cloud signing for this team, an individual membership, with no Mac; the export signs the unsigned archive; App Store Connect accepted the upload. Processing could still reject the build. The key's role is not in the log: Josh said he made it with the Admin role.
- **The job took 2 min 5 s:** 3 billed macOS minutes, about 0.19 USD. A run that fails before signing takes about 35 s.
- **Build numbers have gaps.** The build number is the run number, and a failed run uses one up: run 1 failed, so the first build is 2.
- **Not tried:** a key with the App Manager role. Josh said his first key had that role, and he replaced it before any run.
- **Not yet seen:** how long processing takes, the build's page in App Store Connect (whether it asks about export compliance), and the build on a phone.
- **A deadline in the log:** App Store Connect warned "Starting April 2027, iOS and iPadOS apps must be built with the iOS 27 SDK or later, included in Xcode 27 or later". Both workflows need Xcode 27 by then.

### When a run fails at "Sign for the App Store" or "Upload to App Store Connect"

- **When "Sign for the App Store" fails with an authentication error and the key, its IDs and the team have not changed: re-run the failed run before changing any step, not a change to the signing steps.** Why: an authentication error is Apple refusing the token xcodebuild makes from the key, and the export asks Apple about the account before it signs anything, so the archive is not what was refused; Apple has refused this key for a few minutes and then taken it again with nothing changed (confirmed 2026-12-09). A re-run builds the same commit, has uploaded nothing, and keeps its build number; a new run would build whatever `main` is by then. The command is `gh run rerun <run id>`. If the re-run is refused too, compare the step "Show what Apple answered, without tokens" in both. A failure at "Upload to App Store Connect" may have uploaded the build, so start a new run there instead (`gh workflow run testflight.yml`). The symptom: `A non-HTTP 200 response was received (401) for URL https://appstoreconnect.apple.com/xcbuild/QH65B2/listTeams.action`, or `App Store Connect request for store configuration failed for account API Key ... CDWebService Code=1235 "Auth error..."`, then `No profiles for 'com.snapandlog.app' were found` or `No Accounts with App Store Connect Access`.
- **"No Accounts with App Store Connect Access" with no "request for store configuration failed" line before it:** Xcode could not match the key to the team. Seen on run 48127272790, where `APPLE_TEAM_ID` was still the steps' placeholder, `XXXXXXXXXX`; the first step now refuses that value. A Key ID or Issuer ID that is not the key's would be the next thing to check: set both again.
- **"The signed app does not carry com.apple.developer.applesignin"** (step "Check the signed app before it is uploaded"): the profile Xcode made has no Sign in with Apple, so the capability is not on for the App ID `com.snapandlog.app`. Switch it on at developer.apple.com ("Sign in with Apple and deleting the account" above). Not seen here.
- **"Cloud signing permission error":** the key is not Admin (forum thread 698117; not seen here).
- **Any error about agreements:** Josh accepts the pending agreement at developer.apple.com/account (Apple staff on forum thread 764554 suggest checking for pending agreements first; not seen here).
