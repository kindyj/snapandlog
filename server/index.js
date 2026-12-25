import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_MODEL, fakeAnalyzer, fakeAnalyzerFor, fakeFoodLookup, fakeLabelReader, fakeServingGuesser, makeAnalyzer, makeFoodLookup, makeLabelReader,
  makeServingGuesser,
} from "./analyze.js";
import { LIMITS, createApp, frontEndFromDiskOn, openSignupOn } from "./app.js";
import { HASH_COST, timeOneHash } from "./auth.js";
import { appleFromEnv, appleTokensFromEnv } from "./apple.js";
import { makeBackupRequests, scheduleBackupRequests } from "./backup-requests.js";
import { makeBackups, makeBlobUploader, makeDeletionRecords, makeRecordWriter, scheduleBackups } from "./backup.js";
import { fakeBarcodeLookup, makeBarcodeLookup } from "./barcode.js";
import { openDb, setAdmins } from "./db.js";
import { dbSize, mb } from "./dbsize.js";
import { fakeGoogle, googleAppFromEnv, makeGoogle } from "./google.js";
import { googleIdKeyFromEnv } from "./google-ids.js";
import { makeMailDomainCheck } from "./mail-domain.js";
import { mailerFromEnv } from "./mail.js";
import { originFromEnv, originSaid } from "./origin.js";
import { checkPhotoStore, makePhotoStore } from "./photos.js";
import { makeShutdown, stopWaitMs } from "./shutdown.js";
import { readCommit } from "./version.js";

const env = process.env;
// The origin check (issue #367; origin.js). Read first: a setting that cannot be a secret, or an
// ORIGIN_CHECK other than report, stops the server before anything starts, printing no value.
const origin = originFromEnv(env);
const commit = readCommit(new URL("./version.txt", import.meta.url));
const dataDir = env.DATA_DIR || "./data";
fs.mkdirSync(dataDir, { recursive: true });

const fake = env.FAKE_AI === "1";
// A model with no price in PRICES (server/analyze.js) stops the free uses until it has one (#65).
const model = env.CLAUDE_MODEL || DEFAULT_MODEL;
const list = (value) => value.split(",").map((s) => s.trim()).filter(Boolean);

const db = openDb(path.join(dataDir, "calories.db"), env.SQLITE_JOURNAL || "WAL");
// The admins are the accounts whose ids are listed here, and nobody else.
const adminIds = list(env.ADMIN_USER_IDS || "").map(Number).filter(Number.isInteger);
const noAccount = setAdmins(db, adminIds);
if (noAccount.length) {
  // A deleted account's id is never given out again, but an id not yet given out will be.
  console.warn(
    `Warning: ADMIN_USER_IDS names ${noAccount.join(", ")}, which no account has. Take it off the list: ` +
      "an id no account has had yet goes to someone who signs up, and they would be an admin.",
  );
}

// The other models an admin's meal is estimated on, beside the usual one: none unless named here,
// and then an admin gets the usual model's one estimate, as everyone does.
const compareModels = list(env.COMPARE_MODELS || "").filter((m) => m !== model);

// The database is copied to blob storage when the host says where. Without it there is no
// backup at all, and an admin is told so.
const backups = env.BACKUP_CONTAINER_URL
  ? makeBackups({
      db,
      upload: makeBlobUploader({
        containerUrl: env.BACKUP_CONTAINER_URL,
        identityEndpoint: env.IDENTITY_ENDPOINT,
        identityHeader: env.IDENTITY_HEADER,
      }),
    })
  : null;
const NO_BACKUPS = "The database is not being backed up: BACKUP_CONTAINER_URL is not set.";
// Each account deleted is recorded beside the backups, by its number and the UTC time (issue #258):
// queued in the database by the deletion's own transaction, and stored from there. Without
// BACKUP_CONTAINER_URL nothing is stored, and a queued deletion is dropped after 120 days.
const deletionRecords = makeDeletionRecords({
  db,
  write: env.BACKUP_CONTAINER_URL
    ? makeRecordWriter({ containerUrl: env.BACKUP_CONTAINER_URL, identityEndpoint: env.IDENTITY_ENDPOINT, identityHeader: env.IDENTITY_HEADER })
    : null,
});

// New meal photos are kept in Blob Storage when the host says where (issue #138), signed in as
// the web app's managed identity like the backups; without it they are kept in the database.
const photoStore = env.PHOTOS_CONTAINER_URL
  ? makePhotoStore({ containerUrl: env.PHOTOS_CONTAINER_URL, identityEndpoint: env.IDENTITY_ENDPOINT, identityHeader: env.IDENTITY_HEADER })
  : null;

