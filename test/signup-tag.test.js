import assert from "node:assert/strict";
import fs from "node:fs";
import { after, before, test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp, signupTag } from "../server/app.js";
import { openDb, setAdmins } from "../server/db.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

// Which ad link a new account came from (issue #58): the tag stored at sign-up, the hostile ones
// dropped, the admin's counts, and the person's own export. The Google path is in google.test.js.

let server;
let base;
let db;
let clock = Date.parse("2026-12-02T12:00:00Z");

before(async () => {
  db = openDb(":memory:");
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000, now: () => clock,
    // Every request here comes from one address, so the limit on its password hashes (tested in auth.test.js) is lifted.
    limits: { hashVisitorPer15Min: 1e6 },
  });
  await new Promise((resolve) => (server = app.listen(0, "127.0.0.1", resolve)));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function call(method, url, body, cookie = "") {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const isJson = res.headers.get("content-type")?.includes("json");
  const sid = res.headers.getSetCookie().find((c) => c.startsWith("sid="))?.split(";")[0] ?? "";
  return { status: res.status, body: isJson ? await res.json() : await res.text(), cookie: sid };
}
/** Registers `name` with `tag` (left out when undefined, sent as given otherwise). */
const register = (name, tag) =>
  call("POST", "/api/register", { name, password: "longenough", familyCode: "pancakes", ...BOXES, ...(tag === undefined ? {} : { tag }) });
const tagOf = (name) => db.prepare("SELECT signup_tag FROM users WHERE name = ?").get(name).signup_tag;

test("signupTag keeps up to three plain parts, lower-cased, and drops everything else", () => {
  assert.equal(signupTag("reddit|spring|ad-a"), "reddit|spring|ad-a");
  assert.equal(signupTag("Reddit||Ad_B.2"), "reddit||ad_b.2");
  assert.equal(signupTag("reddit||"), "reddit", "empty trailing parts go");
  for (const bad of [
    "", "|", "||", "---|", "a|b|c|d", "a b", "a/b", "a%20b", "<b>x</b>", "a\nb", "a\u0000b", "a‮b", "é",
    "x".repeat(101), 5, null, undefined, ["reddit"], { a: 1 }, true,
  ]) assert.equal(signupTag(bad), null, JSON.stringify(bad));
});

test("signupTag accepts ASCII only, and each part starts with a letter or digit", () => {
  assert.equal(signupTag("Kelvin"), null, "the Kelvin sign lower-cases to k, and is not ASCII");
  assert.equal(signupTag("ad-K"), null);
  assert.equal(signupTag("İstanbul"), null);
  assert.equal(signupTag("REDDIT|Spring"), "reddit|spring", "upper-case ASCII is lower-cased");
  for (const bad of ["-1", "..a", "-cmd", "a|-1", "a||.b", "_x", "reddit|spring|-ad"]) assert.equal(signupTag(bad), null, bad);
  assert.equal(signupTag("a-1|b.2|c_3"), "a-1|b.2|c_3", "but may contain them after the first character");
});

