// The privacy policy, the consumer health data privacy policy and the terms of use (issue #141):
// the pages the site serves are made from the Markdown in docs/legal/ by scripts/legal-pages.mjs,
// served at /privacy, /health-data and /terms under a policy that allows nothing inline, and linked
// from every screen that collects personal information and from Settings. The support page at /support
// is made from docs/support.md by the same script, and served and linked the same way.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { LEGAL_PAGES, SITE_PAGES, inline, markdownToHtml, placeholdersIn, sitePage } from "../scripts/legal-pages.mjs";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { createApp } from "../server/app.js";
import { openDb } from "../server/db.js";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("each page is exactly what the script makes from its Markdown", () => {
  for (const entry of SITE_PAGES) {
    assert.equal(
      read(entry.page),
      sitePage(entry, read(entry.source)),
      `${entry.page} is not what scripts/legal-pages.mjs makes from ${entry.source}: run node scripts/legal-pages.mjs and commit both`,
    );
  }
});

// Fails on purpose until every blank is filled in: the operator's name, the effective date, the
// governing law and what happens to an account found to belong to someone under 18.
test("no placeholder is left in the texts or the pages, so none can be deployed with a hole in it", () => {
  const holes = [];
  for (const entry of SITE_PAGES) {
    for (const file of [entry.source, entry.page]) for (const p of placeholdersIn(read(file))) holes.push(`${file}: ${p}`);
  }
  assert.deepEqual(holes, [], `fill these in, then run node scripts/legal-pages.mjs:\n${holes.join("\n")}`);
});

test("placeholders are found in both forms", () => {
  assert.deepEqual(placeholdersIn("By {{LEGAL_NAME}}, on {{ EFFECTIVE_DATE }}. [JOSH: a question] and [JOSH: cut off"), [
    "{{LEGAL_NAME}}", "{{ EFFECTIVE_DATE }}", "[JOSH: a question]", "[JOSH: cut off",
  ]);
  assert.deepEqual(placeholdersIn("A {single} brace, [a link](/terms) and [JOSE: no]."), []);
});

test("the words of a line: text is escaped, and only safe links are made", () => {
  assert.equal(inline("Fish & chips <script>alert(1)</script>"), "Fish &amp; chips &lt;script&gt;alert(1)&lt;/script&gt;");
  assert.equal(inline("**Meals:** the `__Host-sid` cookie"), "<strong>Meals:</strong> the <code>__Host-sid</code> cookie");
  assert.equal(inline("Write to privacy@snapandlog.com."), 'Write to <a href="mailto:privacy@snapandlog.com">privacy@snapandlog.com</a>.');
  // A sentence's full stop or comma is not part of the address.
  assert.equal(
    inline("See https://go.microsoft.com/fwlink/?linkid=2126612. Or https://example.com/a,"),
    'See <a href="https://go.microsoft.com/fwlink/?linkid=2126612">https://go.microsoft.com/fwlink/?linkid=2126612</a>. ' +
      'Or <a href="https://example.com/a">https://example.com/a</a>,',
  );
  assert.equal(inline("the [terms of use](/terms)"), 'the <a href="/terms">terms of use</a>');
  // An address in code stays code, and is not made a link.
  assert.equal(inline("`https://example.com`"), "<code>https://example.com</code>");
  for (const bad of ["[x](javascript:alert(1))", "[x](data:text/html,hi)", "[x](http://example.com)", "see http://example.com", "a `stray", "**half"]) {
    assert.throws(() => inline(bad), Error, bad);
  }
});

test("the blocks: headings with addresses, lists, and tables that carry their column names", () => {
  const html = markdownToHtml(
    "# Title\n\nOne\nparagraph.\n\n## Who we are\n\n- one\n- **two**\n\n## Who we are\n\n| What | How long |\n| --- | --- |\n| Meals | Until `you` delete them |\n",
  );
  assert.equal(
    html,
    "<h1>Title</h1>\n<p>One paragraph.</p>\n<h2 id=\"who-we-are\">Who we are</h2>\n<ul>\n<li>one</li>\n<li><strong>two</strong></li>\n</ul>\n" +
      "<h2 id=\"who-we-are-2\">Who we are</h2>\n<table>\n<thead>\n<tr><th scope=\"col\">What</th><th scope=\"col\">How long</th></tr>\n</thead>\n" +
      "<tbody>\n<tr><td data-label=\"What\">Meals</td><td data-label=\"How long\">Until <code>you</code> delete them</td></tr>\n</tbody>\n</table>",
  );
});

