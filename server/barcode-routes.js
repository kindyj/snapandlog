// The barcode routes, all after the sign-in check: scanning a barcode (GET /api/foods/barcode/:code),
// a person's own numbers for a product (PUT), "Yes, that is my food" for a database's answer about a
// store's own number (POST .../keep), the AI's guess at a serving size (POST .../serving-guess), a report
// of the numbers another person read from a label (POST .../report) with the admin's list of those labels
// and the way to remove one (GET /api/admin/labels, DELETE /api/admin/labels/:id), and
// reading a nutrition label (POST /api/foods/label). With them go the helpers only they use, the
// answers held for a person's "Yes" (offers), the memory of barcodes no database knows, and the
// limits on asking the outside food databases. createApp adds them to its one router stack by calling
// registerBarcodes where they were registered before, in server/app.js. server/barcode.js is still the
// only file that talks to the food databases: the routes ask them only through ctx's lookupBarcode.
// The AI calls go through startAiCall, runAiCall and aiCall, which stay in server/app.js and come in
// ctx. Nothing at module level here keeps state: the module is evaluated once, and every app a
// process builds shares it; the held answers and the lookup counters are made in registerBarcodes,
// once per app.
import crypto from "node:crypto";
import { z } from "zod";
import { HttpError, ImageDataUrl, MAX_IMAGE_BASE64, many, parse } from "./app-helpers.js";
import { displayBarcode, normalizeBarcode, per100FromServing, storeBarcode } from "./barcode.js";
import { clientAddress } from "./throttle.js";

// Stored as the 14-digit GTIN, so a UPC-A and its EAN-13 form are the same product.
const Barcode = z
  .string()
  .refine((v) => normalizeBarcode(v) !== null, "That barcode number is not right. Check the digits.")
  .transform(normalizeBarcode);
const LabelRequest = z.object({
  barcode: Barcode.optional(),
  label: z.string({ error: "Add a photo of the nutrition label." }).pipe(ImageDataUrl),
  front: ImageDataUrl.nullish(),
});
// A person's own numbers for a product, per 100 g (or 100 ml).
const ProductEdit = z.object({
  name: z.string().trim().min(1, "Name the product.").max(120),
  brand: z.string().trim().max(120).default(""),
  kcal_100g: z.number().min(0).max(900),
  protein_100g: z.number().min(0).max(100),
  carbs_100g: z.number().min(0).max(100),
  fat_100g: z.number().min(0).max(100),
  serving_g: z.number().gt(0).max(5000).nullable().default(null),
  serving_text: z.string().trim().max(120).default(""),
  unit: z.enum(["g", "ml"]).default("g"),
  source: z.enum(["label", "edit"]),
});

