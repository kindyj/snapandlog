// What a code the camera reads holds (issue #100): `readScannedCode` and its helpers in
// public/app.js, cut out of the page's source (it runs only in a browser) and run here as they
// are. The GS1 rules are from the GS1 Digital Link URI Syntax standard 1.7.0 (August 2026) and
// the GS1 General Specifications 26.0 (January 2026): see docs/barcodes-and-food-data.md.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { normalizeBarcode } from "../server/barcode.js";

const APP_JS = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function fromAppJs(first, last) {
  const start = APP_JS.indexOf(first);
  const end = start < 0 ? -1 : APP_JS.indexOf(last, start);
  assert.ok(end > start, `public/app.js no longer has ${JSON.stringify(first)}; update test/scan-codes.test.js`);
  return APP_JS.slice(start, end + last.length);
}
const BLOCK = fromAppJs("// ---------- what a scanned code holds (issue #100) ----------", "// ---------- end of what a scanned code holds ----------");
const UPCE = fromAppJs("function upcEToUpcA(code) {", "\n}\n");
const NOTE = fromAppJs("function noProductNote(kind) {", "\n}\n");
const page = new Function(
  `${BLOCK}\n${UPCE}\n${NOTE}\nreturn { readScannedCode, gtinFromDigitalLink, gtinFromElementString, gtinOutcome, noProductNote, BARCODE_FORMATS, MORE_FORMATS };`,
)();
const { readScannedCode: read, gtinFromDigitalLink, gtinFromElementString, noProductNote } = page;

/** The digits given with their GS1 check digit added. */
function withCheck(digits) {
  const padded = digits.padStart(13, "0");
  let sum = 0;
  for (let i = 0; i < 13; i++) sum += Number(padded[i]) * (i % 2 === 0 ? 3 : 1);
  return digits + ((10 - (sum % 10)) % 10);
}
const GS = "\x1d";
// GS1's own example GTIN (it appears throughout the Digital Link standard) and a real UPC-A.
const GTIN = "09506000134352";
const UPC_A = "036000291452";
const EAN_8 = "96385074";

test("the four grocery barcodes are read exactly as before", () => {
  assert.deepEqual(read("upc_a", UPC_A), { code: UPC_A, retail: true });
  assert.deepEqual(read("ean_13", `0${UPC_A}`), { code: `0${UPC_A}`, retail: true }, "the vendored reader's UPC-A");
  assert.deepEqual(read("ean_8", EAN_8), { code: EAN_8, retail: true });
  assert.deepEqual(read("upc_e", "04252614"), { code: "042100005264", retail: true }, "a UPC-E as its UPC-A");
  // As before #100 the page does not check the check digit; the server does.
  assert.deepEqual(read("ean_13", "4006381333932"), { code: "4006381333932", retail: true });
  for (const bad of ["12345", "123456789012345", "03600029145a", " 036000291452", "", null, undefined, 42]) {
    assert.equal(read("upc_a", bad), null, String(bad));
  }
});

test("a Digital Link address gives its GTIN, in the form the lookup takes, and only digits", () => {
  const cases = [
    [`https://example.com/01/${GTIN}`, "9506000134352"],
    [`https://example.com/01/${GTIN}/10/ABC?17=261231`, "9506000134352"],
    [`https://brand.example.com/some-extra/pathinfo/01/${GTIN}`, "9506000134352"],
    [`https://id.gs1.org/01/${GTIN}/22/2A/10/ABC123/21/12345`, "9506000134352"],
    [`https://id.gs1.org/01/${GTIN}/235/XYZ`, "9506000134352"],
    [`https://id.gs1.org/01/${GTIN}/`, "9506000134352"],
    [`http://example.com/01/${GTIN}`, "9506000134352"],
    [`HTTPS://EXAMPLE.COM/01/${GTIN}`, "9506000134352"],
    [`HtTpS://Example.Com/01/${GTIN}?linkType=all#top`, "9506000134352"],
    [`https://example.com/%30%31/%30%39%35%30%36%30%30%30%31%33%34%33%35%32`, "9506000134352"],
    [`https://example.com/01/${GTIN}/10/01`, "9506000134352"],
    // The older 8, 12 and 13 digit forms of the GTIN in the path.
    [`https://example.com/01/${UPC_A}`, `0${UPC_A}`],
    [`https://example.com/01/0${UPC_A}`, `0${UPC_A}`],
    [`https://example.com/01/00${UPC_A}`, `0${UPC_A}`],
    [`https://example.com/01/${EAN_8}`, EAN_8],
    [`https://example.com/01/000000${EAN_8}`, EAN_8],
    [`https://example.com/01/4006381333931`, "4006381333931"],
  ];
  for (const [address, code] of cases) {
    for (const format of ["qr_code", "data_matrix"]) assert.deepEqual(read(format, address), { code }, address);
    // What is sent is what the server takes, and the same product.
    assert.ok(/^\d{8,13}$/.test(code));
    assert.equal(normalizeBarcode(code), code.padStart(14, "0"));
  }
});