test("Markdown the script does not make stops it, naming the line", () => {
  const cases = {
    "> a quote": /line 3/,
    "  - a nested item": /line 3/,
    "1. a numbered item": /line 3/,
    "```\ncode\n```": /line 3/,
    "<b>raw</b>": /line 3/,
    "---": /line 3/,
    "#### deep": /line 3/,
    "| a | b |\n| c | d |": /line 4/,
    "| a | b |\n| --- | --- |\n| one |": /line 5/,
    "text\n- an item": /line 4/,
    "- an item\ntext": /line 4/,
    "# a second title": /second title/,
  };
  for (const [md, error] of Object.entries(cases)) assert.throws(() => markdownToHtml(`# T\n\n${md}\n`), error, md);
  assert.throws(() => markdownToHtml("No title\n"), /no # title/);
});

test("each page has its title, no draft banner, and none of what the page's policy blocks", () => {
  for (const entry of SITE_PAGES) {
    const md = read(entry.source);
    assert.doesNotMatch(md, /Draft for Josh|Not in effect|not published/i, entry.source);
    if (LEGAL_PAGES.includes(entry)) assert.match(md, /^Effective date: /m, `${entry.source} says when it took effect`);
    const html = read(entry.page);
    assert.match(html, new RegExp(`<title>${entry.title} - Snap and Log</title>`));
    assert.doesNotMatch(html, /<script|<style|\sstyle=|\son[a-z]+=/i, entry.page);
    // Each page links to the others.
    for (const other of SITE_PAGES) if (other !== entry) assert.ok(html.includes(`<a href="${other.path}">`), `${entry.page} links to ${other.path}`);
  }
});

test("the support page gives the address to write to, and names only what the website has", () => {
  const html = read("public/support.html");
  assert.ok(html.includes('<a href="mailto:support@snapandlog.com">support@snapandlog.com</a>'));
  assert.ok(!html.includes("privacy@snapandlog.com"), "a request about data goes by way of the privacy policy");
  const named = [...read("docs/support.md").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(named, ["Forgot password?", "Email address", "Download my data", "Download my photos", "Delete my account"]);
  // Each where a person sees it: the same words are also in comments and other labels.
  const page = read("public/app.js");
  const shown = {
    "Forgot password?": /h\(\s*"button",\s*\{ class: "link", type: "button", onclick: \(\) => \{ state\.authMode = "forgot";[^}]*\} \},\s*"Forgot password\?",\s*\)/,
    "Email address": /h\("strong", \{\}, "Email address"\)/,
    "Download my data": /startDownload\("\/api\/export", "data"\) \}, "Download my data"\)/,
    "Download my photos": /startDownload\("\/api\/export\/photos", "photos"\) \}, "Download my photos"\)/,
    "Delete my account": /h\("strong", \{\}, "Delete my account"\)/,
  };
  // And in the iPhone app.
  const app = {
    "Forgot password?": ["ios/SnapAndLog/Features/Auth/SignInView.swift", 'LinkButton("Forgot password?")'],
    "Email address": ["ios/Packages/SnapLogCore/Sources/SnapLogCore/EmailAddress.swift", 'title = "Email address"'],
    "Download my data": ["ios/Packages/SnapLogCore/Sources/SnapLogCore/AccountDownload.swift", 'self == .data ? "Download my data" :'],
    "Download my photos": ["ios/Packages/SnapLogCore/Sources/SnapLogCore/AccountDownload.swift", ': "Download my photos"'],
    "Delete my account": ["ios/SnapAndLog/Features/Settings/DeleteAccountCard.swift", 'Text("Delete my account")'],
  };
  for (const words of named) {
    assert.match(page, shown[words], `public/app.js shows "${words}"`);
    const [file, code] = app[words];
    assert.ok(read(file).includes(code), `${file} shows "${words}"`);
  }
});

test("the iPhone app's row of legal links is the website's: the same names, order and pages", () => {
  const row = (text, link) => [...text.matchAll(link)].map(([, a, b]) => [a, b]);
  const source = read("public/app.js");
  const from = source.indexOf("function legalLinks(");
  const website = row(source.slice(from, source.indexOf("\n}\n", from)), /link\("(\/[^"]+)", "([^"]+)"\)/g);
  assert.equal(website.length, 4);
  const app = row(read("ios/SnapAndLog/Shared/LegalLinks.swift"), /\[([^\]]+)\]\(https:\/\/snapandlog\.com(\/[^)]+)\)/g);
  assert.deepEqual(app.map(([words, path]) => [path, words]), website);
});

