// What the server does when the host stops it (issue #283; docs/deploy.md, "When the host stops the
// app"). A process killed with a free AI call under way leaves that call held at its worst case, and
// one of its account's uses, until the month ends or an admin lets it go. So on SIGTERM the server
// takes no new connection and no new AI call, waits for the calls under way (as long as the host
// allows), lets their answers reach the people who asked, and exits.

/**
 * How long to wait for the AI calls under way, in milliseconds: a second less than the host waits
 * between SIGTERM and SIGKILL, so the process ends by itself first. Azure App Service waits
 * WEBSITES_CONTAINER_STOP_TIME_LIMIT seconds, 5 unless that setting says otherwise, at most 120
 * (docs/deploy.md); a value that is not a whole number counts as unset.
 */
export function stopWaitMs(env) {
  const set = /^\s*(\d{1,3})\s*$/.exec(env.WEBSITES_CONTAINER_STOP_TIME_LIMIT ?? "");
  const grace = set ? Math.min(Number(set[1]), 120) : 5;
  return Math.max(grace - 1, 0) * 1000;
}

const seconds = (ms) => `${Math.round(ms / 100) / 10} s`;

/**
 * The handler for SIGTERM, for the server `server` of the app whose `stopAiCalls` is given
 * (app.locals.stopAiCalls). Called again, it returns the same promise. It must be made before the
 * server takes a request, to count the requests not yet answered. `exit` and `log` are for tests.
 */
export function makeShutdown({ server, stopAiCalls, waitMs, exit = (code) => process.exit(code), log = console }) {
  let open = 0;
  let quiet = null; // called once no request is left unanswered
  server.on("request", (req, res) => {
    open += 1;
    res.once("close", () => {
      open -= 1;
      if (open === 0) quiet?.();
    });
  });

  let stopped = null;
  return (signal) => (stopped ??= stop(signal));

  async function stop(signal) {
    const until = Date.now() + waitMs;
    // No new connection. Node closes the idle ones; one with a request under way stays to answer it,
    // and a new AI call on it is refused (a 503 that says to try again in a minute).
    server.close();
    const { underWay, ended } = stopAiCalls(waitMs);
    log.log(
      `${signal}: stopping. No new AI call is taken; ` +
        (underWay.length ? `waiting up to ${seconds(waitMs)} for the ${underWay.length} under way.` : "none is under way."),
    );
    const left = await ended;
    if (left.length) {
      log.error(
        `Stopping with ${left.length} AI ${left.length === 1 ? "call" : "calls"} still under way after ${seconds(waitMs)} ` +
          `(ai_calls ${left.join(", ")}): a free one stays held at its worst case, and one of its account's uses, ` +
          "until the month ends or an admin lets it go.",
      );
    } else {
      // The answers are on their way to the people who asked: wait for every request under way to
      // be answered, in what is left of the time.
      const rest = until - Date.now();
      if (open > 0 && rest > 0) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, rest);
          quiet = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
      log.log(
        `Stopped: ${underWay.length ? "every AI call under way ended" : "no AI call was under way"}` +
          (open ? `; ${open} ${open === 1 ? "request was" : "requests were"} still not answered.` : "."),
      );
    }
    exit(0);
  }
}