test("an address that does not hold a GTIN where Digital Link puts one is a web link", () => {
  const links = [
    "https://www.example.com/meals/menu?ref=pack",
    `https://example.com/?01=${GTIN}`, // in the query string
    `https://example.com/x?y=1#01/${GTIN}`, // in the fragment
    `https://example.com/1201/${GTIN}`, // 01 inside a longer segment
    `https://example.com/01/${GTIN}2`, // a longer number
    `https://example.com/01/0${GTIN}`,
    `https://example.com/01/${GTIN.slice(0, 13)}3`, // the wrong check digit
    `https://example.com/01/950600013435`, // 12 digits, wrong check digit
    `https://example.com/01/${GTIN}/99/ABC`, // 99 is not a key qualifier
    `https://example.com/01/${GTIN}/10`, // a qualifier with no value
    `https://example.com/01/0950600013435٢`, // an Arabic-Indic digit
    `https://example.com/01/０９５０６０００１３４３５２`, // full-width digits
    `https://example.com/01/%E0%A4%A`, // broken percent-encoding
    `https://example.com/gtin/${GTIN}`, // the convenience alpha, removed in Digital Link 1.3.0
    "https://id.gs1.org/AREnMlcO_mB8", // a compressed address: not decoded
    `https://ex ample.com/01/${GTIN}`, // not an address the URL parser takes
    "https://",
    "WWW.EXAMPLE.COM/01/" + GTIN, // no scheme, so not Digital Link
    "http://exämple.com/",
  ];
  // GTINs have 8, 12, 13 or 14 digits: a number of another length is none, even with a good check digit.
  for (const digits of ["123456", "12345678", "123456789", "1234567890"]) links.push(`https://example.com/01/${withCheck(digits)}`);
  for (const address of links) assert.deepEqual(read("qr_code", address), { kind: "link" }, address);
  assert.equal(gtinFromDigitalLink(`https://example.com/?01=${GTIN}`), null);
});

test("a GS1 element string gives its GTIN, in each form a reader may pass it on", () => {
  const strings = [
    `01${GTIN}`,
    `01${GTIN}17261231`,
    `01${GTIN}1726123110ABC`,
    `01${GTIN}10ABC${GS}17261231`,
    `10ABC${GS}01${GTIN}`, // a variable-length string first
    `17261231${"01"}${GTIN}`, // a fixed-length string first
    `3103001234${"01"}${GTIN}`, // a four-digit AI of fixed length first
    `01${GTIN}${GS}17261231`, // a GS after a fixed-length string
    `]d201${GTIN}17261231`, // with a symbology identifier
    `]Q301${GTIN}`,
    `]e001${GTIN}`,
    `${GS}01${GTIN}`, // the first FNC1 passed on as a GS
    `(01)${GTIN}`,
    `(01)${GTIN}(17)261231(10)ABC`,
    `(10)ABC(01)${GTIN}`,
  ];
  for (const s of strings) {
    assert.equal(gtinFromElementString(s), GTIN, JSON.stringify(s));
    for (const format of ["data_matrix", "databar", "databar_omni", "databar_expanded", "databar_limited"]) {
      assert.deepEqual(read(format, s), { code: "9506000134352" }, `${format} ${JSON.stringify(s)}`);
    }
    // A QR Code's only when it says it is GS1: the identifier ]Q3, a GS first, or parentheses.
    const saysGs1 = s.startsWith("]Q3") || s[0] === GS || s[0] === "(";
    for (const format of ["qr_code", "micro_qr_code"]) {
      assert.deepEqual(read(format, s), saysGs1 ? { code: "9506000134352" } : { kind: "text" }, `${format} ${JSON.stringify(s)}`);
    }
  }
  // As DataBar carries a UPC-A: (01) and the 12 digits with two zeros in front.
  assert.deepEqual(read("databar_omni", `0100${UPC_A}`), { code: `0${UPC_A}` });
});

