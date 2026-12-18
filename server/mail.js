// The only file that talks to Resend, which sends the app's email (issue #5): the link that
// confirms an address, the link that resets a password, and the note that an address is already
// on an account. Plain fetch to Resend's REST API, no SDK, no templates kept at Resend: the words
// of every email are here, and under test.
//
// Resend's documentation, read 2026-12-06:
// - Sending: POST https://api.resend.com/emails with `Authorization: Bearer <key>` and a JSON body
//   of from, to (a string or an array), subject, html, text and reply_to; the answer is { id }
//   (resend.com/docs/api-reference/emails/send-email). Every request needs a User-Agent, or it is
//   refused with a 403 (resend.com/docs/api-reference/introduction).
// - Idempotency-Key: 1 to 256 characters, kept 24 hours. The same key and the same body again
//   gives the same answer without sending again; the same key with another body is a 409
//   (resend.com/docs/dashboard/emails/idempotency-keys).
// - Errors: 429 is a rate limit (`rate_limit_exceeded`, with `retry-after`), or the daily or
//   monthly quota (`daily_quota_exceeded`, `monthly_quota_exceeded`), which no retry will mend;
//   5xx is Resend's own trouble (resend.com/docs/api-reference/errors, /rate-limit). The error
//   body's `name` field is read from Resend's SDKs, not from those pages, so nothing depends on it
//   but the choice not to retry a quota.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const RESEND_URL = "https://api.resend.com/emails";
// Josh's decisions, 2026-12-06 (#65): the sending domain is mail.snapandlog.com, verified at
// Resend; a reply to the no-reply address would reach nobody, so replies go to Josh.
export const MAIL_FROM = "Snap and Log <no-reply@mail.snapandlog.com>";
export const MAIL_REPLY_TO = "josh@snapandlog.com";
const USER_AGENT = "snapandlog-server";

const TIMEOUT_MS = 10_000; // one call to Resend, from sending to the whole answer
const TRIES = 4; // the first call and three more
const RETRY_AFTER_MAX_MS = 60_000; // a longer retry-after than this is not waited for
const QUOTA = new Set(["daily_quota_exceeded", "monthly_quota_exceeded"]);

/**
 * Why an email was not sent. The message is for the log: a status, Resend's short error name, or
 * the kind of network error. Never the address, the body or the key.
 */
export class MailError extends Error {
  name = "MailError";
}

