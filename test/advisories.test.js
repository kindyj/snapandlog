// The decision logic of scripts/check-advisories.mjs, with fetch stubbed. No network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { run, daysToEol } from "../scripts/check-advisories.mjs";

const cfg = JSON.parse(await readFile(new URL("../.github/vendored.json", import.meta.url), "utf8"));
const NOW = Date.parse("2026-12-01");
const real = (f) => readFile(new URL("../" + f, import.meta.url));

function stub({ osv = () => ({}), gh = () => [], eol = () => ({ eol: "2027-04-30" }) } = {}) {
  return async (url) => {
    const pick = url.includes("api.osv.dev") ? osv : url.includes("api.github.com") ? gh : eol;
    const v = pick(url);
    if (v instanceof Error) throw v;
    if (typeof v === "number") return { ok: false, status: v, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => v };
  };
}
const go = (s, readVendored = real) => run({ cfg, fetchFn: s, readVendored, now: NOW, wait: 0 });

test("clean: OSV {} and no advisories pass, and the zxing-cpp line says unknown, not ok", async () => {
  const r = await go(stub());
  assert.equal(r.bad, 0);
  assert.match(r.lines.join("\n"), /unknown\s+zxing-cpp .*NOT covered/);
});

test("the committed vendored files match .github/vendored.json", async () => {
  const r = await go(stub());
  assert.doesNotMatch(r.lines.join("\n"), /CHANGED/);
});

test("a swapped vendored file fails", async () => {
  const r = await go(stub(), async () => Buffer.from("something else"));
  assert.equal(r.bad >= 2, true);
  assert.match(r.lines.join("\n"), /CHANGED/);
});

test("an advisory fails the run and names it", async () => {
  const r = await go(stub({ osv: () => ({ vulns: [{ id: "GHSA-xxxx" }] }) }));
  assert.ok(r.bad > 0);
  assert.match(r.lines.join("\n"), /ADVISORY .*GHSA-xxxx/);
});

test("a reply of the wrong shape is a failure, never 'none'", async () => {
  for (const body of [{ error: "x" }, { vulns: "no" }, [], null, "ok", { vulns: [{}] }, { next_page_token: 5 }]) {
    const r = await go(stub({ osv: () => body }));
    assert.ok(r.bad > 0, JSON.stringify(body));
    assert.doesNotMatch(r.lines.join("\n"), /ok\s+barcode-detector/, JSON.stringify(body));
  }
});

test("an HTTP error or a network failure is a failure", async () => {
  assert.ok((await go(stub({ osv: () => 503 }))).bad > 0);
  assert.ok((await go(stub({ osv: () => new Error("down") }))).bad > 0);
});

test("pages are followed", async () => {
  const seen = [];
  const fetchFn = async (url, init) => {
    if (!url.includes("api.osv.dev")) return stub()(url);
    const q = JSON.parse(init.body);
    seen.push(q.page_token);
    const body = q.page_token ? { vulns: [{ id: "GHSA-page2" }] } : { vulns: [{ id: "GHSA-page1" }], next_page_token: "t2" };
    return { ok: true, status: 200, json: async () => body };
  };
  const r = await go(fetchFn);
  assert.match(r.lines.join("\n"), /GHSA-page1, GHSA-page2/);
  assert.ok(seen.includes("t2"));
});

test("end of life: false, missing, unparseable and near all fail; a far date passes", async () => {
  for (const eol of [false, undefined, "soon", "2026-12-20"]) {
    const r = await go(stub({ eol: () => ({ eol }) }));
    assert.ok(r.bad > 0, String(eol));
  }
  assert.equal((await go(stub({ eol: () => null }))).bad > 0, true);
  assert.equal((await go(stub({ eol: () => ({ eol: "2028-01-01" }) }))).bad, 0);
  assert.throws(() => daysToEol({ eol: false }, NOW));
});

test("a new published advisory on zxing-cpp fails; a non-list reply fails", async () => {
  assert.ok((await go(stub({ gh: () => [{ ghsa_id: "GHSA-z" }] }))).bad > 0);
  assert.ok((await go(stub({ gh: () => ({ message: "Not Found" }) }))).bad > 0);
});
