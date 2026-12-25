import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

// Issue #170. With no host, a server listens on every network interface, so while the tests
// ran, each server they started could be reached from the local network, and on Windows the
// first run under a Node the firewall had not seen put a firewall prompt on the desktop. Every
// test addresses its servers as 127.0.0.1, so that is where they listen.
// kindyj/snapandlog#101 and #27. A port drawn with listen(0) can be one fetch refuses, and a server left
// open keeps its file's process running. So every test starts its servers through listenOn() in
// serve.js, and the one call to .listen is in draw-port.js, under it.
// The one exemption: serve.test.js asks a real Express app for a port that is taken, to see listenOn
// reject. listenOn always asks for port 0, so that test must make the call itself.
const ONLY_CALL = {
  "draw-port.js": /^0, "127\.0\.0\.1",/,
  "serve.test.js": /^port, "127\.0\.0\.1", ready\)/,
};

test("every server a test starts is started by listenOn in serve.js, on 127.0.0.1 only", () => {
  const dir = new URL("./", import.meta.url);
  const direct = [];
  let calls = 0;
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith(".js"))) {
    const source = fs.readFileSync(new URL(name, dir), "utf8");
    const own = [...source.matchAll(/\.listen\(/g)];
    if (Object.hasOwn(ONLY_CALL, name)) {
      assert.equal(own.length, 1, `${name} has one call to .listen`);
      assert.match(source.slice(own[0].index + own[0][0].length), ONLY_CALL[name], `${name} must listen on 127.0.0.1, not on every interface`);
      continue;
    }
    calls += [...source.matchAll(/\bawait listenOn\(/g)].length;
    for (const call of own) direct.push(`${name}:${source.slice(0, call.index).split("\n").length}`);
  }
  // So a folder read wrongly could not pass by finding nothing to check.
  assert.ok(calls >= 20, `found only ${calls} servers started through serve.js`);
  assert.deepEqual(direct, [], 'these call .listen themselves; use await listenOn(app) from "./serve.js"');
});
