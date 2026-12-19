// The two downloads of everything the app holds about the person, after the sign-in check: the data
// export (GET /api/export, JSON) and the photos download (GET /api/export/photos, a ZIP). server/export.js
// writes both; these routes turn its outcomes into answers. createApp adds them to its one router stack
// by calling registerExport where they were registered before, in server/app.js. fromThisSite, which
// the Google routes use too, stays in server/app.js and comes in ctx. Nothing at module level here
// keeps state: the module is evaluated once, and every app a process builds shares it; the exporter,
// which counts the downloads under way, is made in registerExport, once per app.
import { HttpError } from "./app-helpers.js";
import { createExporter } from "./export.js";

const PHOTOS_UNREACHABLE = "Your photos could not be fetched just now. Please try again in a few minutes.";

/** Adds the routes to `app`. `ctx` is createApp's, described where it is built in server/app.js. */
export function registerExport(app, { db, fromThisSite, limits, now, photoStore, publicUrl }) {
  // Everything the app holds about the person, as downloads: the text as JSON, the photos as
  // a ZIP. Both stream from queries read one row at a time (see export.js), and a person may
  // have one of each running at once. They are plain GETs that change nothing.
  const exporter = createExporter({
    db, now, siteUrl: publicUrl, zipLimits: limits.zip, stallMs: limits.exportStallMs, photosPerDay: limits.photoDownloadsPerDay, photoStore,
    batchRows: limits.exportBatch, hook: limits.exportHook, // the last two are for tests
  });
  app.get("/api/export", async (req, res) => {
    if ((await exporter.sendData(req, res, req.user)) === "busy") {
      throw new HttpError(429, "Your data is already being prepared. Wait for that download to finish.");
    }
  });
  app.get("/api/export/photos", async (req, res) => {
    // Another site could otherwise send a signed-in visitor here (the cookie is SameSite=Lax) and
    // use up their downloads for the day (issue #287).
    if (!fromThisSite(req, { typed: true })) throw new HttpError(403, "Photos can only be downloaded from Snap and Log itself.");
    const outcome = await exporter.sendPhotos(req, res, req.user);
    if (outcome === "busy") throw new HttpError(429, "Your photos are already being prepared. Wait for that download to finish.");
    if (outcome === "toobig") throw new HttpError(413, "There are too many photos for one download.");
    if (outcome === "unreachable") throw new HttpError(503, PHOTOS_UNREACHABLE);
    if (outcome?.capped) {
      res.set("Retry-After", String(outcome.capped));
      const at = new Date(now() + outcome.capped * 1000).toISOString().slice(11, 16);
      throw new HttpError(429, `You have downloaded your photos ${limits.photoDownloadsPerDay} times today, which is the most for one day. You can download them again after ${at} UTC. Your data download is not limited.`);
    }
  });
}