test("bare digits in a QR Code are not taken for GS1, as they are in a Data Matrix", () => {
  // How the vendored reader passes on a GS1 QR Code and a GS1 Data Matrix, seen in Chromium: the
  // same bare digits as a plain one would give, with nothing to say they are GS1.
  for (const s of [`01${GTIN}`, `01${GTIN}17261231`, `01${GTIN}1726123110ABC`, `0100${UPC_A}`]) {
    assert.deepEqual(read("qr_code", s), { kind: "text" }, s);
    assert.deepEqual(read("micro_qr_code", s), { kind: "text" }, s);
    assert.ok(read("data_matrix", s).code, s);
  }
  for (const s of [`]Q301${GTIN}`, `${GS}01${GTIN}`, `(01)${GTIN}`, `(01)${GTIN}(17)261231`]) {
    assert.deepEqual(read("qr_code", s), { code: "9506000134352" }, JSON.stringify(s));
  }
  // Another code's identifier does not make a QR Code's text GS1, nor does a space or a letter first.
  for (const s of [`]d201${GTIN}`, `]e001${GTIN}`, ` 01${GTIN}`, `x01${GTIN}`]) {
    assert.deepEqual(read("qr_code", s), { kind: "text" }, JSON.stringify(s));
  }
  // A Digital Link address is read from a QR Code as before.
  assert.deepEqual(read("qr_code", `https://example.com/01/${GTIN}`), { code: "9506000134352" });
});

test("an element string that breaks GS1's rules, or holds no GTIN, gives none", () => {
  const bad = [
    `01${GTIN.slice(0, 13)}`, // too short
    `01${GTIN.slice(0, 13)}A`,
    `01${GTIN.slice(0, 13)}3`, // the wrong check digit
    `01${GTIN}01${GTIN}`, // two GTINs
    `(01)${GTIN}(01)${GTIN}`,
    `(01)${GTIN}2`,
    `(01) ${GTIN}`,
    `(1)${GTIN}`,
    `(01${GTIN}`,
    `(${GTIN}`, // no AI
    `(10)A(${GTIN}`,
    `17261231`, // no GTIN
    `8110106141416543213500110000310123196000`, // a US coupon (DataBar Expanded)
    `10ABC`, // a variable-length string to the end
    `1726123`, // cut short
    `Thanks for choosing us! Heat 2 min.`,
    `#ABC-123456-1-123_1234-12#ABC#12345678`, // the shape of the code on the package a user tried
    `0123`,
    "",
  ];
  for (const s of bad) {
    assert.ok(gtinFromElementString(s) === null || !page.gtinOutcome(gtinFromElementString(s)), JSON.stringify(s));
    const got = read("data_matrix", s);
    assert.ok(got === null || got.kind === "text", `${JSON.stringify(s)} gave ${JSON.stringify(got)}`);
  }
  assert.deepEqual(read("qr_code", "Thanks for choosing us! Heat 2 min."), { kind: "text" });
  assert.deepEqual(read("qr_code", "#ABC-123456-1-123_1234-12#ABC#12345678"), { kind: "text" });
  assert.deepEqual(read("databar_expanded", "8110106141416543213500110000310123196000"), { kind: "text" });
});

// GS1 General Specifications 26.0, table 7-6: the AIs whose data has a predefined length, so no
// separator follows them. These are the ones GS1 ties to a GTIN; 00, 02, 03, 12 and 410 to 417 are
// the rest, which are never taken beside one. The 31nn to 36nn AIs that GS1 has assigned are each
// family below with a last digit of 0 to 5 (the decimal places).
const PREDEFINED = [["01", 14], ["11", 6], ["13", 6], ["15", 6], ["16", 6], ["17", 6], ["20", 2]];
for (const family of [
  "310", "311", "312", "313", "314", "315", "316", "320", "321", "322", "323", "324", "325", "326", "327", "328", "329",
  "330", "331", "332", "333", "334", "335", "336", "337", "340", "341", "342", "343", "344", "345", "346", "347", "348",
  "349", "350", "351", "352", "353", "354", "355", "356", "357", "360", "361", "362", "363", "364", "365", "366", "367",
  "368", "369",
]) {
  for (let d = 0; d <= 5; d++) PREDEFINED.push([`${family}${d}`, 6]);
}