test("the pages are served at their addresses, under a policy for a stylesheet and an icon alone", async () => {
  const app = createApp({
    db: openDb(":memory:"), analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const entry of SITE_PAGES) {
      const res = await fetch(base + entry.path);
      assert.equal(res.status, 200, entry.path);
      assert.match(res.headers.get("content-type"), /^text\/html/, entry.path);
      assert.equal(res.headers.get("content-security-policy"), "default-src 'none'; style-src 'self'; img-src 'self'; frame-ancestors 'none'", entry.path);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff", entry.path);
      assert.equal(res.headers.get("x-frame-options"), "DENY", entry.path);
      assert.equal(await res.text(), readFileSync(new URL(`../${entry.page}`, import.meta.url), "utf8"), `${entry.path} sends ${entry.page}`);
      assert.equal((await fetch(base + entry.path, { method: "HEAD" })).status, 200, `HEAD ${entry.path}`);
      // One address: every other spelling, the file's own name among them, is sent to it, and
      // nothing reaches express.static, which would send the file under the deny-all policy.
      const name = entry.path.slice(1);
      const encoded = `/%${name.charCodeAt(0).toString(16)}${name.slice(1)}`;
      for (const alt of [`${entry.path}/`, `${entry.path}.html`, `${entry.path}.HTML/`, entry.path.toUpperCase(), encoded]) {
        const moved = await fetch(base + alt, { redirect: "manual" });
        assert.equal(moved.status, 308, alt);
        assert.equal(moved.headers.get("location"), entry.path, alt);
      }
      assert.equal((await fetch(base + entry.path, { method: "POST" })).status, 404, `POST ${entry.path}`);
    }
    // What the pages load is served, as what it is.
    for (const [file, type] of [["/style.css", /^text\/css/], ["/legal.css", /^text\/css/], ["/icon.svg", /^image\/svg\+xml/]]) {
      const res = await fetch(base + file);
      assert.equal(res.status, 200, file);
      assert.match(res.headers.get("content-type"), type, file);
    }
    for (const entry of SITE_PAGES) {
      const html = read(entry.page);
      for (const [, href] of html.matchAll(/<link rel="(?:stylesheet|icon)" href="([^"]+)"/g)) {
        assert.ok(["/style.css", "/legal.css", "/icon.svg"].includes(href), `${entry.page} loads only what the test checks: ${href}`);
      }
    }
  } finally {
    server.close();
  }
});

// The page's screens, cut out of public/app.js as test/open-signup-page.test.js cuts them.
test("sign-in, both sign-up screens, \"Before you go on\" and Settings link to all four, each on its own", () => {
  const source = read("public/app.js");
  const cut = (from, to) => {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start);
    assert.ok(start >= 0 && end > start, `${from} is in public/app.js`);
    return source.slice(start, end);
  };
  const el = (tag, attrs, ...kids) => ({ tag, attrs: attrs ?? {}, kids: kids.flat() });
  const links = (node, found = []) => {
    if (!node || typeof node !== "object") return found;
    if (node.tag === "a") found.push(node);
    for (const kid of node.kids ?? []) links(kid, found);
    return found;
  };
  const make = new Function(
    "state", "h", "api", "run", "render", "loadDay", "beginAccount", "heldAdTag", "forgetAdTag", "viewForgot", "googleButton",
    `${cut("function viewAuth() {", "\n/** Google's own mark")}\n${cut("const noEmailWarning = ", "\n/** Said where the AI would be")}\n` +
      `${cut("function viewSignup() {", "\n}\n")}\n}\nreturn { viewAuth, viewSignup, viewConsent };`,
  );
  const consent = { version: "v", text: "I agree." };
  const state = {
    authMode: "login", config: { google: true, mail: true, signup: "invite", consent }, signup: { email: "a@example.com", name: "Ann" },
    authBoxes: null, consentForm: null, error: "", goodbye: "",
  };
  const views = make(state, el, async () => ({}), () => {}, () => {}, async () => {}, () => {}, () => null, () => {}, () => null, (tag, text) => el(tag, {}, text));
  const wanted = [
    ["/privacy", "Privacy policy"],
    ["/health-data", "Consumer health data privacy policy"],
    ["/terms", "Terms of use"],
    ["/support", "Support"],
  ];
  const screens = {
    "sign-in": () => ((state.authMode = "login"), views.viewAuth()),
    "sign-up": () => ((state.authMode = "register"), views.viewAuth()),
    "the Google name form": () => views.viewSignup(),
    "Before you go on": () => views.viewConsent(),
  };
  for (const [screen, draw] of Object.entries(screens)) {
    const found = links(draw());
    for (const [href, words] of wanted) {
      const link = found.filter((a) => a.attrs.href === href);
      assert.equal(link.length, 1, `${screen}: one link to ${href}`);
      assert.deepEqual(link[0].kids, [words], `${screen}: ${href} is named by itself`);
      assert.equal(link[0].attrs.target, "_blank", `${screen}: ${href} opens in a new tab, so nothing typed is lost`);
    }
  }
  // Settings draws the same links; it is too big to run here, so its source is read.
  const settings = cut("function viewSettings() {", "\n}\n");
  assert.match(settings, /legalLinks\(/, "Settings draws the links");
});