// Sign-in with Google is on when the host gives the app a Google OAuth client. FAKE_GOOGLE=1
// stands in for Google so the screens can be tried without one; it signs people in
// with no Google at all, so the server will not start with it on a real site.
const port = Number(env.PORT) || 3000;
const publicUrl = (env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/+$/, "");
const fakeGoogleOn = env.FAKE_GOOGLE === "1";
const realSite = env.COOKIE_SECURE === "1" || publicUrl.startsWith("https://");
if (fakeGoogleOn && realSite) {
  throw new Error("FAKE_GOOGLE=1 signs anyone in with no Google at all. Remove it: this is a real site.");
}
const googleKeys = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
// On a real site Google sends people back to PUBLIC_URL, so without a real one every
// sign-in would fail at Google. Better no button than a broken one.
const googleOff = !googleKeys
  ? "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not both set"
  : env.COOKIE_SECURE === "1" && !publicUrl.startsWith("https://")
    ? "PUBLIC_URL is not set to the site's https address"
    : "";
const google = fakeGoogleOn
  ? fakeGoogle
  : googleOff
    ? null
    : makeGoogle({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET });

// Sign in with Apple, for the iPhone app (issue #51), is on when APPLE_CLIENT_ID is the app's bundle
// id. FAKE_APPLE=1 stands in for Apple; it signs people in with no Apple at all, so the server will
// not start with it on a real site.
const { apple, fake: fakeAppleOn, off: appleOff } = appleFromEnv(env, { realSite });
// Telling Apple when an account with Sign in with Apple is deleted, on with a Sign in with Apple key.
const { appleTokens, off: appleTokensOff } = appleTokensFromEnv(env, { apple, fake: fakeAppleOn });

// Sign in with Google in the iPhone app (issue #351) is on when GOOGLE_IOS_CLIENT_ID is the app's
// iOS OAuth client, apart from the website's Google sign-in above. FAKE_GOOGLE=1 stands in here too.
const { googleApp, fake: fakeGoogleAppOn, off: googleAppOff } = googleAppFromEnv(env, { realSite });
// The key Google's ids are kept under (server/google-ids.js). Optional, and never to be changed or
// removed once set (docs/accounts-and-sign-in.md).
const googleIdKey = googleIdKeyFromEnv(env);

// Email (issue #5) goes through Resend when the host gives the app a key. FAKE_MAIL=1 writes each
// email to a file under DATA_DIR instead, so the screens can be tried with no key; the server will
// not start with it on a real site.
const { mail, fake: fakeMailOn, off: mailOff } = mailerFromEnv(env, { realSite, publicUrl, fakeDir: path.join(dataDir, "fake-mail") });

// Accounts that may be made per UTC day: in all, and by one visitor. A whole number above
// zero, else the default: 0 is not "no limit" (that would turn the cap off by a typo).
const wholeOr = (value, fallback) => (/^\s*[1-9]\d{0,8}\s*$/.test(value ?? "") ? Number(value) : fallback);
const signupsPerDay = wholeOr(env.SIGNUPS_PER_DAY, 10);
const signupsPerVisitor = wholeOr(env.SIGNUPS_PER_VISITOR_PER_DAY, 3);
// Open sign-up (issue #65): see openSignupOn in app.js.
const openSignup = openSignupOn(env);

// `npm run dev` (and only it: npm sets this) serves public/ from disk on every request. It is
// never on for a real site, whatever else is set, and a host starts the app with `npm start` or node.
const devFrontEnd = frontEndFromDiskOn(env, realSite);

