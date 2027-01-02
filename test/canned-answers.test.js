// The iPhone tests' canned answers, held to what this server sends (public issues #82 and #89): the UI
// tests' (ios/SnapAndLogUITests/Fixtures/), and the core package's account and config answers
// (ANSWERS, below). Those tests run against the files alone, and a pull request that changes only
// server/ does not run them, so they cannot tell that the server renamed or dropped a field. Here each
// file is compared with the real route's answer, driven into the state the file portrays: the app from
// createApp, a database in memory, and stand-ins only for what is outside (Claude at the HTTP layer,
// the food databases, Google, Apple, email and DNS).
//
// `same(answer, ...files)` ties the files to the route and the state that gave `answer`. Compared:
//   - the status, and each header the file gives. A core package's file is a body alone, and has neither;
//   - every field's name and JSON type, all the way down, never its value. A field the file has and
//     the route did not send fails, and so does one the route sent and the file lacks. null is a type
//     of its own, so a file whose `email` is an object is held to an account that has an address.
//   - in a list, each element is held to the elements the route sent, taken together: it must have
//     each field all of them have, and none that no one of them has, of a type one of them has. A
//     list whose elements come in kinds (KINDS) is compared kind by kind;
//   - an error's sentence (`error`), word for word but for its numbers, dates and months.
// There is no list of allowed differences: each file is held to a state that matches it exactly. The
// Swift models are not read, as the whole answer is compared and not only what the app decodes.
//
// A file in either folder that is tied to no answer, and is not the `bodyFile` of one that is, fails the
// last test, which names it. That test is skipped when one above it stopped before its end, and so failed.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { makeAnalyzer, makeFoodLookup, makeLabelReader, makeServingGuesser } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { fakeApple, fakeAppleToken } from "../server/apple.js";
import { openDb, setAdmins } from "../server/db.js";
import { fakeGoogleApp, fakeGoogleAppToken } from "../server/google.js";
import { PhotoStoreError } from "../server/photos.js";
import { listenOn } from "./serve.js";

// ---------- the files ----------

const FIXTURES = new URL("../ios/SnapAndLogUITests/Fixtures/", import.meta.url);
// Each file is the answer's body alone, which the package's Swift tests read by name (`fromFile` in
// ServerAnswers.swift). Here it is named "Answers/<file>"; no scenario folder in Fixtures/ has that name.
const ANSWERS = new URL("../ios/Packages/SnapLogCore/Tests/SnapLogCoreTests/Answers/", import.meta.url);
const IS_ANSWER = /^Answers\//;
const shown = (file) => (IS_ANSWER.test(file) ? file : `Fixtures/${file}`);

/** Every file under `folder`, however deep, by its path there. */
const filesIn = (folder) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((d) => !d.isDirectory())
    .map((d) => relative(fileURLToPath(folder), join(d.parentPath, d.name)).replaceAll("\\", "/"));
const allFiles = [...filesIn(FIXTURES), ...filesIn(ANSWERS).map((file) => `Answers/${file}`)];
const urlOf = (file) => {
  const [folder, path] = IS_ANSWER.test(file) ? [ANSWERS, file.replace(IS_ANSWER, "")] : [FIXTURES, file];
  return new URL(path.split("/").map(encodeURIComponent).join("/"), folder);
};
const parsed = (file) => JSON.parse(readFileSync(urlOf(file), "utf8"));
/** The file a fixture names as its `bodyFile`, in its scenario's folder: that answer's body, and no answer of its own. */
const bodyFileOf = (file, { bodyFile }) => bodyFile && `${file.split("/")[0]}/${bodyFile}`;
const read = (file) => {
  if (IS_ANSWER.test(file)) return { bodyAlone: true, body: parsed(file) };
  const canned = parsed(file);
  const from = bodyFileOf(file, canned);
  return from?.endsWith(".json") ? { ...canned, body: parsed(from) } : canned;
};

// ---------- comparing ----------

const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "list" : typeof v);

/** The lists whose elements come in kinds with fields of their own, by where the list is in the answer. */
const KINDS = {
  "road.rows[]": (row) => `kind ${row.kind}`,
  "comparison.results[]": (result) => ("error" in result ? "a model that failed" : "a model that answered"),
};
const kindOf = (path, v) => (typeOf(v) === "object" && KINDS[path]?.(v)) || "";

const groupBy = (values, key) => {
  const groups = new Map();
  for (const v of values) groups.set(key(v), [...(groups.get(key(v)) ?? []), v]);
  return groups;
};

/** Adds to `out` each way `canned` has not the shape of `sent`: values the route sent at `path`, any of which it may be like. */
function compare(canned, sent, path, out) {
  const type = typeOf(canned);
  const alike = sent.filter((v) => typeOf(v) === type);
  if (!alike.length) {
    out.add(`"${path}" is ${type} in the file, and the route sends ${[...new Set(sent.map(typeOf))].join(" or ")}`);
    return;
  }
  const at = (key) => (path ? `${path}.${key}` : key);
  if (type === "object") {
    for (const [key, value] of Object.entries(canned)) {
      const having = alike.filter((v) => Object.hasOwn(v, key));
      if (having.length) compare(value, having.map((v) => v[key]), at(key), out);
      else out.add(`has "${at(key)}", which the route does not send`);
    }
    for (const key of Object.keys(alike[0])) {
      if (!Object.hasOwn(canned, key) && alike.every((v) => Object.hasOwn(v, key))) out.add(`lacks "${at(key)}", which the route sends`);
    }
  } else if (type === "list") {
    const inside = `${path}[]`;
    const groups = groupBy(alike.flat(), (v) => kindOf(inside, v));
    for (const element of canned) {
      const kind = kindOf(inside, element);
      if (groups.has(kind)) compare(element, groups.get(kind), inside, out);
      else out.add(`has an element in "${path}"${kind ? ` (${kind})` : ""}, and the route sent none to hold it to`);
    }
  }
}

/** A sentence without its numbers, dates and months, which turn on the clock and the limits a test sets. */
const wording = (sentence) =>
  sentence
    .replace(/\b(January|February|March|April|May|June|July|August|September|October|November|December)\b/g, "<month>")
    .replace(/\d[\d,.]*\d|\d/g, "<n>");