/** Milliseconds a `retry-after` header asks for (seconds, or an HTTP date), or null. */
function retryAfterMs(value, now) {
  if (value == null || value === "") return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

/**
 * Sends email through Resend. `send` resolves to { id } once Resend has taken the email, and
 * throws a MailError when it would not. A network error, a timeout, a 5xx and a 429 (other than a
 * used-up quota) are tried again, up to `tries` calls in all, waiting 1, 2, 4 ... seconds with some
 * jitter, or what `retry-after` asks if that is longer. Any other 4xx is not tried again. Every
 * call for one email carries the same Idempotency-Key, so a call that reached Resend but whose
 * answer was lost is not sent twice.
 */
export function makeResendMailer({
  apiKey, fetch = globalThis.fetch, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  timeoutMs = TIMEOUT_MS, tries = TRIES, random = Math.random, now = Date.now,
}) {
  if (!apiKey) throw new Error("makeResendMailer needs an API key.");
  async function send({ to, subject, text, html, idempotencyKey = crypto.randomUUID() }) {
    // `to` as an array of one, so nothing in an address can be read as a second recipient.
    const body = JSON.stringify({ from: MAIL_FROM, to: [to], reply_to: MAIL_REPLY_TO, subject, text, html });
    const headers = {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
      "User-Agent": USER_AGENT,
    };
    for (let attempt = 1; ; attempt++) {
      const backoff = 1000 * 2 ** (attempt - 1) * (1 + random() / 2);
      let res;
      try {
        res = await fetch(RESEND_URL, { method: "POST", headers, body, signal: AbortSignal.timeout(timeoutMs) });
      } catch (err) {
        // The error's name only: a fetch error can carry the request it was making.
        if (attempt >= tries) throw new MailError(`Resend could not be reached (${err?.name ?? "error"}), ${attempt} tries.`);
        await sleep(backoff);
        continue;
      }
      if (res.ok) {
        const data = await res.json().catch(() => null);
        return { id: typeof data?.id === "string" ? data.id.slice(0, 100) : null };
      }
      const data = await res.json().catch(() => null);
      const name = typeof data?.name === "string" ? data.name.replace(/[^\w-]/g, "").slice(0, 60) : "";
      const said = `Resend answered ${res.status}${name ? ` ${name}` : ""}`;
      const retryable = res.status >= 500 || (res.status === 429 && !QUOTA.has(name));
      if (!retryable) throw new MailError(`${said}.`);
      if (attempt >= tries) throw new MailError(`${said}, ${attempt} tries.`);
      const asked = retryAfterMs(res.headers.get("retry-after"), now());
      if (asked !== null && asked > RETRY_AFTER_MAX_MS) throw new MailError(`${said}, and asked to wait ${Math.round(asked / 1000)} s.`);
      await sleep(Math.max(backoff, asked ?? 0));
    }
  }
  return { send };
}

/**
 * For trying the app with no Resend key (FAKE_MAIL=1): each email is written to a file in `dir`
 * instead of being sent, and the log says which file. The file has the link in it; the log line
 * does not, so no token reaches the log. It sends nothing, so it never runs on a real site
 * (server/index.js refuses to start with it there).
 */
export function fakeMailer({ dir, log = console.log }) {
  fs.mkdirSync(dir, { recursive: true });
  let n = 0;
  return {
    async send({ to, subject, text }) {
      const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${++n}.txt`);
      fs.writeFileSync(file, `To: ${to}\nSubject: ${subject}\n\n${text}`);
      log(`FAKE_MAIL: an email ("${subject}") was written to ${file}, not sent.`);
      return { id: `fake-${n}` };
    },
  };
}

/**
 * The mailer the environment asks for, and why there is none when there is none (`off`).
 * FAKE_MAIL=1 is the fake, and is refused on a real site: it sends nothing, and writes every link to
 * disk. Otherwise RESEND_API_KEY turns on Resend. The links in an email are built from PUBLIC_URL,
 * so a real site without its https address there gets no email rather than broken links.
 */
export function mailerFromEnv(env, { realSite, publicUrl, fakeDir }) {
  if (env.FAKE_MAIL === "1") {
    if (realSite) throw new Error("FAKE_MAIL=1 writes every email, with its link, to a file instead of sending it. Remove it: this is a real site.");
    return { mail: fakeMailer({ dir: fakeDir }), fake: true, off: "" };
  }
  const off = !env.RESEND_API_KEY
    ? "RESEND_API_KEY is not set"
    : realSite && !publicUrl.startsWith("https://")
      ? "PUBLIC_URL is not set to the site's https address, which the links in an email are built from"
      : "";
  return { mail: off ? null : makeResendMailer({ apiKey: env.RESEND_API_KEY }), fake: false, off };
}

const html = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const SIGNATURE = "Snap and Log\nhttps://snapandlog.com";

/** Plain text and simple HTML from the same paragraphs; a paragraph that is `{ link }` is a link. */
function compose(subject, paragraphs) {
  const text = [...paragraphs.map((p) => (typeof p === "string" ? p : p.link)), SIGNATURE].join("\n\n");
  const body = paragraphs
    .map((p) => (typeof p === "string" ? `<p>${html(p)}</p>` : `<p><a href="${html(p.link)}">${html(p.label)}</a></p>`))
    .join("\n");
  return {
    subject,
    text: `${text}\n`,
    html: `<!doctype html>\n<html><body>\n${body}\n<p>Snap and Log<br><a href="https://snapandlog.com">snapandlog.com</a></p>\n</body></html>\n`,
  };
}

/**
 * An account's name as it may go into an email: without control characters or line breaks of
 * any kind, which could start a paragraph of the name's own, nor the characters that change the
 * direction of text, which could make the words around it read as something else. A name is any
 * 1 to 30 characters its owner typed, and only the reset email and the "already on an account"
 * note carry one, each to an address confirmed on that account.
 */
export const mailName = (name) => String(name).replace(/[\p{Cc}\u061C\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/gu, "");

/**
 * The words of each email the app sends. None of them says anything about a person's meals,
 * weight or goals. `link` carries a token, and goes only into the email itself. The seat's email
 * (issue #65) takes the program's numbers and when the seat ends, and carries no token and no name.
 */
export function mailFor(kind, { link = "", name = "", perDay = 0, lapseDays = 0, perMonth = 0, endsAt = "" } = {}) {
  if (kind === "seat") {
    // To the holder's own confirmed address, from the server's clock: nothing a request does sends it.
    // Not "in 7 days" in the subject: with no room for email that day, it goes at a later tick.
    return compose("Your early-adopter seat on Snap and Log is about to end", [
      `Thank you for helping us test Snap and Log. You hold an early-adopter seat, which gives you ${perDay} free AI uses a day. You keep it for as long as you save a meal or a weight at least once every ${lapseDays} days.`,
      `The seat ends on ${endsAt} unless you save a meal or a weight before then. After that you have ${perMonth} free AI ${perMonth === 1 ? "use" : "uses"} a month, and everything you have logged stays.`,
      { link, label: "Open Snap and Log" },
    ]);
  }
  if (kind === "verify") {
    // No account name: it is text whoever typed the address chose, sent from our domain to any
    // address they like, and it would tell the owner of a mistyped address someone's sign-in name.
    // The page the link opens names the account, to whoever holds the link, before Confirm.
    return compose("Confirm your email address for Snap and Log", [
      "Someone, probably you, gave this email address to a Snap and Log account. To confirm it, open this link within 24 hours. The page it opens names the account, so you can check it is yours before you press Confirm:",
      { link, label: "Confirm this email address" },
      "Once it is confirmed, that account's password can be reset through this address if it is forgotten.",
      "If you did not ask for this, ignore this email. The address will not be confirmed, and nothing else happens.",
    ]);
  }
  name = mailName(name);
  if (kind === "reset") {
    return compose("Reset your Snap and Log password", [
      `Someone, probably you, asked to reset the password of your Snap and Log account. The account's name, which you sign in with, is: ${name}`,
      "To choose a new password, open this link within 1 hour. It works once:",
      { link, label: "Choose a new password" },
      "A new password signs the account out on every phone and browser.",
      "If you did not ask for this, ignore this email. Your password stays as it is.",
    ]);
  }
  if (kind === "inuse") {
    return compose("This email address is already on a Snap and Log account", [
      `Someone, probably you, tried to add this email address to a Snap and Log account. It is already confirmed on your account named ${name}, and an address can be on only one account, so it was not added.`,
      'If you have forgotten that account\'s password, press "Forgot password?" on the sign-in screen.',
      "If you did not try this, ignore this email. Nothing has changed.",
    ]);
  }
  throw new Error(`No email of the kind ${kind}.`);
}

