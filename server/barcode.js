// The only file that talks to the outside food databases: Open Food Facts, then USDA
// FoodData Central. It also holds the barcode arithmetic both the routes and the lookups need.

const DEFAULT_USER_AGENT = "SnapAndLog/0.1 (https://snapandlog.com)";
const TIMEOUT_MS = 6000;

/**
 * A barcode as the key it is stored under: the 14-digit GTIN, zero-padded. A UPC-A (12
 * digits), its EAN-13 form (a leading 0) and the 14-digit form all become the same key.
 * Null when it is not 8 to 14 digits or its check digit is wrong, which catches most typos.
 */
export function normalizeBarcode(raw) {
  const code = String(raw ?? "").trim();
  if (!/^\d{8,14}$/.test(code)) return null;
  const gtin = code.padStart(14, "0");
  let sum = 0;
  for (let i = 0; i < 13; i++) sum += Number(gtin[i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(gtin[13]) ? gtin : null;
}

/**
 * The stored key in the form printed on packages and used by Open Food Facts: 8 digits for
 * an EAN-8, 13 for a UPC-A or EAN-13, 14 only when the first digit is not 0.
 */
export function displayBarcode(gtin) {
  const digits = gtin.replace(/^0+/, "");
  if (digits.length <= 8) return digits.padStart(8, "0");
  return digits.length <= 13 ? digits.padStart(13, "0") : digits;
}

/**
 * Whether a barcode is a number a store or company made up for its own use (GS1 calls it a
 * Restricted Circulation Number) rather than a product's own GTIN, given the stored key (issue
 * #99). Such a number can mean another food in another store. Null for anything else.
 *
 * - "weighed": a UPC-A starting 2 (GS1 Prefix 02). The layout GS1 US sets for it in North
 *   America is food weighed and labelled in the store: a 2, the store's item number, then the
 *   price of that one package (section 2.1.12.2). No database can know it, so none is asked.
 * - "store": any other number a store or company made up: an EAN-13 starting 20 to 29, which
 *   each country's GS1 office may give to weighed food or to a company's fixed-weight packs
 *   (section 2.1.11.4); a UPC-A starting 4 (GS1 Prefix 04); an EAN-8 starting 0 or 2; and the
 *   UPC-As GS1 keeps for a store's own UPC-E codes. A chain can print one on its own-brand food
 *   (Trader Joe's 8-digit numbers start 00, and Open Food Facts has many of them), so the
 *   databases are still asked, but their answer is only put to the person as a question.
 *
 * The ranges are from the GS1 General Specifications, release 26.0 (January 2026): tables 1-4,
 * 1-5 and 1-6 and sections 2.1.11 and 2.1.12.2. A UPC-E reaches here as its UPC-A, and a GTIN-14
 * whose first digit is not 0 is never one, because these numbers exist only in 8, 12 and 13 digits.
 */
export function storeBarcode(gtin) {
  if (gtin[0] !== "0") return null;
  if (gtin.startsWith("000000")) return /^[02]/.test(gtin.slice(6)) ? "store" : null; // an EAN-8
  const ean13 = gtin.slice(1);
  if (ean13.startsWith("02")) return "weighed";
  if (ean13[0] === "2" || ean13.startsWith("04")) return "store";
  // A store's own UPC-E codes as the UPC-As they expand to (section 2.1.11.3, figure 2-1): the
  // local assigned codes, UPC-E 0 010005 to 0 079999, and the retailer zero-suppression codes,
  // 0 011000 to 0 059990. The third kind there, U.P.C. prefix 000000, is caught as an EAN-8 above.
  return /^0(00[1-7]\d{3}0000[5-9]|00[1-5]00000[1-9]\d\d)\d$/.test(ean13) ? "store" : null;
}

/** A UPC-E (8 digits, the first 0 or 1) as the UPC-A it stands for. The same rule as `upcEToUpcA` in `public/app.js`. */
export function upcEToUpcA(code) {
  if (!/^[01]\d{7}$/.test(code)) return null;
  const [system, a, b, c, d, e, last, check] = code;
  const middle =
    last <= "2" ? `${a}${b}${last}0000${c}${d}${e}`
    : last === "3" ? `${a}${b}${c}00000${d}${e}`
    : last === "4" ? `${a}${b}${c}${d}00000${e}`
    : `${a}${b}${c}${d}${e}0000${last}`;
  return system + middle + check;
}

/** The UPC-E that a 12-digit UPC-A squeezes into, or null: most have none. */
function upcAToUpcE(upcA) {
  const [system, a, b, c, d, e, , , h, i, j, check] = upcA;
  // One candidate per rule in upcEToUpcA; the right one is the one that expands back.
  const squeezed = [`${a}${b}${h}${i}${j}${c}`, `${a}${b}${c}${i}${j}3`, `${a}${b}${c}${d}${j}4`, `${a}${b}${c}${d}${e}${j}`];
  return squeezed.map((m) => system + m + check).find((code) => upcEToUpcA(code) === upcA) ?? null;
}

/**
 * Every way USDA FoodData Central is known to write one barcode in `gtinUpc`, given the stored
 * 14-digit key. Counted in 600 Branded results on 2026-12-01 (issue #96): 12 digits in 525,
 * 13 in 37, 8 in 14 (a UPC-E), 14 in 13, and 11 in 11 (a UPC-A without its check digit).
 * USDA's search finds a product only by the form USDA wrote, so the search is sent them all.
 */
export function usdaBarcodeForms(gtin) {
  const forms = new Set([gtin]);
  const bare = gtin.replace(/^0+/, ""); // with no leading zeros
  if (bare.length >= 8) forms.add(bare);
  if (gtin.startsWith("0")) forms.add(gtin.slice(1)); // EAN-13
  if (gtin.startsWith("00")) {
    const upcA = gtin.slice(2);
    forms.add(upcA);
    forms.add(upcA.slice(0, 11)); // without the check digit
    const upcE = upcAToUpcE(upcA);
    if (upcE) forms.add(upcE);
  }
  if (gtin.startsWith("000000")) forms.add(gtin.slice(6)); // EAN-8
  return [...forms];
}

const round1 = (n) => Math.round(n * 10) / 10;

/**
 * What a nutrition label gives for one serving, as values per 100 g (or 100 ml). Null when
 * the serving has no gram or millilitre amount to divide by.
 */
export function per100FromServing({ serving_amount, calories, protein_g, carbs_g, fat_g }) {
  if (!(serving_amount > 0)) return null;
  const scale = 100 / serving_amount;
  return {
    kcal_100g: round1(calories * scale),
    protein_100g: round1(protein_g * scale),
    carbs_100g: round1(carbs_g * scale),
    fat_100g: round1(fat_g * scale),
  };
}

// Numbers outside these are a data-entry error in the outside database, not a food.
const plausible = (p) =>
  [p.kcal_100g, p.protein_100g, p.carbs_100g, p.fat_100g].every((n) => Number.isFinite(n) && n >= 0) &&
  p.kcal_100g <= 900 && p.protein_100g <= 100 && p.carbs_100g <= 100 && p.fat_100g <= 100;

const text = (v, max = 120) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const number = (v) => {
  const n = typeof v === "string" ? Number(v.trim()) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

/** USDA writes many names in capitals ("CREAMY PEANUT BUTTER"); show them as "Creamy Peanut Butter". */
function unshout(s) {
  return s && s === s.toUpperCase() ? s.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase()) : s;
}

// What is read from an outside database (issue #83): no answer is bigger than this once
// decompressed, and a redirect is followed only within the same host, at most this far.
const MAX_BODY_BYTES = 1_000_000;
const MAX_REDIRECTS = 3;
// After a 429 or 503 a source is left alone for this long (issue #35), or for as long as its
// Retry-After says, kept between the other two.
const BACKOFF_MS = 5 * 60_000;
const BACKOFF_MIN_MS = 30_000;
const BACKOFF_MAX_MS = 60 * 60_000;
// A 403 may be a ban (Open Food Facts' page says going over the limit can mean an IP ban), so
// it is left alone for longer than a 429, and so is a source that refuses connection five
// times in a row.
const FIRST_403_BACKOFF_MS = 5 * 60_000;
const BAN_BACKOFF_MS = 60 * 60_000;
// Errors from `fetch` that mean the connection itself failed (not a timeout).
const CONNECTION_FAILURES = new Set(["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH", "EAI_AGAIN"]);
const DOWN_AFTER = 5;
const DOWN_BACKOFF_MS = 10 * 60_000;

class BodyTooBig extends Error {}

/**
 * A factory for `lookupBarcode(gtin, outcome)`: the product per 100 g from Open Food Facts,
 * else from USDA (only with an API key), else null. A source that is down, slow, refusing us
 * or answering with something unusable counts as a miss for that source; it never fails the
 * request. `outcome` is filled in for the caller: `outcome.unreliable` is set when a null
 * does not mean "no database knows it" (a source failed or was being left alone), so such a
 * null must not be remembered. `now` is the clock the back-off reads; `fetch` is for tests.
 */
export function makeBarcodeLookup({
  fdcApiKey = "", userAgent = DEFAULT_USER_AGENT, timeoutMs = TIMEOUT_MS, fetch = globalThis.fetch, now = Date.now,
} = {}) {
  const headers = { "User-Agent": userAgent || DEFAULT_USER_AGENT, Accept: "application/json" };
  const backoffUntil = { off: 0, usda: 0 };

  /** The body as text, read no further than MAX_BODY_BYTES, and abandoned when `signal` fires. */
  async function readBody(res, signal) {
    if (Number(res.headers.get("content-length")) > MAX_BODY_BYTES) {
      res.body?.cancel().catch(() => {});
      throw new BodyTooBig();
    }
    if (!res.body) return "";
    const reader = res.body.getReader();
    const aborted = new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    aborted.catch(() => {});
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        if (signal.aborted) throw signal.reason;
        const { done, value } = await Promise.race([reader.read(), aborted]);
        if (done) break;
        total += value.byteLength;
        if (total > MAX_BODY_BYTES) throw new BodyTooBig();
        chunks.push(value);
      }
    } catch (err) {
      reader.cancel().catch(() => {});
      throw err;
    }
    return new TextDecoder().decode(Buffer.concat(chunks));
  }

  /** Leave a source alone for `ms`, or as long as its Retry-After says (seconds or an HTTP date), kept in range. */
  function backOff(source, res, ms = BACKOFF_MS) {
    const header = res?.headers.get("retry-after")?.trim();
    if (header) {
      // Seconds are digits only; a date has letters in it. "-5" and the like mean nothing.
      const wait = /^\d+(\.\d+)?$/.test(header) ? Number(header) * 1000 : /[a-z]/i.test(header) ? Date.parse(header) - now() : NaN;
      if (Number.isFinite(wait)) ms = Math.min(Math.max(wait, BACKOFF_MIN_MS), BACKOFF_MAX_MS);
    }
    // A shorter wait never cuts one already in force (a late 429 must not shorten a ban).
    backoffUntil[source] = Math.max(backoffUntil[source], now() + ms);
    return backoffUntil[source] - now();
  }
  const failedInARow = { off: 0, usda: 0 };
  const refused403 = { off: false, usda: false }; // the last answer from this source was a 403

  /**
   * GET a URL as JSON: `{ data, json }` (`json` is whether the answer said it was JSON), or
   * `{ failed: true }` for every other way it can go wrong, each logged. Open Food Facts'
   * "no such product" is a 404 with a JSON body, which is read like any other answer; every
   * other non-2xx is a failure. `label` is what is logged in place of the URL, which may hold a
   * key, and so is never logged itself. `outcome.sent` counts the requests really sent.
   */
  async function getJson(url, label, source, outcome) {
    const signal = AbortSignal.timeout(timeoutMs);
    let target = new URL(url);
    let res;
    try {
      for (let hop = 0; ; hop++) {
        outcome.sent = (outcome.sent ?? 0) + 1;
        res = await fetch(target.href, { headers, signal, redirect: "manual" });
        const where = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
        if (!where) break;
        res.body?.cancel().catch(() => {});
        const next = new URL(where, target);
        if (next.protocol !== "https:" || next.host !== target.host) {
          console.error(`${label}: redirected to another host, not followed`); // the address is not logged: it may carry the key
          return { failed: true };
        }
        if (hop >= MAX_REDIRECTS) {
          console.error(`${label}: too many redirects`);
          return { failed: true };
        }
        target = next;
      }
    } catch (err) {
      console.error(`${label}: ${signal.aborted ? "timed out" : `no answer (${err.name}${err.cause?.code ? " " + err.cause.code : ""})`}`);
      // Only a connection that was refused, reset or could not be reached counts. A timeout may
      // be this server's own stall as much as the source's, so it neither counts nor clears.
      if (!signal.aborted && CONNECTION_FAILURES.has(err.cause?.code ?? err.code) && ++failedInARow[source] >= DOWN_AFTER) {
        failedInARow[source] = 0;
        const ms = backOff(source, null, DOWN_BACKOFF_MS);
        console.error(`Outside food database refusing us: ${label}: ${DOWN_AFTER} connections in a row refused, reset or unreachable (timeouts are not counted), leaving it alone for ${Math.round(ms / 60_000)} minutes`);
      }
      return { failed: true };
    }
    failedInARow[source] = 0;
    if (res.status !== 403) refused403[source] = false;
    const offNotFound = source === "off" && res.status === 404;
    if (!res.ok && !offNotFound) {
      res.body?.cancel().catch(() => {});
      if (res.status === 403) {
        // A first 403 may be a blip: five minutes. One again on the first try after that is a ban: an hour.
        const ms = backOff(source, res, refused403[source] ? BAN_BACKOFF_MS : FIRST_403_BACKOFF_MS);
        refused403[source] = true;
        console.error(`Outside food database refusing us: ${label}: HTTP 403, leaving it alone for ${Math.round(ms / 60_000)} minutes`);
      } else if (res.status === 429 || res.status === 503) {
        console.error(`${label}: HTTP ${res.status}, leaving it alone for ${Math.round(backOff(source, res) / 1000)} seconds`);
      } else {
        console.error(`${label}: HTTP ${res.status}`);
      }
      return { failed: true };
    }
    let body;
    try {
      body = await readBody(res, signal);
    } catch (err) {
      console.error(
        `${label}: ${
          err instanceof BodyTooBig ? `the answer was over ${MAX_BODY_BYTES} bytes, not read`
          : signal.aborted ? "timed out reading the answer"
          : `the connection broke while reading the answer (${err.name})`
        }`,
      );
      return { failed: true };
    }
    try {
      return { data: JSON.parse(body), json: /json/i.test(res.headers.get("content-type") ?? "") };
    } catch {
      console.error(`${label}: ${offNotFound ? "HTTP 404 with an answer that was not JSON" : "the answer was not JSON"}`);
      return { failed: true };
    }
  }

  /** Whether a source may be asked now; one being left alone makes a miss unreliable. */
  function open(source, outcome) {
    if (now() < backoffUntil[source]) {
      outcome.unreliable = true;
      return false;
    }
    return true;
  }

  async function openFoodFacts(gtin, outcome) {
    if (!open("off", outcome)) return null;
    const code = displayBarcode(gtin);
    const fields = "code,product_name,brands,serving_size,serving_quantity,serving_quantity_unit,nutriments";
    const got = await getJson(
      `https://world.openfoodfacts.org/api/v2/product/${code}?fields=${fields}`,
      `open food facts ${code}`,
      "off",
      outcome,
    );
    const data = got.data;
    // Documented "not found": a JSON answer whose `status` is 0 (HTTP 404, or 200 for a code it
    // calls invalid). Anything else that is not a product is an answer we do not understand.
    if (!(got.json && data?.status === 0) && (got.failed || data?.status !== 1 || !data.product || typeof data.product !== "object")) {
      outcome.unreliable = true;
      return null;
    }
    if (data.status === 0) return null;
    const p = data.product;
    const n = p.nutriments ?? {};
    const kcal = number(n["energy-kcal_100g"]);
    if (kcal === null) return null; // no calorie figure, so nothing to log
    const serving = number(p.serving_quantity);
    const product = {
      name: text(p.product_name),
      brand: text(p.brands),
      kcal_100g: round1(kcal),
      protein_100g: round1(number(n.proteins_100g) ?? 0),
      carbs_100g: round1(number(n.carbohydrates_100g) ?? 0),
      fat_100g: round1(number(n.fat_100g) ?? 0),
      serving_g: serving > 0 && serving <= 5000 ? round1(serving) : null,
      serving_text: text(p.serving_size),
      unit: p.serving_quantity_unit === "ml" ? "ml" : "g",
      source: "off",
    };
    if (!plausible(product)) {
      console.error(`open food facts ${code}: implausible numbers, ignored`);
      return null;
    }
    return product;
  }

  async function usda(gtin, outcome) {
    if (!fdcApiKey) return null;
    if (!open("usda", outcome)) return null;
    // One search carries every form of the barcode, because USDA finds a product only by the
    // form it wrote (issue #96). The search matches any of the words.
    const forms = usdaBarcodeForms(gtin);
    const query = new URLSearchParams({ api_key: fdcApiKey, query: forms.join(" "), dataType: "Branded", pageSize: "10" });
    const got = await getJson(`https://api.nal.usda.gov/fdc/v1/foods/search?${query}`, `usda ${gtin}`, "usda", outcome);
    const data = got.data;
    // Documented "not found": a JSON 200 whose `foods` is a list (an empty one when nothing
    // matched). A 404, an error object or no list at all is a source we cannot read.
    if (got.failed || !got.json || !Array.isArray(data?.foods)) {
      outcome.unreliable = true;
      return null;
    }
    // The search is full text, so a result is only ours if its barcode is this one. USDA can
    // hold more than one record for a barcode, so the newest that matches is taken.
    const ours = (f) => {
      const written = String(f?.gtinUpc ?? "").replace(/\D/g, "");
      return normalizeBarcode(written) === gtin || forms.includes(written);
    };
    const food = data.foods
      .filter(ours)
      .sort((a, b) => String(b.publishedDate ?? "").localeCompare(String(a.publishedDate ?? "")))[0];
    if (!food) {
      // "Nothing found" only when USDA reports no error and says every hit is among the results
      // read: with more hits than results (it is full text, and we read one page of 10), the
      // product may be on a later page.
      if (data.error !== undefined || data.errors !== undefined || !(data.totalHits <= data.foods.length)) outcome.unreliable = true;
      return null;
    }
    if (!Array.isArray(food.foodNutrients)) {
      console.error(`usda ${gtin}: foodNutrients is not a list, ignored`);
      outcome.unreliable = true;
      return null;
    }
    const nutrients = food.foodNutrients;
    const nutrient = (id) => number(nutrients.find((f) => f?.nutrientId === id)?.value);
    const kcal = nutrient(1008);
    if (kcal === null) return null;
    const unitName = String(food.servingSizeUnit ?? "").toLowerCase();
    const unit = unitName === "ml" || unitName === "mlt" ? "ml" : "g";
    const known = ["g", "grm", "ml", "mlt"].includes(unitName);
    const serving = number(food.servingSize);
    const product = {
      name: unshout(text(food.description)),
      brand: unshout(text(food.brandName) || text(food.brandOwner)),
      kcal_100g: round1(kcal),
      protein_100g: round1(nutrient(1003) ?? 0),
      carbs_100g: round1(nutrient(1005) ?? 0),
      fat_100g: round1(nutrient(1004) ?? 0),
      serving_g: known && serving > 0 && serving <= 5000 ? round1(serving) : null,
      serving_text: text(food.householdServingFullText) || (known && serving > 0 ? `${round1(serving)} ${unit}` : ""),
      unit,
      source: "usda",
    };
    if (!plausible(product)) {
      console.error(`usda ${gtin}: implausible numbers, ignored`);
      return null;
    }
    return product;
  }

  /**
   * Open Food Facts knows the product but gives no serving at all (issue #212): USDA may know the
   * same barcode, so its serving is asked for. Never changes `product`; says what it found:
   * `{ status: "borrowed", serving_g, serving_text }`, `{ status: "nothing" }` (USDA answered
   * and has no serving that fits: worth remembering), `{ status: "unreliable" }` (USDA failed, was
   * slow, refused or is being left alone: not worth remembering) or `{ status: "skipped" }` (not asked).
   * Only the serving is taken, Open Food Facts' numbers and credit stay, and only when:
   * the product has no serving text at all (a text it has is the page's to read, and a USDA weight
   * could disagree with it); USDA's calories per 100 g are within `SERVING_KCAL_MARGIN`; its serving is
   * in the same unit; and it is at least `MIN_SERVING_G`, so a record's 0.1 g is not a default.
   */
  async function borrowServing(gtin, product) {
    if (!fdcApiKey || product.serving_g !== null || product.serving_text) return { status: "skipped" };
    const scratch = {};
    let other;
    try {
      other = await usda(gtin, scratch);
    } catch {
      return { status: "unreliable" };
    }
    if (scratch.unreliable) return { status: "unreliable" };
    if (!other || other.serving_g === null || other.unit !== product.unit || other.serving_g < MIN_SERVING_G) return { status: "nothing" };
    const a = product.kcal_100g;
    const b = other.kcal_100g;
    if (!(a > 0 && b > 0) || Math.abs(a - b) / Math.max(a, b) > SERVING_KCAL_MARGIN) return { status: "nothing" };
    return { status: "borrowed", serving_g: other.serving_g, serving_text: other.serving_text };
  }

  async function lookupBarcode(gtin, outcome = {}) {
    for (const [name, source] of [["open food facts", openFoodFacts], ["usda", usda]]) {
      try {
        const product = await source(gtin, outcome);
        if (product) {
          if (name === "open food facts" && product.serving_g === null) {
            const got = await borrowServing(gtin, product);
            outcome.serving = got.status; // the route remembers a "nothing" so USDA is not asked for it again
            if (got.status === "borrowed") Object.assign(product, { serving_g: got.serving_g, serving_text: got.serving_text });
          }
          return product;
        }
      } catch (err) {
        // A well-formed answer of an unexpected shape: a miss for this source, never a 500.
        console.error(`${name} ${gtin}: the answer had an unexpected shape (${err.name})`);
        outcome.unreliable = true;
      }
    }
    return null;
  }
  /** Whether any source could be asked right now; false while every one is being left alone. */
  lookupBarcode.borrowServing = borrowServing;
  /** Whether USDA could be asked now (a key, and not being left alone). */
  lookupBarcode.usdaAvailable = () => Boolean(fdcApiKey) && now() >= backoffUntil.usda;
  lookupBarcode.available = () => now() >= backoffUntil.off || (Boolean(fdcApiKey) && now() >= backoffUntil.usda);
  return lookupBarcode;
}