test("each AI of predefined length takes exactly its length, in digits", () => {
  const OTHER = `01${withCheck("0003600029145")}`; // a second GTIN, for the 01 row only
  for (const [ai, length] of PREDEFINED) {
    const data = ai === "01" ? withCheck("0003600029145").slice(0, length) : "261231987654321".slice(0, length);
    const right = `${ai}${data}`;
    if (ai === "01") {
      assert.equal(gtinFromElementString(right), data);
      assert.equal(gtinFromElementString(`${right}17261231`), data);
    } else {
      assert.equal(gtinFromElementString(`${right}01${GTIN}`), GTIN, `${ai} first`);
      assert.equal(gtinFromElementString(`01${GTIN}${right}`), GTIN, `${ai} last`);
      assert.equal(gtinFromElementString(`01${GTIN}${right}10A`), GTIN, `${ai} between`);
    }
    // One digit short, one too many, or a letter in it, and the string breaks GS1's rules.
    for (const wrong of [`${ai}${data.slice(1)}`, `${ai}${data}1`, `${ai}${data.slice(1)}A`]) {
      const s = ai === "01" ? `${wrong}17261231` : `${wrong}01${GTIN}`;
      assert.equal(gtinFromElementString(s), null, `${JSON.stringify(s)}, ${ai} takes ${length}`);
    }
    if (ai !== "01") assert.equal(gtinFromElementString(`01${GTIN}${ai}${data}${OTHER}`), null, "two GTINs");
  }
  // The rest of table 7-6 is never beside a GTIN: a shipment's SSCC, a carton's contents, places.
  for (const s of [`00${withCheck("00950600013435000")}01${GTIN}`, `01${GTIN}02${GTIN}`, `01${GTIN}12261231`, `01${GTIN}410${withCheck("950600013435")}`]) {
    assert.equal(gtinFromElementString(s), null, s);
  }
});

test("an AI whose length varies takes 1 to its most characters, from its own set, ended by a GS or the end", () => {
  // [AI, the most characters, one character it may hold, one it may not]
  const VARIABLE = [
    ["10", 20, "A", " "], ["21", 20, "z", "#"], ["22", 20, "_", "€"], ["235", 28, "?", "~"], ["30", 8, "7", "A"],
    ["240", 30, "%", "@"], ["3922", 15, "5", "."], ["7002", 30, "'", "$"],
  ];
  for (const [ai, most, ok, bad] of VARIABLE) {
    for (const value of [ok, ok.repeat(most)]) {
      assert.equal(gtinFromElementString(`01${GTIN}${ai}${value}`), GTIN, `${ai} ${value.length}`);
      assert.equal(gtinFromElementString(`${ai}${value}${GS}01${GTIN}`), GTIN, `${ai} ${value.length} then a GS`);
      assert.equal(gtinFromElementString(`(${ai})${value}(01)${GTIN}`), GTIN);
    }
    for (const value of ["", ok.repeat(most + 1), `${ok}${bad}`, `${ok}\t`, `${ok}\n`]) {
      assert.equal(gtinFromElementString(`01${GTIN}${ai}${value}`), null, `${ai} ${JSON.stringify(value)}`);
      assert.equal(gtinFromElementString(`(01)${GTIN}(${ai})${value}`), null, `(${ai}) ${JSON.stringify(value)}`);
    }
    // Without a GS, the AI's data runs to the end, so a GTIN after it is not found.
    assert.equal(gtinFromElementString(`${ai}${ok}01${GTIN}`), null);
  }
  // Every character of GS1's set 82 is taken in a batch number; a few beside it are not.
  const SET_82 = "!\"%&'()*+,-./0123456789:;<=>?ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";
  assert.equal(SET_82.length, 82);
  for (let at = 0; at < SET_82.length; at += 20) {
    assert.equal(gtinFromElementString(`01${GTIN}10${SET_82.slice(at, at + 20)}`), GTIN, SET_82.slice(at, at + 20));
  }
  for (const c of [" ", "#", "$", "@", "[", "\\", "]", "^", "`", "{", "|", "}", "~", "é", GS + GS]) {
    assert.equal(gtinFromElementString(`01${GTIN}10A${c}`), null, JSON.stringify(c));
  }
  // An AI made of parts takes each part at its length; only the parts GS1 marks optional may be
  // left off, and only from the end.
  for (const [element, ok] of [
    ["422840", true], ["4228401", false], ["42284", false], // country of origin: 3 digits
    ["423840", true], ["423840276", true], [`423${"840".repeat(5)}`, true], ["4238402", false], [`423${"840".repeat(6)}`, false],
    ["800826123112", true], ["80082612311230", true], ["8008261231123059", true], // date, hour, [minutes], [seconds]
    ["80082612311", false], ["800826123112305", false], ["80082612311230599", false],
  ]) {
    assert.equal(gtinFromElementString(`01${GTIN}${element}`), ok ? GTIN : null, element);
  }
});

