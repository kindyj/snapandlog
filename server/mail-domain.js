// Asks DNS whether an email address's domain takes mail (issue #288), before a confirming email is
// asked for, so that a mistyped or made-up domain is refused at once instead of bouncing at Resend
// (docs/accounts-and-sign-in.md). The rule is RFC 5321 section 5.1, with RFC 7505's null MX:
// - MX records naming a mail host: it takes mail.
// - Only a null MX (preference 0 and the host ".", which Node gives as ""): it takes no mail.
// - No such domain (NXDOMAIN, which Node gives as ENOTFOUND): it takes no mail.
// - No MX records (ENODATA): the domain itself is the mail host (the implicit MX), so it takes mail
//   when it has an A or AAAA record, and none when it has neither.
// - Anything else (a timeout, SERVFAIL, a resolver refused or out of reach): not known. The app lets
//   the address through, since a DNS fault must not stop sign-up; RFC 5321 calls such an error
//   temporary ("queued and retried later"), not a sign that the domain takes no mail.
// Only the domain is asked about, never the whole address; nothing is kept, and the log never
// names a domain. Checked by hand on 2026-12-09 (Node 22.13.1): example.com answered
// [{ exchange: "", priority: 0 }], a made-up .com and gmial.con ENOTFOUND, neverssl.com ENODATA
// for MX with A and AAAA records. The tests never ask DNS: they give their own resolver.

import dns from "node:dns";

const TIMEOUT_MS = 3000; // the whole check: the MX question, and A and AAAA when there is no MX
const MINUTE_MS = 60_000;

/** An error's code as the log may say it: c-ares's codes are short capitals, such as ETIMEOUT. */
const codeOf = (err) => (typeof err?.code === "string" && /^[A-Z_]{1,20}$/.test(err.code) ? err.code : "error");

/**
 * Makes `check(domain)`, which resolves to { mail: true }, { mail: false, why } or { mail: null, why }
 * (not known), and never throws. Each check has a resolver of its own, cancelled when the whole
 * check runs past `timeoutMs`, so one slow domain cannot cancel another's questions. A check that is
 * not answered is logged, without the domain, at most one line a minute with the count since the
 * last line, so a DNS fault cannot fill the log.
 */
export function makeMailDomainCheck({
  timeoutMs = TIMEOUT_MS,
  newResolver = () => new dns.promises.Resolver({ timeout: 1000, tries: 2 }),
  log = console.error,
  now = Date.now,
} = {}) {
  let unanswered = new Map(); // code -> how many since the last line
  let lastLine = -Infinity;
  function note(why) {
    unanswered.set(why, (unanswered.get(why) ?? 0) + 1);
    const t = now();
    if (t - lastLine < MINUTE_MS) return;
    lastLine = t;
    const n = [...unanswered.values()].reduce((a, b) => a + b, 0);
    const codes = [...unanswered].map(([code, count]) => `${code} ${count}`).join(", ");
    log(`Mail domain check: ${n} ${n === 1 ? "lookup was" : "lookups were"} not answered (${codes}), so ${n === 1 ? "its address was" : "their addresses were"} let through.`);
    unanswered = new Map();
  }

  async function ask(resolver, domain) {
    let mx;
    try {
      mx = await resolver.resolveMx(domain);
    } catch (err) {
      if (err?.code === "ENOTFOUND") return { mail: false, why: "no such domain" };
      if (err?.code !== "ENODATA") return { mail: null, why: codeOf(err) };
      mx = [];
    }
    if (mx.length) {
      // RFC 7505 says a null MX stands alone. Should one stand beside real hosts, a sending server
      // would still try those hosts, so they count.
      return mx.some((r) => r.exchange !== "" && r.exchange !== ".") ? { mail: true } : { mail: false, why: "null MX" };
    }
    // No MX: the implicit MX, the domain's own address.
    const answers = await Promise.allSettled([resolver.resolve4(domain), resolver.resolve6(domain)]);
    if (answers.some((a) => a.status === "fulfilled" && a.value.length)) return { mail: true };
    const failed = answers.find((a) => a.status === "rejected" && !["ENODATA", "ENOTFOUND"].includes(a.reason?.code));
    return failed ? { mail: null, why: codeOf(failed.reason) } : { mail: false, why: "no MX and no address" };
  }

  return async function check(domain) {
    let resolver;
    let timer;
    try {
      resolver = newResolver();
      const late = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ mail: null, why: "timeout" }), timeoutMs);
      });
      const answer = await Promise.race([ask(resolver, domain), late]);
      if (answer.mail === null) note(answer.why);
      return answer;
    } catch (err) {
      note(codeOf(err));
      return { mail: null, why: codeOf(err) };
    } finally {
      clearTimeout(timer);
      // Ends any question still out, once the check has its answer (a timeout's, or one that did
      // not need the rest). Its rejections land in `ask`, already settled, and go nowhere.
      resolver?.cancel();
    }
  };
}
