// Writes Appium's --log-filters rules for each secret in secrets/, so a secret that reaches the
// Appium log is written there as **SECURE** (appium.io/docs/en/latest/guides/log-filters). Run by
// testspec.yml on the Device Farm host before Appium starts. Writes no file when the package has
// no secrets. Prints only how many rules it wrote, never a secret.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = process.argv[2];
if (!out) throw new Error("usage: node log-filters.mjs <rules.json to write>");

const secrets = [];
const invite = path.join(here, "secrets", "invite.txt");
if (fs.existsSync(invite)) secrets.push(fs.readFileSync(invite, "utf8").trim());
const account = path.join(here, "secrets", "account.json");
if (fs.existsSync(account)) secrets.push(JSON.parse(fs.readFileSync(account, "utf8")).password);

// A `text` rule matches only as a whole word, so it misses a secret that begins or ends with a
// character such as "-" next to a quote. Such a secret gets an escaped `pattern` rule instead.
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const rules = secrets.filter(Boolean).map((v) => (/^\w[\s\S]*\w$/.test(v) ? { text: v } : { pattern: escape(v) }));
if (rules.length) fs.writeFileSync(out, JSON.stringify(rules), { mode: 0o600 });
console.log(rules.length ? `wrote ${rules.length} log filter rule(s)` : "no secrets in the package: no log filters");