const app = createApp({
  frontEndFromDisk: devFrontEnd,
  db,
  signupsPerDay,
  signupsPerVisitor,
  backupWarning: backups ? () => [backups.warning(), deletionRecords.warning()].filter(Boolean).join(" ") || null : () => NO_BACKUPS,
  deletionRecords,
  google,
  googleApp,
  googleIdKey: googleIdKey.key,
  apple,
  appleTokens,
  publicUrl,
  aiModel: model,
  analyze: fake ? fakeAnalyzer : makeAnalyzer({ model }),
  compareAnalyzers: compareModels.map((m, i) => ({
    model: m,
    analyze: fake ? fakeAnalyzerFor(m, 0.9 - 0.1 * i) : makeAnalyzer({ model: m }),
  })),
  lookupFood: fake ? fakeFoodLookup : makeFoodLookup({ model }),
  readLabel: fake ? fakeLabelReader : makeLabelReader({ model }),
  // Always Haiku, whatever CLAUDE_MODEL is: a small guess the person did not ask for (issue #213).
  guessServing: fake ? fakeServingGuesser : makeServingGuesser(),
  lookupBarcode: fake
    ? fakeBarcodeLookup
    : makeBarcodeLookup({ fdcApiKey: env.FDC_API_KEY || "", userAgent: env.FOOD_API_USER_AGENT || undefined }),
  familyCode: env.FAMILY_CODE || "",
  openSignup,
  dailyAiLimit: Number(env.DAILY_AI_LIMIT) || 20,
  secureCookies: env.COOKIE_SECURE === "1",
  commit,
  mail,
  // Asks DNS whether an address's domain takes mail before a link is sent to it (issue #288).
  checkMailDomain: mail ? makeMailDomainCheck() : null,
  photoStore,
  originSecrets: origin.secrets,
  originReport: origin.report,
});
// The deploy script asks for a backup before it deploys by putting a file in this folder through
// Kudu (#129); the folder is made only when backups are on, and its being there says so.
const requestsDir = path.join(dataDir, "backup-requests");
if (backups) {
  scheduleBackups(backups);
  scheduleBackupRequests(makeBackupRequests({ dir: requestsDir, backups }));
}
// Always: with nowhere to store them, it still drops deletions queued more than 120 days ago.
deletionRecords.schedule();

