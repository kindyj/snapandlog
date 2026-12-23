import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import { test } from "node:test";
import { fetchRefuses, listen } from "./listen.js";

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
          done();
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
  const server = await listen(http.createServer((req, res) => res.end(String(++requests))));
  t.after(() => server.close());
  assert.equal(await fetchRefuses(server.address().port), false);
  assert.equal(requests, 0);
  assert.equal(await (await fetch(`http://127.0.0.1:${server.address().port}/`)).text(), "1");
});

test("a port fetch refuses is closed and another is drawn", async () => {
  const system = draws([6000, 6665, 50000]);
  const server = await listen(system);
  assert.equal(server.address().port, 50000);
  assert.deepEqual(system.closed, [6000, 6665]);
});

test("if every port drawn is refused, listen gives up and says which it was given", async () => {
  const system = draws([6697]);
  await assert.rejects(listen(system), /no port fetch will use after 20 draws: 6697, 6697/);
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
  await assert.rejects(listen(system), failed);
});
