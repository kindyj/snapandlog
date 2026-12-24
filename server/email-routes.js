// The email routes (issue #5). Four a person uses without signing in, before the sign-in check, each
// taking a JSON body of at most 2 kb: "Forgot password" (POST /api/password/forgot), a new password
// from a reset link (POST /api/password/reset), a link that confirms an address (POST /api/email/verify)
// and what a link is for (POST /api/email/link). And three for the signed-in account's own address:
// giving or changing it (PUT /api/me/email), removing it (DELETE /api/me/email) and sending its link
// again (POST /api/me/email/resend). With them go the helpers only they use: the dead link's message,
// whether a reset link's account may still be reset (resettable), the throttle of links that do not
// work (linkThrottle), and the check that the account has a password (emailOwner) with its message.
// createApp adds them to its one router stack by calling registerEmailSignedOut where the four were
// registered, in the ordered part just before the sign-in check, and registerEmailSignedIn where the
// three were, among the signed-in routes; the 2 kb reader (tinyBody) is made in server/app.js. These
// stay in server/app.js: the email tick, which looks each ask up and sends its email ("The email
// tick" in server/app.js), with its timer, app.locals.stopMail and mailFlush; the asks for email and
// their counts, which sign-up uses, and two of which account deletion clears of the account's entries;
// the reading of a link's token
// (findMailToken), beside the making of one, which the tick does; the sign-in throttle and
// the count of a visitor's password hashes (checkHashTurn, countHash), which sign-in uses too;
// confirmWithPassword, which changing the account's name uses too; and TAKEN_ADDRESS, which the error
// handler uses too. The routes take what they use of these through ctx. server/mail.js is still the
// only file that talks to Resend, and nothing here calls it. Nothing at module level here keeps
// state: the module is evaluated once, and every app a process builds shares it; the link throttle
// is made in registerEmailSignedOut, once per app.
import { z } from "zod";
import { Credentials, HttpError, cleanName, emailAddress, parse } from "./app-helpers.js";
import { endAllSessions, hashPassword, userById } from "./auth.js";
import { clientAddress, createThrottle } from "./throttle.js";

const DEAD_LINK = "This link has run out or has been used already. Ask for a new one.";

/**
 * Adds the four routes before the sign-in check to `app`. `ctx` is createApp's, described where it is
 * built in server/app.js.
 */