test("a string with an AI GS1 does not define, or one GS1 does not tie to a GTIN, is not GS1", () => {
  const notGs1 = [
    `01${GTIN}99hello world`, // the review's example
    `01${GTIN}99hello`, // 99 is a company's own data, which GS1 does not tie to a GTIN
    `01${GTIN}90ABC`,
    `01${GTIN}91ABC`,
    `01${GTIN}400ORDER1`, // a customer's order number
    `01${GTIN}37${"12"}`, // a count of trade items, which goes with a carton's contents (02)
    `01${GTIN}8110106141416543213500110000310123196000`, // a coupon
    `01${GTIN}14261231`, // 14 is no AI
    `01${GTIN}04${"1".repeat(16)}`, // nor is 04
    `01${GTIN}26ABC`,
    `01${GTIN}5012`,
    `01${GTIN}8899`,
    `01${GTIN}1726123117261231`, // the same AI twice
    `01${GTIN}10A${GS}10B`,
    `01${GTIN}${GS}${GS}17261231`,
    `(01)${GTIN}(99)hello`,
    `(01)${GTIN}(14)261231`,
    `(01)${GTIN}(17)261231(17)261231`,
    `(01)${GTIN}()17`,
    `(01)${GTIN}(17261231`,
    `(01)${GTIN}(1)7261231`,
  ];
  for (const s of notGs1) {
    assert.equal(gtinFromElementString(s), null, JSON.stringify(s));
    for (const format of ["qr_code", "micro_qr_code", "data_matrix", "databar_expanded"]) {
      assert.deepEqual(read(format, s), { kind: "text" }, `${format} ${JSON.stringify(s)}`);
    }
  }
  // Only the symbology identifiers of GS1 Data Matrix, GS1 QR Code and GS1 DataBar are taken.
  for (const id of ["]d2", "]Q3", "]e0"]) assert.equal(gtinFromElementString(`${id}01${GTIN}`), GTIN, id);
  for (const id of ["]d1", "]Q1", "]Q5", "]C1", "]e1", "]J1", "]xx", "]", "]]]"]) {
    assert.equal(gtinFromElementString(`${id}01${GTIN}`), null, id);
    assert.deepEqual(read("data_matrix", `${id}01${GTIN}`), { kind: "text" }, id);
  }
});

test("a GTIN of all zeros is no product's number", () => {
  for (const [format, text] of [
    ["data_matrix", "0100000000000000"],
    ["qr_code", "0100000000000000"],
    ["databar_omni", "0100000000000000"],
    ["qr_code", "(01)00000000000000"],
    ["qr_code", "https://example.com/01/00000000000000"],
    ["qr_code", "https://example.com/01/00000000"],
  ]) {
    assert.deepEqual(read(format, text), { kind: "text" }, `${format} ${text}`);
  }
  // The smallest real numbers still go: a GTIN-8 with zeros in front of it.
  assert.deepEqual(read("data_matrix", `01${withCheck("0000000000001")}`), { code: withCheck("0000001") });
});

