import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

// Issue #170. With no host, a server listens on every network interface, so while the tests
// ran, each server they started could be reached from the local network, and on Windows the
// first run under a Node the firewall had not seen put a firewall prompt on the desktop. Every
// test addresses its servers as 127.0.0.1, so that is where they listen.
test("every server a test starts listens on 127.0.0.1 only, not on every network interface", () => {
  const dir = new URL("./", import.meta.url);
  const unbound = [];
  let calls = 0;
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith(".js"))) {
    const source = fs.readFileSync(new URL(name, dir), "utf8");
    for (const call of source.matchAll(/\.listen\(/g)) {
      calls += 1;
      const args = source.slice(call.index + call[0].length);
      // A port, then the host: (0, "127.0.0.1", ...).
      if (!/^\s*[^,()]+,\s*"127\.0\.0\.1"/.test(args)) {
        unbound.push(`${name}:${source.slice(0, call.index).split("\n").length}`);
      }
    }
  }
  // A start through `listenOn` (test/serve.js) is checked in that file, where the one listen call
  // with a host is; count those starts too, so converting more of them to it does not lower the count.
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith(".js"))) {
    calls += (fs.readFileSync(new URL(name, dir), "utf8").match(/\bawait listenOn\(/g) ?? []).length;
  }
  // So a pattern that matched nothing could not pass by finding nothing to check.
  assert.ok(calls >= 20, `found only ${calls} calls to check`);
  assert.deepEqual(unbound, [], "these listen with no host, on every interface; give them \"127.0.0.1\"");
});
