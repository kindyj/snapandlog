// Does an address's domain take mail (issue #288)? First server/mail-domain.js itself, with a
// resolver of the test's own: nothing here asks DNS. Then the routes, through the real HTTP API with
// the check stood in for and the mailer a stand-in that keeps what it is given: nothing reaches
// Resend either.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { openDb } from "../server/db.js";
import { makeMailDomainCheck } from "../server/mail-domain.js";

const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };
const PASSWORD = "longenough";

// ---------- the check itself ----------

const dnsError = (code) => Object.assign(new Error(`queryMx ${code}`), { code });

/**
 * A resolver that answers from `answers` (mx, a, aaaa): an array is the records, a string an error
 * code, "hang" never answers until cancel(). It keeps every question it is asked.
 */
function resolver(answers, asked = []) {
  const hanging = [];
  const answer = (kind) => (domain) => {
    asked.push([kind, domain]);
    const given = answers[kind] ?? "ENODATA";
    if (given === "hang") return new Promise((resolve, reject) => hanging.push(reject));
    return typeof given === "string" ? Promise.reject(dnsError(given)) : Promise.resolve(given);
  };
  return {
    resolveMx: answer("mx"),
    resolve4: answer("a"),
    resolve6: answer("aaaa"),
    cancelled: 0,
    cancel() {
      this.cancelled += 1;
      for (const reject of hanging.splice(0)) reject(dnsError("ECANCELLED"));
    },
  };
}
const checkWith = (answers, options = {}) => {
  const asked = [];
  const made = [];
  const check = makeMailDomainCheck({
    newResolver: () => {
      const r = resolver(answers, asked);
      made.push(r);
      return r;
    },
    log: () => {},
    ...options,
  });
  return { check, asked, made };
};

test("a domain with MX hosts takes mail, and its A and AAAA records are not asked for", async () => {
  const { check, asked } = checkWith({ mx: [{ exchange: "mx.example.org", priority: 10 }] });
  assert.deepEqual(await check("example.org"), { mail: true });
  assert.deepEqual(asked, [["mx", "example.org"]]);
});

test("a null MX (RFC 7505) takes no mail, even with an address of its own; beside real hosts, the hosts count", async () => {
  // Node gives the null MX's "." as "" (example.com, checked by hand on 2026-12-09).
  for (const exchange of ["", "."]) {
    const { check, asked } = checkWith({ mx: [{ exchange, priority: 0 }], a: ["192.0.2.1"] });
    assert.deepEqual(await check("example.com"), { mail: false, why: "null MX" });
    assert.deepEqual(asked, [["mx", "example.com"]], "the implicit MX is not asked for once MX records answer");
  }
  const { check } = checkWith({ mx: [{ exchange: "", priority: 0 }, { exchange: "mx.example.net", priority: 10 }] });
  assert.deepEqual(await check("example.net"), { mail: true });
});

test("a domain that does not exist takes no mail, without asking for its addresses", async () => {
  const { check, asked } = checkWith({ mx: "ENOTFOUND" });
  assert.deepEqual(await check("gmial.con"), { mail: false, why: "no such domain" });
  assert.deepEqual(asked, [["mx", "gmial.con"]]);
});

test("with no MX, the domain's own address is its mail host (RFC 5321 5.1), and with neither it takes no mail", async () => {
  const cases = [
    [{ a: ["192.0.2.1"] }, { mail: true }],
    [{ aaaa: ["2001:db8::1"] }, { mail: true }],
    [{ a: ["192.0.2.1"], aaaa: "ESERVFAIL" }, { mail: true }],
    [{}, { mail: false, why: "no MX and no address" }],
    [{ a: "ENOTFOUND" }, { mail: false, why: "no MX and no address" }],
    [{ a: [] }, { mail: false, why: "no MX and no address" }],
  ];
  for (const [answers, expected] of cases) {
    const { check, asked } = checkWith({ mx: "ENODATA", ...answers });
    assert.deepEqual(await check("neverssl.example"), expected, JSON.stringify(answers));
    assert.deepEqual(asked.map(([kind]) => kind).sort(), ["a", "aaaa", "mx"]);
  }
});

