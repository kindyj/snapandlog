// Makes the three legal pages the site serves (issue #141) from their Markdown in docs/legal/, and
// the support page from docs/support.md. The Markdown is the text people review and change. Run it
// after any change to those files:
//
//   node scripts/legal-pages.mjs
//
// and commit the Markdown and the pages together. test/legal-pages.test.js fails when a committed
// page is not what this makes from its Markdown, and while any placeholder ({{NAME}} or a
// "[JOSH:" note) is left in either, so a page with a hole in it cannot pass the tests.
//
// It reads only the small part of Markdown the four texts use: one "# " title, "## " and "### "
// headings, paragraphs, flat "- " lists, tables, **bold**, `code`, [words](/path or https://...)
// links, and bare https addresses and email addresses, which become links. Anything else (a nested
// list, a numbered list, a quote, a code block, raw HTML) stops it with the line number, rather
// than being turned into something nobody checked. No npm dependency.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The legal pages: where each one's text is, the file the server sends, its address, and its name. */
export const LEGAL_PAGES = [
  { source: "docs/legal/privacy-policy.md", page: "public/privacy.html", path: "/privacy", title: "Privacy policy" },
  {
    source: "docs/legal/consumer-health-data-policy.md", page: "public/health-data.html", path: "/health-data",
    title: "Consumer health data privacy policy",
  },
  { source: "docs/legal/terms-of-use.md", page: "public/terms.html", path: "/terms", title: "Terms of use" },
];

/** Every page this makes: the legal pages, and the support page. Each links to the others at its foot. */
export const SITE_PAGES = [...LEGAL_PAGES, { source: "docs/support.md", page: "public/support.html", path: "/support", title: "Support" }];

/** Every placeholder still in a text: a {{NAME}} token, or a "[JOSH:" note. */
export const placeholdersIn = (text) => [...text.matchAll(/\{\{[^{}\n]*\}\}|\[JOSH:[^\]\n]*\]?/g)].map((m) => m[0]);

const escapeText = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s) => escapeText(s).replace(/"/g, "&quot;");

// A link may go to a page of this site, an https address, or an email address. Nothing else (no
// javascript:, no data:, no http:).
const SAFE_HREF = /^(\/[A-Za-z0-9\-/#.]*|https:\/\/[^\s"<>]+|mailto:[^\s"<>]+)$/;
const URL_RE = /https:\/\/[^\s<>"]*[^\s<>".,;:!?)]/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

/** One line's words as HTML: code, links, addresses and bold; everything else is text. */
export function inline(text, where = "") {
  if (text.includes("\u0000")) throw new Error(`${where}a NUL character`);
  const kept = [];
  const keep = (html) => `\u0000${kept.push(html) - 1}\u0000`;
  let out = text.replace(/`([^`]+)`/g, (_, code) => keep(`<code>${escapeText(code)}</code>`));
  if (out.includes("`")) throw new Error(`${where}a backtick with no partner: ${text}`);
  out = out.replace(/\[([^\]]+)\]\(([^)]*)\)/g, (_, words, href) => {
    if (!SAFE_HREF.test(href)) throw new Error(`${where}a link to an address this script does not make: ${href}`);
    return keep(`<a href="${escapeAttr(href)}">${escapeText(words)}</a>`);
  });
  if (/\]\(/.test(out)) throw new Error(`${where}a link this script cannot read: ${text}`);
  out = out.replace(URL_RE, (url) => keep(`<a href="${escapeAttr(url)}">${escapeText(url)}</a>`));
  if (/http:\/\//.test(out)) throw new Error(`${where}a plain http address: ${text}`);
  out = out.replace(EMAIL_RE, (address) => keep(`<a href="mailto:${escapeAttr(address)}">${escapeText(address)}</a>`));
  out = escapeText(out).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  if (out.includes("**")) throw new Error(`${where}a ** with no partner: ${text}`);
  return out.replace(/\u0000(\d+)\u0000/g, (_, n) => kept[Number(n)]);
}

/** What a heading's address in the page is: "Deleting your data" is #deleting-your-data. */
const slug = (words) =>
  words.toLowerCase().replace(/[`*]/g, "").replace(/[^a-z0-9 -]/g, "").trim().replace(/\s+/g, "-");
/** A table's header words as plain text, for the label each cell shows on a narrow screen. */
const plain = (words) => words.replace(/[`*]/g, "");

/**
 * The body of a page from its Markdown. Throws, naming the line, on anything outside the small
 * part of Markdown described at the top of this file.
 */
