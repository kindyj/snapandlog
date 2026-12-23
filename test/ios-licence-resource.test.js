import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

// The iPhone app shows the licence of GS1's Barcode Syntax Dictionary from the very file the website
// serves, added to the app as a resource by ios/project.yml, so the two cannot differ. This cannot build
// the app; it checks the three places that must agree: the project spec, the file, and the name the view
// looks it up by.
test("the app's copy of the GS1 licence is the website's file, added as a resource", () => {
  const file = "public/vendor/gs1-syntax-dictionary.LICENSE.txt";
  assert.ok(existsSync(new URL(file, root)), `${file} is missing`);
  const spec = read("ios/project.yml");
  assert.match(
    spec,
    /- path: \.\.\/public\/vendor\/gs1-syntax-dictionary\.LICENSE\.txt\r?\n\s+buildPhase: resources/,
    "ios/project.yml does not add the licence file to the app as a resource",
  );
  const view = read("ios/SnapAndLog/Features/Settings/LicencesView.swift");
  assert.match(view, /resourceName = "gs1-syntax-dictionary\.LICENSE"/);
  assert.match(view, /withExtension: "txt"/);
  const text = read(file);
  assert.match(text, /Copyright \(c\) 2021-2026 GS1 AISBL/);
  assert.match(text, /END OF TERMS AND CONDITIONS/);
});

// The app's acknowledgements screen says what public/licenses.html says, for what the app has too: the
// page's "Barcode reading software" is for files under public/vendor/ that only the website ships.
test("the app's acknowledgements carry the website's credits, in its words and order", () => {
  const sections = read("public/licenses.html")
    .split("<h2>")
    .slice(1)
    .map((part) => ({
      heading: part.slice(0, part.indexOf("</h2>")),
      paragraphs: [...part.matchAll(/<p>([\s\S]*?)<\/p>/g)].map(([, html]) =>
        html
          .replace(/<a href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, (_, href, words) =>
            `[${words}](${new URL(href, "https://snapandlog.com/")})`)
          .replace(/\s+/g, " ")
          .trim()),
    }));
  // A new section on the page is decided here: shown by the app, or the website's alone.
  assert.deepEqual(sections.map((s) => s.heading), ["The app's code", "Food data", "Barcode standards data", "Barcode reading software"]);
  assert.match(sections[0].paragraphs[0], /AGPL-3\.0-only\): \[Source code\]\(https:\/\/github\.com\/kindyj\/snapandlog\)\.$/);

  const view = read("ios/SnapAndLog/Features/Settings/LicencesView.swift");
  let from = 0;
  const inOrder = (words) => {
    const at = view.indexOf(words, from);
    assert.ok(at >= 0, `LicencesView lacks, or has out of order: ${words}`);
    from = at + words.length;
  };
  for (const { heading, paragraphs } of sections.slice(0, 3)) {
    inOrder(`heading("${heading}")`);
    for (const words of paragraphs) {
      // The page's last word to its own readers about the app is not said inside the app.
      inOrder(`paragraph("${words.replace(" The iPhone app uses the same list.", "")}")`);
    }
  }
});
