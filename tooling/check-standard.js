// Fails when a standard-owned file in this repository differs from the standard it was copied
// from. Run it from the repository's root: `node tooling/check-standard.js`.
//
// A standard-owned file is never edited here. To change one, file an issue on app-standards.
// This file only runs the check; it is never imported, so it runs however its path is spelled.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MANIFEST_NAME, problemsIn } from './standard-files.js';

const problems = problemsIn(process.cwd());
if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  console.error(
    'A standard-owned file is never edited in an app. Copy it again from app-standards, or file an issue there to change the standard.',
  );
  process.exit(1);
}
const { version, files } = JSON.parse(readFileSync(join(process.cwd(), MANIFEST_NAME), 'utf8'));
console.log(`Standard ${version}: ${Object.keys(files).length} files match.`);