/** Adds the routes to `app`. `ctx` is createApp's, described where it is built in server/app.js. */
export function registerBarcodes(app, { aiCall, db, guessServing, limits, lookupBarcode, now, readLabel, refuseWhenFull, runAiCall, startAiCall, transaction, utcToday }) {
  // Packaged foods by barcode. Whose numbers are used, in order: this person's own row; the
  // catalogue row cached from an outside database; the outside databases themselves (a hit
  // is cached as a catalogue row); and only then the newest row another person read from a
  // label. So one account's entry can never override an outside database's or another
  // person's own, and a stranger's label entry is only used when nothing else exists.
  // Another person's corrections ('edit') are never shown to anyone else. A number a store
  // made up for itself (storeBarcode, issue #99) can be another food in another store, so for
  // one only the person's own row is used: a weighed one is never looked up, and for any other
  // the outside databases' answer is only put to the person as a question (see `offers`).
  // Open Food Facts' products are cached in off_products, apart from people's own entries, and
  // USDA's as catalogue rows of products; a person's own row records in `origin` the food database
  // its numbers began as (issue #120, Josh's decision; see keepOffApart in db.js).
  const PRODUCT_COLUMNS =
    "barcode, user_id, name, brand, kcal_100g, protein_100g, carbs_100g, fat_100g, serving_g, serving_text, unit, source, origin";
  const productValues = (gtin, userId, p, origin = null) => [
    gtin, userId, p.name, p.brand, p.kcal_100g, p.protein_100g, p.carbs_100g, p.fat_100g,
    p.serving_g, p.serving_text, p.unit, p.source, origin,
  ];
  const OFF_COLUMNS = "barcode, name, brand, kcal_100g, protein_100g, carbs_100g, fat_100g, serving_g, serving_text, unit";
  // This person's guess at the serving size of a product that has none (issue #213): undefined
  // when it has one, or the guess was never asked for; null when the AI was asked and had no
  // answer. Never another person's: the table is read by user id only.
  // A guess is kept; a refusal (the model declined, or its answer was out of range) is remembered
  // for `refusalDays`, then asked again.
  const guessFor = (row, userId) => {
    if (row.serving_g !== null || !userId) return undefined;
    const g = db.prepare("SELECT serving_g, serving_text, utc_day FROM serving_guesses WHERE user_id = ? AND barcode = ?").get(userId, row.barcode);
    if (!g) return undefined;
    if (g.serving_g === null) {
      const oldest = new Date(now() - limits.servingRefusalDays * 86_400_000).toISOString().slice(0, 10);
      return g.utc_day >= oldest ? null : undefined;
    }
    return { serving_g: g.serving_g, serving_text: g.serving_text };
  };
  const productOut = (row, userId) => {
    const guess = guessFor(row, userId);
    return {
      ...productFields(row, userId),
      // `serving_guess` is the guess; `guess_asked` says the AI has been asked, so the page does not ask again.
      ...(guess === undefined ? {} : { guess_asked: true, serving_guess: guess }),
    };
  };
  // The row another person read from a label, as opposed to this person's own or a food database's.
  const othersLabel = (row, userId) => row.source === "label" && row.user_id !== null && row.user_id !== userId;
  const reportedBy = (userId, productId) =>
    db.prepare("SELECT 1 FROM label_reports WHERE user_id = ? AND product_id = ?").get(userId, productId) !== undefined;
  const productFields = (row, userId) => ({
    barcode: displayBarcode(row.barcode),
    name: row.name,
    brand: row.brand,
    kcal_100g: row.kcal_100g,
    protein_100g: row.protein_100g,
    carbs_100g: row.carbs_100g,
    fat_100g: row.fat_100g,
    serving_g: row.serving_g,
    serving_text: row.serving_text,
    unit: row.unit,
    source: row.source,
    origin: row.origin ?? undefined, // the database a person's own numbers began as (issue #120); left out when none
    mine: row.user_id === userId,
    store_barcode: storeBarcode(row.barcode) ?? undefined, // undefined is left out of the JSON
    // Only on another person's label: what a report of it names, and whether this person has reported it.
    ...(othersLabel(row, userId) ? { label_id: row.id, reported: reportedBy(userId, row.id) } : {}),
  });
  const ownProduct = (gtin, userId) =>
    db.prepare("SELECT * FROM products WHERE barcode = ? AND user_id = ?").get(gtin, userId);
  // The shared row for a barcode: Open Food Facts' (off_products), else the one in products, which
  // is USDA's. The code before issue #120 cannot see off_products and caches Open Food Facts' answers
  // in products; it runs beside this during a deploy, and alone after a rollback. Its row is read
  // too, until the next start moves it (keepOffApart). The GET caches a row only where neither
  // table has the barcode; should both have it, off_products is read, as Open Food Facts is asked first.
  const catalogueProduct = (gtin) =>
    db.prepare(`SELECT ${OFF_COLUMNS}, NULL AS user_id, 'off' AS source FROM off_products WHERE barcode = ?`).get(gtin) ??
    db.prepare("SELECT * FROM products WHERE barcode = ? AND user_id IS NULL").get(gtin);

  /**
   * Where a correction's numbers began (issue #120): the food database whose product the person
   * corrected, or null. The product screen shows their own row first, so a correction of it began
   * where that row did; else the shared row (never shown for a store's own number), so a correction
   * began at its database; else another person's label, which is no database.
   */
  const correctionOrigin = (gtin, userId) => {
    const own = ownProduct(gtin, userId);
    if (own) return own.origin;
    return storeBarcode(gtin) ? null : (catalogueProduct(gtin)?.source ?? null);
  };

  /**
   * Saves numbers per 100 g as this person's own row for a barcode, replacing theirs; a new
   * barcode past the limit is refused. The one place an own row is saved. A database answer
   * still waiting for their "Yes" goes with it, so an old screen can never replace what they saved.
   * `origin` is the food database the numbers began as, or null (issue #120).
   */
  function saveOwnProduct(gtin, userId, product, origin) {
    if (!ownProduct(gtin, userId)) {
      refuseWhenFull(); // a new row, on a full database (issue #93); one's own numbers can still be changed
      const saved = db.prepare("SELECT COUNT(*) AS n FROM products WHERE user_id = ?").get(userId).n;
      if (saved >= limits.products) {
        throw new HttpError(429, `You have saved your own numbers for ${many(limits.products)} products, the most an account can.`);
      }
    }
    db.prepare(
      `INSERT INTO products (${PRODUCT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (barcode, COALESCE(user_id, 0)) DO UPDATE SET
         name = excluded.name, brand = excluded.brand, kcal_100g = excluded.kcal_100g,
         protein_100g = excluded.protein_100g, carbs_100g = excluded.carbs_100g, fat_100g = excluded.fat_100g,
         serving_g = excluded.serving_g, serving_text = excluded.serving_text, unit = excluded.unit,
         source = excluded.source, origin = excluded.origin`,
    ).run(...productValues(gtin, userId, product, origin));
    offers.delete(`${userId} ${gtin}`);
    // Their own serving replaces the AI's guess at it (issue #213).
    if (product.serving_g > 0) db.prepare("DELETE FROM serving_guesses WHERE user_id = ? AND barcode = ?").run(userId, gtin);
  }

  // Why a barcode a store made up for itself (storeBarcode) was not found, by its kind.
  const storeMiss = (store) =>
    new HttpError(
      404,
      store === "weighed"
        ? "In the US and Canada, a barcode that starts with 2 is printed by the store on food it weighs and labels " +
          "itself. It holds the store's own number for the food and the price of this one package, so no food " +
          "database can know it."
        : "No food database knows this barcode. It looks like a store's own number for the food rather than the " +
          "maker's, and another store can use the same number for something else.",
      { store_barcode: store },
    );

  // An outside database's answer for a store's own number, waiting for the person to say it is
  // their food (POST .../keep). It is held here, by person and barcode, with an id the question
  // carries, and never cached as a catalogue row, because another store can use the same number
  // for another food. A new scan of the barcode replaces it with a new id, so "Yes" on an older
  // screen cannot save an answer the person never saw. In memory, so a restart forgets them.
  // Each one is made only by a lookup that really went out and was counted against the limits,
  // so there are at most `outsidePerDay` per person and `outsideAllPerMinute` a minute in all
  // (360 in half an hour, at 12); expired ones are swept, oldest first, whenever one is added,
  // and past `limits.pendingAnswers` (reachable only by a lookup exempt from the limits, the
  // FAKE_AI one) the oldest go first.
  const offers = new Map(); // `${userId} ${gtin}` -> { id, product, at }, oldest first
  app.locals.pendingAnswers = () => offers.size; // for the tests
  /** Holds a database's answer for this person's "Yes", and answers its id. */
  function offer(userId, gtin, product) {
    const t = now();
    for (const [key, o] of offers) {
      if (t - o.at < limits.pendingAnswerMs && offers.size < limits.pendingAnswers) break;
      offers.delete(key);
    }
    const key = `${userId} ${gtin}`;
    const id = crypto.randomUUID();
    offers.delete(key); // so that the map stays oldest first
    offers.set(key, { id, product, at: t });
    return id;
  }

  // Barcodes the outside databases do not know are remembered for `limits.outsideMissMs`, by
  // the app's clock, so the same unknown barcode is not asked about again. Only a miss both
  // sources really answered is kept: a failure or a source being left alone is not one.
  const rememberedMiss = (gtin) => {
    const at = db.prepare("SELECT checked_at FROM outside_misses WHERE barcode = ?").get(gtin)?.checked_at;
    return at !== undefined && now() - at < limits.outsideMissMs;
  };
  const rememberMiss = (gtin) => {
    db.prepare("DELETE FROM outside_misses WHERE checked_at <= ?").run(now() - limits.outsideMissMs);
    db.prepare("INSERT INTO outside_misses (barcode, checked_at) VALUES (?, ?) ON CONFLICT (barcode) DO UPDATE SET checked_at = excluded.checked_at").run(gtin, now());
  };

  // Outside lookups sent, by when, in memory (so a restart forgets them): one list per account
  // (24 hours), one per visitor (the key sign-in counts failures by; a minute), and one for the
  // whole server (a minute). First come, first served (see "Limits on lookups sent" in
  // docs/barcodes-and-food-data.md).
  const outsideByUser = new Map();
  const outsideByVisitor = new Map();
  let outsideAll = [];
  const MINUTE = 60_000;
  const DAY = 24 * 60 * MINUTE;
  const within = (list, t, span) => list.filter((at) => t - at < span);
  app.locals.outsideCounters = () => ({ accounts: outsideByUser.size, visitors: outsideByVisitor.size }); // for the tests
  const notAnswering = () =>
    new HttpError(503, "The food databases are not answering right now. Photograph the nutrition label instead, or try again in a few minutes.", { label: true });
  /** The error to refuse with if this account and visitor may not make an outside lookup now, else null. Counts nothing. */
  const outsideRefusal = (userId, visitor) => {
    if (lookupBarcode.free) return null;
    const t = now();
    const mine = within(outsideByUser.get(userId) ?? [], t, DAY);
    if (mine.length >= limits.outsidePerDay) {
      return new HttpError(429, `You have used all ${many(limits.outsidePerDay)} barcode lookups for the last 24 hours. Photograph the nutrition label instead.`, { label: true });
    }
    if (within(mine, t, MINUTE).length >= limits.outsidePerMinute) {
      return new HttpError(429, "That is a lot of barcodes in a minute. Wait a minute, or photograph the nutrition label instead.", { label: true });
    }
    if (within(outsideByVisitor.get(visitor) ?? [], t, MINUTE).length >= limits.outsideVisitorPerMinute) {
      return new HttpError(429, "A lot of barcodes have been looked up from your network this minute. Wait a minute, or photograph the nutrition label instead.", { label: true });
    }
    outsideAll = within(outsideAll, t, MINUTE);
    if (outsideAll.length >= limits.outsideAllPerMinute) {
      return new HttpError(503, "Everyone is looking up barcodes right now. Try again in a minute, or photograph the nutrition label instead.", { label: true });
    }
    return null;
  };
  /** Counts a lookup that is about to be sent, and forgets every account and visitor with nothing left in its window. */
  const outsideReserve = (userId, visitor) => {
    if (lookupBarcode.free) return;
    const t = now();
    outsideByUser.set(userId, [...within(outsideByUser.get(userId) ?? [], t, DAY), t]);
    outsideByVisitor.set(visitor, [...within(outsideByVisitor.get(visitor) ?? [], t, MINUTE), t]);
    outsideAll.push(t);
    for (const [map, span] of [[outsideByUser, DAY], [outsideByVisitor, MINUTE]]) {
      if (map.size > limits.outsideSweepAt) for (const [id, list] of map) if (!list.some((at) => t - at < span)) map.delete(id);
    }
  };

  app.get("/api/foods/barcode/:code", async (req, res) => {
    const gtin = parse(Barcode, req.params.code);
    // A weighed number is never looked up, so it never meets the limits or the miss memory.
    const store = storeBarcode(gtin);
    if (store === "weighed") {
      const own = ownProduct(gtin, req.user.id);
      if (!own) throw storeMiss(store);
      return res.json({ product: productOut(own, req.user.id) });
    }
    // A catalogue row for a store's own number is never used, even one cached before #99.
    let row = ownProduct(gtin, req.user.id) ?? (store ? undefined : catalogueProduct(gtin));
    // The outside step. A limit is answered first, a remembered miss or not, so that a person
    // at a limit cannot use the miss memory to ask other people's questions for free. Why the
    // databases could not settle it is kept in `outsideProblem`. Another person's label read is
    // returned only once the databases clearly said "not here" (`settled`), never in place of
    // an answer they were not asked for, could not give or were not allowed to be asked.
    let outsideProblem = null;
    let settled = false;
    let justLookedUp = false; // this very request already asked the databases, USDA for a serving included
    if (!row) {
      const visitor = clientAddress(req).key;
      outsideProblem = outsideRefusal(req.user.id, visitor);
      if (!outsideProblem && rememberedMiss(gtin)) settled = true;
      else if (!outsideProblem && lookupBarcode.available?.() === false) outsideProblem = notAnswering();
      else if (!outsideProblem) {
        const outcome = {};
        outsideReserve(req.user.id, visitor); // nothing awaited between the check and this; the lookup sends at least one request, as `available()` was true
        const found = await lookupBarcode(gtin, outcome);
        if (found && store) {
          // Never cached or remembered: each person's first scan of it is a lookup of their own.
          const id = offer(req.user.id, gtin, found);
          return res.json({ question: productOut({ ...found, barcode: gtin, user_id: null }, req.user.id), offer: id });
        }
        if (found) {
          // Another request may have cached it while this one waited, perhaps from the other
          // database; theirs stands. Nothing is awaited between this read and the insert, but
          // another process (two overlap during a deploy) can write between them, so the insert
          // gives way to a row already there, and the row read after it is the one that stands.
          row = catalogueProduct(gtin);
          if (!row && found.source === "off") {
            db.prepare(`INSERT INTO off_products (${OFF_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(
              gtin, found.name, found.brand, found.kcal_100g, found.protein_100g, found.carbs_100g, found.fat_100g,
              found.serving_g, found.serving_text, found.unit,
            );
          } else if (!row) {
            db.prepare(`INSERT INTO products (${PRODUCT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(
              ...productValues(gtin, null, found),
            );
          }
          row ??= catalogueProduct(gtin);
          justLookedUp = true;
          // USDA was asked for the serving Open Food Facts lacks and had none that fits: not again today.
          if (outcome.serving === "nothing") rememberMiss(gtin);
        } else if (outcome.unreliable) {
          outsideProblem = notAnswering();
        } else {
          rememberMiss(gtin);
          settled = true;
        }
      }
    }
    // A catalogue row from Open Food Facts with no serving at all: USDA may have one (issue #212).
    // One more outside lookup, counted against the same limits and held to the same back-off; a
    // limit just leaves the row as it is. A USDA that had nothing is remembered like a miss
    // (`outside_misses`, for `outsideMissMs`); a failure is not, so the next scan tries again.
    // Only the shared row, and only where its serving is still empty, is filled in.
    if (
      row && !justLookedUp && row.user_id === null && !store && row.source === "off" && row.serving_g === null && !row.serving_text &&
      lookupBarcode.borrowServing && lookupBarcode.usdaAvailable?.() && !rememberedMiss(gtin)
    ) {
      const visitor = clientAddress(req).key;
      if (!outsideRefusal(req.user.id, visitor)) {
        outsideReserve(req.user.id, visitor);
        const got = await lookupBarcode.borrowServing(gtin, row);
        if (got.status === "borrowed") {
          // The row is in off_products, or, cached by the code before issue #120, still in products.
          const fill = "SET serving_g = ?, serving_text = CASE WHEN serving_text = '' THEN ? ELSE serving_text END WHERE barcode = ? AND serving_g IS NULL";
          db.prepare(`UPDATE off_products ${fill}`).run(got.serving_g, got.serving_text, gtin);
          db.prepare(`UPDATE products ${fill} AND user_id IS NULL AND source = 'off'`).run(got.serving_g, got.serving_text, gtin);
          row = catalogueProduct(gtin) ?? row;
        } else if (got.status === "nothing") {
          rememberMiss(gtin);
        }
      }
    }
    // A store's own number: never another person's label, and a refusal or failure is said as such.
    if (!row && store) throw outsideProblem ?? storeMiss(store);
    if (!row && settled) {
      row = db
        .prepare(
          `SELECT * FROM products WHERE barcode = ? AND user_id IS NOT NULL AND user_id != ? AND source = 'label'
              AND unshared_at IS NULL
            ORDER BY id DESC LIMIT 1`,
        )
        .get(gtin, req.user.id);
    }
    if (!row && outsideProblem) throw outsideProblem;
    if (!row) throw new HttpError(404, "No food database knows this barcode. Photograph the nutrition label instead.");
    res.json({ product: productOut(row, req.user.id) });
  });

  // Saves this person's own numbers for a product: what the AI read from a label after they
  // checked it, or their correction of numbers they think are wrong.
  app.put("/api/foods/barcode/:code", (req, res) => {
    const gtin = parse(Barcode, req.params.code);
    const product = parse(ProductEdit, req.body);
    // A label is the person's own package; a correction began where the numbers corrected did.
    saveOwnProduct(gtin, req.user.id, product, product.source === "edit" ? correctionOrigin(gtin, req.user.id) : null);
    res.json({ product: productOut(ownProduct(gtin, req.user.id), req.user.id) });
  });

  // "Yes, that is my food": a database's answer for a store's own number, put to this person
  // by the GET above, is saved as their own row. It keeps the database's source, so the
  // product screen still credits it, and nobody else ever sees it. The numbers come from the
  // server's own copy of the answer, never from the request, which names only the answer's id.
  // It never replaces a row the person already has (saved from another screen, say).
  app.post("/api/foods/barcode/:code/keep", (req, res) => {
    const gtin = parse(Barcode, req.params.code);
    const { offer: id } = parse(z.object({ offer: z.string().max(100) }), req.body ?? {});
    if (ownProduct(gtin, req.user.id)) {
      throw new HttpError(409, "You already have your own numbers for this barcode, so nothing was changed. Scan it again to use them.");
    }
    const o = offers.get(`${req.user.id} ${gtin}`);
    if (!o || now() - o.at >= limits.pendingAnswerMs) throw new HttpError(409, "That answer is no longer here. Scan the barcode again.");
    if (o.id !== id) throw new HttpError(409, "The food database's answer for this barcode has changed since this screen was shown. Scan it again.");
    saveOwnProduct(gtin, req.user.id, o.product, o.product.source);
    res.json({ product: productOut(ownProduct(gtin, req.user.id), req.user.id) });
  });

  // "Report these numbers", on the numbers another person read from a label: one report for each person
  // and label, so a second changes nothing. The label stays visible to others until an admin removes it
  // (below). `label_id` is the row the person was shown: by the time they report, the newest label for the
  // barcode may be another person's. It counts only with its own barcode, since a row's id is given out
  // again after its account is deleted.
  app.post("/api/foods/barcode/:code/report", (req, res) => {
    const gtin = parse(Barcode, req.params.code);
    const { label_id: id } = parse(z.object({ label_id: z.number().int().positive() }), req.body ?? {});
    const row = db.prepare("SELECT * FROM products WHERE id = ? AND barcode = ? AND unshared_at IS NULL").get(id, gtin);
    if (!row || !othersLabel(row, req.user.id) || storeBarcode(gtin)) {
      throw new HttpError(404, "These numbers are no longer shown to other people, so there is nothing to report.");
    }
    if (reportedBy(req.user.id, id)) return res.json({ ok: true });
    // The checks, the full-database guard and the insert are one synchronous step, so nothing comes between.
    const time = (ms) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
    const mine = db
      .prepare("SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE created_at > ?) AS recent FROM label_reports WHERE user_id = ?")
      .get(time(now() - 24 * 60 * 60_000), req.user.id);
    if (mine.recent >= limits.labelReportsPer24h) {
      throw new HttpError(429, `You have reported ${many(limits.labelReportsPer24h)} labels in the last 24 hours, the most an account can. Please try again tomorrow.`);
    }
    if (mine.total >= limits.labelReports) {
      throw new HttpError(429, `You have ${many(limits.labelReports)} reports waiting to be looked at, the most an account can.`);
    }
    refuseWhenFull();
    db.prepare("INSERT INTO label_reports (user_id, product_id, created_at) VALUES (?, ?, ?)").run(req.user.id, id, time(now()));
    res.status(201).json({ ok: true });
  });

  // The labels people have reported that others are still shown, the latest reported first. It names
  // neither who saved a label nor who reported it.
  const REPORTED = `FROM label_reports r JOIN products p ON p.id = r.product_id WHERE p.source = 'label' AND p.unshared_at IS NULL`;
  const reportedLabels = () => ({
    labels: db
      .prepare(
        `SELECT p.id, p.barcode, p.name, p.brand, p.kcal_100g, p.protein_100g, p.carbs_100g, p.fat_100g, p.serving_g, p.serving_text,
                p.unit, COUNT(*) AS reports, MAX(r.created_at) AS last_reported_at
           ${REPORTED} GROUP BY p.id ORDER BY last_reported_at DESC, p.id DESC LIMIT ?`,
      )
      .all(limits.reportedLabelsShown)
      .map((r) => ({ ...r, barcode: displayBarcode(r.barcode) })),
    total: db.prepare(`SELECT COUNT(DISTINCT p.id) AS n ${REPORTED}`).get().n,
  });
  const adminOnly = (req) => {
    if (req.user.role !== "admin") throw new HttpError(403, "Only an admin can do that.");
  };
  app.get("/api/admin/labels", (req, res) => {
    adminOnly(req);
    res.json(reportedLabels());
  });

  // Removes a reported label: nobody but the person who saved it is shown it again. Their own row stays
  // as it is and still answers their scans; only the sharing stops, and it stays stopped if they save
  // over it. The reports, dealt with, go. Only a label with a report can be removed: the id is from a
  // list that may be old, and an id given out again since to another row has none.
  app.delete("/api/admin/labels/:id", (req, res) => {
    adminOnly(req);
    const { id } = parse(z.object({ id: z.string().regex(/^\d{1,15}$/).transform(Number) }), req.params);
    transaction(() => {
      if (!db.prepare("DELETE FROM label_reports WHERE product_id = ?").run(id).changes) {
        throw new HttpError(404, "That label is no longer in the list. Check the list again.");
      }
      db.prepare("UPDATE products SET unshared_at = ? WHERE id = ?").run(new Date(now()).toISOString().slice(0, 19).replace("T", " "), id);
    });
    console.log(`Reported label: admin ${req.user.id} removed label ${id} from what other people are shown.`);
    res.json(reportedLabels());
  });

  // The AI's guess at the serving size of a scanned product that no food database gives one for
  // (issue #213). The page asks for it once, after it has shown the product, so a scan is never
  // slower for it and a failure leaves the screen as it was. It is a Claude call, refused over the
  // person's daily cap and held to the window for unanswered calls like any other, and recorded
  // in ai_calls, but it is not one of their daily estimates: its row is `extra = 2`. It has its own
  // bound instead, counted from those rows, which are written before the call and never deleted,
  // so every attempt that gets as far as the model counts, answered or not, and nothing the person
  // saves afterwards gives an attempt back (`servingGuessesPerDay`). It is asked only for a product
  // whose facts came from a food database (the shared Open Food Facts or USDA row): a product the
  // person typed or photographed is theirs, and so is its serving. A person with their own row over
  // the shared one is not asked about it. A store's own number is never guessed about. The guess is
  // kept for this person only, in `serving_guesses`; a real serving, or one the person types,
  // takes its place, and nobody else is shown it. The model is given the product's name, brand and
  // calories, which anyone can edit in the databases, as data (`analyze.js`).
  const guessing = new Set(); // "user barcode" while its call is under way: one call at a time for each
  app.post("/api/foods/barcode/:code/serving-guess", async (req, res) => {
    const gtin = parse(Barcode, req.params.code);
    const userId = req.user.id;
    if (storeBarcode(gtin)) {
      throw new HttpError(409, "A store's own barcode number can be another food in another store, so the AI is not asked about it.");
    }
    const own = ownProduct(gtin, userId);
    const row = own ?? catalogueProduct(gtin);
    if (!row) throw new HttpError(404, "No food database knows this barcode.");
    const out = () => res.json({ product: productOut(row, userId) });
    if (!guessServing || own || row.serving_g !== null) return out();
    if (guessFor(row, userId) !== undefined) return out();
    const key = `${userId} ${gtin}`;
    if (guessing.has(key)) return out(); // already being asked: this screen asks again, or shows the answer, later
    const day = utcToday();
    const asked = db.prepare("SELECT COUNT(*) AS n FROM ai_calls WHERE user_id = ? AND utc_day = ? AND extra = 2").get(userId, day).n;
    if (asked >= limits.servingGuessesPerDay) {
      throw new HttpError(429, `You have asked the AI for ${many(limits.servingGuessesPerDay)} serving sizes today, the most for one day.`);
    }
    const kept = db
      .prepare(
        `SELECT COUNT(*) AS n FROM serving_guesses g WHERE g.user_id = ? AND NOT EXISTS
           (SELECT 1 FROM products p WHERE p.barcode = g.barcode AND (p.user_id IS NULL OR p.user_id = g.user_id) AND p.serving_g IS NOT NULL)
           AND NOT EXISTS (SELECT 1 FROM off_products o WHERE o.barcode = g.barcode AND o.serving_g IS NOT NULL)`,
      )
      .get(userId).n;
    if (kept >= limits.servingGuesses) throw new HttpError(429, "You have as many guessed serving sizes saved as an account can have.");
    refuseWhenFull();
    // Nothing is awaited between the checks above and the row startAiCall writes, so a burst of
    // requests cannot pass the count together, and `guessing` makes one barcode one call.
    guessing.add(key);
    const remember = (guess) =>
      db
        .prepare(
          `INSERT INTO serving_guesses (user_id, barcode, serving_g, serving_text, utc_day) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (user_id, barcode) DO UPDATE SET serving_g = excluded.serving_g,
             serving_text = excluded.serving_text, utc_day = excluded.utc_day, created_at = datetime('now')`,
        )
        .run(userId, row.barcode, guess?.serving_g ?? null, guess?.serving_text ?? "", day);
    try {
      const product = { name: row.name, brand: row.brand, kcalPer100g: row.kcal_100g };
      const call = startAiCall(req, "You can type the serving size instead.", 2, guessServing.worstUsd?.(product));
      const { guess } = await runAiCall(req, "serving guess", call, () => guessServing(product));
      remember(guess); // a number out of range is no guess, and is not asked again for a while
    } catch (err) {
      // The model declining is remembered like an out-of-range answer. A reply that was cut off or
      // could not be read, an error and a timeout are not an answer: a later scan asks again.
      if (err?.status === 422 && err.usage) remember(null);
      throw err;
    } finally {
      guessing.delete(key);
    }
    out();
  });

  // Reads a package's nutrition label from a photo, with an optional photo of the front for
  // the name. It saves nothing: the person checks the numbers, then saves them with the PUT.
  // It is a Claude call, so it counts toward the same daily cap as an estimate.
  app.post("/api/foods/label", async (req, res) => {
    const body = parse(LabelRequest, req.body);
    const split = (dataUrl) => ({
      mediaType: dataUrl.slice(5, dataUrl.indexOf(";")),
      base64: dataUrl.slice(dataUrl.indexOf(",") + 1),
    });
    const label = split(body.label);
    const front = body.front ? split(body.front) : null;
    if ([label, front].some((img) => img && img.base64.length > MAX_IMAGE_BASE64)) {
      throw new HttpError(413, "That photo is too large.");
    }
    const { label: read } = await aiCall(req, `label read front=${Boolean(front)}`, "Enter the label's numbers by hand.", readLabel, { label, front });
    // Per 100 g (or ml) as well, when the label gives the serving's weight to divide by.
    res.json({ label: read, per_100: read.is_label ? per100FromServing(read) : null });
  });
}
