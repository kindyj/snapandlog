import fs from "node:fs";

/**
 * The commit this copy of the app was built from, as its first 7 hex digits, or null when it is
 * not known. `git archive` writes the full hash into server/version.txt (the export-subst line in
 * .gitattributes), and a deploy is a `git archive`. In a checkout the file still holds git's
 * placeholder, so a server run from one says null.
 */
export function readCommit(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const m = /^([0-9a-f]{40})\s*$/.exec(text);
  return m ? m[1].slice(0, 7) : null;
}
