import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import express from "express";
import { listenOn } from "./serve.js"; // at the top, so its file-level `after` hook closes what these tests leave open

// kindyj/snapandlog#27: a test that throws before it closes its server must end its file with the
// failure shown, and not leave the file's process running. The first two tests write small test files
// to a temp folder, start a server in them through `listenOn` (test/serve.js), and run each with
// `node --test` as a child process under a time limit: one fails an assertion on purpose, one fails a
// request and then a second test, and one passes. The last two tests call `listenOn` directly: that it
// binds 127.0.0.1 only, and that it rejects when listening fails.

const SERVE = new URL("./serve.js", import.meta.url).href;
const LIMIT_MS = 30_000;

function runFixture(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "serve-fixture-"));
  const file = path.join(dir, "fixture.test.js");
  fs.writeFileSync(file, `import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { listenOn } from ${JSON.stringify(SERVE)};
const app = { listen: (port, host, ready) => http.createServer((req, res) => res.end("ok")).listen(0, "127.0.0.1", ready) };
${body}
`);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // or the child would take itself for a test file of this run
  const started = Date.now();
  try {
    const run = spawnSync(process.execPath, ["--test", file], { env, encoding: "utf8", timeout: LIMIT_MS });
    return { run, ms: Date.now() - started, out: `${run.stdout}${run.stderr}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("a failed assertion before the server is closed ends the file with the failure shown", () => {
  const { run, ms, out } = runFixture(`
test("fails with its server open", async () => {
  const server = await listenOn(app);
  assert.equal((await fetch("http://127.0.0.1:" + server.address().port)).status, 200);
  assert.equal(1, 2, "deliberate failure");
  server.close();
});`);
  assert.equal(run.error, undefined, `the file did not end within ${LIMIT_MS} ms: ${run.error?.message}`);
  assert.equal(run.status, 1, out);
  assert.match(out, /deliberate failure/);
  assert.ok(ms < LIMIT_MS, `took ${ms} ms`);
});

test("a request that fails ends the file with the failure shown, and a passing file still passes", () => {
  const failed = runFixture(`
test("first request fails", async () => {
  const server = await listenOn(app);
  const port = server.address().port;
  server.closeAllConnections();
  server.close();
  await new Promise((resolve) => server.once("close", resolve));
  await fetch("http://127.0.0.1:" + port);
});
test("a second one with its own server", async () => {
  await listenOn(app);
  assert.equal(1, 2, "second deliberate failure");
});`);
  assert.equal(failed.run.error, undefined, `the file did not end within ${LIMIT_MS} ms`);
  assert.equal(failed.run.status, 1, failed.out);
  assert.match(failed.out, /fetch failed/);
  assert.match(failed.out, /second deliberate failure/);

  const passed = runFixture(`
test("passes with its server open", async () => {
  const server = await listenOn(app);
  assert.equal((await fetch("http://127.0.0.1:" + server.address().port)).status, 200);
});`);
  assert.equal(passed.run.error, undefined, `the file did not end within ${LIMIT_MS} ms`);
  assert.equal(passed.run.status, 0, passed.out);
});

test("listenOn listens on 127.0.0.1 only", async () => {
  const server = await listenOn(http.createServer());
  try {
    assert.equal(server.address().address, "127.0.0.1");
  } finally {
    server.close();
  }
});

test("listenOn rejects, and does not resolve with a server that is not listening, when listening fails", async () => {
  const taken = await listenOn(http.createServer());
  let second;
  try {
    // A real Express app, asked for the port that is taken: its listen callback gets the error.
    const app = express();
    const port = taken.address().port;
    const busy = {
      listen: (_port, _host, ready) => {
        second = app.listen(port, "127.0.0.1", ready);
        return second;
      },
    };
    await assert.rejects(listenOn(busy), { code: "EADDRINUSE" });
  } finally {
    second?.close();
    taken.close();
  }
});
