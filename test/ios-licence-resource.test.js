import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

// The iPhone app shows the licence of GS1's Barcode Syntax Dictionary from the very file the website
// serves, added to the app as a resource by ios/project.yml, so the two cannot differ. This cannot build
// the app; it checks the three places that must agree: the project spec, the file, and the name the view
// looks it up by.
test("the app's copy of the GS1 licence is the website's file, added as a resource", () => {
  const file = "public/vendor/gs1-syntax-dictionary.LICENSE.txt";
  assert.ok(existsSync(file), `${file} is missing`);
  const spec = readFileSync("ios/project.yml", "utf8");
  assert.match(
    spec,
    /- path: \.\.\/public\/vendor\/gs1-syntax-dictionary\.LICENSE\.txt\r?\n\s+buildPhase: resources/,
    "ios/project.yml does not add the licence file to the app as a resource",
  );
  const view = readFileSync("ios/SnapAndLog/Features/Settings/LicencesView.swift", "utf8");
  assert.match(view, /resourceName = "gs1-syntax-dictionary\.LICENSE"/);
  assert.match(view, /withExtension: "txt"/);
  const text = readFileSync(file, "utf8");
  assert.match(text, /Copyright \(c\) 2021-2026 GS1 AISBL/);
  assert.match(text, /END OF TERMS AND CONDITIONS/);
});