/** How far apart two databases' calories per 100 g may be for one's serving to go with the other's numbers. */
const SERVING_KCAL_MARGIN = 0.15;
/** The least a serving can be and become the default amount: a drink-mix stick of 3 g is real, 0.1 g is a mistake. */
export const MIN_SERVING_G = 2;

/**
 * The barcode that always misses under FAKE_AI=1, so the label path can be tried by hand. It
 * was 00000000 until 2026-12-01, but that is a store's own number (storeBarcode).
 */
export const FAKE_MISS_BARCODE = "11111115";

/**
 * The barcode under FAKE_AI=1 whose product has no serving, so the AI's guess at one (issue #213) can
 * be tried by hand.
 */
export const FAKE_NO_SERVING_BARCODE = "33333335";

/** Canned lookup for running the app without the outside databases (FAKE_AI=1). */
export async function fakeBarcodeLookup(gtin) {
  if (gtin === normalizeBarcode(FAKE_MISS_BARCODE)) return null;
  if (gtin === normalizeBarcode(FAKE_NO_SERVING_BARCODE)) {
    return {
      name: "Sample chocolate chip cookies (fake lookup)", brand: "Fake Foods", kcal_100g: 480, protein_100g: 5,
      carbs_100g: 65, fat_100g: 22, serving_g: null, serving_text: "", unit: "g", source: "off",
    };
  }
  return {
    name: "Sample peanut butter (fake lookup)",
    brand: "Fake Foods",
    kcal_100g: 588,
    protein_100g: 25,
    carbs_100g: 20,
    fat_100g: 50,
    serving_g: 32,
    serving_text: "2 tbsp (32 g)",
    unit: "g",
    source: "off",
  };
}
fakeBarcodeLookup.free = true; // no outside database is asked, so the route's limits do not apply to it
