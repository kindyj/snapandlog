// The iPhone app offers a download only when the file has the name and the end server/export.js gives it
// (AccountDownload.fileName and isWhole in ios/Packages/SnapLogCore), so a cut-off file is never taken for
// the whole. An app that has shipped keeps checking, so these must stay as they are.

import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, LIMITS, createApp } from "../server/app.js";
import { openDb } from "../server/db.js";

test("both downloads answer the iPhone app with the name and the end it checks", async () => {
  const db = openDb(":memory:");
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes",
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const version = { "Snaplog-App-Version": "1.0.0" };
    const made = await fetch(`${base}/api/register`, {
      method: "POST",
      headers: { ...version, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Ann", password: "longenough", familyCode: "pancakes", adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version,
      }),
    });
    const { user, token } = await made.json();
    const get = async (path) => {
      const res = await fetch(base + path, { headers: { ...version, Authorization: `Bearer ${token}` } });
      assert.equal(res.status, 200);
      return { name: res.headers.get("content-disposition"), bytes: Buffer.from(await res.arrayBuffer()) };
    };
    const zipIsWhole = ({ name, bytes }) => {
      assert.match(name, /^attachment; filename="snapandlog-photos-\d{4}-\d\d-\d\d\.zip"$/);
      const end = bytes.subarray(-22);
      assert.equal(end.toString("hex", 0, 4), "504b0506");
      assert.equal(end.readUInt16LE(20), 0, "no comment after the end record");
      assert.equal(end.readUInt32LE(12) + end.readUInt32LE(16) + 22, bytes.length);
    };

    zipIsWhole(await get("/api/export/photos")); // no photo yet: a ZIP of nothing
    const photo = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(1000, 7)]);
    db.prepare("INSERT INTO meals (user_id, day, title, note, source, thumb) VALUES (?, '2026-12-22', 'Soup', ?, 'photo', ?)")
      .run(user.id, "two\nlines", photo);
    zipIsWhole(await get("/api/export/photos"));

    const data = await get("/api/export");
    assert.match(data.name, /^attachment; filename="snapandlog-export-\d{4}-\d\d-\d\d\.json"$/);
    assert.equal(data.bytes.subarray(-2).toString(), "}\n");
    assert.equal(data.bytes.indexOf("\n"), data.bytes.length - 1, "a line feed only at the end");
  } finally {
    server.close();
  }
});

test("the day's photo downloads are as many as the iPhone app says", () => {
  // AccountDownload.stopNote and cutOff: "one of today's 3 photo downloads".
  assert.equal(LIMITS.photoDownloadsPerDay, 3);
});
