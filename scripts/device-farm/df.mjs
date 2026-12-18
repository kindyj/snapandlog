// Runs steps of run.mjs on the iPhone in AWS Device Farm and brings back everything the run made:
// uploads the package and testspec.yml, schedules the run, waits for it, downloads every artifact
// into --out, and deletes the uploads (a package may hold secrets). Calls only `aws devicefarm`,
// in us-west-2, where Device Farm's API is. Prints 12-digit numbers (the AWS account id) as
// <account>, and never prints an upload's address.
//
//   node scripts/device-farm/df.mjs --step smoke --package <zip> --out <dir>
//        [--timeout <minutes, 5 to 15, default 8>] [--no-video] [--delete-run | --keep-run]
//
// What it decides from the package itself (README.md, "Secrets"):
// - The video is off when the package carries any secret or a step types the invite code.
// - A package that carries the invite code means the run is deleted from Device Farm once its
//   artifacts are downloaded, unless --keep-run; and the local package file is deleted once it
//   is uploaded, or when this script stops before that.
// On any way out (an error, Ctrl-C, SIGTERM) it stops a run still going and deletes its uploads.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { outsideRepo, packedSecrets } from "./local.mjs";
import { readZip } from "./zip.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = "snapandlog";
const POOL = "iPhone 17 iOS 26.3.1";
const TYPES_THE_INVITE_CODE = ["signup", "canary"];
const { values: opts } = parseArgs({
  options: {
    step: { type: "string" },
    package: { type: "string" },
    out: { type: "string" },
    "no-video": { type: "boolean", default: false },
    timeout: { type: "string", default: "8" },
    "delete-run": { type: "boolean", default: false },
    "keep-run": { type: "boolean", default: false },
  },
});
if (!opts.step || !opts.package || !opts.out) throw new Error("--step, --package and --out are required");
if (opts["delete-run"] && opts["keep-run"]) throw new Error("--delete-run and --keep-run cannot go together");
const timeout = Number(opts.timeout);
if (!Number.isInteger(timeout) || timeout < 5 || timeout > 15) throw new Error(`--timeout must be whole minutes from 5 to 15, not ${opts.timeout}`);

