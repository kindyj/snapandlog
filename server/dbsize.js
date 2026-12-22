// How big the database is, and whether it may take more (issue #93).
//
// The database is one SQLite file on /home, the App Service plan's network share, and every app
// on the plan shares one storage quota (10 GB, read from Azure on 2026-12-01 for the B1 and
// again on 2026-12-06 for the B2: the same; docs/hosting.md). Nothing
// stopped the file growing until the share was full, and then every app on the plan would fail
// its writes at once. So past a warning size an admin is told, and past a full size the app
// refuses what would add data, while everything stored can still be read, changed, deleted and
// downloaded. app.js and the area modules (*-routes.js) decide which requests those are.
//
// What is measured is the bytes in use, (page_count - freelist_count) * page_size. Not the
// file's size: SQLite never shrinks the file when rows are deleted. Their pages go on the
// freelist and are used again before the file grows, so counting only the pages in use means a
// deleted account or meal makes room. Reading it costs what any query costs: in DELETE journal
// mode SQLite checks the journal and the file's size on the share at the start of every read.

const DAY_MS = 24 * 60 * 60 * 1000;

/** The database's size: { fileBytes, usedBytes }. One statement, read whole, so nothing is left open. */
export function dbSize(db) {
  const { page_count: pages, freelist_count: free, page_size: pageSize } = db
    .prepare("SELECT * FROM pragma_page_count(), pragma_freelist_count(), pragma_page_size()")
    .get();
  return { fileBytes: pages * pageSize, usedBytes: (pages - free) * pageSize };
}

/** 1234567 as "1.2 MB" (millions of bytes, as Azure's pricing counts a GB). */
export const mb = (bytes) => `${(bytes / 1e6).toLocaleString("en-US", { maximumFractionDigits: 1 })} MB`;

/**
 * Watches the database's size.
 *
 * A measurement is trusted for `everyMs` only while the database is more than `nearBytes` from
 * both sizes. Nearer, and while full, every ask measures again, and every caller asks in the same
 * synchronous step as the write it guards, so near the line nothing can come between the check
 * and the write. A deletion near the line makes room at once, and nothing gets a minute's grace.
 *
 * `full()` is true from `fullBytes` in use, exactly. The level the log and the admin's card speak
 * of goes up at a size and comes back down only 1% below it, so near a line it does not change
 * at every write. A line stands out in the log whenever the level changes, and once a day while
 * it stays past the warning size.
 */
export function makeSizeGuard({ db, warnBytes, fullBytes, nearBytes, everyMs, now = Date.now, log = console.warn }) {
  if (!(fullBytes >= warnBytes)) throw new Error("The database's full size must not be below its warning size.");
  let measured = null; // { at, fileBytes, usedBytes }
  let level = "ok"; // "ok", "warn" or "full"
  let saidAt = -Infinity;
  let failing = false;

  const near = (used) => Math.abs(used - warnBytes) < nearBytes || used >= fullBytes - nearBytes;
  function settle(used) {
    if (used >= fullBytes || (level === "full" && used >= fullBytes * 0.99)) return "full";
    if (used >= warnBytes || (level !== "ok" && used >= warnBytes * 0.99)) return "warn";
    return "ok";
  }

  function size() {
    const t = now();
    if (measured && t - measured.at < everyMs && !near(measured.usedBytes)) return measured;
    try {
      measured = { at: t, ...dbSize(db) };
    } catch (err) {
      // A read that failed (the share busy past the timeout, say) keeps the last measurement, and
      // is said once until a read works again. It never fails the request that asked: that
      // request's own write would meet the same problem and say so.
      if (!failing) log(`Database size: could not be read: ${err.message}`);
      failing = true;
      measured = { fileBytes: 0, usedBytes: 0, ...measured, at: t };
      return measured;
    }
    failing = false;
    const next = settle(measured.usedBytes);
    if (next !== level || (next !== "ok" && t - saidAt >= DAY_MS)) {
      log(logLine(next, measured));
      saidAt = t;
    }
    level = next;
    return measured;
  }

  const sizes = ({ usedBytes, fileBytes }) => `${mb(usedBytes)} in use (the file is ${mb(fileBytes)})`;
  function logLine(next, m) {
    if (next === "full") {
      return `DATABASE FULL: ${sizes(m)}, at or within 1% of the ${mb(fullBytes)} limit. From the limit, new meals, ` +
        "photos, weigh-ins, barcodes and sign-ups are refused with 507 until room is made (issue #93).";
    }
    if (next === "warn") {
      return `DATABASE SIZE WARNING: ${sizes(m)}, past the ${mb(warnBytes)} warning size. ` +
        `From ${mb(fullBytes)} nothing new is taken (issue #93).`;
    }
    return `Database size back under the ${mb(warnBytes)} warning size: ${sizes(m)}.`;
  }

  return {
    size,
    full: () => size().usedBytes >= fullBytes,
    /** What an admin should be told, or null while the database is under the warning size. */
    warning() {
      const m = size();
      if (level === "full") {
        return `The database is at its limit: ${sizes(m)}. From ${mb(fullBytes)}, new meals, photos, weigh-ins, barcodes ` +
          "and sign-ups are refused; everything stored can still be read, downloaded, deleted, and edited without adding to it. " +
          "Make room, or move to bigger storage (issues #93 and #138).";
      }
      if (level === "warn") {
        return `The database is getting big: ${sizes(m)}, past the ${mb(warnBytes)} warning size. ` +
          `From ${mb(fullBytes)} nothing new can be saved. Issues #93 and #138 say how to move to bigger storage.`;
      }
      return null;
    },
  };
}
