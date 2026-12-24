// Dark by default whatever the device says, and Light as a choice in Settings, kept on the device: the
// website's stylesheet, its served pages and the "Appearance" card, and that the iPhone app has the same
// words and the same colours.
//
// The page runs only in a browser, so the first lines of public/app.js and the card are cut out and run
// with stand-ins, as test/account-rename.test.js does with the name card.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const page = read("public/app.js");
const css = read("public/style.css").replace(/\/\*[\s\S]*?\*\//g, "");
function cut(from, to) {
  const start = page.indexOf(from);
  const end = page.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${from} is in public/app.js`);
  return page.slice(start, end);
}

/** A browser that keeps `store` (null: one that refuses storage). `load()` is the page opened or reloaded in it. */
function browser(store = {}) {
  const refuse = () => {
    throw new Error("no storage");
  };
  const localStorage = store
    ? { getItem: (k) => store[k] ?? null, setItem: (k, v) => (store[k] = String(v)) }
    : { getItem: refuse, setItem: refuse };
  const h = (tag, attrs, ...kids) => ({
    tag, attrs, kids: kids.flat(),
    dataset: { appearance: attrs["data-appearance"] },
    on: false,
    classList: { toggle(name, on) { assert.equal(name, "on"); this.owner.on = on; } },
    setAttribute(k, v) { this.attrs[k] = v; },
  });
  const own = (...args) => {
    const el = h(...args);
    el.classList.owner = el;
    return el;
  };
  const load = () => {
    const document = { documentElement: { dataset: {} }, getElementById: () => null };
    const make = new Function(
      "document", "localStorage", "h",
      `${cut("const APPEARANCE_KEY = ", "\nconst root = ")}\n${cut("function appearanceCard() {", "\n}\n")}\n}\nreturn appearanceCard;`,
    );
    const card = make(document, localStorage, own)();
    const buttons = card.kids[1].kids;
    return {
      card,
      shown: () => document.documentElement.dataset.appearance,
      pressed: () => buttons.filter((b) => b.attrs["aria-pressed"] === "true" && b.on).map((b) => b.kids[0]),
      press: (label) => buttons.find((b) => b.kids[0] === label).attrs.onclick(),
    };
  };
  return { load, store };
}

/** The custom properties and color-scheme of one rule of style.css. */
function rule(selector) {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `${selector} is in style.css`);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  return Object.fromEntries(body.split(";").map((l) => l.trim()).filter(Boolean).map((l) => l.split(/:\s*/)));
}
const DARK = rule(":root");
const LIGHT = rule(':root[data-appearance="light"]');

test("the stylesheet is dark with no choice made, and no colour follows the device", () => {
  assert.equal(DARK["color-scheme"], "dark");
  assert.equal(DARK["--bg"], "#121512");
  assert.equal(LIGHT["color-scheme"], "light");
  assert.equal(LIGHT["--bg"], "#f5f6f3");
  assert.deepEqual(Object.keys(LIGHT), Object.keys(DARK), "each colour has a value in both looks");
  // The one rule that asks for the device's setting is the photos' under Smart Invert, which sets no colour.
  assert.deepEqual(css.match(/@media[^{]*prefers-color-scheme[^{]*\{[^}]*\}/g), [
    "@media (inverted-colors: inverted) and (prefers-color-scheme: dark) {\n  img { filter: none; }",
  ]);
  assert.doesNotMatch(read("public/legal.css"), /prefers-color-scheme|--bg:/);
  assert.doesNotMatch(page + read("admin/admin.js"), /prefers-color-scheme/);
});

const light = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);

test("words can be read in both looks: 4.5 to 1 on the page, on a card and on the road's next row", () => {
  for (const [name, look] of [["dark", DARK], ["light", LIGHT]]) {
    for (const words of ["--ink", "--muted", "--brand", "--warn"]) {
      for (const under of ["--bg", "--card", "--next"]) {
        assert.ok(contrast(look[words], look[under]) >= 4.5, `${name}: ${words} on ${under} is ${contrast(look[words], look[under]).toFixed(2)}`);
      }
    }
    assert.ok(contrast(look["--brand-ink"], look["--brand"]) >= 4.5, `${name}: a main button's words`);
  }
});