const mask = (text) => String(text).replace(/\d{12}/g, "<account>");
const say = (line) => console.log(mask(`[${new Date().toISOString().slice(11, 19)}] ${line}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function aws(...args) {
  try {
    const text = execFileSync("aws", ["devicefarm", ...args, "--region", "us-west-2", "--output", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return text.trim() ? JSON.parse(text) : {};
  } catch (err) {
    throw new Error(mask(`aws devicefarm ${args[0]} failed: ${err.stderr || err.message}`));
  }
}

const packageFile = outsideRepo(opts.package, "--package");
const out = outsideRepo(opts.out, "--out");
const steps = opts.step.split(",").map((s) => s.trim());
const secrets = packedSecrets(packageFile);
const carriesInvite = secrets.includes("invite.txt");
// The invite field shows the code in clear, and iOS shows a password's last character for a
// moment as it is typed: no video for a run that types either.
const video = !opts["no-video"] && secrets.length === 0 && !steps.some((s) => TYPES_THE_INVITE_CODE.includes(s));
const deleteRun = opts["delete-run"] || (carriesInvite && !opts["keep-run"]);

/** What cleanUp() must undo: kept up to date as each thing is made. */
const made = { uploads: [], runArn: null, runDone: false, runDeleted: false, packageFile: secrets.length ? packageFile : null };

/** Stops the run if it is still going, deletes every upload and the local package with secrets. Never throws. */
function cleanUp() {
  if (made.runArn && !made.runDone) {
    try {
      aws("stop-run", "--arn", made.runArn);
      say("run stopped (it still pays its setup and teardown)");
    } catch (err) {
      say(`could not stop the run, stop it by hand (aws devicefarm stop-run --region us-west-2 --arn ${made.runArn}): ${err.message}`);
    }
    made.runDone = true;
  }
  if (made.runArn && deleteRun && !made.runDeleted) {
    say(`the run is not deleted: once list-runs shows it COMPLETED, aws devicefarm delete-run --region us-west-2 --arn ${made.runArn} (the account id is in sts get-caller-identity)`);
    made.runArn = null; // said once
  }
  let deleted = 0;
  for (const arn of made.uploads.splice(0)) {
    try {
      aws("delete-upload", "--arn", arn);
      deleted += 1;
    } catch (err) {
      say(`could not delete upload ${arn}, delete it by hand (aws devicefarm delete-upload): ${err.message}`);
    }
  }
  if (deleted) say(`deleted ${deleted} upload(s) from Device Farm`);
  if (made.packageFile) {
    fs.rmSync(made.packageFile, { force: true });
    say("deleted the local package (it carried secrets)");
    made.packageFile = null;
  }
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    say(`${signal}: cleaning up before stopping`);
    cleanUp();
    process.exit(130);
  });
}

async function upload(projectArn, file, type) {
  const { upload: u } = aws("create-upload", "--project-arn", projectArn, "--name", path.basename(file), "--type", type);
  made.uploads.push(u.arn); // before the PUT, so a failed or stalled upload is deleted too
  const res = await fetch(u.url, { method: "PUT", body: fs.readFileSync(file) });
  if (!res.ok) throw new Error(`uploading ${path.basename(file)}: HTTP ${res.status}`);
  for (let i = 0; i < 60; i += 1) {
    const { upload: now } = aws("get-upload", "--arn", u.arn);
    if (now.status === "SUCCEEDED") return u.arn;
    if (now.status === "FAILED") throw new Error(`Device Farm refused ${path.basename(file)}: ${now.message ?? ""} ${now.metadata ?? ""}`);
    await sleep(3000);
  }
  throw new Error(`${path.basename(file)} was still being processed after 3 minutes`);
}

/** The run, read again every 30 seconds until it completes. Five failed reads in a row end the wait. */
async function waitForRun(arn) {
  let last = "";
  let failures = 0;
  for (;;) {
    let run;
    try {
      run = aws("get-run", "--arn", arn).run;
      failures = 0;
    } catch (err) {
      failures += 1;
      say(`could not read the run (${failures} of 5): ${err.message}`);
      if (failures === 5) throw new Error("gave up reading the run");
      await sleep(30_000);
      continue;
    }
    const now = `${run.status} ${run.result ?? ""}`;
    if (now !== last) say(`run: ${now}`);
    last = now;
    if (run.status === "COMPLETED") return run;
    await sleep(30_000);
  }
}

/** A file name from Device Farm, kept to plain characters so it cannot leave --out. */
const safe = (name) => String(name).replace(/[^\w.-]+/g, "_").replace(/^\.+/, "_");

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const project = aws("list-projects").projects.find((p) => p.name === PROJECT);
  if (!project) throw new Error(`no Device Farm project named ${PROJECT} (README.md, "Setting up")`);
  const pool = aws("list-device-pools", "--arn", project.arn, "--type", "PRIVATE").devicePools.find((p) => p.name === POOL);
  if (!pool) throw new Error(`no device pool named ${POOL} (README.md, "Setting up")`);
  const before = aws("get-account-settings").accountSettings.trialMinutes;
  say(`trial minutes before: ${before?.remaining} of ${before?.total}`);
  say(`package carries ${secrets.length ? secrets.join(", ") : "no secrets"}; video ${video ? "on" : "off"}; run ${deleteRun ? "deleted" : "kept"} afterwards`);

  const packageArn = await upload(project.arn, packageFile, "APPIUM_WEB_NODE_TEST_PACKAGE");
  if (made.packageFile) {
    fs.rmSync(made.packageFile, { force: true });
    made.packageFile = null;
    say("package uploaded; the local copy, which carried secrets, is deleted");
  }
  const specArn = await upload(project.arn, path.join(here, "testspec.yml"), "APPIUM_WEB_NODE_TEST_SPEC");
  say("package and test spec uploaded and accepted");

  const name = `${opts.step}-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const input = {
    projectArn: project.arn,
    devicePoolArn: pool.arn,
    name,
    test: { type: "APPIUM_WEB_NODE", testPackageArn: packageArn, testSpecArn: specArn },
    configuration: { environmentVariables: [{ name: "SNAP_STEP", value: opts.step }] },
    executionConfiguration: { jobTimeoutMinutes: timeout, videoCapture: video },
  };
  const inputFile = path.join(out, "schedule-run.json");
  fs.writeFileSync(inputFile, JSON.stringify(input));
  let run;
  try {
    run = aws("schedule-run", "--cli-input-json", `file://${inputFile}`).run;
  } finally {
    fs.rmSync(inputFile, { force: true });
  }
  made.runArn = run.arn;
  say(`run ${name} scheduled (${run.arn.split(":").pop()}), video ${video ? "on" : "off"}, job timeout ${timeout} min`);

  const done = await waitForRun(run.arn);
  made.runDone = true;

  const dir = path.join(out, safe(name));
  fs.mkdirSync(dir, { recursive: true });
  for (const job of aws("list-jobs", "--arn", run.arn).jobs) {
    say(`job on ${job.device?.name} iOS ${job.device?.os}: ${job.result}; ${job.message ?? ""}; device minutes ${JSON.stringify(job.deviceMinutes)}`);
    for (const type of ["FILE", "LOG", "SCREENSHOT"]) {
      for (const a of aws("list-artifacts", "--arn", job.arn, "--type", type).artifacts) {
        if (!a.url) continue;
        const file = path.join(dir, safe(`${type}-${a.type}-${a.name}.${a.extension}`));
        const res = await fetch(a.url);
        fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
        if (a.extension === "zip") {
          for (const f of readZip(fs.readFileSync(file))) {
            const target = path.join(`${file}-unzipped`, ...f.name.split("/").map(safe));
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, f.data);
          }
        }
      }
    }
  }
  say(`artifacts in ${dir}`);
  say(`run result ${done.result}; counters ${JSON.stringify(done.counters)}; device minutes ${JSON.stringify(done.deviceMinutes)}`);
  if (deleteRun) {
    aws("delete-run", "--arn", run.arn);
    made.runDeleted = true;
    say("run deleted from Device Farm (its artifacts with it)");
  }
}

let failed = null;
try {
  await main();
} catch (err) {
  failed = err;
  say(`failed: ${err.message}`);
} finally {
  cleanUp();
  try {
    const after = aws("get-account-settings").accountSettings.trialMinutes;
    say(`trial minutes after: ${after?.remaining} of ${after?.total}`);
  } catch (err) {
    say(`trial minutes after: not read (${err.message})`);
  }
}
process.exit(failed ? 1 : 0);