/** Each way the file `canned` differs from `answer`, as sentences. */
function differences(canned, answer) {
  const out = new Set();
  const status = canned.status ?? 200;
  if (!canned.bodyAlone && status !== answer.status) out.add(`has status ${status}, and the route answers ${answer.status}`);
  for (const [name, value] of Object.entries(canned.headers ?? {})) {
    // A photo's tag is the photo's own, and a download's day and a wait turn on the clock.
    const plain = {
      etag: (v) => v?.replace(/^"[\w-]{16}"$/, '"<tag>"'),
      "content-disposition": (v) => v?.replace(/\d{4}-\d\d-\d\d/, "<day>"),
      "retry-after": (v) => v?.replace(/^\d+$/, "<seconds>"),
    }[name.toLowerCase()] ?? ((v) => v);
    const sent = answer.headers.get(name) ?? undefined;
    if (plain(value) !== plain(sent)) out.add(`has the header ${name}: ${value}, and the route sends ${sent ?? "none"}`);
  }
  if ("body" in canned) {
    compare(canned.body, [answer.body], "", out);
    const [ours, theirs] = [canned.body?.error, answer.body?.error];
    if (typeof ours === "string" && typeof theirs === "string" && wording(ours) !== wording(theirs)) {
      out.add(`says "${ours}", and the route says "${theirs}"`);
    }
  }
  return [...out];
}

// ---------- tying files to answers ----------

/** The files tied to an answer, each with its body's file. */
const checked = new Set();
// How many tests tie files, and how many of them reached their end: the last test needs all of them.
let kinds = 0;
let finished = 0;

/** A test that collects every difference of the files it ties to answers, and fails naming them all. */
function kind(title, run) {
  kinds += 1;
  test(title, async (t) => {
    const found = [];
    const same = (answer, ...names) => {
      assert.ok(names.length, `${answer.route}: no file named`);
      for (const name of names) {
        assert.ok(allFiles.includes(name), `${shown(name)} is named here and is not there`);
        const canned = read(name);
        checked.add(name).add(bodyFileOf(name, canned));
        for (const what of differences(canned, answer)) found.push(`${shown(name)}: ${what} (${answer.route})`);
      }
    };
    let stopped = null;
    try {
      await run(t, same);
      finished += 1;
    } catch (err) {
      // A step that failed because of a difference already found is told after it.
      if (!found.length) throw err;
      stopped = err;
    }
    const then = stopped ? `\nand then the test stopped: ${stopped.message}` : "";
    assert.ok(!found.length, `canned answers the server does not send:\n${found.join("\n")}${then}`);
  });
}

// ---------- the server, and the app's side of it ----------

const HOUR = 60 * 60 * 1000;
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };
const PASSWORD = "longenough";
const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";

const OATS = { name: "Rolled Oats", brand: "Mill", kcal_100g: 375, protein_100g: 12.5, carbs_100g: 67.5, fat_100g: 6.3, serving_g: null, serving_text: "", unit: "g", source: "off" };
const BUTTER = { ...OATS, name: "Peanut Butter", serving_g: 32, serving_text: "2 tbsp (32 g)" };