export function registerEmailSignedOut(app, {
  DAY_MS, TAKEN_ADDRESS, askMail, checkHashTurn, checkMailAsk, checkThrottle, countHash, db, findMailToken, jsonOnly, now, recent,
  resetsUsedByAccount, secureCookies, signOutBrowser, throttle, tinyBody, transaction, twoAtATime,
}) {
  // ---------- email links, before the sign-in check (issue #5) ----------
  //
  // Each takes a JSON body of at most 2 kb (tinyBody) and nothing else, and asks the sign-in
  // throttle first: a visitor shut out for wrong passwords is shut out of these too, and a token
  // that is wrong, run out or used counts against the visitor like a wrong password.

  // "Forgot password": { email }. The answer is the same whether or not the address is on an
  // account, confirmed or not: the request only counts the ask and lists it, and the next email
  // tick looks the address up (see "The email tick" in server/app.js). It is never refused because of the
  // address or the day's emails; only the asker's own asks can refuse it. Its domain is not asked
  // of DNS (issue #288): a reset goes only to a confirmed address, which has taken mail already.
  app.post("/api/password/forgot", jsonOnly, tinyBody, (req, res) => {
    checkThrottle(req);
    checkMailAsk(req, "reset");
    const address = emailAddress(req.body?.email);
    if (!address) throw new HttpError(400, "That is not an email address.");
    askMail(req, { kind: "reset", address });
    res.json({ ok: true });
  });

  /**
   * The name of the account a reset token is for, while it still has that address confirmed and a
   * password and is not an admin (read now, so a link made before the account became one is dead); else null.
   */
  function resettable(row) {
    return (
      db.prepare("SELECT name FROM users WHERE id = ? AND email = ? AND email_verified_at IS NOT NULL AND pass_hash != '' AND role != 'admin'")
        .get(row.user_id, row.email)?.name ?? null
    );
  }

  // A new password from a reset link: { token, password }. It hashes a password, so it waits in
  // the hash queue and is held to two at once per visitor, and counted among the visitor's hashes, like
  // sign-in. Refused for either, the link is not used up.
  app.post("/api/password/reset", jsonOnly, tinyBody, twoAtATime(async (req, res) => {
    const visitor = checkThrottle(req);
    const { password } = parse(z.object({ password: Credentials.shape.password }), req.body);
    const token = req.body?.token;
    const found = findMailToken("reset", token);
    if (!found || resettable(found) === null) {
      throttle.addressFailed(visitor);
      throw new HttpError(400, DEAD_LINK);
    }
    checkHashTurn(req);
    countHash(req);
    const passHash = await hashPassword(password);
    // Nothing is awaited from here. The token is looked up again, since another request may have
    // used it during the hash, and is used up in the same transaction as the change: the account's
    // reset links all go, and every session of the account ends, this browser's included.
    const row = findMailToken("reset", token);
    const name = row && resettable(row);
    if (!name) throw new HttpError(400, DEAD_LINK);
    transaction(() => {
      db.prepare("UPDATE users SET pass_hash = ? WHERE id = ?").run(passHash, row.user_id);
      db.prepare("DELETE FROM mail_tokens WHERE user_id = ? AND kind = 'reset'").run(row.user_id);
      // This browser is signed out of whatever account it held, and asked to empty its cache.
      signOutBrowser(req, res);
      endAllSessions(db, res, row.user_id, secureCookies);
    });
    resetsUsedByAccount.set(row.user_id, [...recent(resetsUsedByAccount.get(row.user_id), now(), DAY_MS), now()]);
    // The wrong passwords counted against the name are forgotten, so the new one works at once.
    // They are counted by the cleaned name (checkPassword).
    throttle.nameCleared(cleanName(name));
    console.log(`Password reset by email for account ${row.user_id}; every session of it ended.`);
    res.json({ ok: true, name });
  }));

  // A link that confirms an address: { token }. Anyone holding the link may open it, signed in or
  // not: it was sent to the address, so whoever has it reads that mailbox.
  app.post("/api/email/verify", jsonOnly, tinyBody, (req, res) => {
    const visitor = checkThrottle(req);
    const row = findMailToken("verify", req.body?.token);
    if (!row) {
      throttle.addressFailed(visitor);
      throw new HttpError(400, `${DEAD_LINK.slice(0, -1)} in Settings.`);
    }
    // Every token goes when an account's address changes, so this is only a guard.
    const user = db.prepare("SELECT email FROM users WHERE id = ?").get(row.user_id);
    if (!user || user.email !== row.email) throw new HttpError(400, `${DEAD_LINK.slice(0, -1)} in Settings.`);
    // Told only to whoever holds the link, who reads the address's mailbox.
    if (db.prepare("SELECT 1 FROM users WHERE email = ? AND email_verified_at IS NOT NULL AND id != ?").get(row.email, row.user_id)) {
      db.prepare("DELETE FROM mail_tokens WHERE id = ?").run(row.id);
      throw new HttpError(409, TAKEN_ADDRESS);
    }
    const time = new Date(now()).toISOString().slice(0, 19).replace("T", " ");
    transaction(() => {
      db.prepare("UPDATE users SET email_verified_at = ? WHERE id = ? AND email = ?").run(time, row.user_id, row.email);
      db.prepare("DELETE FROM mail_tokens WHERE user_id = ? AND kind = 'verify'").run(row.user_id);
    });
    res.json({ ok: true, email: row.email });
  });

  // What a link is for, before it is used: { kind, token } answers the name of the account it acts
  // on, and for a confirming link the address. The page shows them before Confirm or Save, so
  // that someone handed a link for another account (one that typed in their address, or one whose
  // reset link was forwarded to them) can see whose it is. It uses nothing up, and tells only
  // whoever holds the link, who could use it anyway.
  //
  // The page asks this as soon as a link's fragment appears, with no press, and any other site can
  // open the page with a fragment of its choosing. So a wrong link counts in a throttle of its own,
  // which refuses only more lookups, and never counts against sign-in (the review of PR #263, B3).
  // Guessing is not what it stops: a link's selector is 128 random bits and its secret 256.
  const linkThrottle = createThrottle({ now });
  app.post("/api/email/link", jsonOnly, tinyBody, (req, res) => {
    const { key: visitor } = clientAddress(req);
    if (linkThrottle.addressBlocked(visitor)) throw new HttpError(429, "Too many links that do not work have been opened from your network. Wait 15 minutes, then open the link again.");
    const kind = req.body?.kind === "reset" ? "reset" : "verify";
    const row = findMailToken(kind, req.body?.token);
    const user = row && db.prepare("SELECT name, email FROM users WHERE id = ?").get(row.user_id);
    const name = kind === "reset" ? row && resettable(row) : user?.email === row?.email ? user?.name : null;
    if (!name) {
      linkThrottle.addressFailed(visitor);
      throw new HttpError(400, kind === "reset" ? DEAD_LINK : `${DEAD_LINK.slice(0, -1)} in Settings.`);
    }
    res.json(kind === "reset" ? { kind, name } : { kind, name, email: row.email });
  });
}

