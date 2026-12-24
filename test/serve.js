import { after } from "node:test";

// Starts a test's server and makes sure it is closed when its test file ends, whether the tests
// passed or failed (kindyj/snapandlog#27). A listening server keeps the file's process alive, so a test that
// threw before its own `close()` left the run waiting for a process that never exited. Tests may
// still close the server themselves, earlier; closing it again does nothing.

const open = new Set();

after(() => {
  for (const server of open) {
    server.closeAllConnections();
    server.close();
  }
  open.clear();
});

/** Listens on 127.0.0.1 only, on a port of the system's choosing, and resolves once it is listening. */
export function listenOn(app) {
  return new Promise((resolve, reject) => {
    // When listening fails, Express calls this callback with the error, and a bare http.Server does
    // not call it at all; both emit "error" on the server, which rejects here.
    const server = app.listen(0, "127.0.0.1", (err) => {
      if (err) return reject(err);
      // This promise no longer takes a later error (an Express app keeps a listener of its own for it).
      server.off("error", reject);
      resolve(server);
    });
    server.once("error", reject);
    open.add(server);
    server.once("close", () => open.delete(server));
  });
}