// The page's side (public/app.js is a browser-only script, so its two functions are cut out of its
// source text, as test/analyze.test.js does): the same rules, and a tag stored with a time ahead of now.
const appSource = fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const cut = (name) => {
  const m = appSource.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}\\r?\\n`));
  assert.ok(m, `public/app.js no longer has function ${name}`);
  return m[0];
};
const page = (store) =>
  new Function("localStorage", "Date", `let adTagInMemory = ""; const AD_TAG_KEY = "adTag"; const AD_TAG_DAYS = 30;
    ${cut("adTagFrom")} ${cut("heldAdTag")} return { adTagFrom, heldAdTag };`)(store, Date);

test("the page drops what the server would, and ignores a tag stored with a time in the future", () => {
  const { adTagFrom } = page({});
  assert.equal(adTagFrom("?utm_source=Reddit&utm_content=ad-a"), "reddit||ad-a");
  assert.equal(adTagFrom("?utm_source=-cmd&utm_campaign=..a&utm_content=-1"), "");
  assert.equal(adTagFrom("?utm_source=reddit&utm_campaign=-x"), "reddit");
  assert.equal(adTagFrom("?utm_source=%E2%84%AAelvin"), "", "the Kelvin sign is not ASCII");
  for (const q of ["?utm_source=reddit&utm_content=ad-a", "?utm_source=Reddit", "?utm_campaign=a-1"]) {
    assert.equal(signupTag(adTagFrom(q)), adTagFrom(q), "what the page sends, the server keeps");
  }
  const held = (at) => page({ getItem: () => JSON.stringify({ tag: "reddit", at }) }).heldAdTag();
  assert.equal(held(Date.now() - 1000), "reddit");
  assert.equal(held(Date.now() - 31 * 86400e3), "", "older than 30 days");
  assert.equal(held(Date.now() + 5 * 86400e3), "", "a time ahead of now is not trusted");
  assert.equal(held("yesterday"), "");
});

test("a password sign-up stores the tag; no tag stores nothing", async () => {
  assert.equal((await register("Tagged Tia", "reddit|spring|ad-a")).status, 201);
  assert.equal(tagOf("Tagged Tia"), "reddit|spring|ad-a");
  assert.equal((await register("Plain Pam")).status, 201);
  assert.equal(tagOf("Plain Pam"), null);
});

test("a hostile tag is dropped and the sign-up still works, and counts as no failed try", async () => {
  const hostile = [
    "x".repeat(101), "a\u0000b", "a\nb", "<script>alert(1)</script>", "'; DROP TABLE users;--", ["reddit"], 42, { a: "b" }, true, "a|b|c|d",
  ];
  for (const [i, tag] of hostile.entries()) {
    const res = await register(`Hostile ${i}`, tag);
    assert.equal(res.status, 201, JSON.stringify(tag));
    assert.equal(tagOf(`Hostile ${i}`), null, JSON.stringify(tag));
  }
  // Ten dropped tags did not shut the visitor out of signing in (ten failures would).
  assert.equal((await call("POST", "/api/login", { name: "Hostile 0", password: "longenough" })).status, 200);
});

test("only an admin can read sign-ups per tag, by UTC day, counts alone", async () => {
  clock = Date.parse("2026-11-20T12:00:00Z");
  await register("Early Ann", "reddit|spring|ad-a");
  clock = Date.parse("2026-11-25T23:59:59Z");
  await register("Late Bo", "reddit|spring|ad-a");
  await register("Late Cy", "reddit|spring|ad-b");
  await register("Late Di");
  clock = Date.parse("2026-11-26T00:00:00Z");
  await register("Next Ed", "reddit|spring|ad-a");
  const admin = await register("Admin Al");
  clock = Date.parse("2026-12-02T12:00:00Z");

  const asUser = await call("GET", "/api/admin/signups?from=2026-11-20&to=2026-11-25", null, admin.cookie);
  assert.equal(asUser.status, 403, "not an admin yet");
  setAdmins(db, [admin.body.user.id]);
  try {
    const week = await call("GET", "/api/admin/signups?from=2026-11-20&to=2026-11-25", null, admin.cookie);
    assert.equal(week.status, 200);
    assert.deepEqual(week.body, {
      from: "2026-11-20", to: "2026-11-25",
      tags: [{ tag: "reddit|spring|ad-a", signups: 2 }, { tag: "reddit|spring|ad-b", signups: 1 }],
      untagged: 1,
    });
    assert.doesNotMatch(JSON.stringify(week.body), /Ann|Bo|Cy|Di|"id"/, "no names or ids");
    const edge = await call("GET", "/api/admin/signups?from=2026-11-26&to=2026-11-26", null, admin.cookie);
    assert.deepEqual(edge.body.tags, [{ tag: "reddit|spring|ad-a", signups: 1 }], "the day's bounds are inclusive");
    assert.equal(edge.body.untagged, 1, "Admin Al, made the same day, had none");

    for (const q of ["", "?from=2026-11-20", "?from=2026-11-26&to=2026-11-20", "?from=2026-02-30&to=2026-03-01", "?from=x&to=y"]) {
      assert.equal((await call("GET", `/api/admin/signups${q}`, null, admin.cookie)).status, 400, q);
    }
    assert.equal((await call("GET", "/api/admin/signups?from=2026-11-20&to=2026-11-25")).status, 401, "signed out");

    // A deleted account vanishes from the count.
    const ed = await call("POST", "/api/login", { name: "Next Ed", password: "longenough" });
    assert.equal((await call("DELETE", "/api/me", { password: "longenough" }, ed.cookie)).status, 200);
    const gone = await call("GET", "/api/admin/signups?from=2026-11-26&to=2026-11-26", null, admin.cookie);
    assert.deepEqual(gone.body.tags, []);
  } finally {
    setAdmins(db, []);
  }
  assert.equal((await call("GET", "/api/admin/signups?from=2026-11-20&to=2026-11-25", null, admin.cookie)).status, 403, "and a demoted admin is refused");
});

test("the person's own export carries their tag", async () => {
  const me = await register("Export Eve", "reddit|fall|ad-c");
  const exported = (await call("GET", "/api/export", null, me.cookie)).body;
  assert.equal(exported.account.signup_tag, "reddit|fall|ad-c");
  const none = await register("Export Fay");
  assert.equal((await call("GET", "/api/export", null, none.cookie)).body.account.signup_tag, null);
});
