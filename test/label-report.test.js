// "Report these numbers" on a label another person saved, and the admin's list of reported labels with
// the way to remove one: who may do either, one report a person and label, the limits, the full database,
// what removing one does to whom, the export and the deletion, and the control on the page and in
// admin/admin.js.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { openDb, setAdmins } from "../server/db.js";

const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };
const CODE = "4006381333931";
const URL_ = `/api/foods/barcode/${CODE}`;
const LABEL = { name: "Granola", brand: "Hill Farm", kcal_100g: 470, protein_100g: 10, carbs_100g: 69, fat_100g: 18, serving_g: 55, serving_text: "2/3 cup (55g)", unit: "g", source: "label" };

/** An app on its own database, no food database knowing any barcode. `person(name)` signs up and gives a caller. */
async function start(t, limits = {}) {
  const env = { db: openDb(":memory:"), clock: Date.parse("2026-12-23T12:00:00Z") };
  const make = async (more) => {
    const app = createApp({
      db: env.db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
      familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000, now: () => env.clock,
      limits: { outsidePerMinute: 1000, outsideVisitorPerMinute: 1000, outsideAllPerMinute: 1000, ...limits, ...more },
    });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    t.after(() => server.close());
    return `http://127.0.0.1:${server.address().port}`;
  };
  const base = await make({});
  env.browser = (at = base, cookie = "") => {
    const call = async (method, url, body) => {
      const res = await fetch(at + url, {
        method,
        headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(cookie ? { cookie } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      cookie = res.headers.getSetCookie().find((c) => c.startsWith("sid="))?.split(";")[0] ?? cookie;
      const text = await res.text();
      return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text };
    };
    call.elsewhere = (other) => env.browser(other, cookie);
    return call;
  };
  env.person = async (name) => {
    const call = env.browser();
    const made = await call("POST", "/api/register", { name, password: "longenough", familyCode: "pancakes", ...BOXES });
    assert.equal(made.status, 201);
    call.id = made.body.user.id;
    return call;
  };
  env.fullServer = () => make({ dbWarnBytes: 1, dbFullBytes: 1 });
  env.reports = () => env.db.prepare("SELECT COUNT(*) AS n FROM label_reports").get().n;
  return env;
}

const GONE = "These numbers are no longer shown to other people, so there is nothing to report.";

test("another person's label can be reported once by each person, stays shown, and says it was reported", async (t) => {
  const env = await start(t);
  const [ann, bo, cy] = [await env.person("Ann"), await env.person("Bo"), await env.person("Cy")];
  const own = (await ann("PUT", URL_, LABEL)).body.product;
  assert.ok(!("label_id" in own) && !("reported" in own), "one's own label has nothing to report");

  const seen = (await bo("GET", URL_)).body.product;
  assert.deepEqual([seen.name, seen.mine, typeof seen.label_id, seen.reported], ["Granola", false, "number", false]);
  const report = (who, label_id = seen.label_id, url = URL_) => who("POST", `${url}/report`, { label_id });
  assert.equal((await report(env.browser())).status, 401);
  const first = await report(bo);
  assert.deepEqual([first.status, first.body], [201, { ok: true }]);
  const again = await report(bo);
  assert.deepEqual([again.status, again.body], [200, { ok: true }]);
  assert.equal(env.reports(), 1);
  assert.equal((await report(cy)).status, 201);
  assert.equal(env.reports(), 2);

  const after = (await bo("GET", URL_)).body.product;
  assert.deepEqual(after, { ...seen, reported: true }, "still shown, and marked for the person who reported it");
  assert.equal((await (await env.person("Di"))("GET", URL_)).body.product.reported, false);

  // Not another person's shared label: one's own, another barcode's, none, a correction, a store's own number.
  for (const answer of [await report(ann), await report(bo, seen.label_id, "/api/foods/barcode/5901234123457"), await report(bo, 999)]) {
    assert.deepEqual([answer.status, answer.body.error], [404, GONE]);
  }
  const edit = await cy("PUT", "/api/foods/barcode/5901234123457", { ...LABEL, source: "edit" });
  assert.equal(edit.status, 200);
  const editId = env.db.prepare("SELECT id FROM products WHERE user_id = ?").get(cy.id).id;
  assert.equal((await report(bo, editId, "/api/foods/barcode/5901234123457")).status, 404);
  await ann("PUT", "/api/foods/barcode/212345019955", LABEL);
  const storeId = env.db.prepare("SELECT id FROM products WHERE barcode LIKE '%212345019955'").get().id;
  assert.equal((await report(bo, storeId, "/api/foods/barcode/212345019955")).status, 404);
  for (const bad of [undefined, {}, { label_id: "1" }, { label_id: -1 }, { label_id: 1.5 }]) {
    assert.equal((await bo("POST", `${URL_}/report`, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await bo("POST", `${URL_}/report`, { label_id: 1, x: "x".repeat(20_000) })).status, 413);
  assert.equal(env.reports(), 2);
});

test("a person's reports are limited in 24 hours and in all, and a full database takes no new one", async (t) => {
  const env = await start(t, { labelReportsPer24h: 2, labelReports: 3 });
  const [ann, bo, cy] = [await env.person("Ann"), await env.person("Bo"), await env.person("Cy")];
  const codes = [CODE, "5901234123457", "5901234123464", "5901234123471"];
  const ids = [];
  for (const code of codes) {
    await ann("PUT", `/api/foods/barcode/${code}`, LABEL);
    ids.push((await bo("GET", `/api/foods/barcode/${code}`)).body.product.label_id);
  }
  const report = (who, i) => who("POST", `/api/foods/barcode/${codes[i]}/report`, { label_id: ids[i] });
  assert.equal((await report(bo, 0)).status, 201);
  const full = bo.elsewhere(await env.fullServer());
  assert.equal((await report(full, 1)).status, 507);
  assert.equal((await report(full, 0)).status, 200, "one already made adds nothing, so it is not refused");
  assert.equal((await report(bo, 1)).status, 201);
  const today = await report(bo, 2);
  assert.deepEqual([today.status, today.body.error], [429, "You have reported 2 labels in the last 24 hours, the most an account can. Please try again tomorrow."]);
  assert.equal((await report(bo, 1)).status, 200, "nor is it counted");
  assert.equal((await report(cy, 2)).status, 201, "another person's count is their own");
  env.clock += 25 * 60 * 60_000;
  assert.equal((await report(bo, 2)).status, 201);
  const all = await report(bo, 3);
  assert.deepEqual([all.status, all.body.error], [429, "You have 3 reports waiting to be looked at, the most an account can."]);
});

test("an admin sees the reported labels with their counts and no names, and removing one stops the sharing only", async (t) => {
  const env = await start(t);
  const [ann, bo, cy, ada] = [await env.person("Ann"), await env.person("Bo"), await env.person("Cy"), await env.person("Ada")];
  setAdmins(env.db, [ada.id]);
  await ann("PUT", URL_, LABEL);
  const { label_id } = (await bo("GET", URL_)).body.product;
  const remove = (who, id = label_id) => who("DELETE", `/api/admin/labels/${id}`);
  const none = await remove(ada);
  assert.deepEqual([none.status, none.body.error], [404, "That label is no longer in the list. Check the list again."], "one nobody reported is not removed");
  assert.deepEqual((await ada("GET", "/api/admin/labels")).body, { labels: [], total: 0 });

  for (const who of [bo, cy]) {
    await who("POST", `${URL_}/report`, { label_id });
    env.clock += 60_000;
  }
  const { source, ...numbers } = LABEL;
  assert.equal(source, "label");
  assert.deepEqual((await ada("GET", "/api/admin/labels")).body, {
    labels: [{ id: label_id, barcode: CODE, ...numbers, reports: 2, last_reported_at: "2026-12-23 12:01:00" }], total: 1,
  });
  for (const who of [bo, ann]) {
    assert.equal((await who("GET", "/api/admin/labels")).status, 403);
    assert.equal((await remove(who)).status, 403);
  }
  assert.equal((await env.browser()("GET", "/api/admin/labels")).status, 401);
  assert.equal((await remove(ada, "1x")).status, 400);

  // A full database does not stop a removal.
  const removed = await remove(ada.elsewhere(await env.fullServer()));
  assert.deepEqual([removed.status, removed.body], [200, { labels: [], total: 0 }]);
  assert.equal(env.reports(), 0, "the reports, dealt with, are gone");
  assert.equal((await bo("GET", URL_)).status, 404, "nobody else is shown it");
  assert.deepEqual([(await bo("POST", `${URL_}/report`, { label_id })).body.error], [GONE]);
  const kept = (await ann("GET", URL_)).body.product;
  assert.deepEqual([kept.name, kept.mine], ["Granola", true], "the person who saved it still has it");

  // Saved over, as a label or by way of a correction, it is still not shared.
  await ann("PUT", URL_, { ...LABEL, name: "Again" });
  assert.equal((await bo("GET", URL_)).status, 404);
  await ann("PUT", URL_, { ...LABEL, source: "edit" });
  await ann("PUT", URL_, LABEL);
  assert.equal((await bo("GET", URL_)).status, 404);
  assert.equal((await ann("GET", "/api/export")).body.products[0].unshared_at, "2026-12-23 12:02:00");

  // Another person's label for the barcode is shown as before.
  await cy("PUT", URL_, { ...LABEL, name: "Cy's" });
  assert.equal((await bo("GET", URL_)).body.product.name, "Cy's");
});

test("a report is in the reporter's export, and goes with either account", async (t) => {
  const env = await start(t);
  const [ann, bo, cy] = [await env.person("Ann"), await env.person("Bo"), await env.person("Cy")];
  await ann("PUT", URL_, LABEL);
  const { label_id } = (await bo("GET", URL_)).body.product;
  for (const who of [bo, cy]) await who("POST", `${URL_}/report`, { label_id });
  const exported = (await bo("GET", "/api/export")).body;
  assert.deepEqual(exported.label_reports, [{ barcode: `0${CODE}`, created_at: "2026-12-23 12:00:00" }]);
  assert.deepEqual((await ann("GET", "/api/export")).body.label_reports, [], "who reported a label is not told to its saver");
  assert.equal((await bo("DELETE", "/api/me", { password: "longenough" })).status, 200);
  assert.equal(env.reports(), 1);
  assert.equal((await ann("DELETE", "/api/me", { password: "longenough" })).status, 200);
  assert.equal(env.reports(), 0);
});

// ---------- the page ----------

const el = (tag, attrs, ...kids) => ({ tag, attrs: attrs ?? {}, kids: kids.flat().filter((k) => k != null && k !== false) });
const all = (node, test) => (typeof node !== "object" ? [] : [...(test(node) ? [node] : []), ...node.kids.flatMap((k) => all(k, test))]);
const text = (node) => (typeof node === "object" ? node.kids.map(text).join("") : String(node));
const button = (node, name) => all(node, (n) => n.tag === "button" && text(n) === name)[0];

test("the page offers the report on another person's label only, and says once it is made", async () => {
  const page = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const source = page.match(/\nfunction labelReport\(p\) \{\n[\s\S]*?\n\}\n/)?.[0];
  assert.ok(source, "labelReport is in public/app.js");
  const sent = [];
  const run = (_, fn) => fn();
  const labelReport = new Function("h", "run", "api", `${source}; return labelReport;`)(el, run, async (...a) => sent.push(a));
  for (const p of [undefined, { source: "label", mine: true }, { source: "off", mine: false }]) assert.equal(labelReport(p), null);
  const p = { barcode: CODE, source: "label", mine: false, label_id: 7, reported: false };
  await button(labelReport(p), "Report these numbers").attrs.onclick();
  assert.deepEqual(sent, [["POST", `${URL_}/report`, { label_id: 7 }]]);
  assert.equal(text(labelReport(p)), "You reported these numbers. We will look at them.");
  // On the product's screen and on "Use up what's left".
  assert.equal(page.match(/ labelReport\((p|found\.product)\),/g).length, 2);
});

test("the admin screen lists the reported labels and removes one once the admin says yes", async (t) => {
  const screen = await import("../admin/admin.js");
  const real = globalThis.confirm;
  let yes = false;
  const asked = [];
  globalThis.confirm = (q) => (asked.push(q), yes);
  t.after(() => {
    globalThis.confirm = real;
    screen.forget();
  });
  screen.forget();
  const label = { id: 7, barcode: CODE, ...LABEL, reports: 2, last_reported_at: "2026-12-23 12:01:00" };
  const sent = [];
  const api = async (method, url) => {
    sent.push(`${method} ${url}`);
    return method === "GET" ? { labels: [label], total: 1 } : { labels: [], total: 0 };
  };
  let drawn;
  const render = () => (drawn = screen.labelsCard({ h: el, api, render }));
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  render();
  assert.match(text(drawn), /Loading/);
  await settle();
  assert.match(text(drawn), /Reported labels: 1.*Granola \(Hill Farm\).*2 reports, the last at 2026-12-23 12:01:00 UTC/s);
  button(drawn, "Remove").attrs.onclick();
  await settle();
  assert.deepEqual([asked.length, sent], [1, ["GET /api/admin/labels"]], "Cancel sends nothing");
  yes = true;
  button(drawn, "Remove").attrs.onclick();
  await settle();
  assert.deepEqual(sent, ["GET /api/admin/labels", "DELETE /api/admin/labels/7"]);
  assert.match(text(drawn), /Reported labels: 0.*None\./s);
});
