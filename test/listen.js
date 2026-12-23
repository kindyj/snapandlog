// How every test starts a server (public issue 101). Not a test file, though `node --test` runs it
// with the rest, as it does every file here.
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

// `target` is an Express app or a server of node:http or node:net. Resolves to the listening server.
export async function listen(target) {
  const drawn = [];
  while (drawn.length < DRAWS) {
    const server = await new Promise((resolve, reject) => {
      // Express gives a failure to the callback; a node server emits it.
      const listening = target.listen(0, "127.0.0.1", (error) => {
        listening.off("error", reject);
        if (error) reject(error);
        else resolve(listening);
      });
      listening.once("error", reject);
    });
    const { port } = server.address();
    if (!(await fetchRefuses(port))) return server;
    drawn.push(port);
    await new Promise((resolve) => server.close(resolve));
  }
  throw new Error(`no port fetch will use after ${DRAWS} draws: ${drawn.join(", ")}`);
}
