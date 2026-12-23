import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

// Issue #170. With no host, a server listens on every network interface, so while the tests
// ran, each server they started could be reached from the local network, and on Windows the
// first run under a Node the firewall had not seen put a firewall prompt on the desktop. Every
// test addresses its servers as 127.0.0.1, so that is where they listen.
// Public issue 101. A port drawn with listen(0) can be one fetch refuses, so every test starts its
// servers through listen() in listen.js, which is the one place that calls .listen.
test("every server a test starts is started by listen.js, on 127.0.0.1 only", () => {
  const dir = new URL("./", import.meta.url);
  const direct = [];
  let calls = 0;
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith(".js"))) {
    const source = fs.readFileSync(new URL(name, dir), "utf8");
    if (name === "listen.js") {
      const own = [...source.matchAll(/\.listen\(/g)].map((call) => source.slice(call.index + call[0].length));
      assert.equal(own.length, 1, "listen.js has one call to .listen");
      // A port, then the host: (0, "127.0.0.1", ...).
      assert.match(own[0], /^0, "127\.0\.0\.1",/, "listen.js must listen on 127.0.0.1, not on every interface");
      continue;
    }
    calls += [...source.matchAll(/\bawait listen\(/g)].length;
    for (const call of source.matchAll(/\.listen\(/g)) direct.push(`${name}:${source.slice(0, call.index).split("\n").length}`);
  }
  // So a folder read wrongly could not pass by finding nothing to check.
  assert.ok(calls >= 20, `found only ${calls} servers started through listen.js`);
  assert.deepEqual(direct, [], 'these call .listen themselves; use await listen(app) from "./listen.js"');
});