test("a placeholder is read at 4.5 to 1 and a disabled main button's words at 3 to 1, in both looks and in the app", () => {
  // What a rule names: "var(--muted)" is --muted.
  const named = (selector, property) => rule(selector)[property].match(/^var\((--[a-z-]+)\)$/)[1];
  assert.equal(rule("::placeholder").opacity, "1");
  assert.equal(rule("button.primary:disabled").opacity, "1");
  for (const [name, look] of [["dark", DARK], ["light", LIGHT]]) {
    const placeholder = contrast(look[named("::placeholder", "color")], look["--bg"]);
    assert.ok(placeholder >= 4.5, `${name}: a placeholder is ${placeholder.toFixed(2)}`);
    const disabled = contrast(look[named("button.primary:disabled", "color")], look[named("button.primary:disabled", "background")]);
    assert.ok(disabled >= 3, `${name}: a disabled main button's words are ${disabled.toFixed(2)}`);
  }

  // The app: the same colours, and no field with words in the system's own fainter grey.
  assert.match(read("ios/SnapAndLog/App/Theme.swift"), /static func placeholder\(_ words: String\) -> Text \{\n\s*Text\(verbatim: words\)\.foregroundStyle\(muted\)/);
  const buttons = read("ios/SnapAndLog/Shared/Buttons.swift");
  assert.ok(buttons.includes("isEnabled ? Theme.brandInk : Theme.muted"));
  assert.ok(buttons.includes("isEnabled ? Theme.brand : Theme.track"));
  const folder = new URL("../ios/SnapAndLog/", import.meta.url);
  const views = readdirSync(folder, { recursive: true }).filter((f) => f.endsWith(".swift"));
  assert.ok(views.length > 50);
  for (const file of views) {
    const code = readFileSync(new URL(file.replaceAll("\\", "/"), folder), "utf8");
    for (const [, prompt] of code.matchAll(/prompt: (Text\([^)]*\))/g)) assert.match(prompt, /^Text\((verbatim: )?""\)$/, file);
    // Without a prompt, the field's title is drawn as one.
    for (const field of code.matchAll(/\b(TextField|SecureField)\(/g)) assert.match(code.slice(field.index, field.index + 400), /prompt:/, file);
  }
});

const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** `top` at `share` over `under`, mixed in sRGB as `opacity` and `color-mix(in srgb, ...)` do. */
const over = (top, under, share) =>
  `#${channels(top).map((v, i) => Math.round(v * share + channels(under)[i] * (1 - share)).toString(16).padStart(2, "0")).join("")}`;

test("a disabled red button's words are 3 to 1 or more, in both looks and in the app", () => {
  const off = rule("button.danger:disabled");
  assert.equal(off.opacity, "1");
  assert.equal(off.background, "var(--track)");
  const share = Number(off.color.match(/^color-mix\(in srgb, var\(--warn\) (\d+)%, var\(--track\)\)$/)[1]) / 100;
  assert.equal(rule("button.link.danger:disabled").background, "none");
  for (const [name, look] of [["dark", DARK], ["light", LIGHT]]) {
    const words = over(look["--warn"], look["--track"], share);
    // On its grey fill, and, for a link, on a card and on the page.
    for (const under of ["--track", "--card", "--bg"]) {
      assert.ok(contrast(words, look[under]) >= 3, `${name}: a disabled red button on ${under} is ${contrast(words, look[under]).toFixed(2)}`);
    }
  }

  assert.ok(read("ios/SnapAndLog/App/Theme.swift").includes(`static let warnOff = warn.opacity(${share})`));
  const wide = read("ios/SnapAndLog/Shared/Buttons.swift").split("struct DangerButton")[1].split("struct LinkButton")[0];
  assert.ok(wide.includes("isEnabled ? Theme.warn : Theme.warnOff"));
  assert.ok(wide.includes("isEnabled ? Theme.card : Theme.track"));
  assert.doesNotMatch(wide, /\.opacity\(/);
  const small = read("ios/SnapAndLog/Features/Weight/WeightView.swift").split("struct EntryButton")[1];
  assert.ok(small.includes("redAndOff ? Theme.warnOff : color"));
  assert.ok(small.includes("redAndOff ? Theme.track : Theme.card"));
});

test("the chart's line of each weigh-in is 3 to 1 or more against the chart, in both looks and in the app", () => {
  const raw = rule(".chart polyline.raw");
  assert.equal(raw.stroke, "var(--muted)");
  for (const [name, look] of [["dark", DARK], ["light", LIGHT]]) {
    for (const under of ["--card", "--bg"]) {
      const seen = contrast(over(look["--muted"], look[under], Number(raw.opacity)), look[under]);
      assert.ok(seen >= 3, `${name}: a weigh-in's line on ${under} is ${seen.toFixed(2)}`);
    }
  }
  const chart = read("ios/SnapAndLog/Features/Weight/WeightChartView.swift");
  assert.ok(chart.includes(`case .raw: Look(color: Theme.muted, stroke: StrokeStyle(lineWidth: ${parseFloat(raw["stroke-width"])}), lineOpacity: ${raw.opacity})`));
});

test("every page says it is dark before its stylesheet comes, and the installed app opens dark", () => {
  const pages = readdirSync(new URL("../public/", import.meta.url)).filter((f) => f.endsWith(".html"));
  assert.ok(pages.length >= 6);
  for (const file of pages) assert.match(read(`public/${file}`), /<meta name="color-scheme" content="dark" \/>/, file);
  assert.equal(JSON.parse(read("public/manifest.webmanifest")).background_color, DARK["--bg"]);
});

test("the choice is applied before anything else the page does", () => {
  const before = page.slice(0, page.indexOf("showAppearance(savedAppearance());"));
  assert.ok(page.includes("showAppearance(savedAppearance());"));
  assert.doesNotMatch(before, /await |fetch\(|getElementById|\bapi\(/);
});

test("dark to begin with; Light applies at once and after a reload; Dark brings it back", () => {
  const phone = browser();
  let tab = phone.load();
  assert.equal(tab.shown(), "dark");
  assert.deepEqual(tab.pressed(), ["Dark"]);
  tab.press("Light");
  assert.equal(tab.shown(), "light");
  assert.deepEqual(tab.pressed(), ["Light"]);
  tab = phone.load();
  assert.equal(tab.shown(), "light");
  assert.deepEqual(tab.pressed(), ["Light"]);
  tab.press("Dark");
  assert.equal(tab.shown(), "dark");
  assert.equal(phone.load().shown(), "dark");
  assert.deepEqual(Object.keys(phone.store), ["appearance"]);
});

test("a value that is not a choice is dark; without storage the choice lasts until a reload", () => {
  assert.equal(browser({ appearance: "purple" }).load().shown(), "dark");
  const strict = browser(null);
  const tab = strict.load();
  tab.press("Light");
  assert.equal(tab.shown(), "light");
  assert.deepEqual(tab.pressed(), ["Light"]);
  assert.equal(strict.load().shown(), "dark");
});

test("the iPhone app has the same words, the same key and the same colours", () => {
  const core = read("ios/Packages/SnapLogCore/Sources/SnapLogCore/Appearance.swift");
  const { card } = browser().load();
  const words = [card.kids[0].kids[0], ...card.kids[1].kids.map((b) => b.kids[0]), card.kids[2].kids[0]];
  assert.deepEqual(words, ["Appearance", "Dark", "Light", "Your choice is kept on this device only."]);
  for (const w of words) assert.ok(core.includes(`"${w}"`), `Appearance.swift lacks: ${w}`);

  const theme = read("ios/SnapAndLog/App/Theme.swift");
  const names = {
    "--bg": "background", "--card": "card", "--ink": "ink", "--muted": "muted", "--line": "line", "--brand": "brand",
    "--brand-ink": "brandInk", "--warn": "warn", "--track": "track", "--next": "next",
  };
  assert.deepEqual(Object.keys(DARK).filter((k) => k.startsWith("--")), Object.keys(names));
  const swift = (hex) => `0x${hex.slice(1).toUpperCase()}`;
  for (const [name, inApp] of Object.entries(names)) {
    const line = `static let ${inApp} = colour(dark: ${swift(DARK[name])}, light: ${swift(LIGHT[name])})`;
    assert.ok(theme.includes(line), `Theme.swift lacks: ${line}`);
  }

  // The launch screen's colour: the page's dark one, whatever the phone's setting.
  const launch = JSON.parse(read("ios/SnapAndLog/Assets.xcassets/LaunchBackground.colorset/Contents.json"));
  assert.equal(launch.colors.length, 1);
  assert.equal(launch.colors[0].appearances, undefined);
  const { red, green, blue } = launch.colors[0].color.components;
  assert.equal(`#${[red, green, blue].map((c) => c.slice(2)).join("")}`.toLowerCase(), DARK["--bg"]);
  for (const plist of ["ios/SnapAndLog-Info.plist", "ios/SnapAndLog-Debug-Info.plist"]) {
    assert.match(read(plist), /<key>UILaunchScreen<\/key>\s*<dict>\s*<key>UIColorName<\/key>\s*<string>LaunchBackground<\/string>\s*<\/dict>/, plist);
  }
});
