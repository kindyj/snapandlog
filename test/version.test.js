// The running commit: git archive writes it into server/version.txt, the server reads it at start
// (server/version.js) and answers it at GET /api/version, which scripts/deploy.mjs reads after a deploy.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { createApp } from "../server/app.js";
import { openDb } from "../server/db.js";
import { readCommit } from "../server/version.js";
import { listenOn } from "./serve.js";

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "version-test-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function git(cwd, ...args) {
  const r = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "core.autocrlf=false", ...args], { cwd, encoding: "buffer" });
  assert.equal(r.status, 0, r.stderr.toString());
  return r.stdout;
}

/** The files in a tar archive, by name. */
function untar(buf) {
  const files = new Map();
  for (let at = 0; at + 512 <= buf.length; ) {
    const header = buf.subarray(at, at + 512);
    if (header.every((b) => b === 0)) break;
    const name = header.subarray(0, 100).toString().replace(/\0.*$/s, "");
    const size = parseInt(header.subarray(124, 136).toString().replace(/\0.*$/s, "").trim() || "0", 8);
    const type = String.fromCharCode(header[156]);
    if (type === "0" || type === "\0") files.set(name, buf.subarray(at + 512, at + 512 + size).toString());
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

test("git archive writes the commit into server/version.txt, and the checkout keeps the placeholder", () => {
  assert.equal(fs.readFileSync(path.join(repo, "server", "version.txt"), "utf8").trim(), "$Format:%H$");
  // A repo of its own, with this repo's three files, so the test does not depend on what is committed here.
  git(tmp, "init", "-q");
  fs.mkdirSync(path.join(tmp, "server"));
  fs.copyFileSync(path.join(repo, ".gitattributes"), path.join(tmp, ".gitattributes"));
  fs.copyFileSync(path.join(repo, "server", ".gitattributes"), path.join(tmp, "server", ".gitattributes"));
  fs.copyFileSync(path.join(repo, "server", "version.txt"), path.join(tmp, "server", "version.txt"));
  git(tmp, "add", ".");
  git(tmp, "commit", "-q", "-m", "one");
  const head = git(tmp, "rev-parse", "HEAD").toString().trim();
  const files = untar(git(tmp, "archive", "--format=tar", "HEAD"));
  assert.equal(files.get("server/version.txt").trim(), head);

  fs.writeFileSync(path.join(tmp, "archived.txt"), files.get("server/version.txt"));
  assert.equal(readCommit(path.join(tmp, "archived.txt")), head.slice(0, 7));
});

test("the server's commit is null when the file is not a commit hash", () => {
  const file = path.join(tmp, "v.txt");
  fs.writeFileSync(file, "$Format:%H$\n");
  assert.equal(readCommit(file), null);
  fs.writeFileSync(file, `${"a".repeat(40)}\r\n`);
  assert.equal(readCommit(file), "aaaaaaa");
  fs.writeFileSync(file, "a".repeat(39));
  assert.equal(readCommit(file), null);
  assert.equal(readCommit(path.join(tmp, "missing.txt")), null);
  assert.equal(readCommit(new URL("../server/version.txt", import.meta.url)), null); // the checkout's own copy
});

test("GET /api/version answers the commit to anyone, uncached", async () => {
  for (const commit of ["abc1234", null]) {
    const app = createApp({ db: openDb(":memory:"), analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader, commit });
    const server = await listenOn(app);
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/version`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "no-store");
      // And the random id of this run of the server (test/origin.test.js), nothing else.
      const said = await res.json();
      assert.match(said.process, /^[0-9a-f]{16}$/);
      assert.deepEqual(said, { commit, process: said.process });
    } finally {
      server.close();
    }
  }
});
