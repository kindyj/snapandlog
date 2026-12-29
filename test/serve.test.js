import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import express from "express";
import { fetchRefuses } from "./draw-port.js";
import { listenOn } from "./serve.js"; // at the top, so its file-level `after` hook closes what these tests leave open

// How tests start their servers: `listenOn` in test/serve.js, over the port drawing in test/draw-port.js.
//
// kindyj/snapandlog#27: a test that throws before it closes its server must end its file with the
// failure shown, and not leave the file's process running. The first five tests write small test files
// to a temp folder, start servers in them through `listenOn`, and run each with `node --test` as a
// child process under a time limit. The others call `listenOn` directly: that it binds 127.0.0.1 only,
// that it rejects when listening fails, and that it never settles on a port fetch refuses
// (kindyj/snapandlog#101).

const SERVE = new URL("./serve.js", import.meta.url).href;
const LIMIT_MS = 30_000;
const FILE_LIMIT_MS = 20_000;
// With this flag the child run itself stops a file that does not end, and says "timed out".
const FILE_LIMIT = `--test-timeout=${FILE_LIMIT_MS}`;

function runFixture(body, ...flags) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "serve-fixture-"));
  const file = path.join(dir, "fixture.test.js");
  fs.writeFileSync(file, `import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { test } from "node:test";
import { listenOn } from ${JSON.stringify(SERVE)};
const app = () => http.createServer((req, res) => res.end("ok"));
${body}
`);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // or the child would take itself for a test file of this run
  const started = Date.now();
  try {
    const run = spawnSync(process.execPath, ["--test", ...flags, file], { env, encoding: "utf8", timeout: LIMIT_MS });
    return { run, ms: Date.now() - started, out: `${run.stdout}${run.stderr}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("a failed assertion before the server is closed ends the file with the failure shown", () => {
  const { run, ms, out } = runFixture(`
test("fails with its server open", async () => {
  const server = await listenOn(app());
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
  const server = await listenOn(app());
  const port = server.address().port;
  server.closeAllConnections();
  server.close();
  await new Promise((resolve) => server.once("close", resolve));
  await fetch("http://127.0.0.1:" + port);
});
test("a second one with its own server", async () => {
  await listenOn(app());
  assert.equal(1, 2, "second deliberate failure");
});`);
  assert.equal(failed.run.error, undefined, `the file did not end within ${LIMIT_MS} ms`);
  assert.equal(failed.run.status, 1, failed.out);
  assert.match(failed.out, /fetch failed/);
  assert.match(failed.out, /second deliberate failure/);

  const passed = runFixture(`
test("passes with its server open", async () => {
  const server = await listenOn(app());
  assert.equal((await fetch("http://127.0.0.1:" + server.address().port)).status, 200);
});`);
  assert.equal(passed.run.error, undefined, `the file did not end within ${LIMIT_MS} ms`);
  assert.equal(passed.run.status, 0, passed.out);
});

test("a node:net server, and one its test has closed already, are no trouble when the file ends", () => {
  const { run, out } = runFixture(`
test("leaves a node:net server open", async () => {
  await listenOn(net.createServer());
});
test("closes its own", async () => {
  const server = await listenOn(app());
  server.close();
  server.close();
});
test("leaves one open after those", async () => {
  await listenOn(app());
});`);
  assert.equal(run.error, undefined, `the file did not end within ${LIMIT_MS} ms`);
  assert.equal(run.status, 0, out);
});

test("a node:http server with a request left unanswered is closed when its file ends", () => {
  // The connection of an unanswered request is not idle, so the server's close() alone would wait for it.
  const { run, out } = runFixture(`
test("leaves a request unanswered", async () => {
  const server = await listenOn(http.createServer());
  const arrived = new Promise((resolve) => server.once("request", resolve));
  http.get({ host: "127.0.0.1", port: server.address().port }).on("error", () => {}); // its connection is cut
  await arrived;
});`, FILE_LIMIT);
  assert.equal(run.error, undefined, `the run did not end within ${LIMIT_MS} ms`);
  assert.doesNotMatch(out, /timed out/);
  assert.equal(run.status, 0, out);
});

test("a node:net server with live connections is closed when its file ends, passed or failed", () => {
  // Two clients, so that every connection has to be ended and not only one of them.
  const connected = `
async function connected() {
  const server = await listenOn(net.createServer((socket) => socket.write("hello")));
  for (let i = 0; i < 2; i++) {
    const client = net.connect(server.address().port, "127.0.0.1");
    await new Promise((resolve) => client.once("data", resolve));
  }
  return server;
}`;

  const passed = runFixture(`${connected}
test("leaves one open", async () => {
  await connected();
});
test("closes one, which waits for its connections", async () => {
  (await connected()).close();
});`, FILE_LIMIT);
  assert.equal(passed.run.error, undefined, `the run did not end within ${LIMIT_MS} ms`);
  assert.doesNotMatch(passed.out, /timed out/);
  assert.equal(passed.run.status, 0, passed.out);

  const failed = runFixture(`${connected}
test("fails with its server open", async () => {
  await connected();
  assert.equal(1, 2, "deliberate failure");
});`, FILE_LIMIT);
  assert.equal(failed.run.error, undefined, `the run did not end within ${LIMIT_MS} ms`);
  assert.doesNotMatch(failed.out, /timed out/);
  assert.equal(failed.run.status, 1, failed.out);
  assert.match(failed.out, /deliberate failure/);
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

// A stand-in for the system's choice of port: each listen is given the next of `ports`. Nothing is
// opened, so the test does not need any of those ports to be free.
function draws(ports) {
  const closed = [];
  let next = 0;
  return {
    closed,
    listen(_port, _host, callback) {
      const port = ports[Math.min(next++, ports.length - 1)];
      const server = Object.assign(new EventEmitter(), {
        address: () => ({ port }),
        close(done) {
          closed.push(port);
          done?.();
        },
      });
      queueMicrotask(() => callback());
      return server;
    },
  };
}

test("fetch is asked which ports it refuses, and nothing is sent to the port asked about", async (t) => {
  assert.equal(await fetchRefuses(6000), true);
  assert.equal(await fetchRefuses(10080), true);

  let requests = 0;
  const server = await listenOn(http.createServer((req, res) => res.end(String(++requests))));
  t.after(() => server.close());
  assert.equal(await fetchRefuses(server.address().port), false);
  assert.equal(requests, 0);
  assert.equal(await (await fetch(`http://127.0.0.1:${server.address().port}/`)).text(), "1");
});

test("a port fetch refuses is closed and another is drawn", async () => {
  const system = draws([6000, 6665, 50000]);
  const server = await listenOn(system);
  assert.equal(server.address().port, 50000);
  assert.deepEqual(system.closed, [6000, 6665]);
});

test("if every port drawn is refused, listenOn gives up and says which it was given", async () => {
  const system = draws([6697]);
  await assert.rejects(listenOn(system), /no port fetch will use after 20 draws: 6697, 6697/);
  assert.equal(system.closed.length, 20);
});

test("a server that cannot listen fails the call", async () => {
  const failed = Object.assign(new Error("listen EACCES"), { code: "EACCES" });
  const system = {
    listen() {
      const server = new EventEmitter();
      queueMicrotask(() => server.emit("error", failed));
      return server;
    },
  };
  await assert.rejects(listenOn(system), failed);
});
