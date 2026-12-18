// Checks shared by the scripts that run on this machine (pack.mjs, df.mjs). Not packed.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { readZip } from "./zip.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * Throws unless `file` is outside the repo, so a package with secrets, a password file or a run's
 * logs can never be written where git would pick them up. Returns the absolute path.
 */
export function outsideRepo(file, what) {
  const abs = path.resolve(file);
  const fromRepo = path.relative(repo, abs);
  if (fromRepo === "" || (!fromRepo.startsWith("..") && !path.isAbsolute(fromRepo))) {
    throw new Error(`${what} must be outside the repo: ${abs}`);
  }
  return abs;
}

/** The names of the files in a tar archive (ustar, and pax for long names, as npm pack writes). */
function tarNames(tar) {
  const names = [];
  let paxPath = null;
  for (let at = 0; at + 512 <= tar.length; ) {
    const header = tar.subarray(at, at + 512);
    if (header.every((b) => b === 0)) break;
    const field = (start, length) => header.subarray(start, start + length).toString("utf8").replace(/\0[\s\S]*$/, "");
    const size = parseInt(field(124, 12).trim() || "0", 8);
    const type = field(156, 1);
    if (type === "x") {
      paxPath = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(tar.subarray(at + 512, at + 512 + size).toString("utf8"))?.[1] ?? null;
    } else if (type !== "g") {
      const prefix = field(345, 155);
      names.push(paxPath ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100)));
      paxPath = null;
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return names;
}

/** Which secrets a test package made by pack.mjs carries: the names in its secrets/ folder. */
export function packedSecrets(zipFile) {
  const tgz = readZip(fs.readFileSync(zipFile)).filter((f) => f.name.endsWith(".tgz"));
  if (tgz.length !== 1) throw new Error(`${zipFile} is not a test package from pack.mjs (one .tgz inside)`);
  return tarNames(zlib.gunzipSync(tgz[0].data))
    .map((name) => /^package\/secrets\/([^/]+)$/.exec(name)?.[1])
    .filter(Boolean);
}