test("a lookup that fails is not known, so the caller lets the address through", async () => {
  for (const code of ["ETIMEOUT", "ESERVFAIL", "ECONNREFUSED", "EREFUSED"]) {
    assert.deepEqual(await checkWith({ mx: code }).check("example.org"), { mail: null, why: code });
  }
  // No MX, and the address question fails: not known either, rather than "no mail".
  assert.deepEqual(await checkWith({ mx: "ENODATA", a: "ETIMEOUT" }).check("example.org"), { mail: null, why: "ETIMEOUT" });
  // A code that is not one of c-ares's is not repeated.
  assert.deepEqual(await checkWith({ mx: "weird code; drop table" }).check("example.org"), { mail: null, why: "error" });
  // Nor does a resolver that cannot be made throw.
  const broken = makeMailDomainCheck({ newResolver: () => { throw new Error("no resolver"); }, log: () => {} });
  assert.deepEqual(await broken("example.org"), { mail: null, why: "error" });
});

test("a lookup that takes too long is not known once the time is up, and its questions are cancelled", async () => {
  for (const answers of [{ mx: "hang" }, { mx: "ENODATA", a: "hang", aaaa: "hang" }]) {
    const { check, made } = checkWith(answers, { timeoutMs: 40 });
    const started = Date.now();
    assert.deepEqual(await check("slow.example"), { mail: null, why: "timeout" });
    const took = Date.now() - started;
    assert.ok(took >= 35 && took < 1000, `took ${took} ms`);
    assert.equal(made.length, 1);
    assert.equal(made[0].cancelled, 1, "the resolver's questions still out are cancelled");
  }
  // Each check has its own resolver, so a cancelled check cancels no other.
  const { check, made } = checkWith({ mx: [{ exchange: "mx.example.org", priority: 10 }] });
  await Promise.all([check("a.example"), check("b.example")]);
  assert.equal(made.length, 2);
});

test("lookups not answered are logged at most once a minute, with counts, and never with the domain", async () => {
  const said = [];
  let clock = 0;
  const { check } = checkWith({ mx: "ETIMEOUT" }, { log: (line) => said.push(line), now: () => clock });
  await check("first-secret.example");
  await check("second-secret.example");
  await check("third-secret.example");
  assert.deepEqual(said, ["Mail domain check: 1 lookup was not answered (ETIMEOUT 1), so its address was let through."]);
  clock += 60_000;
  await check("fourth-secret.example");
  assert.equal(said.length, 2);
  assert.equal(said[1], "Mail domain check: 3 lookups were not answered (ETIMEOUT 3), so their addresses were let through.");
  assert.ok(!said.join("\n").includes("secret"), "no domain in the log");
  // An answer, yes or no, logs nothing.
  const quiet = [];
  await checkWith({ mx: "ENOTFOUND" }, { log: (line) => quiet.push(line) }).check("gmial.con");
  await checkWith({ mx: [{ exchange: "mx.example.org", priority: 1 }] }, { log: (line) => quiet.push(line) }).check("example.org");
  assert.deepEqual(quiet, []);
});

test("index.js gives the app the real check whenever email is on", () => {
  const source = readFileSync(new URL("../server/index.js", import.meta.url), "utf8");
  assert.match(source, /^\s*checkMailDomain: mail \? makeMailDomainCheck\(\) : null,$/m);
});

// ---------- the routes ----------

/**
 * An app with the domain check stood in for: `domains` says what each domain answers (true, false,
 * null for not known, or "throw"; or a function, called while the lookup is under way, that gives
 * one of those), and every domain asked about is kept in `asked`. `options` go to createApp.
 */
