This file is the record of how the rules in `docs/barcodes-and-food-data.md` were arrived at. Read it only when you need the evidence behind a rule. Nothing here is an instruction.

# Barcodes and food data: history

## Scanning a barcode

- Scanning a barcode was added 2026-11-30 (issue #29).
- Treating a store's own numbers apart was added 2026-12-01 (issue #99).
- **Why the outside databases are still asked for a `store` number.** The review of PR #130 sampled 100 Trader Joe's products on Open Food Facts (2026-12-01): 92 carry 8-digit numbers starting 00, and 34 of the 94 eight-digit codes starting 0 are not valid UPC-Es, so those at least are printed as EAN-8s (00125307 is its blueberries). Four of the 100 had 8-digit numbers outside GS1's store ranges, which pass as ordinary GTIN-8s.
- **Why a weighed barcode's item digits are not used** (issue #127). GS1 US's layout is a 2, five item digits, a price check digit, four price digits and the check digit, but Rice Lake's bulletin for Ishida scales (TB20200818, August 2020) lists four layouts in common US use that differ in the middle digit and says one label cannot tell them apart; SAP's tills take item numbers of 4 to 6 digits; and two stores can give one item number to two foods.
- **Rows saved before.** Until #99 every Open Food Facts or USDA hit was cached for everyone.
- **Seen in a browser** at 400 px wide with `FAKE_AI=1`, by typed numbers:
  - by the PR's author in Chrome 158 (2026-12-01): a weighed barcode's screen and its way out, a label saved for one, the question in both flows with Yes and No and each way out, and a kept row answering the next scan with no question;
  - by the PR's reviewer in headless Edge 158, before the question was added: a store number's miss and "Use up" with a weighed number, a store miss and a store hit, and both ways out;
  - in the re-review, with a stub lookup held to real limits: the question in both flows with Open Food Facts and USDA answers and credits, a store number refused by a limit (before it had the "No label?" way out), and a weighed number at the limit.
- A food with no barcode was added 2026-12-02 (issue #207).

## The amount screen and serving sizes (issue #212)

- **Why the screen never starts at 100 g.** It did until 2026-12-02: a product with no serving, such as barcode 0194346570744, "Chocolate Chip Sandwich Cookies", whose Open Food Facts record has no `serving_size` and no `serving_quantity` (only the package's `quantity`, 15 oz, which is never used as a serving), started at 100 g and 600 kcal; its real serving is 35 g, 210 kcal.
- **The USDA borrow.** Before it, a cached product with no serving never asked USDA.

## Codes other than grocery barcodes (issue #100)

- **Why the scanner reads more than grocery barcodes.** Until 2026-12-02 the scanner asked the reader for the four grocery barcodes only (`BARCODE_FORMATS`: EAN-13, EAN-8, UPC-A, UPC-E), and anything else in view was passed over in silence: a real user pointed it at the QR code on a meal-kit tray (no striped barcode in view) and nothing happened.
- **The Digital Link checks** were added in the review of PR #208.
- **The element-string checks** were added after the review of PR #208. Before it, any two digits not in the fixed-length table started an element that ran to the next GS or the end, so `0109506000134352` followed by `99hello world` was looked up.
- **How often text that is not GS1 is read as a product's number**, measured on 2026-12-02 with `readScannedCode` as `test/scan-codes.test.js` cuts it out of the page, a seeded million strings of each kind, at the PR's head before the review (26941e4) and after it:

  | Text | Data Matrix before | Data Matrix after | QR Code after |
  | --- | --- | --- | --- |
  | `01` and 14 random digits | 0.985% looked up, 9.04% told case or weighed | the same | none |
  | `01`, 14 digits, then 1 to 30 more digits | 0.87% | 0.043% | none |
  | `01`, 14 digits, then 1 to 30 printable characters | 0.0087% | 0.0002% | none |
  | `01`, 14 digits, 2 digits, then 1 to 20 printable characters | 0.78% | 0.0087% | none |
  | random digits, 1 to 48 long | 0.0069% | 0.0006% | none |
  | printable text, 1 to 48 long | none | none | none |

  Before the review a QR Code gave the same as a Data Matrix.
- **The no-product line.** Telling the next code afresh after 2 seconds (`NOTE_CLEAR_MS`) was added after the review of PR #208; before, a second code of the same kind was never told. Before #207, the line from "Use up the N left" said "enter the calories".
- **The tests for hostile text** were checked by breaking the code on purpose 53 ways, one at a time (each length rule, each check above, the loop's moving on); every one failed a test and none hung (2026-12-02).
- **How the readers were tested** (2026-12-02). The vendored reader (barcode-detector 3.2.5 with zxing-wasm 3.1.8, unchanged) was run in headless Chromium 148 and Edge 158 on Windows against images made by a script of hand-written encoders (no barcode library is on the machine; the reader decoding them back is the check on both). It read UPC-A, EAN-13, QR (a Digital Link address, a web address, text, a GS1 QR with FNC1), Data Matrix (GS1 with FNC1, with a GS separator, a Digital Link address, text), DataBar omnidirectional and ITF-14.
- **Time per frame**, vendored reader, `detect()` on a 1280 x 720 video in headless Chromium 148 on this Windows desktop (not a phone), 30 runs each, medians: with no code in view, 11.7 ms before and 18.0 ms with the new formats; with a UPC-A, 12.3 and 18.7; with an EAN-13, 12.4 and 19.3. Seen in the app's own scan loop the same way: 11.7 and 18.0 ms with no code. The loop waits 250 ms between frames, so a frame goes from about 262 to 268 ms. Reading the new formats with a second reader on alternate frames was no cheaper (medians 23 to 30 ms and means 19 to 24 ms over the same frames, against medians of 18 to 21 ms for one reader).
- **Seen in a browser** (2026-12-02, headless Chromium 148 at 400 px wide, `FAKE_AI=1`, a local server, the camera a canvas stream through a stubbed `getUserMedia` and, for two of them, Chromium's own fake camera playing a `.y4m` file): a UPC-A and an EAN-13 were looked up as before (`/api/foods/barcode/0036000291452`, `/4006381333931`); a Digital Link QR code, a GS1 Data Matrix and a DataBar were each looked up as `9506000134352`; a QR code with a web address, one with text, an ITF-14 and a Digital Link QR with a case's GTIN each gave their line and no request; the QR code from a photo of the meal-kit tray gave "That code holds no product number", then a UPC-A brought into view was looked up, from "Log a meal" and from "Use up the N left". With the code before this change, the tray's code and the Digital Link QR did nothing. No request left the site.
- **Seen again after the review of PR #208** (2026-12-02, the same way, canvas camera): a QR Code holding `0109506000134352` then `99hello`, the same in a GS1 Data Matrix, a GS1 QR Code (with FNC1) holding only `01` and the GTIN, a GS1 Data Matrix holding a GTIN of all zeros, the tray's code, and Digital Link QR Codes with their qualifiers out of order or with two GTINs each gave their line and no request, the last two "a web link"; a GS1 Data Matrix holding only `01` and the GTIN, the earlier GS1 Data Matrix, the DataBar and the Digital Link QR were each looked up as `9506000134352`, and the UPC-A as `0036000291452`. In one scanner session: the tray's code's line, then with nothing in view the hint came back 2.1 s later; the tray's code again was told again; a web link straight after was told at once; the `99hello` QR, left in view, never looked up; then a UPC-A was looked up. No request left the site.
- **The meal-kit tray's code**, framed as a camera would see it, read in 10 of 14 framings (the code 152 to 380 px wide in 1280 x 720 and 720 x 1280 frames) and failed in 4 (380 and 456 px wide in a landscape frame, 456 and 152 px in a portrait one).

## The outside food databases

- **USDA's barcode forms.** Until 2026-12-01 only the 14-digit form was sent, so nearly every USDA lookup missed (issue #96).
- **The limits** were added 2026-12-01 (issues #35 and #83) and reworked after two reviews in PR #122.
- **Open Food Facts' "not found" answers** (a 404 `application/json` `{"status":0,"status_verbose":"product not found"}` for an unknown barcode, and a 200 `status` 0 for an invalid code) were seen live by the reviewer on 2026-12-01.
- **A stranger's label during a failure.** Before 2026-12-01 a failure fell through to a stranger's row too; that was fixed with the limits.
- **Why there is no daily limit per visitor.** Two accounts on one address locked everyone else on it out for a day in 25 minutes in a probe.
- **The reserve for the quiet**, tried in an earlier version, was removed: it refused honest people (three shoppers each scanning three new items a minute were all "heavy" within two minutes while places sat free) and did not do what it was meant for.
- **Open Food Facts' rate.** The issue said 100 a minute, which is not what Open Food Facts' page says (15 product reads a minute per IP address).

## The credit and the ODbL

- The credit was changed 2026-12-01 (issue #37).

## The vendored barcode reader and its licence notices

- The licence notices were added 2026-12-01 (issue #37).

## The amount screen's unit list (issue #215)

- "Photograph the label" from a product's amount screen, then Back, used to go to Log a meal; it now returns to that product.
