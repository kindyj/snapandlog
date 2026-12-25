// The part of test/serve.js that chooses the port (kindyj/snapandlog#101). It is apart so that a
// worker thread can use it: serve.js registers an `after` hook, and importing node:test's hooks in a
// worker starts a second test run there, whose report lands in the middle of the file's own output.
// A test file uses `listenOn` from serve.js, which also closes the server.
//
// Node's fetch refuses the Fetch standard's "bad ports" (https://fetch.spec.whatwg.org/#port-blocking)
// with "fetch failed", cause "bad port", and a server listening on port 0 is given one of them on a
// machine whose range of ports for that starts low (Windows can be set to start it at 1024). So a
// port is drawn again until it is one fetch will ask.

// fetch is asked itself, so that the list is the one this Node has. It refuses a bad port before it
// hands the request to its dispatcher, and this dispatcher sends nothing, so the server is not asked.
const DISPATCHED = new Error("dispatched");
const sendsNothing = { dispatch() { throw DISPATCHED; } };
export async function fetchRefuses(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { dispatcher: sendsNothing });
  } catch (error) {
    if (error.cause === DISPATCHED) return false;
    if (error.cause?.message === "bad port") return true;
    throw new Error(`cannot tell whether fetch refuses port ${port}`, { cause: error });
  }
  throw new Error(`cannot tell whether fetch refuses port ${port}: it did not use the dispatcher it was given`);
}

const DRAWS = 20;
const closed = (server) => new Promise((resolve) => server.close(resolve));

function listenOnce(target) {
  return new Promise((resolve, reject) => {
    // When listening fails, Express calls this callback with the error, and a bare http.Server does
    // not call it at all; both emit "error" on the server, which rejects here.
    const server = target.listen(0, "127.0.0.1", (err) => {
      if (err) return reject(err);
      // This promise no longer takes a later error (an Express app keeps a listener of its own for it).
      server.off("error", reject);
      resolve(server);
    });
    server.once("error", reject);
  });
}

/**
 * Listens on 127.0.0.1 only, on a port of the system's choosing that fetch will use, and resolves to
 * the listening server. `target` is an Express app or a server of node:http or node:net. The caller
 * closes the server; one on a refused port is closed here.
 */
export async function listenOnDrawnPort(target) {
  const drawn = [];
  while (drawn.length < DRAWS) {
    const server = await listenOnce(target);
    const { port } = server.address();
    let refused;
    try {
      refused = await fetchRefuses(port);
    } catch (error) {
      await closed(server);
      throw error;
    }
    if (!refused) return server;
    drawn.push(port);
    await closed(server);
  }
  throw new Error(`no port fetch will use after ${DRAWS} draws: ${drawn.join(", ")}`);
}
