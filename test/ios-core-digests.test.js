import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// The iPhone app's core ports parts of public/app.js, and some of its Swift tests pin digests of what
// the page's own functions give on seeded inputs, made by a script beside them (docs/ios.md, "The core
// package: SnapLogCore"). The Swift tests run only when the package changes, so a change to the page
// alone would leave the port behind with nothing failing. Here each script runs on the page as it is
// now and its digests must be the ones the Swift test pins: a change to the code a script cuts out of
// the page that alters what it gives on the script's seeded inputs fails this test in the same pull
// request, until the script's new digests are pasted into the Swift test, and the Swift test then fails
// until the port matches them. A change those inputs do not reach, and a change to any other function
// the app ports, are not caught here.

const CORE = new URL("../ios/Packages/SnapLogCore/", import.meta.url);
const run = promisify(execFile);
// The slower script took 4.5 s on CI and at most 10 s here (2026-12-19). A script that never ends is
// stopped after six times that, rather than holding npm test until the job's own limit.
const SCRIPT_TIMEOUT_MS = 60_000;

/** What a script prints: for each set, a line "<set>: <n> lines, …" and then its digests. */
function printed(stdout) {
  const lines = stdout.trim().split(/\r?\n/);
  const sets = new Map();
  for (let i = 0; i < lines.length; i += 2) {
    const name = lines[i].match(/^(\w+): \d+ lines/)?.[1];
    assert.ok(name, `the script printed ${JSON.stringify(lines[i])} where a set's name was expected`);
    sets.set(name, lines[i + 1].match(/0x[0-9A-F]{8}/g) ?? []);
  }
  return sets;
}

/** What a Swift test pins: each `expectDigests("<set>", lines, blockSize: n, [0x…, …])`. */
function pinned(swift) {
  const sets = new Map();
  for (const m of swift.matchAll(/expectDigests\("(\w+)", lines, blockSize: \d+, \[([^\]]*)\]\)/g)) {
    sets.set(m[1], m[2].match(/0x[0-9A-F]{8}/g) ?? []);
  }
  return sets;
}

const PAIRS = [
  ["Scripts/serving-digests.mjs", "Tests/SnapLogCoreTests/ServingTests.swift"],
  ["Scripts/use-up-digests.mjs", "Tests/SnapLogCoreTests/UseUpDigestTests.swift"],
  ["Scripts/again-digests.mjs", "Tests/SnapLogCoreTests/AgainDigestTests.swift"],
];
// The scripts start at once, each in its own process; a failure is kept for its test to throw.
const outputs = PAIRS.map(([script]) =>
  run(process.execPath, [fileURLToPath(new URL(script, CORE))], { maxBuffer: 1 << 20, timeout: SCRIPT_TIMEOUT_MS }).then(
    ({ stdout }) => ({ stdout }),
    (error) => ({
      error: new Error(
        error.killed
          ? `${script} did not finish in ${SCRIPT_TIMEOUT_MS / 1000} s, and was stopped`
          : `${script} failed: ${error.message}`,
        { cause: error },
      ),
    }),
  ),
);

for (const [i, [script, swiftTest]] of PAIRS.entries()) {
  test(`the page's own code still gives the digests ${swiftTest.split("/").pop()} pins`, async () => {
    const { stdout, error } = await outputs[i];
    if (error) throw error;
    const page = printed(stdout);
    const swift = pinned(fs.readFileSync(new URL(swiftTest, CORE), "utf8"));
    assert.ok(page.size >= 4, `${script} printed only ${page.size} sets`);
    assert.deepEqual([...swift.keys()], [...page.keys()], `${swiftTest} pins other sets than ${script} prints`);
    for (const [name, digests] of page) {
      assert.deepEqual(
        swift.get(name), digests,
        `set "${name}": public/app.js no longer gives what ${swiftTest} pins. Run node ios/Packages/SnapLogCore/${script}, ` +
          "paste its digests into the Swift test, and change the port until the Swift test passes",
      );
    }
  });
}