/**
 * The asks for email waiting for the app's next email tick (server/app.js). At most `max` wait.
 * Past that, each new ask takes the place of a random waiting one or is itself dropped, so that
 * every ask made since the last tick has the same chance, max / n, of being kept (reservoir
 * sampling): a flood cannot reliably push out an ask made before it or after it. `take()` gives
 * the waiting asks and how many were dropped, and starts a new window. `random(n)` is a whole
 * number from 0 to n - 1; tests give their own.
 */
export function makeAskList({ max = 200, random = (n) => crypto.randomInt(n) } = {}) {
  let list = [];
  let seen = 0; // asks made this window, kept or not
  let dropped = 0;
  return {
    add(job) {
      seen += 1;
      if (list.length < max) return void list.push(job);
      dropped += 1;
      const at = random(seen);
      if (at < max) list[at] = job;
    },
    take() {
      const taken = { jobs: list, dropped };
      list = [];
      seen = 0;
      dropped = 0;
      return taken;
    },
    /** Puts asks back, as many as fit, ahead of any made since. Answers how many went back. */
    putBack(jobs) {
      const back = jobs.slice(0, Math.max(0, max - list.length));
      list = [...back, ...list];
      seen += back.length;
      return back.length;
    },
  };
}

/**
 * Sends email one job at a time, each on a later turn of the event loop, so no request waits for
 * Resend. The app gives it the sends that its email tick decided on (server/app.js); the tick, not
 * this, keeps the lookups and writes off the timeline of the request that asked. At most `max`
 * jobs wait; past that a job is dropped and logged. A restart loses the jobs waiting. `idle()` is
 * for the tests.
 */
export function makeOutbox({ max = 200, log = console.error } = {}) {
  let chain = Promise.resolve();
  let waiting = 0;
  return {
    add(job) {
      if (waiting >= max) {
        log(`Mail: ${max} emails are already waiting to be sent, so one more was dropped.`);
        return false;
      }
      waiting += 1;
      chain = chain
        .then(() => new Promise((resolve) => setImmediate(resolve)))
        .then(job)
        .catch((err) => log(`Mail: a job failed: ${err?.message ?? err}`))
        .finally(() => {
          waiting -= 1;
        });
      return true;
    },
    idle: () => chain,
  };
}