test("a Digital Link address with a second GTIN, its qualifiers out of order, or a bad qualifier is a web link", () => {
  const other = withCheck("0003600029145");
  const links = [
    `https://example.com/01/${GTIN}/01/${other}`, // the review's example: two GTINs
    `https://example.com/01/${other}/01/${GTIN}`,
    `https://example.com/01/x/01/${GTIN}`, // an 01 in the brand's own path
    `https://example.com/shop/01/more/01/${GTIN}/10/ABC`,
    // URI Syntax 1.7.0, 4.5: 22, then 10, then 21, each at most once, or 235 alone.
    `https://example.com/01/${GTIN}/10/A/22/B`,
    `https://example.com/01/${GTIN}/21/A/10/B`,
    `https://example.com/01/${GTIN}/21/A/22/B`,
    `https://example.com/01/${GTIN}/22/A/22/B`,
    `https://example.com/01/${GTIN}/10/A/10/B`,
    `https://example.com/01/${GTIN}/21/A/21/B`,
    `https://example.com/01/${GTIN}/235/A/21/B`,
    `https://example.com/01/${GTIN}/21/B/235/A`,
    `https://example.com/01/${GTIN}/22/A/235/B`,
    `https://example.com/01/${GTIN}/235/A/235/B`,
    // A qualifier's value must be one GS1 allows: 1 to 20 characters (235: 28) of set 82.
    `https://example.com/01/${GTIN}/10/${"A".repeat(21)}`,
    `https://example.com/01/${GTIN}/235/${"A".repeat(29)}`,
    `https://example.com/01/${GTIN}/10/AB%20C`,
    `https://example.com/01/${GTIN}/21/A%23B`,
    `https://example.com/01/${GTIN}/22/%E2%82%AC`,
    `https://example.com/01/${GTIN}/10//21/A`, // an empty value
  ];
  for (const address of links) {
    assert.equal(gtinFromDigitalLink(address), null, address);
    assert.deepEqual(read("qr_code", address), { kind: "link" }, address);
  }
  for (const [address, code] of [
    [`https://example.com/01/${GTIN}/22/A/21/B`, "9506000134352"],
    [`https://example.com/01/${GTIN}/10/A/21/B`, "9506000134352"],
    [`https://example.com/01/${GTIN}/22/A`, "9506000134352"],
    [`https://example.com/01/${GTIN}/21/B`, "9506000134352"],
    [`https://example.com/01/${GTIN}/10/${"A".repeat(20)}`, "9506000134352"],
    [`https://example.com/01/${GTIN}/235/${"A".repeat(28)}`, "9506000134352"],
    [`https://example.com/01/${GTIN}/10/A%2FB%3F`, "9506000134352"], // "/" and "?" are in set 82
    [`https://example.com/01/${GTIN}/10/22`, "9506000134352"], // a batch that looks like a qualifier
    [`https://example.com/x/01/${GTIN}`, "9506000134352"],
  ]) {
    assert.deepEqual(read("qr_code", address), { code }, address);
  }
});

test("text the URL parser would change before reading is not taken for an address", () => {
  for (const address of [
    `https://example.com/01/0950600\t0134352`,
    `https://example.com/01/0950600\n0134352`,
    `https://example.com/01/0950600\r0134352`,
    `https://example.com/0\t1/${GTIN}`,
    `https://example.com/01/${GTIN}\n`,
    `https://example.com/01/${GTIN} `,
    `https://example.com/01/${GTIN}\u0000`,
    `https://example.com/01/${GTIN}\u001f`,
    `https://example.com\\01\\${GTIN}`,
    `https://example.com/01\\${GTIN}`,
  ]) {
    // Each is one the parser alone would take: it drops or turns the odd character.
    assert.equal(new URL(address).pathname.replace(/\/$/, ""), `/01/${GTIN}`, JSON.stringify(address));
    assert.equal(gtinFromDigitalLink(address), null, JSON.stringify(address));
    assert.deepEqual(read("qr_code", address), { kind: "link" }, JSON.stringify(address));
  }
});

test("a case's or pack's number and a weighed item's number are said to be such, never looked up", () => {
  const caseGtin = withCheck("1003600029145"); // indicator 1
  const weighed = withCheck("9950600013435"); // indicator 9
  assert.deepEqual(read("qr_code", `https://example.com/01/${caseGtin}`), { kind: "case" });
  assert.deepEqual(read("data_matrix", `01${caseGtin}`), { kind: "case" });
  assert.deepEqual(read("databar_omni", `01${withCheck("8003600029145")}`), { kind: "case" });
  assert.deepEqual(read("databar_expanded", `01${weighed}3103001234`), { kind: "weighed" });
  // An ITF-14 is a case's barcode, whatever its first digit; any other ITF is passed over.
  assert.deepEqual(read("itf", "15400141288763"), { kind: "case" });
  assert.deepEqual(read("itf", withCheck("0003600029145")), { kind: "case" }, "first digit 0: still on a case");
  assert.deepEqual(read("itf_14", "15400141288763"), { kind: "case" });
  assert.equal(read("itf", "15400141288764"), null, "wrong check digit");
  assert.equal(read("itf", "123456"), null, "not 14 digits");
  assert.equal(read("itf", "1540014128876A"), null);
});

