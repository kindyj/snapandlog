import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

// The browser reads these files as UTF-8. A lone Windows-1252 byte (0x85 for an ellipsis, written
// by a tool that used the system code page) is not UTF-8: the browser shows a replacement
// character in the text. It was found in `run("Saving\x85", ...)` in the review of PR #183.
test("every text file the page serves is strict UTF-8", () => {
  const strict = new TextDecoder("utf-8", { fatal: true });
  const bad = [];
  let checked = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const path = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
      if (entry.isDirectory()) walk(path);
      else if (/\.(js|css|html|webmanifest)$/.test(entry.name)) {
        checked += 1;
        try {
          strict.decode(fs.readFileSync(path));
        } catch {
          bad.push(path.pathname);
        }
      }
    }
  };
  walk(new URL("../public/", import.meta.url));
  assert.ok(checked >= 4, `found only ${checked} files to check`);
  assert.deepEqual(bad, [], "these are not valid UTF-8");
});
