// Looks for secrets in everything a Device Farm run handed back (df.mjs --out), ZIPs included,
// and says CLEAN or LEAKED for each file. Prints file names and the form a secret was found in,
// never the secret or the line it was on. A secret file is read whole, or for a .json file its
// "password". Exit 1 if anything leaked.
//
//   node scripts/device-farm/scan.mjs <artifacts dir> <secret file> [<secret file> ...]
//
// Forms looked for: as typed; UTF-16; one character at a time with up to four other characters
// between (a JSON array of keys, "C","A",...); hex; base64; percent-encoded; and the last 16
// characters alone (a secret cut short is still a leak).

import fs from "node:fs";
import path from "node:path";
import { readZip } from "./zip.mjs";

const [dir, ...secretFiles] = process.argv.slice(2);
if (!dir || !secretFiles.length) throw new Error("usage: node scan.mjs <artifacts dir> <secret file> [...]");

const secrets = secretFiles.map((file, i) => {
  const text = fs.readFileSync(file, "utf8");
  const value = file.endsWith(".json") ? JSON.parse(text).password : text.trim();
  if (!value || value.length < 8) throw new Error(`secret ${i + 1} (${path.basename(file)}) is too short to look for`);
  return { label: `secret ${i + 1} (${path.basename(file)})`, value };
});

function forms(value) {
  const buf = Buffer.from(value, "utf8");
  const list = [
    ["as typed", buf],
    ["UTF-16", Buffer.from(value, "utf16le")],
    ["hex", Buffer.from(buf.toString("hex"))],
    ["HEX", Buffer.from(buf.toString("hex").toUpperCase())],
  ];
  for (let k = 0; k < 3; k += 1) {
    const b64 = Buffer.concat([Buffer.alloc(k), buf]).toString("base64");
    list.push([`base64 (offset ${k})`, Buffer.from(b64.slice(k ? 4 : 0, -4))]);
  }
  const encoded = encodeURIComponent(value);
  if (encoded !== value) list.push(["percent-encoded", Buffer.from(encoded)]);
  if (value.length >= 20) list.push(["last 16 characters", Buffer.from(value.slice(-16))]);
  const escape = (c) => c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const split = new RegExp([...value].map(escape).join("[^A-Za-z0-9]{1,4}"));
  return { list, split };
}

const prepared = secrets.map((s) => ({ ...s, ...forms(s.value) }));

function scan(name, data) {
  const found = [];
  const latin = data.toString("latin1");
  for (const s of prepared) {
    for (const [form, needle] of s.list) if (data.includes(needle)) found.push(`${s.label}: ${form}`);
    if (s.split.test(latin)) found.push(`${s.label}: one character at a time`);
  }
  const binary = /\.(png|jpe?g|mp4|mov|gif)$/i.test(name);
  console.log(`${found.length ? "LEAKED" : "CLEAN "}  ${name}${binary ? "  (binary: bytes searched; what an image or video shows is not)" : ""}${found.length ? `  <- ${found.join("; ")}` : ""}`);
  return found.length;
}

let leaks = 0;
let files = 0;
function walk(at) {
  for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
    const full = path.join(at, entry.name);
    if (entry.isDirectory()) {
      if (!entry.name.endsWith("-unzipped")) walk(full); // df.mjs's copies of what the ZIPs hold; the ZIPs are read here
      continue;
    }
    const data = fs.readFileSync(full);
    const name = path.relative(dir, full);
    files += 1;
    leaks += scan(name, data);
    if (/\.zip$/i.test(entry.name)) {
      for (const f of readZip(data)) {
        files += 1;
        leaks += scan(`${name} > ${f.name}`, f.data);
      }
    }
  }
}
walk(dir);
console.log(`${files} file(s) searched for ${secrets.length} secret(s): ${leaks ? `${leaks} LEAKED` : "all CLEAN"}`);
process.exit(leaks ? 1 : 0);