export function markdownToHtml(md) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  const ids = new Set();
  let para = null;
  let list = null;
  let sawTitle = false;
  const flush = () => {
    if (para) out.push(`<p>${inline(para.text.join(" "), para.where)}</p>`);
    if (list) out.push(`<ul>\n${list.map((li) => `<li>${inline(li.text, li.where)}</li>`).join("\n")}\n</ul>`);
    para = list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const where = `line ${i + 1}: `;
    if (!line.trim()) {
      flush();
      continue;
    }
    if (/^\s/.test(line)) throw new Error(`${where}an indented line (a nested list or a code block), which this script does not make`);
    const heading = /^(#{1,3}) (\S.*)$/.exec(line);
    if (heading) {
      flush();
      const level = heading[1].length;
      if (level === 1) {
        if (sawTitle || out.length) throw new Error(`${where}a second title, or a title after the text began`);
        sawTitle = true;
        out.push(`<h1>${inline(heading[2], where)}</h1>`);
        continue;
      }
      let id = slug(heading[2]);
      if (!id) throw new Error(`${where}a heading with no words to name it by`);
      for (let n = 2; ids.has(id); n++) id = `${slug(heading[2])}-${n}`;
      ids.add(id);
      out.push(`<h${level} id="${id}">${inline(heading[2], where)}</h${level}>`);
      continue;
    }
    const item = /^- (\S.*)$/.exec(line);
    if (item) {
      if (para) throw new Error(`${where}a list straight after a paragraph; leave a blank line between them`);
      (list ??= []).push({ text: item[1], where });
      continue;
    }
    if (line.startsWith("|")) {
      flush();
      const cells = (row, n, at) => {
        if (!/^\|.*\|$/.test(row)) throw new Error(`line ${at + 1}: a table row must start and end with |`);
        const parts = row.slice(1, -1).split("|").map((c) => c.trim());
        if (n !== undefined && parts.length !== n) throw new Error(`line ${at + 1}: ${parts.length} cells where the header has ${n}`);
        return parts;
      };
      const head = cells(line, undefined, i);
      if (!/^\|( *:?-{3,}:? *\|)+$/.test(lines[i + 1] ?? "")) throw new Error(`line ${i + 2}: a table's second line must be its | --- | row`);
      cells(lines[i + 1], head.length, i + 1);
      const rows = [];
      let j = i + 2;
      for (; j < lines.length && lines[j].startsWith("|"); j++) rows.push(cells(lines[j], head.length, j).map((c) => inline(c, `line ${j + 1}: `)));
      const labels = head.map(plain);
      out.push(
        "<table>\n<thead>\n" +
          `<tr>${head.map((c) => `<th scope="col">${inline(c, where)}</th>`).join("")}</tr>\n` +
          "</thead>\n<tbody>\n" +
          rows.map((r) => `<tr>${r.map((c, k) => `<td data-label="${escapeAttr(labels[k])}">${c}</td>`).join("")}</tr>`).join("\n") +
          "\n</tbody>\n</table>",
      );
      i = j - 1;
      continue;
    }
    if (/^(#|>|```|~~~|\d+[.)]\s|[*+]\s|<|-{3,}\s*$|_{3,}\s*$|\*{3,}\s*$|=+\s*$)/.test(line)) {
      throw new Error(`${where}Markdown this script does not make: ${line.slice(0, 60)}`);
    }
    if (list) throw new Error(`${where}text straight after a list; leave a blank line between them`);
    (para ??= { text: [], where }).text.push(line);
  }
  flush();
  if (!sawTitle) throw new Error("the text has no # title");
  return out.join("\n");
}

/** The whole page for one of SITE_PAGES, from its Markdown. */
export function sitePage(entry, md) {
  const others = SITE_PAGES.filter((p) => p !== entry)
    .map((p) => `<a href="${p.path}">${escapeText(p.title)}</a>`)
    .join(" · ");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>${escapeText(entry.title)} - Snap and Log</title>
    <meta name="theme-color" content="#1f7a4d" />
    <meta name="color-scheme" content="dark" />
    <link rel="icon" href="/icon.svg" type="image/svg+xml" />
    <link rel="stylesheet" href="/style.css" />
    <link rel="stylesheet" href="/legal.css" />
  </head>
  <body>
    <!-- Made by scripts/legal-pages.mjs from ${entry.source}. Change that file and run the script; do not edit this one. -->
    <main id="app" class="legal">
<p class="small"><a href="/">Back to the app</a></p>
${markdownToHtml(md)}
<p class="muted small">${others}</p>
    </main>
  </body>
</html>
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = new URL("../", import.meta.url);
  const holes = [];
  for (const entry of SITE_PAGES) {
    const md = readFileSync(new URL(entry.source, root), "utf8");
    writeFileSync(new URL(entry.page, root), sitePage(entry, md));
    console.log(`Wrote ${entry.page} from ${entry.source}.`);
    for (const p of placeholdersIn(md)) holes.push(`${entry.source}: ${p}`);
  }
  if (holes.length) {
    console.log(`\n${holes.length} placeholder(s) still to fill in; the tests fail, and the pages must not be deployed, until none is left:`);
    for (const h of holes) console.log(`  ${h}`);
    process.exitCode = 1;
  }
}
