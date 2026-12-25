import { after } from "node:test";
import { listenOnDrawnPort } from "./draw-port.js";

// How every test starts a server. It makes sure the server is closed when its test file ends, whether
// the tests passed or failed (kindyj/snapandlog#27). A listening server keeps the file's process alive, so a
// test that threw before its own `close()` left the run waiting for a process that never exited. Tests may
// still close the server themselves, earlier; closing it again does nothing.

const open = new Set();

after(() => {
  for (const server of open) {
    server.closeAllConnections?.(); // a node:net server has none
    server.close();
  }
  open.clear();
});

/**
 * Listens on 127.0.0.1 only, on a port of the system's choosing that fetch will use (test/draw-port.js),
 * and resolves to the server once it is listening. `target` is an Express app or a server of node:http
 * or node:net.
 */
export async function listenOn(target) {
  const server = await listenOnDrawnPort(target);
  open.add(server);
  server.once("close", () => open.delete(server));
  return server;
}