async function start(t, { domains = {}, check = true, options = {} } = {}) {
  const db = openDb(":memory:");
  const sent = [];
  const asked = [];
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", publicUrl: "https://app.example", signupsPerDay: 1000, signupsPerVisitor: 1000,
    mail: { send: async (m) => (sent.push(m), { id: `m${sent.length}` }) },
    mailTickMs: 24 * 60 * 60_000,
    // Every request here comes from 127.0.0.1, one visitor.
    limits: { mailVisitorPerHour: 100, mailVisitorConfirmPerDay: 100, mailAccountPerDay: 10 },
    ...options,
    ...(check
      ? {
          checkMailDomain: async (domain) => {
            asked.push(domain);
            const given = domain in domains ? domains[domain] : true;
            const answer = typeof given === "function" ? await given() : given;
            if (answer === "throw") throw new Error("a stand-in that fails");
            return answer === null ? { mail: null, why: "ETIMEOUT" } : { mail: answer };
          },
        }
      : {}),
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => {
    app.locals.stopMail();
    server.closeAllConnections();
    server.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = () => {
    let cookie = "";
    return async (method, url, body) => {
      const res = await fetch(base + url, {
        method,
        headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(cookie ? { cookie } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const set = res.headers.getSetCookie().find((c) => c.startsWith("sid="));
      if (set && /^(__Host-)?sid=/.test(set)) cookie = set.split(";")[0]; // the marker alone is not the session (#241)
      return { status: res.status, body: await res.json() };
    };
  };
  const env = {
    db, sent, asked, browser, domains,
    users: () => db.prepare("SELECT COUNT(*) AS n FROM users").get().n,
    flush: () => app.locals.mailFlush(),
    async signUp(name, email, extra = {}) {
      const b = browser();
      const r = await b("POST", "/api/register", { name, password: PASSWORD, familyCode: "pancakes", ...BOXES, email, ...extra });
      return Object.assign(b, { answer: r });
    },
  };
  return env;
}

const NO_MAIL_SIGNUP =
  "Email cannot be delivered to gmial.con, so the link would never arrive. Check the address for a typo, or leave it out for now; you can add it in Settings later.";

test("sign-up refuses an address whose domain takes no mail, makes no account, and asks for no email", async (t) => {
  const env = await start(t, { domains: { "gmial.con": false } });
  const refused = await env.signUp("Ann", "ann@gmial.con");
  assert.deepEqual([refused.answer.status, refused.answer.body.error], [400, NO_MAIL_SIGNUP]);
  assert.equal(env.users(), 0);
  assert.deepEqual(env.asked, ["gmial.con"], "only the domain is asked about, never the whole address");
  await env.flush();
  assert.deepEqual(env.sent, []);

  // A normal address goes ahead, and its link is sent.
  const ann = await env.signUp("Ann", "Ann@Gmail.com");
  assert.equal(ann.answer.status, 201, JSON.stringify(ann.answer.body));
  assert.equal(ann.answer.body.email_sent, true);
  assert.deepEqual(env.asked.at(-1), "gmail.com");
  await env.flush();
  assert.deepEqual(env.sent.map((m) => m.to), ["ann@gmail.com"]);
});

test("a lookup that fails or times out lets the address through, at sign-up and in Settings", async (t) => {
  const env = await start(t, { domains: { "slow.example": null, "broken.example": "throw" } });
  for (const [name, email] of [["Bo", "bo@slow.example"], ["Cy", "cy@broken.example"]]) {
    const b = await env.signUp(name, email);
    assert.equal(b.answer.status, 201, JSON.stringify(b.answer.body));
    assert.equal(b.answer.body.email_sent, true);
  }
  await env.flush();
  assert.deepEqual(env.sent.map((m) => m.to).sort(), ["bo@slow.example", "cy@broken.example"]);

  const dee = await env.signUp("Dee");
  const put = await dee("PUT", "/api/me/email", { email: "dee@slow.example", password: PASSWORD });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  await env.flush();
  assert.deepEqual(env.sent.at(-1).to, "dee@slow.example");
});

test("sign-up asks DNS only after the boxes, the invite code and the day's caps", async (t) => {
  const env = await start(t, { domains: { "gmial.con": false } });
  const noCode = await env.signUp("Ann", "ann@gmial.con", { familyCode: "waffles" });
  assert.equal(noCode.answer.status, 403);
  const noBox = await env.signUp("Ann", "ann@gmial.con", { adult: false });
  assert.equal(noBox.answer.status, 400);
  assert.match(noBox.answer.body.error, /18 or older/);
  const notAnAddress = await env.signUp("Ann", "ann@gmial");
  assert.equal(notAnAddress.answer.status, 400);
  assert.deepEqual(env.asked, [], "none of them made the server ask DNS");
  // With no address, nothing is asked.
  assert.equal((await env.signUp("Ann")).answer.status, 201);
  assert.deepEqual(env.asked, []);
});

// The review of #342, follow-up 2: the lookup is awaited, so the day's caps can fill during it. A
// taken name and a free name must then get the same answer, as #295 has them get with the caps full.
test("sign-ups that fill the day during the lookup leave a taken name and a free name the same answer", async (t) => {
  const answers = [];
  for (const name of ["Ann", "Bea"]) {
    const env = await start(t, { options: { signupsPerDay: 2 } });
    assert.equal((await env.signUp("Ann")).answer.status, 201); // the day's first
    // Someone else's sign-up, the day's second, is made while this one's domain is asked about.
    env.domains["late.example"] = async () => {
      assert.equal((await env.signUp("Cy")).answer.status, 201);
      return true;
    };
    const late = await env.signUp(name, `${name.toLowerCase()}@late.example`);
    answers.push([late.answer.status, late.answer.body]);
    assert.equal(env.users(), 2, "no account was made past the day's two");
  }
  assert.deepEqual(answers, Array(2).fill([429, { error: "Sign-ups are full for today. Try again tomorrow." }]));
});

test("Settings refuses a new address whose domain takes no mail before the password is checked, and keeps the old one", async (t) => {
  const env = await start(t, { domains: { "gmial.con": false } });
  const ann = await env.signUp("Ann", "ann@gmail.com");
  // A wrong password beside it: the domain is answered first, and no wrong password is counted.
  const put = await ann("PUT", "/api/me/email", { email: "ann@gmial.con", password: "not the password" });
  assert.deepEqual([put.status, put.body.error], [400, "Email cannot be delivered to gmial.con, so the link would never arrive. Check the address for a typo."]);
  assert.deepEqual((await ann("GET", "/api/me")).body.user.email, { address: "ann@gmail.com", confirmed: false });
  const good = await ann("PUT", "/api/me/email", { email: "ann@outlook.com", password: PASSWORD });
  assert.equal(good.status, 200, JSON.stringify(good.body));
  assert.deepEqual(env.asked, ["gmail.com", "gmial.con", "outlook.com"]);
  await env.flush();
  assert.deepEqual(env.sent.map((m) => m.to), ["ann@outlook.com"], "the first link's ask was for an address since replaced");
});

test("\"Send the link again\" refuses an address whose domain has stopped taking mail", async (t) => {
  const env = await start(t);
  const ann = await env.signUp("Ann", "ann@old-domain.example");
  assert.equal(ann.answer.status, 201);
  env.domains["old-domain.example"] = false;
  const again = await ann("POST", "/api/me/email/resend");
  assert.deepEqual(
    [again.status, again.body.error],
    [400, "Email cannot be delivered to old-domain.example, so the link would never arrive. Change the address in Settings."],
  );
  await env.flush();
  assert.equal(env.sent.length, 1, "only the sign-up's link went");
  env.domains["old-domain.example"] = true;
  assert.deepEqual((await ann("POST", "/api/me/email/resend")).body, { ok: true });
  await env.flush();
  assert.equal(env.sent.length, 2);
});

// The review of #342, follow-up 2: the other routes that ask DNS take two at once per visitor.
test("\"Send the link again\" has at most two lookups under way per visitor", async (t) => {
  const env = await start(t);
  const ann = await env.signUp("Ann", "ann@slow.example");
  assert.equal(ann.answer.status, 201);
  // The lookups wait until a third "Send the link again" has its answer, or all three are asking.
  const waiting = [];
  const release = () => waiting.splice(0).forEach((go) => go(true));
  env.domains["slow.example"] = () => new Promise((go) => {
    waiting.push(go);
    if (waiting.length === 3) release();
  });
  const answers = await Promise.all([1, 2, 3].map(() => ann("POST", "/api/me/email/resend").then((r) => {
    if (r.status === 429) release();
    return r;
  })));
  assert.deepEqual(answers.map((r) => r.status).sort(), [200, 200, 429]);
  assert.equal(env.asked.length, 3, "the sign-up's lookup and two more");
});

test("\"Forgot password\" never asks DNS, and answers the same for a domain that takes no mail", async (t) => {
  const env = await start(t, { domains: { "gmial.con": false } });
  const answers = [];
  for (const email of ["ann@gmail.com", "ann@gmial.con", "nobody@example.org"]) {
    const r = await env.browser()("POST", "/api/password/forgot", { email });
    answers.push([r.status, r.body]);
  }
  assert.deepEqual(answers, Array(3).fill([200, { ok: true }]));
  assert.deepEqual(env.asked, []);
});

test("an app given no check asks nothing and takes any address of the right form", async (t) => {
  const env = await start(t, { check: false });
  const ann = await env.signUp("Ann", "ann@gmial.con");
  assert.equal(ann.answer.status, 201);
  assert.equal(ann.answer.body.email_sent, true);
});
