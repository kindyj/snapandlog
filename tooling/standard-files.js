// Finds where a standard-owned file in this repository differs from the standard it was copied
// from. `standard.json` beside this repository's package.json lists the standard's version and a
// fingerprint of each file it owns. `check-standard.js` is the command that runs this.
//
// The fingerprints catch a file edited by accident, and a list edited without them. They are not
// a signature: anyone can work them out again. The app-standards repository compares each app's
// manifest with the version it published, which catches a manifest that was worked out again.
// Nothing here catches an edit to this check itself or its removal from CI: review does.
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute, join, normalize, sep } from 'node:path';

export const MANIFEST_NAME = 'standard.json';

/** The files every manifest lists: the check itself. A manifest without them checks nothing. */
export const CHECK_FILES = ['tooling/check-standard.js', 'tooling/standard-files.js'];

/** The fingerprint of a file's text. Line endings are not part of it: git may check out CRLF. */
export function fingerprintOf(bytes) {
  const text = Buffer.from(bytes).toString('utf8').replaceAll('\r\n', '\n');
  return createHash('sha256').update(text).digest('hex');
}

/** One fingerprint for a whole manifest: the same version and files always give the same one. */
export function fingerprintOfAll(version, files) {
  const lines = Object.keys(files)
    .sort()
    .map((path) => `${path}:${files[path]}`);
  return createHash('sha256')
    .update([`version:${version}`, ...lines].join('\n'))
    .digest('hex');
}

/** The problems found in `root`, one sentence each. None means the files match the standard. */
export function problemsIn(root) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(root, MANIFEST_NAME), 'utf8'));
  } catch (error) {
    return [`${MANIFEST_NAME} could not be read: ${error.message}`];
  }
  const { version, files, fingerprint } = manifest ?? {};
  if (typeof version !== 'string' || version === '' || !isListOfFiles(files)) {
    return [`${MANIFEST_NAME} needs a "version" and a "files" object of path to fingerprint.`];
  }
  const problems = [];
  for (const path of CHECK_FILES) {
    if (!Object.hasOwn(files, path)) problems.push(`${MANIFEST_NAME} does not list ${path}.`);
  }
  if (fingerprintOfAll(version, files) !== fingerprint) {
    problems.push(`${MANIFEST_NAME} was edited by hand: its fingerprint does not match its list.`);
  }
  for (const [path, expected] of Object.entries(files)) {
    if (isOutside(path)) {
      problems.push(`${path} is not a path inside this repository.`);
      continue;
    }
    let bytes;
    try {
      bytes = readFileSync(join(root, path));
    } catch {
      problems.push(`${path} is missing. The standard (${version}) owns it.`);
      continue;
    }
    if (fingerprintOf(bytes) !== expected) {
      problems.push(`${path} differs from the standard (${version}).`);
    }
  }
  return problems;
}

function isOutside(path) {
  const parts = normalize(path).split(sep);
  return isAbsolute(path) || parts.includes('..');
}

function isListOfFiles(files) {
  return (
    files !== null &&
    typeof files === 'object' &&
    !Array.isArray(files) &&
    Object.values(files).every((fingerprint) => typeof fingerprint === 'string')
  );
}
