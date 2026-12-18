// Builds the Device Farm test package: the files of this folder, packed with npm pack (as
// Device Farm's docs ask, "Create a zipped test package file", Node.js) and zipped. Secrets go
// into the package only when asked for, as secrets/invite.txt and secrets/account.json; they are
// copied, never printed. Everything is built under --out, which must be outside the repo. A
// package with secrets is deleted by df.mjs once it is uploaded.
//
//   node scripts/device-farm/pack.mjs --out <dir> [--invite <file>] [--account <file>]
//   node scripts/device-farm/pack.mjs --make-account <file>   (a new throwaway name and password)
//
// Prints the zip's path, and the account's name for --make-account; nothing else.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { outsideRepo } from "./local.mjs";
import { writeZip } from "./zip.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const { values: opts } = parseArgs({
  options: { out: { type: "string" }, invite: { type: "string" }, account: { type: "string" }, "make-account": { type: "string" } },
});

if (opts["make-account"]) {
  const file = outsideRepo(opts["make-account"], "--make-account");
  if (fs.existsSync(file)) throw new Error(`${file} exists; it may name an account that still exists`);
  // Names are at most 30 characters. The password is random, used only by run.mjs, and hex so
  // that Appium's whole-word log filter matches it (log-filters.mjs).
  const account = { name: `dftrial-${crypto.randomBytes(5).toString("hex")}`, password: crypto.randomBytes(16).toString("hex") };
  fs.writeFileSync(file, JSON.stringify(account), { mode: 0o600 });
  console.log(`made ${file} for the throwaway account ${account.name}`);
  process.exit(0);
}

if (!opts.out) throw new Error("--out <dir> is required");
const out = outsideRepo(opts.out, "--out");

const stage = path.join(out, "stage");
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });
const pkg = JSON.parse(fs.readFileSync(path.join(here, "package.json"), "utf8"));
for (const name of ["package.json", ...pkg.files.filter((f) => !f.endsWith("/"))]) {
  fs.copyFileSync(path.join(here, name), path.join(stage, name));
}
const secrets = [];
if (opts.invite) secrets.push(["invite.txt", opts.invite]);
if (opts.account) secrets.push(["account.json", opts.account]);
if (secrets.length) fs.mkdirSync(path.join(stage, "secrets"));
for (const [name, from] of secrets) fs.copyFileSync(path.resolve(from), path.join(stage, "secrets", name));

const tgz = `${pkg.name}-${pkg.version}.tgz`;
try {
  // npm pack lists the files it packs; that output is kept, not shown.
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  execFileSync(npm, ["pack", "--pack-destination", out], { cwd: stage, stdio: "pipe", shell: process.platform === "win32" });
  const zip = path.join(out, `${pkg.name}${secrets.length ? "-with-secrets" : ""}.zip`);
  fs.writeFileSync(zip, writeZip([{ name: tgz, data: fs.readFileSync(path.join(out, tgz)) }]));
  console.log(zip);
} finally {
  // The stage and the .tgz hold the secrets too; only the zip is kept.
  fs.rmSync(path.join(out, tgz), { force: true });
  fs.rmSync(stage, { recursive: true, force: true });
}