/** An app with a database of its own (or `db`), every request to it the iPhone app's. Closed when the test ends. */
async function start(t, { db = openDb(":memory:"), ...options } = {}) {
  const env = { db, foods: new Map(), replies: [], letters: [], clock: Date.now() };
  // Claude, at the HTTP layer, so each answer passes through server/analyze.js: the next of
  // `replies`, { say } what the model said, { refuse } for a refusal, or { status, error }.
  const claude = new Anthropic({
    apiKey: "test-key",
    maxRetries: 0,
    fetch: async (url, init) => {
      const { model } = JSON.parse(init.body);
      const reply = env.replies.shift();
      assert.ok(reply, `no reply was given for ${model}`);
      const body = reply.error
        ? { type: "error", error: reply.error }
        : {
            id: "msg_test", type: "message", role: "assistant", model: reply.model ?? model, stop_sequence: null,
            stop_reason: reply.refuse ? "refusal" : "end_turn",
            content: reply.refuse ? [] : [{ type: "text", text: JSON.stringify(reply.say) }],
            usage: { input_tokens: 2000, output_tokens: 500 },
          };
      return new Response(JSON.stringify(body), { status: reply.status ?? 200, headers: { "content-type": "application/json" } });
    },
  });
  const ai = { client: claude };
  const app = createApp({
    db,
    analyze: makeAnalyzer(ai), lookupFood: makeFoodLookup(ai), readLabel: makeLabelReader(ai), guessServing: makeServingGuesser(ai),
    compareAnalyzers: ["claude-sonnet-5-5", "claude-haiku-5-5"].map((model) => ({ model, analyze: makeAnalyzer({ ...ai, model }) })),
    lookupBarcode: async (gtin) => {
      const food = env.foods.get(gtin);
      if (food instanceof Error) throw food;
      return food ?? null;
    },
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000,
    apple: fakeApple, googleApp: fakeGoogleApp, publicUrl: "https://app.example",
    mail: { send: async (letter) => ({ id: `m${env.letters.push(letter)}` }) },
    checkMailDomain: async (domain) => ({ mail: domain !== "nomail.example" }),
    mailTickMs: 24 * HOUR, seatTickMs: 24 * HOUR, now: () => env.clock,
    ...options,
  });
  const server = await listenOn(app);
  t.after(() => {
    app.locals.stopMail();
    app.locals.stopSeats();
    server.closeAllConnections();
    server.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  /** One phone: sends what the app's APIClient sends, and keeps the token an answer gives it. */
  env.phone = (token = null) => async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: {
        "Snaplog-App-Version": "1.0",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = res.headers.get("content-type")?.includes("json");
    const answer = { route: `${method} ${url}`, status: res.status, headers: res.headers, body: json ? await res.json() : await res.arrayBuffer() };
    if (answer.body.token) token = answer.body.token;
    return answer;
  };
  /** Signs up `name` with a password, on a phone of its own. `phone.made` is the answer. */
  env.signUp = async (name, more = {}) => {
    const phone = env.phone();
    phone.made = ok(await phone("POST", "/api/register", { name, password: PASSWORD, familyCode: "pancakes", ...BOXES, ...more }));
    return phone;
  };
  /** Signs up `who` with Apple or Google. `phone.made` is the answer. */
  env.signUpWith = async (provider, who) => {
    const phone = env.phone();
    const { signup_token } = ok(await phone("POST", `/api/${provider}/signin`, await proof(phone, provider, who))).body;
    phone.made = ok(await phone("POST", `/api/${provider}/signup`, { signup_token, name: `${who} ${provider}`, familyCode: "pancakes", ...BOXES }));
    return phone;
  };
  /** Opens the link in the last email sent, which confirms its address. */
  env.confirm = async () => {
    await app.locals.mailFlush();
    ok(await env.phone()("POST", "/api/email/verify", { token: /#verify=([\w.-]+)/.exec(env.letters.at(-1).text)[1] }));
  };
  env.stopAi = () => app.locals.stopAiCalls(0);
  return env;
}

/** The answer, when the route did as asked: a step on the way to a state must not fail unseen. */
function ok(answer) {
  assert.ok(answer.status < 300, `${answer.route} answered ${answer.status}: ${JSON.stringify(answer.body)}`);
  return answer;
}

/** What Apple or Google gives the app for `who`, with a nonce asked of `under`: /api/<provider>, /api/me/delete/<provider> or /api/me/google. */
async function proof(phone, provider, who, under = `/api/${provider}`) {
  const { nonce } = ok(await phone("POST", `${under}/nonce`)).body;
  return provider === "apple" ? { identity_token: fakeAppleToken(who, nonce), nonce } : { id_token: fakeGoogleAppToken(who, nonce), nonce };
}

// ---------- signing up and signing in ----------

kind("GET /api/config", async (t, same) => {
  const { phone } = await start(t);
  same(
    await phone()("GET", "/api/config"),
    "apple-answers/config-apple.json", "apple-answers/config-no-apple.json", "apple-answers/config-open.json",
    "email-answers/config.json", "email-answers/config-mail-off.json", "google-answers/config-google.json",
    "google-answers/config-no-google-app.json", "harness/GET api_config.json", "log-answers/config.json",
    "sign-up-answers/config-mail.json", "sign-up-answers/config-open-mail.json",
    "Answers/config.json", "Answers/configOpen.json", "Answers/configClosed.json", "Answers/configApple.json", "Answers/configNoApple.json",
    "Answers/configGoogle.json", "Answers/configNoGoogleApp.json", "Answers/configMailNoGoogle.json", "Answers/configMail.json", "Answers/configOpenMail.json",
  );
});

kind("signing up with a password, and its refusals", async (t, same) => {
  const env = await start(t, { signupsPerDay: 1 });
  const phone = env.phone();
  const register = (more) => phone("POST", "/api/register", { name: "Pat", password: PASSWORD, familyCode: "pancakes", ...BOXES, ...more });
  same(await register({ email: "pat" }), "sign-up-answers/register-bad-email.json");
  same(await register({ adult: false }), "sign-up-answers/register-no-adult.json");
  same(await register({ health_consent: false }), "sign-up-answers/register-no-consent.json");
  same(await register({ consent_version: "2020-01-01" }), "sign-up-answers/register-old-consent.json");
  same(await register({ familyCode: "waffles" }), "sign-up-answers/register-wrong-code.json");
  same(await register(), "sign-up-answers/register-made.json", "Answers/registerMade.json");
  same(await register({ name: "Kim" }), "sign-up-answers/register-full.json");

  const more = await start(t);
  const sam = await more.signUp("Sam", { email: "sam@example.com" });
  same(sam.made, "Answers/registerWithEmail.json", "Answers/registerMadeWithEmail.json");
  await more.signUp("Lee");
  same(await more.phone()("POST", "/api/login", { name: "Lee", password: PASSWORD }), "Answers/login.json");
  const noMail = await start(t, { limits: { mailVisitorPerHour: 0 } });
  same((await noMail.signUp("Pat", { email: "pat@example.com" })).made, "Answers/registerMadeLinkNotSent.json");

  const open = await start(t, { openSignup: true });
  const kim = await open.signUp("Kim", { email: "kim@example.com" });
  same(kim.made, "sign-up-answers/register-open-email.json", "Answers/registerOpenWithEmail.json");
  same(await open.phone()("POST", "/api/register", { name: "Kim", password: PASSWORD, ...BOXES }), "sign-up-answers/register-name-taken.json");
  same((await open.signUp("Lee")).made, "Answers/registerOpen.json");
});

kind("forgot password", async (t, same) => {
  const phone = (await start(t)).phone();
  const forgot = (email) => phone("POST", "/api/password/forgot", { email });
  same(await forgot("sam"), "sign-up-answers/forgot-not-an-address.json");
  same(await forgot("sam@example.com"), "sign-up-answers/forgot-taken.json");
  let last;
  for (let i = 0; i < 6; i++) last = await forgot("sam@example.com");
  same(last, "sign-up-answers/forgot-too-many.json");
});

kind("signing in and up with Apple", async (t, same) => {
  const env = await start(t, { signupsPerDay: 2 });
  await env.signUp("Sam");
  const phone = env.phone();
  same(await phone("POST", "/api/apple/nonce"), "apple-answers/nonce.json");
  same(await phone("POST", "/api/apple/signin", await proof(phone, "apple", "broken")), "apple-answers/signin-failed.json");
  const pending = await phone("POST", "/api/apple/signin", await proof(phone, "apple", "pat"));
  same(pending, "apple-answers/signin-needs-signup.json", "rename-answers/signin-no-name.json");
  const signUp = (more) =>
    phone("POST", "/api/apple/signup", { signup_token: pending.body.signup_token, name: "Pat Apple", familyCode: "pancakes", ...BOXES, ...more });
  same(await signUp({ signup_token: "x" }), "apple-answers/signup-expired.json");
  same(await signUp({ adult: false }), "apple-answers/signup-no-adult.json");
  same(await signUp({ health_consent: false }), "apple-answers/signup-no-consent.json");
  same(await signUp({ consent_version: "2020-01-01" }), "apple-answers/signup-old-consent.json");
  same(await signUp({ familyCode: "waffles" }), "apple-answers/signup-wrong-code.json");
  same(await signUp({ name: "Sam" }), "apple-answers/signup-name-taken.json");
  same(await signUp({ name: "" }), "apple-answers/signup-made.json", "rename-answers/signup-made-up.json", "Answers/appleSignUpMade.json", "Answers/appleSignUpMadeUpName.json");
  same(await phone("POST", "/api/apple/signin", await proof(phone, "apple", "pat")), "apple-answers/signin-known.json", "Answers/appleSignedIn.json");

  const other = env.phone();
  const { signup_token } = ok(await other("POST", "/api/apple/signin", await proof(other, "apple", "kim"))).body;
  same(await other("POST", "/api/apple/signup", { signup_token, name: "Kim", familyCode: "pancakes", ...BOXES }), "apple-answers/signup-full.json");
});

kind("signing in and up with Google", async (t, same) => {
  const phone = (await start(t)).phone();
  same(await phone("POST", "/api/google/nonce"), "google-answers/nonce.json");
  same(await phone("POST", "/api/google/signin", await proof(phone, "google", "broken")), "google-answers/signin-failed.json");
  const pending = await phone("POST", "/api/google/signin", await proof(phone, "google", "pat"));
  same(pending, "google-answers/signin-needs-signup.json");
  const signUp = (more) =>
    phone("POST", "/api/google/signup", { signup_token: pending.body.signup_token, name: "Pat Google", familyCode: "pancakes", ...BOXES, ...more });
  same(await signUp({ signup_token: "x" }), "google-answers/signup-expired.json");
  same(await signUp({ name: "\u2800" }), "google-answers/signup-blank-name.json");
  same(await signUp({ adult: false }), "google-answers/signup-no-adult.json");
  same(await signUp({ familyCode: "waffles" }), "google-answers/signup-wrong-code.json");
  same(await signUp(), "google-answers/signup-made.json", "Answers/googleSignUpMade.json");
  same(await phone("POST", "/api/google/signin", await proof(phone, "google", "pat")), "google-answers/signin-known.json", "Answers/googleSignedIn.json");
});

// ---------- the account ----------

kind("GET /api/me by the ways into the account", async (t, same) => {
  const env = await start(t);
  const sam = await env.signUp("Sam");
  same(
    await sam("GET", "/api/me"),
    "email-answers/me-none.json", "goal-answers/me-pat.json", "goal-answers/me-sam.json", "google-answers/me-password.json",
    "rename-answers/me-password.json", "settings-answers/me-sam.json",
    "Answers/me.json", "Answers/goalPat.json", "Answers/goalSam.json", "Answers/mePasswordNothingLinked.json", "Answers/settingsSam.json",
  );
  const apple = await env.signUpWith("apple", "ann");
  same(await apple("GET", "/api/me"), "apple-answers/me-apple.json", "google-answers/me-apple.json", "Answers/meAppleOnly.json");
  const google = await env.signUpWith("google", "pat");
  same(await google("GET", "/api/me"), "google-answers/me-google.json", "Answers/meGoogleOnly.json");
  setAdmins(env.db, [sam.made.body.user.id]);
  same(await sam("GET", "/api/me"), "log-answers/me-admin.json", "Answers/meAdmin.json");
});

kind("the consent asked for again", async (t, same) => {
  const env = await start(t);
  const pat = await env.signUpWith("apple", "pat");
  env.db.prepare("INSERT INTO health_consents (user_id, version, agreed_at) VALUES (?, '2020-01-01', '2020-01-01 09:00:00')").run(pat.made.body.user.id);
  same(await pat("GET", "/api/me"), "consent-answers/me-needs-consent.json", "Answers/meNeedsConsent.json");
  const agree = (more) => pat("POST", "/api/me/consent", { ...BOXES, ...more });
  same(await agree({ adult: false }), "consent-answers/consent-no-adult.json");
  same(await agree({ health_consent: false }), "consent-answers/consent-no-consent.json");
  same(await agree({ consent_version: "2020-01-01" }), "consent-answers/consent-old-wording.json");
  same(await agree(), "consent-answers/consent-agreed.json", "Answers/consentAgreed.json");
});

kind("linking and unlinking Google", async (t, same) => {
  const env = await start(t);
  const link = async (phone, who) => phone("POST", "/api/me/google", await proof(phone, "google", who, "/api/me/google"));
  await env.signUpWith("google", "pat");
  const sam = await env.signUp("Sam");
  same(await sam("POST", "/api/me/google/nonce"), "google-answers/link-nonce.json");
  same(await link(sam, "broken"), "google-answers/link-failed.json");
  same(await link(sam, "pat"), "google-answers/link-taken.json");
  same(await link(sam, "sam"), "google-answers/linked-password.json", "Answers/linkedPassword.json");
  same(await sam("DELETE", "/api/me/google"), "google-answers/unlinked-password.json", "Answers/unlinkedPassword.json");
  const ann = await env.signUpWith("apple", "ann");
  same(await link(ann, "ann"), "google-answers/linked-apple.json", "Answers/linkedApple.json");
  same(await ann("DELETE", "/api/me/google"), "google-answers/unlinked-apple.json");

  const off = await start(t, { googleApp: null });
  same(await (await off.signUp("Sam"))("POST", "/api/me/google/nonce"), "google-answers/link-off.json");
});

kind("the name", async (t, same) => {
  const env = await start(t);
  await env.signUp("Taken");
  const sam = await env.signUp("Sam");
  same(await sam("PUT", "/api/me/name", { name: "Sammy", password: "wrong password" }), "rename-answers/rename-wrong-password.json");
  same(await sam("PUT", "/api/me/name", { name: "Taken", password: PASSWORD }), "rename-answers/rename-taken.json");
  same(await sam("PUT", "/api/me/name", { name: "Sammy", password: PASSWORD }), "rename-answers/renamed-password.json", "Answers/renamedWithPassword.json");
  const ann = await env.signUpWith("apple", "ann");
  same(await ann("PUT", "/api/me/name", { name: "Sam Lee" }), "rename-answers/renamed-apple.json", "Answers/renamed.json");
});

kind("the email address", async (t, same) => {
  const env = await start(t);
  const sam = await env.signUp("Sam");
  const give = (email, password = PASSWORD) => sam("PUT", "/api/me/email", { email, password });
  same(await give("sam@nomail.example"), "email-answers/refused-domain.json");
  same(await give("sam@example.com", "wrong password"), "email-answers/refused-password.json");
  same(await give("sam@example.com"), "email-answers/me-unconfirmed.json");
  same(await sam("GET", "/api/me"), "email-answers/me-unconfirmed.json");
  same(await sam("POST", "/api/me/email/resend"), "email-answers/resent.json");
  same(await sam("POST", "/api/me/email/resend"), "email-answers/refused-cap.json");
  await env.confirm();
  same(await sam("GET", "/api/me"), "email-answers/me-confirmed.json");
  same(await give("sam@example.com"), "email-answers/refused-already-confirmed.json");
  env.clock += 25 * HOUR; // past the account's two emails in 24 hours
  same(await give("sam.lee@example.com"), "email-answers/me-changed.json");
  same(await sam("DELETE", "/api/me/email", { password: "wrong password" }), "email-answers/refused-password.json");
  same(await sam("DELETE", "/api/me/email", { password: PASSWORD }), "email-answers/me-none.json");
});

kind("signing out and deleting the account", async (t, same) => {
  const env = await start(t);
  same(await env.phone()("POST", "/api/me/delete/apple/nonce"), "update-answers/please-sign-in.json");
  const sam = await env.signUp("Sam");
  same(await sam("POST", "/api/me/delete/apple", {}), "apple-answers/delete-has-password.json");
  same(await sam("DELETE", "/api/me", { password: "wrong password" }), "apple-answers/delete-wrong-password.json");
  same(await sam("DELETE", "/api/me", { password: PASSWORD }), "apple-answers/deleted.json");
  for (const [provider, who] of [["apple", "ann"], ["google", "pat"]]) {
    const under = `/api/me/delete/${provider}`;
    const phone = await env.signUpWith(provider, who);
    same(await phone("POST", `${under}/nonce`), `${provider}-answers/delete-nonce.json`);
    if (provider === "google") same(await phone("POST", under, await proof(phone, provider, "broken", under)), "google-answers/delete-failed.json");
    same(await phone("POST", under, await proof(phone, provider, "other", under)), `${provider}-answers/delete-wrong-account.json`);
    // No Apple is told here (fakeApple, no key), so the person is told to do it by hand.
    const gone = provider === "apple" ? "deleted-by-hand" : "deleted";
    same(await phone("POST", under, await proof(phone, provider, who, under)), `${provider}-answers/${gone}.json`);
  }
  const kim = await env.signUp("Kim");
  same(await kim("POST", "/api/logout"), "update-answers/signed-out.json");
  same(await (await env.signUp("Lee"))("POST", "/api/logout/all"), "settings-answers/logout-all.json");

  const later = await start(t, { minAppVersion: "2.1" });
  same(await later.phone()("GET", "/api/me"), "update-answers/too-old.json");
});

kind("the message to the people who run the app", async (t, same) => {
  const sam = await (await start(t)).signUp("Sam");
  const send = () => sam("POST", "/api/feedback", { message: "Hello" });
  same(await send(), "settings-answers/feedback-sent.json");
  for (let i = 0; i < 4; i++) ok(await send());
  same(await send(), "settings-answers/feedback-too-many.json");
});

kind("the downloads of the data and the photos", async (t, same) => {
  let during = async () => {}; // run while a download is being prepared
  const limits = { exportHook: () => during(), photoDownloadsPerDay: 2 };
  const db = openDb(":memory:");
  const sam = await (await start(t, { db, limits })).signUp("Sam");
  ok(await sam("POST", "/api/meals", meal({ source: "photo", thumb: PHOTO, slot: undefined, items: [BARE] })));
  /** `url`'s answer, and what the same request gets while that one is being prepared. */
  const twice = async (url) => {
    let busy;
    during = async () => {
      busy ??= await sam("GET", url);
    };
    const whole = await sam("GET", url);
    during = async () => {};
    return { whole, busy };
  };
  const data = await twice("/api/export");
  same(data.whole, "download-answers/GET api_export.json");
  same(data.busy, "download-answers/data-busy.json");
  const photos = await twice("/api/export/photos");
  same(photos.whole, "download-answers/GET api_export_photos.json");
  same(photos.busy, "download-answers/photos-busy.json");
  during = async () => {
    throw new PhotoStoreError("The test's photo store is down.");
  };
  same(await sam("GET", "/api/export/photos"), "download-answers/photos-unreachable.json");
  during = async () => {};
  ok(await sam("GET", "/api/export/photos"));
  same(await sam("GET", "/api/export/photos"), "download-answers/photos-used-up.json");

  const small = await start(t, { db, limits: { zip: { files: 0 } } });
  same(await small.phone(sam.made.body.token)("GET", "/api/export/photos"), "download-answers/photos-too-many.json");
});

// ---------- the goal ----------

const DAY = "2026-12-09";
const KIM = { sex: "female", birth_year: 1985, height_in: 65.5, activity: 1.55, pace_pct: 0.5, goal_weight_lb: 150, start_day: "2026-12-01" };

kind("the calorie goal, the plan and the protein goal", async (t, same) => {
  const env = await start(t);
  const sam = await env.signUp("Sam");
  same(await sam("PUT", "/api/me", { calorie_goal: 1800 }), "goal-answers/fixed-1800.json", "Answers/goalSamFixed1800.json");
  same(await sam("PUT", "/api/protein-goal", { protein_goal_g: 120 }), "settings-answers/protein-120.json", "Answers/settingsProtein120.json");
  same(await sam("GET", "/api/me"), "today-signed-in/GET api_me.json");
  same(await sam("PUT", "/api/protein-goal", { protein_goal_g: null }), "settings-answers/protein-none.json", "Answers/settingsProteinNone.json");

  const kim = await env.signUp("Kim");
  same(await kim("PUT", "/api/plan", KIM), "goal-answers/plan-pat.json", "Answers/goalPatPlan.json");
  same(await kim("GET", "/api/me"), "goal-answers/me-kim.json", "today-plan-answers/GET api_me.json", "Answers/goalKimPlan.json");
  ok(await kim("PUT", "/api/weights/2026-12-01", { weight_lb: 170 }));
  same(await kim("PUT", "/api/plan", { ...KIM, goal_day: "2026-12-20" }), "goal-answers/plan-by-date-fast.json");
  same(await kim("PUT", "/api/plan", { ...KIM, goal_day: "2027-09-01" }), "goal-answers/plan-by-date.json", "Answers/goalKimByDate.json");
  same(await kim("PUT", "/api/me", { calorie_goal: 1900 }), "goal-answers/fixed-1900.json", "Answers/goalKimFixed1900.json");
  same(await kim("DELETE", "/api/plan"), "goal-answers/plan-ended.json", "Answers/goalKimPlanEnded.json");
});

// ---------- the free AI program ----------

kind("the account's AI uses, by seat and by month", async (t, same) => {
  const db = openDb(":memory:");
  const before = await start(t, { db });
  const { token } = (await before.signUp("Ari")).made.body;
  // Pat has every field of the account filled in but `apple`.
  const pat = await before.signUp("Pat", { email: "pat@example.com" });
  await before.confirm();
  ok(await pat("POST", "/api/me/google", await proof(pat, "google", "pat", "/api/me/google")));
  ok(await pat("PUT", "/api/weights/2026-12-01", { weight_lb: 170 }));
  ok(await pat("PUT", "/api/plan", { ...KIM, goal_day: "2027-09-01" }));
  ok(await pat("PUT", "/api/protein-goal", { protein_goal_g: 120 }));
  ok(await pat("PUT", "/api/waist", { waist_in: 32, weight_lb: 160.2 }));
  ok(await pat("PUT", "/api/shirt", { size: "M", weight_lb: 158 }));
  // Open sign-up starts the program, and gives each account there a seat.
  const env = await start(t, { db, openSignup: true });
  const ari = env.phone(token);
  same(await env.phone(pat.made.body.token)("GET", "/api/me"), "Answers/meEveryField.json");
  same(
    await ari("GET", "/api/me"),
    "log-answers/me-seat-none-left.json", "settings-answers/me-ari.json", "today-answers/me-notice.json",
    "Answers/meSeatNoneLeft.json", "Answers/noticeShown.json", "Answers/settingsAriOut.json", "Answers/settingsAriSeat.json",
  );
  same(await ari("POST", "/api/me/ai-notice"), "today-answers/me-notice-closed.json", "Answers/noticeClosed.json");

  const kim = await env.signUp("Kim");
  same(await kim("GET", "/api/me"), "log-answers/me-needs-email.json", "Answers/meNeedsEmail.json", "Answers/settingsLeeMonth.json");
  same(await kim("POST", "/api/analyze", { note: "toast" }), "log-answers/estimate-needs-email.json");

  const sam = await env.signUp("Sam", { email: "sam@example.com" });
  await env.confirm();
  same(await sam("GET", "/api/me"), "log-answers/me-monthly.json", "Answers/meMonthly.json");
  for (let i = 0; i < 3; i++) {
    env.replies.push({ say: ESTIMATE });
    ok(await sam("POST", "/api/analyze", { note: "toast" }));
  }
  same(await sam("GET", "/api/me"), "log-answers/me-monthly-after.json", "Answers/meMonthlyAfter.json", "Answers/meMonthlyOut.json");
  same(await sam("POST", "/api/analyze", { note: "toast" }), "log-answers/estimate-month-out.json");
});

// ---------- the AI's answers ----------

const TOAST = { name: "Toast", portion: "1 slice", grams: 32, calories: 80, protein_g: 4, carbs_g: 14, fat_g: 1 };
const ESTIMATE = { is_food: true, title: "Toast", items: [TOAST], confidence: "high", notes: "One slice." };

kind("the estimate", async (t, same) => {
  const env = await start(t, { dailyAiLimit: 3 });
  const sam = await env.signUp("Sam");
  const estimate = (body, ...replies) => {
    env.replies.push(...replies);
    return sam("POST", "/api/analyze", body);
  };
  same(await estimate({ image: PHOTO, note: "" }, { say: ESTIMATE }), "log-answers/estimate-photo.json", "log-answers/estimate-again.json");
  same(await estimate({ note: "toast" }, { say: ESTIMATE }), "log-answers/estimate-words.json");
  same(await estimate({ note: "toast" }, { refuse: true }), "log-answers/estimate-declined.json");
  same(await estimate({ note: "toast" }), "log-answers/estimate-day-cap.json");

  setAdmins(env.db, [sam.made.body.user.id]);
  env.clock += 24 * HOUR;
  const failure = { status: 500, error: { type: "api_error", message: "Internal server error" } };
  same(await estimate({ note: "toast" }, { say: ESTIMATE }, { say: ESTIMATE }, failure), "log-answers/estimate-admin-words.json");

  const lee = await env.signUp("Lee");
  env.replies.push({ status: 400, error: { type: "invalid_request_error", message: "You have reached your specified API usage limits." } });
  same(await lee("POST", "/api/analyze", { note: "toast" }), "log-answers/estimate-spend-limit.json");
  env.stopAi();
  same(await lee("POST", "/api/analyze", { note: "toast" }), "log-answers/estimate-restarting.json");
});

kind("what the AI estimates cost", async (t, same) => {
  const env = await start(t);
  const ari = await env.signUp("Ari");
  same(await ari("GET", "/api/usage"), "settings-answers/GET api_usage.json");
  const estimate = async (model) => {
    env.replies.push({ say: ESTIMATE, model });
    ok(await ari("POST", "/api/analyze", { note: "toast" }));
  };
  await estimate();
  same(await ari("GET", "/api/usage"), "settings-answers/usage-three.json");
  await estimate("claude-unknown-9");
  same(await ari("GET", "/api/usage"), "settings-answers/usage-unpriced.json");
});

const NUTS = { name: "Nutella", kcal_per_100g: 540, protein_per_100g: 6, carbs_per_100g: 58, fat_per_100g: 31, unit_plural: "tablespoons", unit_g: 18.5, share: 0.3 };
const LOOKUP = { is_food: true, title: "Ice cream with Nutella", foods: [{ ...NUTS, name: "Ice cream", share: 0.7 }, NUTS], notes: "A usual split." };

kind("the food lookup and the saved lookups", async (t, same) => {
  const env = await start(t, { dailyAiLimit: 3 });
  const sam = await env.signUp("Sam");
  same(await sam("GET", "/api/foods/lookups"), "use-up-answers/lookups-none.json");
  const ask = (food) => sam("POST", "/api/foods/lookup", { food });
  env.replies.push({ say: LOOKUP });
  const first = await ask("ice cream with nutella");
  same(first, "use-up-answers/lookup-two.json");
  same(await sam("GET", "/api/foods/lookups"), "use-up-answers/lookups-five.json", "use-up-answers/lookups-six.json");
  const saved = `/api/foods/lookups/${first.body.saved.id}`;
  same(await sam("POST", `${saved}/use`), "use-up-answers/lookup-used.json");
  env.replies.push({ say: LOOKUP });
  same(await sam("POST", `${saved}/ask`), "use-up-answers/lookup-asked-again.json");
  env.replies.push({ say: { is_food: false, title: "Granite", foods: [], notes: "A rock." } });
  same(await ask("granite"), "use-up-answers/lookup-not-a-food.json");
  same(await ask("hummus"), "use-up-answers/lookup-over-cap.json");
  same(await sam("DELETE", saved), "use-up-answers/lookup-removed.json");
  same(await sam("POST", `${saved}/use`), "use-up-answers/lookup-gone.json");
});

const LABEL = { is_label: true, name: "Oats", brand: "Mill", serving_text: "1/2 cup (40g)", serving_amount: 40, serving_unit: "g", calories: 150, protein_g: 5, carbs_g: 27, fat_g: 2.5, notes: "" };

kind("the label read", async (t, same) => {
  const env = await start(t);
  const sam = await env.signUp("Sam");
  const label = (say) => {
    env.replies.push({ say });
    return sam("POST", "/api/foods/label", { label: PHOTO });
  };
  same(await label(LABEL), "label-answers/label-oats.json", "label-answers/label-granola.json");
  same(await label({ ...LABEL, serving_amount: 0 }), "label-answers/label-bar.json");
  same(await label({ ...LABEL, is_label: false }), "label-answers/label-not-a-label.json");
});

// ---------- packaged foods ----------

kind("a scanned barcode, and the person's own numbers for it", async (t, same) => {
  const env = await start(t, { limits: { outsidePerMinute: 100, outsideVisitorPerMinute: 100, outsideAllPerMinute: 100 } });
  const sam = await env.signUp("Sam");
  const url = (code) => `/api/foods/barcode/${code}`;
  const scan = (code) => sam("GET", url(code));
  env.foods.set("00051500255162", BUTTER);
  env.foods.set("00044000001247", OATS);
  env.foods.set("00000000125307", { ...BUTTER, name: "Blueberries" });
  env.foods.set("05901234123488", Object.assign(new Error("database or disk is full"), { code: "ERR_SQLITE_ERROR", errcode: 13 }));

  same(await scan("0051500255162"), "barcode-answers/GET api_foods_barcode_0051500255162.json");
  same(await scan("051500255162"), "barcode-answers/GET api_foods_barcode_051500255162.json");
  same(await scan("0044000001247"), "barcode-answers/GET api_foods_barcode_0044000001247.json");
  same(await scan("051500255163"), "barcode-answers/GET api_foods_barcode_051500255163.json");
  same(await scan("2012345001237"), "barcode-answers/GET api_foods_barcode_2012345001237.json");
  same(await scan("212345019955"), "barcode-answers/GET api_foods_barcode_212345019955.json");
  same(await scan("4006381333931"), "barcode-answers/GET api_foods_barcode_4006381333931.json");
  same(await scan("5901234123488"), "barcode-answers/GET api_foods_barcode_5901234123488.json");

  const question = await scan("00125307");
  same(question, "barcode-answers/GET api_foods_barcode_00125307.json");
  same(await sam("POST", `${url("00125307")}/keep`, { offer: question.body.offer }), "barcode-answers/POST api_foods_barcode_00125307_keep.json");
  const kim = await env.signUp("Kim");
  same(await kim("POST", `${url("00125307")}/keep`, { offer: question.body.offer }), "barcode-answers/keep-gone.json");

  const guess = async (phone, say) => {
    env.replies.push({ say });
    return phone("POST", `${url("0044000001247")}/serving-guess`);
  };
  same(await guess(sam, { serving_g: 40, serving_text: "1/2 cup (40g)" }), "product-answers/POST api_foods_barcode_0044000001247_serving-guess.json");
  same(await guess(kim, { serving_g: 0, serving_text: "" }), "product-answers/guess-none.json");

  const { source, ...numbers } = { ...OATS, serving_g: 40, serving_text: "1/2 cup (40g)" };
  assert.equal(source, "off");
  const save = (code, from) => sam("PUT", url(code), { ...numbers, source: from });
  same(await save("0044000001247", "edit"), "product-answers/PUT api_foods_barcode_0044000001247.json");
  same(await save("0051500255162", "edit"), "product-answers/PUT api_foods_barcode_0051500255162.json");
  same(await save("4006381333931", "label"), "label-answers/save-granola.json");
  same(await save("0044000001247", "label"), "label-answers/save-oats.json");
  same(await save("212345019955", "label"), "label-answers/save-weighed.json");

  // Kim's label, which Sam is shown and reports.
  ok(await kim("PUT", url("5901234123457"), { ...numbers, source: "label" }));
  const others = await scan("5901234123457");
  same(others, "barcode-answers/GET api_foods_barcode_5901234123457.json");
  const report = (label_id) => sam("POST", `${url("5901234123457")}/report`, { label_id });
  same(await report(others.body.product.label_id), "barcode-answers/POST api_foods_barcode_5901234123457_report.json");
  same(await scan("5901234123457"), "barcode-answers/label-reported.json");
  same(await report(others.body.product.label_id + 1), "barcode-answers/report-gone.json");

  const full = await start(t, { limits: { outsidePerMinute: 0, products: 0 } });
  const lee = await full.signUp("Lee");
  same(await lee("GET", url("5901234130097")), "barcode-answers/GET api_foods_barcode_5901234130097.json");
  same(await lee("PUT", url("0051500255162"), { ...numbers, source: "edit" }), "product-answers/save-too-many.json");
});

// ---------- meals and days ----------

const meal = (more = {}) => ({ day: DAY, title: "Toast", source: "manual", slot: "lunch", items: [TOAST], ...more });
const BARE = { ...TOAST, grams: null }; // a food whose weight nobody gave

kind("a day, its meals and their photos", async (t, same) => {
  const db = openDb(":memory:");
  const env = await start(t, { db });
  const sam = await env.signUp("Sam");
  const today = `/api/days/${DAY}`;
  const empty = [
    "goal-answers/day-after.json", "goal-answers/day-before.json", "log-answers/day-empty.json",
  ];
  same(await sam("GET", today), ...empty);
  const saved = await sam("POST", "/api/meals", meal({ source: "photo", thumb: PHOTO }));
  same(
    saved, "again-answers/meal-saved-again.json", "barcode-answers/POST api_meals.json", "log-answers/meal-saved-new.json", "use-up-answers/meal-saved.json",
  );
  ok(await sam("POST", "/api/meals", meal({ items: [TOAST, BARE] })));
  const { slot, ...noSlot } = meal();
  assert.equal(slot, "lunch");
  ok(await sam("POST", "/api/meals", { ...noSlot, title: "Coffee" }));
  const day = await sam("GET", today);
  same(day, "again-answers/day-after-again.json", "again-answers/day-stir-fry.json", "log-answers/day-after-log.json");
  same(await sam("GET", "/api/meals/recent"), "again-answers/recent-few.json", "again-answers/recent-many.json");
  same(await sam("GET", "/api/meals/recent?q=toast"), "again-answers/search-stew.json");
  same(await sam("GET", "/api/meals/recent?q=%07"), "again-answers/search-refused.json");
  const { thumb_v } = day.body.meals.find((m) => m.has_thumb);
  same(
    await sam("GET", `/api/meals/${saved.body.id}/thumb?v=${thumb_v}`),
    "log-answers/GET api_meals_1_thumb@v=0Yv7Ab6ohFYKd4A-.json", "today-answers/GET api_meals_2_thumb@v=qdrMrs1o5EbXYHDM.json",
    "today-answers/GET api_meals_5_thumb@v=qdrMrs1o5EbXYHDM.json",
  );
  const kim = await env.signUp("Kim");
  same(await kim("POST", "/api/meals", meal({ thumb_from: saved.body.id })), "again-answers/not-theirs.json");

  ok(await sam("PUT", "/api/protein-goal", { protein_goal_g: 120 }));
  same(
    await sam("GET", today),
    "today-answers/day-after-delete.json", "today-answers/day-after-edit.json", "today-answers/day-over.json", "today-answers/day-under.json",
  );
  same(await sam("GET", "/api/days/2026-01-01"), "settings-answers/day-protein-120.json", "today-answers/day-empty.json");
  const one = `/api/meals/${saved.body.id}`;
  same(await sam("PUT", one, meal()), "today-answers/meal-saved.json");

  // The same database, over its size, and with a day that holds no more.
  const full = await start(t, { db, limits: { dbWarnBytes: 1, dbFullBytes: 1 } });
  const samAgain = full.phone(sam.made.body.token);
  same(await samAgain("GET", today), "today-answers/day-full.json");
  same(await samAgain("PUT", one, meal({ title: "Toast and a great deal more" })), "today-answers/edit-full.json");
  const packed = await start(t, { db, limits: { mealsPerDay: 2 } });
  same(await packed.phone(sam.made.body.token)("POST", "/api/meals", meal()), "barcode-answers/meal-day-full.json");

  same(await sam("DELETE", one), "today-answers/meal-deleted.json");
});

kind("a day under a calculated plan", async (t, same) => {
  const env = await start(t);
  const pat = await env.signUp("Pat");
  ok(await pat("PUT", "/api/plan", KIM));
  same(await pat("GET", `/api/days/${DAY}`), "today-plan-answers/day-needs-weight.json");
  ok(await pat("PUT", "/api/weights/2026-12-08", { weight_lb: 170 }));
  same(
    await pat("GET", `/api/days/${DAY}`),
    "today-plan-answers/day-at-goal-weight.json", "today-plan-answers/day-holding.json", "today-plan-answers/day-on-pace.json",
    "today-plan-answers/day-over-the-line.json", "today-plan-answers/day-under-the-line.json",
  );
  ok(await pat("PUT", "/api/plan", { ...KIM, goal_weight_lb: null }));
  same(await pat("GET", `/api/days/${DAY}`), "today-plan-answers/day-at-the-minimum.json");
});

// ---------- the weight log ----------

const LOSING = { sex: "male", birth_year: 1985, height_in: 70, activity: 1.375, pace_pct: 0.5, goal_weight_lb: 170, start_day: "2026-11-25" };
const WEIGHTS = `/api/weights?today=${DAY}`;

kind("the weight log, the sizes and the special dates", async (t, same) => {
  const env = await start(t);
  const kim = await env.signUp("Kim");
  same(await kim("GET", WEIGHTS), "weight-answers/weights-none.json");
  same(await kim("PUT", "/api/weights/2026-11-25", { weight_lb: 188.4 }), "weight-answers/weigh-in-saved.json");
  ok(await kim("PUT", "/api/weights/2026-12-08", { weight_lb: 185.3 }));
  ok(await kim("PUT", "/api/plan", LOSING));
  same(
    await kim("GET", WEIGHTS),
    "weight-answers/weights-several.json", "weight-answers/weights-after-save.json", "weight-answers/weights-after-delete.json",
  );

  const dates = "/api/special-dates";
  same(await kim("POST", dates, { name: "Christmas Day", day: "2026-12-25", yearly: true }), "weight-answers/special-date-added.json");
  same(await kim("GET", WEIGHTS), "weight-answers/weights-one-date.json");
  const trip = await kim("POST", dates, { name: "Beach trip", day: "2027-01-10", yearly: false });
  same(trip, "weight-answers/special-date-added-trip.json");
  same(await kim("GET", WEIGHTS), "weight-answers/weights-dates.json", "weight-answers/weights-date-changed.json");
  const one = `${dates}/${trip.body.special_date.id}`;
  same(await kim("PUT", one, { name: " ", day: "2027-01-11", yearly: false }), "weight-answers/special-date-blank.json");
  same(await kim("PUT", one, { name: "Lake trip", day: "2027-01-11", yearly: false }), "weight-answers/special-date-changed.json");
  same(await kim("DELETE", one), "weight-answers/special-date-removed.json");
  same(await kim("PUT", one, { name: "Lake trip", day: "2027-01-11", yearly: false }), "weight-answers/special-date-gone.json");
  ok(await kim("DELETE", `${dates}/${trip.body.special_date.id - 1}`));

  same(await kim("PUT", "/api/waist", { waist_in: 36.5, weight_lb: 185.5 }), "weight-answers/waist-saved.json");
  same(await kim("GET", WEIGHTS), "weight-answers/weights-waist.json");
  same(await kim("PUT", "/api/shirt", { size: "XL", weight_lb: 185.5 }), "weight-answers/shirt-saved.json");
  same(await kim("GET", WEIGHTS), "weight-answers/weights-sizes.json");
  same(await kim("DELETE", "/api/waist"), "weight-answers/waist-removed.json");
  same(await kim("GET", WEIGHTS), "weight-answers/weights-shirt-only.json");
  same(await kim("DELETE", "/api/weights/2026-12-08"), "weight-answers/weigh-in-deleted.json");

  const full = await start(t, { limits: { weights: 0 } });
  same(await (await full.signUp("Kim"))("PUT", `/api/weights/${DAY}`, { weight_lb: 180 }), "weight-answers/weight-log-full.json");
});

kind("the road to the goal in its states", async (t, same) => {
  const env = await start(t);
  /** The weight log of someone new under `plan`, with these weigh-ins. */
  const road = async (name, plan, weights, more = async () => {}) => {
    const phone = await env.signUp(name);
    for (const [day, weight_lb] of Object.entries(weights)) ok(await phone("PUT", `/api/weights/${day}`, { weight_lb }));
    ok(await phone("PUT", "/api/plan", { ...LOSING, start_day: Object.keys(weights)[0], ...plan }));
    await more(phone);
    return phone("GET", WEIGHTS);
  };
  same(
    await road("Gaining", { goal_weight_lb: 150 }, { "2026-11-01": 140, "2026-12-08": 142.5 }),
    "weight-answers/weights-road-gaining.json",
  );
  same(
    await road("Reached", {}, { "2026-11-01": 176, "2026-11-20": 172.4, "2026-12-08": 169.6 }),
    "weight-answers/weights-road-reached.json",
  );
  same(
    await road("No pace", { pace_pct: 0, goal_weight_lb: 180 }, { "2026-11-01": 201, "2026-12-08": 198.2 }),
    "weight-answers/weights-road-no-pace.json",
  );
  same(
    await road("No goal", { goal_weight_lb: null }, { "2026-11-01": 201, "2026-12-08": 198.2 }, async (phone) => {
      ok(await phone("PUT", "/api/waist", { waist_in: 38, weight_lb: 201 }));
    }),
    "weight-answers/weights-road-no-goal.json",
  );
  same(
    await road("Long", { pace_pct: 1, goal_weight_lb: 214 }, { "2026-09-01": 268, "2026-10-01": 260, "2026-11-01": 251.6, "2026-12-05": 247.8 }, async (phone) => {
      ok(await phone("PUT", "/api/waist", { waist_in: 48, weight_lb: 270 }));
      ok(await phone("PUT", "/api/shirt", { size: "XL", weight_lb: 277 }));
      const dates = [["Christmas", "2026-12-25", true], ["Old trip", "2026-10-27", false], ["Birthday", "1985-03-14", true], ["Weigh-in with Sam", DAY, false]];
      for (const [name, day, yearly] of dates) ok(await phone("POST", "/api/special-dates", { name, day, yearly }));
    }),
    "weight-answers/weights-road-long.json",
  );
});

// ---------- what no test above named ----------

test("every file of canned answers is tied to a route by a test above", (t) => {
  if (finished < kinds) return t.skip("the tests above did not all run to their end, so what they tie is not known");
  const untied = allFiles.filter((file) => !checked.has(file)).map(shown);
  assert.ok(!untied.length, `files no test in canned-answers.test.js ties to a route; drive the route into the file's state and name the file there:\n${untied.join("\n")}`);
});
