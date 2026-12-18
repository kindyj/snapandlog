// server/mail.js, the only file that talks to Resend (issue #5): the request it makes, when it
// tries again and when it does not, what its errors say, the words of each email, the fake used
// with FAKE_MAIL=1, and the outbox that sends what the email tick decided on. Nothing here reaches Resend.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { MAIL_FROM, MAIL_REPLY_TO, MailError, fakeMailer, mailFor, mailName, mailerFromEnv, makeAskList, makeOutbox, makeResendMailer } from "../server/mail.js";

const MESSAGE = { to: "ann@example.com", subject: "Hello", text: "the text", html: "<p>the html</p>", idempotencyKey: "reset/abc" };

/** A Resend stand-in: each call takes the next answer, a Response or an Error to throw, and is recorded. */
function resend(...answers) {
  const calls = [];
  const sleeps = [];
  const mailer = makeResendMailer({
    apiKey: "re_test_key",
    fetch: async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      const next = answers.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    sleep: async (ms) => void sleeps.push(ms),
    random: () => 0,
  });
  return { mailer, calls, sleeps };
}
const answer = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
const networkDown = () => Object.assign(new TypeError("fetch failed: connect ECONNREFUSED https://api.resend.com/emails"), { name: "TypeError" });

test("an email is one POST to Resend's emails endpoint, with the key, an idempotency key, a User-Agent, and the fields its docs name", async () => {
  const { mailer, calls } = resend(answer(200, { id: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794" }));
  assert.deepEqual(await mailer.send(MESSAGE), { id: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794" });
  assert.equal(calls.length, 1);
  const [{ url, init, body }] = calls;
  assert.equal(url, "https://api.resend.com/emails");
  assert.equal(init.method, "POST");
  assert.deepEqual(init.headers, {
    Authorization: "Bearer re_test_key",
    "Content-Type": "application/json",
    "Idempotency-Key": "reset/abc",
    "User-Agent": "snapandlog-server",
  });
  assert.ok(init.signal instanceof AbortSignal, "every call has a timeout");
  // `to` is an array of one, so nothing in an address can become a second recipient.
  assert.deepEqual(body, {
    from: "Snap and Log <no-reply@mail.snapandlog.com>", to: ["ann@example.com"], reply_to: "josh@snapandlog.com",
    subject: "Hello", text: "the text", html: "<p>the html</p>",
  });
  assert.equal(MAIL_FROM, body.from);
  assert.equal(MAIL_REPLY_TO, body.reply_to);
});

test("with no idempotency key given, each email gets one of its own", async () => {
  const { mailer, calls } = resend(answer(200, { id: "a" }), answer(200, { id: "b" }));
  await mailer.send({ ...MESSAGE, idempotencyKey: undefined });
  await mailer.send({ ...MESSAGE, idempotencyKey: undefined });
  const [one, two] = calls.map((c) => c.init.headers["Idempotency-Key"]);
  assert.ok(one && two && one !== two && one.length <= 256);
});

test("a network error, a 5xx and a rate limit are tried again with the same idempotency key, waiting longer each time", async () => {
  const { mailer, calls, sleeps } = resend(networkDown(), answer(500, { name: "application_error" }), answer(503, { name: "service_unavailable" }), answer(200, { id: "sent" }));
  assert.deepEqual(await mailer.send(MESSAGE), { id: "sent" });
  assert.equal(calls.length, 4);
  assert.deepEqual(new Set(calls.map((c) => c.init.headers["Idempotency-Key"])), new Set(["reset/abc"]), "one email, one key");
  assert.deepEqual(new Set(calls.map((c) => c.init.body)).size, 1, "the same body every time, as Resend's idempotency needs");
  assert.deepEqual(sleeps, [1000, 2000, 4000]);
});

test("a 429 waits as long as retry-after asks, when that is longer than the backoff", async () => {
  const { mailer, calls, sleeps } = resend(answer(429, { name: "rate_limit_exceeded" }, { "retry-after": "7" }), answer(200, { id: "sent" }));
  await mailer.send(MESSAGE);
  assert.equal(calls.length, 2);
  assert.deepEqual(sleeps, [7000]);
});

test("a used-up daily or monthly quota is not tried again, nor is any other 4xx", async () => {
  for (const [status, name] of [[429, "daily_quota_exceeded"], [429, "monthly_quota_exceeded"], [400, "validation_error"], [401, "validation_error"], [403, "validation_error"], [409, "invalid_idempotent_request"], [422, "missing_required_field"]]) {
    const { mailer, calls, sleeps } = resend(answer(status, { statusCode: status, name, message: "Invalid `to` field: ann@example.com" }));
    await assert.rejects(mailer.send(MESSAGE), (err) => {
      assert.ok(err instanceof MailError);
      assert.equal(err.message, `Resend answered ${status} ${name}.`);
      return true;
    });
    assert.equal(calls.length, 1, `${status} ${name}`);
    assert.deepEqual(sleeps, []);
  }
});

test("it gives up after four tries, or at once when asked to wait more than a minute", async () => {
  const fourTimes = resend(answer(500, {}), answer(502, {}), networkDown(), answer(500, { name: "application_error" }));
  await assert.rejects(fourTimes.mailer.send(MESSAGE), /^MailError: Resend answered 500 application_error, 4 tries\.$/);
  assert.equal(fourTimes.calls.length, 4);
  const network = resend(networkDown(), networkDown(), networkDown(), networkDown());
  await assert.rejects(network.mailer.send(MESSAGE), /^MailError: Resend could not be reached \(TypeError\), 4 tries\.$/);
  const patient = resend(answer(429, { name: "rate_limit_exceeded" }, { "retry-after": "3600" }));
  await assert.rejects(patient.mailer.send(MESSAGE), /asked to wait 3600 s/);
  assert.equal(patient.calls.length, 1);
});

test("a call Resend does not answer in time is cut off and tried again", async () => {
  let calls = 0;
  const mailer = makeResendMailer({
    apiKey: "re_test_key", timeoutMs: 50, sleep: async () => {},
    // Hangs until the timeout aborts it. AbortSignal.timeout's timer does not hold the process
    // open, so this one stands in for the socket a real fetch would hold open meanwhile.
    fetch: (url, init) => {
      calls += 1;
      const socket = setTimeout(() => {}, 10_000);
      return new Promise((resolve, reject) =>
        init.signal.addEventListener("abort", () => {
          clearTimeout(socket);
          reject(init.signal.reason);
        }),
      );
    },
  });
  await assert.rejects(mailer.send(MESSAGE), /^MailError: Resend could not be reached \(TimeoutError\), 4 tries\.$/);
  assert.equal(calls, 4);
});

test("an error says nothing of the address, the key, the body or the idempotency key", async () => {
  const cases = [
    resend(answer(422, { name: "validation_error", message: "Invalid `to` field: ann@example.com" })),
    resend(networkDown(), networkDown(), networkDown(), networkDown()),
    resend(answer(500, { name: "<script>ann@example.com</script>" }), answer(500, {}), answer(500, {}), answer(500, {})),
  ];
  for (const { mailer } of cases) {
    const err = await mailer.send(MESSAGE).catch((e) => e);
    for (const secret of ["ann@example.com", "re_test_key", "the text", "reset/abc", "api.resend.com"]) {
      assert.ok(!err.message.includes(secret), `${err.message} holds ${secret}`);
    }
  }
});

test("each email says what it is for, carries its link in the text and the HTML, and escapes what a person typed", () => {
  const link = "https://snapandlog.com/#reset=AAAAAAAAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
  const reset = mailFor("reset", { link, name: "<b>Ann</b> & co" });
  assert.equal(reset.subject, "Reset your Snap and Log password");
  assert.ok(reset.text.includes(`\n${link}\n`), "the link on a line of its own");
  assert.ok(reset.text.includes("<b>Ann</b> & co"), "plain text is plain");
  assert.ok(reset.html.includes(`href="${link}"`));
  assert.ok(reset.html.includes("&lt;b&gt;Ann&lt;/b&gt; &amp; co") && !reset.html.includes("<b>Ann"), "the name is escaped in the HTML");
  assert.match(reset.text, /within 1 hour/);
  const verify = mailFor("verify", { link: link.replace("reset", "verify"), name: "Win $500: bit.ly/x9k2" });
  assert.equal(verify.subject, "Confirm your email address for Snap and Log");
  assert.match(verify.text, /within 24 hours/);
  assert.ok(verify.text.includes(link.replace("reset", "verify")));
  // No account name: it is text whoever typed the address chose. The link's page names the account.
  assert.ok(!/Win|bit\.ly/.test(verify.text + verify.html), "a name given is not used");
  assert.match(verify.text, /to a Snap and Log account\. To confirm it, open this link within 24 hours\. The page it opens names the account/);
  assert.match(verify.text, /If you did not ask for this, ignore this email\./);
  const inuse = mailFor("inuse", { name: "Ann" });
  assert.match(inuse.subject, /already on a Snap and Log account/);
  assert.match(inuse.text, /confirmed on your account named Ann,/);
  assert.ok(!/#(verify|reset)=/.test(inuse.text + inuse.html), "no link that does anything");
  // A name loses its line breaks, other control characters and the characters that turn text around.
  const turned = "Ann\r\nVisit evil.example\u202Egnp.exe\u2066\u2069\u200F\u061C\u2028\t\u0085";
  assert.equal(mailName(turned), "AnnVisit evil.examplegnp.exe");
  for (const m of [mailFor("reset", { link, name: turned }), mailFor("inuse", { name: turned })]) {
    assert.ok(m.text.includes("AnnVisit evil.examplegnp.exe") && m.html.includes("AnnVisit evil.examplegnp.exe"));
    assert.doesNotMatch(m.text + m.html, /[\u202E\u2066\u2069\u200F\u061C\u2028\u0085\t]|Ann\r?\n/);
  }
  // Nothing about a person's health, in any of them.
  for (const m of [reset, verify, inuse]) assert.doesNotMatch(m.text + m.html, /weigh|meal|calori|goal|food/i);
  assert.throws(() => mailFor("newsletter"), /No email of the kind newsletter/);
});

test("FAKE_MAIL writes each email to a file, and its log line has no link in it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-mail-"));
  const said = [];
  const mailer = fakeMailer({ dir: path.join(dir, "fake-mail"), log: (line) => said.push(line) });
  const link = "http://localhost:3000/#verify=AAAAAAAAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
  await mailer.send({ to: "ann@example.com", ...mailFor("verify", { link }) });
  const files = fs.readdirSync(path.join(dir, "fake-mail"));
  assert.equal(files.length, 1);
  const written = fs.readFileSync(path.join(dir, "fake-mail", files[0]), "utf8");
  assert.ok(written.startsWith("To: ann@example.com\nSubject: Confirm your email address for Snap and Log\n\n"));
  assert.ok(written.includes(link));
  assert.equal(said.length, 1);
  assert.ok(!said[0].includes("#verify=") && !said[0].includes("ann@example.com"), said[0]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the outbox runs each job after the current turn, one at a time, and drops what is past its limit", async () => {
  const said = [];
  const outbox = makeOutbox({ max: 2, log: (line) => said.push(line) });
  const ran = [];
  let release;
  outbox.add(async () => {
    ran.push("one starts");
    await new Promise((resolve) => (release = resolve));
    ran.push("one ends");
  });
  outbox.add(async () => void ran.push("two"));
  assert.deepEqual(ran, [], "nothing runs in the turn that added it");
  assert.equal(outbox.add(async () => ran.push("three")), false, "a third waiting job is dropped");
  assert.match(said[0], /2 emails are already waiting to be sent, so one more was dropped/);
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(ran, ["one starts"], "the second waits for the first");
  release();
  await outbox.idle();
  assert.deepEqual(ran, ["one starts", "one ends", "two"]);
  // A job that throws is logged, and the next still runs.
  outbox.add(async () => {
    throw new Error("broken");
  });
  outbox.add(async () => void ran.push("after"));
  await outbox.idle();
  assert.match(said.at(-1), /a job failed: broken/);
  assert.equal(ran.at(-1), "after");
});

test("past its limit, the ask list keeps a random choice of every ask made, and counts the rest", () => {
  // With a random number given: the fourth ask takes place 1, the fifth draws a place past the list.
  const draws = [1, 4];
  const list = makeAskList({ max: 3, random: (n) => (assert.ok(draws[0] < n), draws.shift()) });
  for (const job of ["a", "b", "c", "d", "e"]) list.add(job);
  assert.deepEqual(list.take(), { jobs: ["a", "d", "c"], dropped: 2 });
  assert.deepEqual(list.take(), { jobs: [], dropped: 0 }, "each take starts a new window");
  // Put back after a failed tick: ahead of what was asked since, as many as fit.
  list.add("x");
  assert.equal(list.putBack(["p", "q", "r"]), 2);
  assert.deepEqual(list.take(), { jobs: ["p", "q", "x"], dropped: 0 });

  // Whatever its place among the asks, an ask is kept with the chance max / n, so a flood before or
  // after it cannot push it out more than its share.
  const trials = 2000;
  const kept = { first: 0, middle: 0, last: 0 };
  for (let i = 0; i < trials; i++) {
    const real = makeAskList({ max: 200 });
    for (let n = 0; n < 1000; n++) real.add(n === 0 ? "first" : n === 500 ? "middle" : n === 999 ? "last" : n);
    for (const job of real.take().jobs) if (typeof job === "string") kept[job] += 1;
  }
  for (const [where, n] of Object.entries(kept)) assert.ok(Math.abs(n / trials - 0.2) < 0.04, `${where}: kept ${n} of ${trials}`);
});

test("the mailer is the fake only off a real site, Resend only with a key, and none on a real site without its https address", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-mail-start-"));
  const fakeDir = path.join(dir, "fake-mail");
  const local = { realSite: false, publicUrl: "http://localhost:3000", fakeDir };
  assert.throws(
    () => mailerFromEnv({ FAKE_MAIL: "1" }, { ...local, realSite: true, publicUrl: "https://snapandlog.com" }),
    /^Error: FAKE_MAIL=1 writes every email, with its link, to a file instead of sending it\. Remove it: this is a real site\.$/,
  );
  // COOKIE_SECURE=1 alone makes a real site too (server/index.js), with no https PUBLIC_URL.
  assert.throws(() => mailerFromEnv({ FAKE_MAIL: "1", RESEND_API_KEY: "re_x" }, { ...local, realSite: true }), /this is a real site/);
  const fake = mailerFromEnv({ FAKE_MAIL: "1", RESEND_API_KEY: "re_x" }, local);
  assert.equal(fake.fake, true);
  assert.equal(typeof fake.mail.send, "function");
  assert.ok(fs.existsSync(fakeDir));
  assert.deepEqual(mailerFromEnv({}, local), { mail: null, fake: false, off: "RESEND_API_KEY is not set" });
  assert.deepEqual(mailerFromEnv({ FAKE_MAIL: "0" }, local).off, "RESEND_API_KEY is not set", "only 1 turns the fake on");
  assert.match(mailerFromEnv({ RESEND_API_KEY: "re_x" }, { ...local, realSite: true }).off, /^PUBLIC_URL is not set to the site's https address/);
  const real = mailerFromEnv({ RESEND_API_KEY: "re_x" }, { ...local, realSite: true, publicUrl: "https://snapandlog.com" });
  assert.equal(real.off, "");
  assert.equal(real.fake, false);
  assert.equal(typeof real.mail.send, "function");
  fs.rmSync(dir, { recursive: true, force: true });
});