const server = app.listen(port, () => {
  console.log(`Calorie tracker on http://localhost:${port}${fake ? " (fake AI and barcode lookups)" : ""}`);
  console.log(commit ? `Running commit ${commit}.` : "The commit is not known (not run from a git archive).");
  console.log(originSaid(origin));
  console.log(
    openSignup
      ? `OPEN_SIGNUP=1: anyone can sign up, with no invite code${env.FAMILY_CODE ? " (FAMILY_CODE is set and is not asked for)" : ""}.`
      : env.FAMILY_CODE
        ? "Sign-up needs the invite code (FAMILY_CODE); OPEN_SIGNUP is not 1."
        : "FAMILY_CODE is not set and OPEN_SIGNUP is not 1, so nobody can sign up.",
  );
  if (openSignup && !mail && !google && !googleApp && !apple) {
    console.warn("Warning: sign-up is open but there is neither email nor Google or Apple sign-in, so no account made by open sign-up can use the AI.");
  }
  console.log(`Sign-ups per UTC day: ${signupsPerDay} in all, ${signupsPerVisitor} per visitor.`);
  console.log(
    backups
      ? `The database is backed up to BACKUP_CONTAINER_URL, and on request through ${requestsDir}; each account deleted is recorded there too.`
      : NO_BACKUPS,
  );
  if (photoStore) {
    // A real round trip on a blob of its own, each step logged, ending "Photo store check: all 6
    // steps passed" or "PHOTO STORE CHECK FAILED at step N of 6". The server is already listening,
    // and the check never throws.
    checkPhotoStore(photoStore);
    // From then on the token is renewed ahead of time, so no person's save or photo waits for the
    // sign-in to Azure; this first renewal joins the check's sign-in.
    photoStore.keepSignedIn();
    app.locals.photoCleaner.schedule();
    // The photos still only in the database are copied there, a few a minute, from two minutes
    // after start, until the log says "Photo move: finished" (slice 2 of #138).
    app.locals.photoMover.schedule();
    // Then their database copies are taken out, each once its blob is read back and found to be
    // the same photo, a few a minute from three minutes after start, until the log says
    // "Photo copies cleared: finished" (slice 3 of #138).
    app.locals.photoClearer.schedule();
  } else {
    console.log("PHOTOS_CONTAINER_URL is not set, so new meal photos are kept in the database.");
    // Photos put in Blob Storage while it was set are not shown, and not deleted, until it is set again.
    try {
      const shown = db.prepare("SELECT COUNT(*) AS n FROM photo_blobs b JOIN meals m ON m.id = b.meal_id WHERE COALESCE(length(m.thumb), 0) = 0").get().n;
      const waiting = db.prepare("SELECT COUNT(*) AS n FROM photo_deletes").get().n;
      if (shown || waiting) {
        console.error(
          `PHOTOS IN BLOB STORAGE, AND PHOTOS_CONTAINER_URL IS NOT SET: ${shown} meals' photos are only there and are not shown, ` +
            `and ${waiting} deleted photos wait to be deleted from there. Set it again (issue #138).`,
        );
      }
    } catch (err) {
      console.error(`Could not count the photos in Blob Storage: ${err.message}`);
    }
  }
  console.log(
    !google
      ? `${googleOff}, so there is no sign-in with Google.`
      : `Sign-in with Google is on${fakeGoogleOn ? " (FAKE: no real Google)" : ""}. Google must send people back to ${publicUrl}/auth/google/callback`,
  );
  console.log(
    apple
      ? `Sign in with Apple is on for the iPhone app${fakeAppleOn ? " (FAKE: no real Apple)" : `, for the bundle id ${env.APPLE_CLIENT_ID.trim()}`}.`
      : `${appleOff}, so there is no Sign in with Apple.`,
  );
  if (apple) {
    console.log(
      appleTokens
        ? "Apple is told when an account with Sign in with Apple is deleted."
        : `${appleTokensOff}, so Apple is not told when an account with Sign in with Apple is deleted.`,
    );
  }
  console.log(
    googleApp
      ? `Sign in with Google is on for the iPhone app${fakeGoogleAppOn ? " (FAKE: no real Google)" : `, for the iOS client ${env.GOOGLE_IOS_CLIENT_ID.trim()}`}.`
      : `${googleAppOff}, so there is no Sign in with Google in the iPhone app.`,
  );
  (googleIdKey.warn ? console.warn : console.log)(googleIdKey.said);
  console.log(
    mail
      ? `Email is on${fakeMailOn ? " (FAKE: written to files, not sent)" : ", through Resend"}; its links go to ${publicUrl}.`
      : `${mailOff}, so no email is sent: no address can be confirmed, and no password reset by email.`,
  );
  console.log(adminIds.length ? `Admin account ids: ${adminIds.join(", ")}` : "ADMIN_USER_IDS is not set, so nobody is an admin.");
  // Once per start, so the log shows how fast the database grows (issue #93). A failure to read
  // it is said and the server carries on.
  try {
    const { usedBytes, fileBytes } = dbSize(db);
    console.log(
      `Database: ${mb(usedBytes)} in use, the file ${mb(fileBytes)}. An admin is warned from ${mb(LIMITS.dbWarnBytes)}, ` +
        `and nothing new is taken from ${mb(LIMITS.dbFullBytes)}.`,
    );
  } catch (err) {
    console.error(`Database: could not read its size: ${err.message}`);
  }
  // What one sign-in costs on this host, to judge the hash cost by.
  // Measured at start and again five minutes later, when the container has settled (issue
  // #161); every real hash is timed too, see "Hash timings" in server/auth.js.
  const { ln, r, p } = HASH_COST;
  const timeIt = (when) =>
    timeOneHash().then(
      (ms) =>
        console.log(
          ms === null
            ? `Password hash not timed ${when}: real sign-ins were using the host.`
            : `One password hash takes ${ms} ms here (${when}; scrypt N=2^${ln}, r=${r}, p=${p}).`,
        ),
      (err) => console.error(`Could not time a password hash: ${err.message}`),
    );
  let cgroupCpu = "unread";
  try {
    cgroupCpu = fs.readFileSync("/sys/fs/cgroup/cpu.max", "utf8").trim();
  } catch {
    // not Linux, or no cgroup v2 file
  }
  console.log(`CPUs: ${os.availableParallelism()} available to this process, ${os.cpus().length} listed, cgroup cpu.max ${cgroupCpu}.`);
  timeIt("just after start");
  setTimeout(() => timeIt("five minutes after start"), 5 * 60_000).unref();
});

// When the host stops the app (a deploy, a restart), it sends SIGTERM and kills it a few seconds
// later: wait that long, less a second, for the AI calls under way, so they are counted at what they
// cost and not held at their worst case (#283; docs/deploy.md, "When the host stops the app"). On
// Azure the startup command execs node, so node is the container's PID 1, and Node's own default
// for SIGTERM (raise it again with the default action) does nothing to PID 1: without this line the
// host would kill the app at the end of its wait (#344). On Windows SIGTERM never arrives (Node's
// docs on signal events), so this never runs there; Ctrl-C (SIGINT) still stops the server at once
// in a terminal.
const shutdown = makeShutdown({ server, stopAiCalls: app.locals.stopAiCalls, waitMs: stopWaitMs(env) });
process.on("SIGTERM", () => shutdown("SIGTERM"));