test("other formats, empty and hostile values are passed over or told apart without being read", () => {
  for (const format of ["code_128", "pdf417", "aztec", "unknown", "", undefined, null, "__proto__", "constructor"]) {
    assert.equal(read(format, `https://example.com/01/${GTIN}`), null, String(format));
  }
  for (const value of ["", null, undefined, 1, {}, []]) assert.equal(read("qr_code", value), null, String(value));
  // Very long text is not read at all, however it starts.
  const long = `https://example.com/01/${GTIN}?x=${"a".repeat(5000)}`;
  assert.deepEqual(read("qr_code", long), { kind: "text" });
  assert.deepEqual(read("data_matrix", `01${GTIN}${"9".repeat(4000)}`), { kind: "text" });
  // Inputs that would make a backtracking pattern slow are read quickly.
  const started = performance.now();
  for (const s of [
    `https://example.com/${"01/".repeat(600)}`,
    `${"(".repeat(2000)}`,
    `${"(01)".repeat(500)}`,
    `10${"A".repeat(2000)}`,
    `${"01".repeat(1000)}`,
    `https://example.com/${"%".repeat(1900)}`,
    `]${"]".repeat(2000)}`,
  ]) read("qr_code", s);
  assert.ok(performance.now() - started < 200, "linear in the length");
  // Text that is not ASCII is told apart, never read as a GTIN.
  assert.deepEqual(read("qr_code", "０１０９５０６０００１３４３５２"), { kind: "text" });
  assert.deepEqual(read("qr_code", "https://例え.jp/01/" + GTIN), { code: "9506000134352" }, "the host does not matter");
  assert.deepEqual(read("qr_code", "😀"), { kind: "text" });
});

test("whatever a code holds, only digits of a length the server takes are ever returned", () => {
  const inputs = [
    `https://example.com/01/${GTIN}`, `01${GTIN}`, `(01)${GTIN}`, `https://example.com/01/${EAN_8}`,
    "https://evil.example/01/09506000134352/10/<script>", `01${GTIN}10${"<img/src=x>"}`,
  ];
  for (const s of inputs) {
    const got = read("data_matrix", s);
    assert.ok(got.code, s);
    assert.ok(/^\d{8,13}$/.test(got.code), `${s} gave ${got.code}`);
    assert.deepEqual(Object.keys(got), ["code"]);
  }
});

test("what the person is told for a code with no product number", () => {
  assert.match(noProductNote("link", "compose"), /^That code is a web link, not a product barcode\. .*Nutrition Facts label\.$/);
  assert.match(noProductNote("text", "compose"), /^That code holds no product number\. .*or photograph its Nutrition Facts label\.$/);
  // The same from "Use up the N left": the button under the line reaches the label reader from both (#207).
  assert.equal(noProductNote("text", "finish"), noProductNote("text", "compose"));
  assert.match(noProductNote("case", "compose"), /case or a pack .* Scan the barcode on one item instead\.$/);
  assert.match(noProductNote("weighed", "compose"), /sold by weight/);
  assert.match(noProductNote("anything else", "compose"), /^That code holds no product number\./);
});

test("the reader is asked for the grocery barcodes first and the new codes beside them", () => {
  assert.deepEqual(page.BARCODE_FORMATS, ["ean_13", "ean_8", "upc_a", "upc_e"]);
  for (const f of ["qr_code", "micro_qr_code", "data_matrix", "itf", "databar"]) assert.ok(page.MORE_FORMATS.includes(f), f);
  // A Micro QR Code is read as a QR Code is.
  assert.deepEqual(read("micro_qr_code", `(01)${GTIN}`), { code: "9506000134352" });
  assert.deepEqual(read("micro_qr_code", `https://example.com/01/${GTIN}`), { code: "9506000134352" });
  assert.deepEqual(read("micro_qr_code", "LOT 12"), { kind: "text" });
});