/** Adds the three signed-in routes to `app`. `ctx` is createApp's, described where it is built in server/app.js. */
export function registerEmailSignedIn(app, {
  askMail, checkMailAsk, confirmWithPassword, db, jsonOnly, providerOf, publicUser, refuseDomainWithoutMail, saveUser, transaction,
  twoAtATime,
}) {
  // ---------- the account's email address (issue #5) ----------
  //
  // Giving, changing or removing it takes the account's password, checked as sign-in checks it,
  // because the address is how the password is reset: a session left open on someone else's
  // phone must not be enough to point it elsewhere. A new address replaces the old one at once,
  // unconfirmed, and every link sent before (to confirm, or to reset) stops working. JSON only,
  // like deleting the account, since a wrong password counts.

  const noPasswordEmail = (u) =>
    `Only an account with a password can have an email address, which is for resetting the password. This one signs in with ${providerOf(u)}.`;
  /** The signed-in person's password hash and address, refusing an account with no password. */
  function emailOwner(req) {
    const stored = db.prepare("SELECT pass_hash, email, email_verified_at FROM users WHERE id = ?").get(req.user.id);
    if (!stored) throw new HttpError(401, "Please sign in."); // deleted a moment ago
    if (stored.pass_hash === "") throw new HttpError(409, noPasswordEmail(req.user));
    return stored;
  }

  // Gives or changes the address: { email, password }. The answer is the same whether or not
  // another account has the address confirmed: that is found out after the answer, and then its
  // owner is told by email instead of a link being sent.
  app.put("/api/me/email", jsonOnly, twoAtATime(async (req, res) => {
    const stored = emailOwner(req);
    const address = emailAddress(req.body?.email);
    if (!address) throw new HttpError(400, "That is not an email address.");
    if (address === stored.email && stored.email_verified_at) throw new HttpError(409, "That is already this account's confirmed address.");
    checkMailAsk(req, "confirm", req.user.id);
    // Before the password, so a typo in the domain costs no hash (issue #288).
    await refuseDomainWithoutMail(address, "Check the address for a typo.");
    await confirmWithPassword(req, res, stored);
    // Nothing is awaited from here. The caps are asked again, since the hash was awaited and
    // requests sent together all read the count before any of them was counted.
    checkMailAsk(req, "confirm", req.user.id);
    const changed = transaction(() => {
      const result = db.prepare("UPDATE users SET email = ?, email_verified_at = NULL WHERE id = ?").run(address, req.user.id);
      db.prepare("DELETE FROM mail_tokens WHERE user_id = ?").run(req.user.id);
      return result.changes;
    });
    if (!changed) throw new HttpError(401, "Please sign in.");
    askMail(req, { kind: "confirm", userId: req.user.id, address });
    res.json({ user: publicUser(userById(db, req.user.id)) });
  }));

  // Removes the address: { password }. Every link sent to it stops working.
  app.delete("/api/me/email", jsonOnly, twoAtATime(async (req, res) => {
    const stored = emailOwner(req);
    await confirmWithPassword(req, res, stored);
    transaction(() => {
      saveUser(db.prepare("UPDATE users SET email = NULL, email_verified_at = NULL WHERE id = ?").run(req.user.id));
      db.prepare("DELETE FROM mail_tokens WHERE user_id = ?").run(req.user.id);
    });
    res.json({ user: publicUser(userById(db, req.user.id)) });
  }));

  // Sends the link for the address waiting to be confirmed again. Takes no password: it can only
  // send to the address already on the account. Links sent before still work until they run out.
  // It awaits a DNS lookup, so it takes two at once per visitor, as the other routes that ask do.
  app.post("/api/me/email/resend", twoAtATime(async (req, res) => {
    const stored = emailOwner(req);
    if (!stored.email || stored.email_verified_at) throw new HttpError(409, "There is no address waiting to be confirmed.");
    checkMailAsk(req, "confirm", req.user.id);
    // An address kept before domains were checked, or whose domain has since stopped taking mail
    // (issue #288). Should the address change meanwhile, the tick sends nothing for this ask.
    await refuseDomainWithoutMail(stored.email, "Change the address in Settings.");
    checkMailAsk(req, "confirm", req.user.id); // again: the lookup was awaited, and nothing is from here
    askMail(req, { kind: "confirm", userId: req.user.id, address: stored.email });
    res.json({ ok: true });
  }));
}
