// The account routes: signing up, signing in and signing out with a password, the signed-in account
// (GET /api/me), its consent to the wording in force, signing out everywhere, changing its name, and
// deleting it with its password. createApp adds each part to its one router stack by calling its
// register function where its routes were registered, so the order is as it was:
//   - registerAccountSignedOut, in the ordered part before the sign-in check: POST /api/register and
//     POST /api/login, each reading its JSON body with the 16 kb reader (smallBody), and POST /api/logout;
//   - registerAccountSignedIn, among the signed-in routes: GET /api/me, POST /api/me/consent and
//     POST /api/logout/all;
//   - registerAccountName, there too: PUT /api/me/name;
//   - registerAccountDeletion, there too: DELETE /api/me.
// What they use stays in server/app.js, as other areas use it too, and comes in ctx: the checks of a
// sign-up and the making of an account, which the provider sign-ups share; the password check
// (checkPassword), which confirmWithPassword uses too; the limits on a visitor's password hashes
// (checkHashTurn, countHash) and on how many requests they have under way (twoAtATime), the
// JSON-only check and the throttle; the asks for email; the sign-up cookie, signing out and emptying a
// browser's cache; deleting an account; and publicUser. HEALTH_CONSENT, the consent's words, stays there
// by decision. Nothing at module level here keeps state: the module is evaluated once, and every app a
// process builds shares it.
import { z } from "zod";
import {
  Credentials, HttpError, NAME_MAX, Name, accountName, cleanName, emailAddress, many, parse, passwordTooLong, signupTag,
  textSent,
} from "./app-helpers.js";
import { endAllSessions, hashPassword, needsRehash, startSession, userById } from "./auth.js";

/**
 * Adds sign-up, sign-in and sign-out, before the sign-in check, to `app`. `ctx` is createApp's, described where
 * it is built in server/app.js.
 */
export function registerAccountSignedOut(app, {
  MAIL_OFF, askMail, checkHashTurn, checkInviteCode, checkNameFree, checkPassword, checkSignupBoxes, checkSignupRoom, checkThrottle,
  countHash, countSignup, db, jsonOnly, limits, mailAskRefusal, mailOn, makeAccount, publicUser, refuseDomainWithoutMail, secureCookies,
  signOutBrowser, smallBody, twoAtATime,
}) {
  app.post("/api/register", jsonOnly, smallBody, twoAtATime(async (req, res) => {
    const address = checkThrottle(req);
    const { name: typed, password } = parse(Credentials, req.body);
    const name = accountName(typed);
    // An email address is optional (Josh, 2026-12-06); one that is given must be one.
    const given = req.body?.email;
    const email = given == null || given === "" ? null : emailAddress(given);
    if (given != null && given !== "" && !email) throw new HttpError(400, "That is not an email address. Fix it, or leave it out.");
    if (email && !mailOn) throw new HttpError(503, `${MAIL_OFF} Leave the email address out for now; you can add it in Settings later.`);
    const consentVersion = checkSignupBoxes(req);
    checkInviteCode(req, address);
    // Asked before the hash too, so a refused sign-up costs no hash; asked again after it
    // because the hash is awaited and others may have been made meanwhile.
    checkSignupRoom(address);
    // An address whose domain takes no mail (issue #288): after the boxes, the code and the caps,
    // so nobody without them can have the server ask DNS, and before the hash room and the name,
    // so nothing is awaited from there to the hash. It tells only what DNS tells anyone. The caps
    // are asked again after it, since the day may have filled meanwhile, and the name below must be
    // told only where a free one would go on to its hash (the review of #342).
    if (email) {
      await refuseDomainWithoutMail(email, "Check the address for a typo, or leave it out for now; you can add it in Settings later.");
      checkSignupRoom(address);
    }
    // A taken name is refused before the hash (issue #286), and is a failed try against the
    // visitor, as at the end of a Google sign-up. Hashed first, it held a place in the queue that
    // sign-ins wait in and was counted nowhere, so a few addresses could keep the queue full and
    // real sign-ins got 503. It is told only where a free name would go on to its hash: after the
    // caps, and once the visitor may start a hash and the queue has room, since otherwise a free name
    // gets the hash's uncounted 429 or 503, and a 409 beside that told which names were free (the
    // review of #295). Nothing is awaited from here to the hash, so a free name that passes keeps its
    // place.
    checkHashTurn(req);
    checkNameFree(name, address);
    // Asked again after the hash, with nothing awaited between that check and the insert, so two
    // sign-ups for one name at once cannot both pass it. The same goes for the caps, so a burst
    // cannot all pass them before any account exists.
    countHash(req);
    const passHash = await hashPassword(password);
    checkSignupRoom(address);
    checkNameFree(name, address);
    const id = makeAccount(name, passHash, signupTag(req.body?.tag), consentVersion, (newId) => {
      if (email) db.prepare("UPDATE users SET email = ? WHERE id = ?").run(email, newId);
    });
    countSignup(address);
    // The address is kept even when the ask is refused (this visitor's asks this hour, or the
    // day's): "Send the link again" in Settings sends it later. The ask counts like any other, as
    // one of the visitor's hour and of the account's 24 hours. Asked here, not before the account
    // is made, so a refused ask never refuses the sign-up.
    const emailSent = Boolean(email) && !mailAskRefusal(req, "confirm", id);
    if (emailSent) askMail(req, { kind: "confirm", userId: id, address: email });
    // The app (#281) is given its token in the body; a browser, its cookie and no token.
    const token = startSession(db, res, id, secureCookies, limits.sessions);
    res.status(201).json({ user: publicUser(userById(db, id)), ...(email ? { email_sent: emailSent } : {}), ...(token ? { token } : {}) });
  }));

  app.post("/api/login", jsonOnly, smallBody, twoAtATime(async (req, res) => {
    const name = textSent(req.body?.name).trim();
    const password = textSent(req.body?.password);
    // A name is stored cleaned (accountName, #277), and a person types it as they did at sign-up,
    // so the cleaned form is tried too. The name as typed comes first: an account made before the
    // rule keeps a name that cleaning would change.
    const cleaned = cleanName(name);
    // No account has a longer name or password, so these are refused before they are counted
    // or hashed, and the throttle never holds on to a long name.
    if (cleaned.length > NAME_MAX || passwordTooLong(password)) throw new HttpError(401, "Wrong name or password.");
    const byName = db.prepare("SELECT id, name, pass_hash FROM users WHERE name = ?");
    const row = (name.length <= NAME_MAX ? byName.get(name) : undefined) ?? (cleaned !== name ? byName.get(cleaned) : undefined);
    // The wait is counted by the cleaned name as typed, never by the account found, so it depends on
    // nothing in the database and tells nothing about which names exist (keyed on a stored name, an
    // account made before the rule as `Zed  Fox` answered 401 where no account answered 429: the
    // review of #340). Every spelling that reaches an account cleans to the same name, so they share
    // one allowance; an old `Zed  Fox` shares it with a `Zed Fox`.
    await checkPassword(req, res, cleaned, password, row?.pass_hash ?? "", new HttpError(401, "Wrong name or password."));
    if (needsRehash(row.pass_hash)) {
      // Made again at today's cost, now the password is known. Only if nothing changed the
      // hash meanwhile, and a failure here never fails the sign-in. Not counted against the visitor
      // (countHash): an account is hashed again once for each change of cost.
      try {
        db.prepare("UPDATE users SET pass_hash = ? WHERE id = ? AND pass_hash = ?").run(
          await hashPassword(password), row.id, row.pass_hash,
        );
      } catch (err) {
        console.error(`Password rehash for user ${row.id} failed: ${err.message}`);
      }
    }
    // The account may have been deleted while the password was being checked.
    if (!userById(db, row.id)) throw new HttpError(401, "Wrong name or password.");
    // The app (#281) is given its token in the body; a browser, its cookie and no token.
    const token = startSession(db, res, row.id, secureCookies, limits.sessions);
    res.json({ user: publicUser(userById(db, row.id)), ...(token ? { token } : {}) });
  }));

  app.post("/api/logout", (req, res) => {
    signOutBrowser(req, res);
    res.json({ ok: true });
  });
}

/** Adds GET /api/me, POST /api/me/consent and POST /api/logout/all to `app`. `ctx` is createApp's, described in server/app.js. */
export function registerAccountSignedIn(app, {
  checkSignupBoxes, clearBrowserCache, clearSignupCookie, db, now, publicUser, secureCookies,
}) {
  app.get("/api/me", (req, res) => res.json({ user: publicUser(req.user) }));

  // "Before you go on" (issues #260 and #114): the 18-or-older box and the consent to the
  // collection of health data, from an account whose newest consent is not to the wording in force:
  // one made before sign-up asked for it, which is asked once, or one that agreed to an earlier
  // version. { adult: true, health_consent: true, consent_version }. Only the page waits for it
  // (Josh, #260): the server answers the account's other requests either way. A row is added only
  // when the newest is to another version, in the same statement that looks, and only for the
  // signed-in account's id, so however often this is called an account adds one row per change of
  // version agreed to (a rollback or a deploy's overlap can ask again for a version already agreed
  // to); earlier rows are kept. Let through on a full database for that reason (docs/limits-and-storage.md).
  app.post("/api/me/consent", (req, res) => {
    const version = checkSignupBoxes(req);
    const time = new Date(now()).toISOString().slice(0, 19).replace("T", " ");
    db.prepare(
      `INSERT INTO health_consents (user_id, version, agreed_at)
       SELECT id, ?, ? FROM users
        WHERE id = ? AND (SELECT version FROM health_consents WHERE user_id = users.id ORDER BY id DESC LIMIT 1) IS NOT ?`,
    ).run(version, time, req.user.id, version);
    const user = userById(db, req.user.id);
    if (!user) throw new HttpError(401, "Please sign in.");
    res.json({ user: publicUser(user) });
  });

  // "Sign out everywhere": every browser signed in to this account, this one included. For a
  // phone that is lost, or a sign-in left on someone else's computer.
  app.post("/api/logout/all", (req, res) => {
    const ended = endAllSessions(db, res, req.user.id, secureCookies);
    clearSignupCookie(res);
    clearBrowserCache(res);
    res.json({ ok: true, ended });
  });
}

/** Adds PUT /api/me/name to `app`. `ctx` is createApp's, described in server/app.js. */
export function registerAccountName(app, {
  checkThrottle, confirmWithPassword, db, jsonOnly, limits, now, publicUser, saveUser, throttle, twoAtATime, utcToday,
}) {
  // Changes the account's name (#336): { name, password }, the password only for an account that has
  // one. Held to what a name at sign-up is held to: accountName (400), free (409), and a taken name is
  // a failed try against the visitor. An account with a password confirms with it, as for its email
  // address: the name is half of its sign-in, and a session left open on someone else's phone must not
  // be enough to change it. The password is checked before the name is looked up, so without it the
  // answers tell nothing about other accounts. Then each try that reaches the name, free or taken, takes
  // one of the account's renamesPerDay places for the UTC day: without it, a free name cost nothing, so
  // one account could test thousands of names a minute for the few that have accounts, where sign-up
  // lets one visitor test 3 a day (the review of #354). The count is the account's alone, in
  // rename_days, as the photo downloads' is in export_days, and never touches the throttle.
  // Sessions are untouched (they are the account's, not the name's); sign-in takes the new name from
  // now on, and the old one is free for anyone. Let through on a full database
  // (docs/limits-and-storage.md). JSON only, as a wrong password counts.
  app.put("/api/me/name", jsonOnly, twoAtATime(async (req, res) => {
    const address = checkThrottle(req);
    const name = accountName(parse(z.object({ name: Name }), req.body).name);
    const stored = db.prepare("SELECT pass_hash FROM users WHERE id = ?").get(req.user.id);
    if (!stored) throw new HttpError(401, "Please sign in."); // deleted a moment ago
    if (stored.pass_hash !== "") await confirmWithPassword(req, res, stored);
    // Nothing is awaited from here to the update, so two requests cannot both take the last place, or
    // both pass for one name.
    const day = utcToday();
    db.prepare("DELETE FROM rename_days WHERE user_id = ? AND utc_day < ?").run(req.user.id, day);
    const counted = db.prepare(
      `INSERT INTO rename_days (user_id, utc_day, n) VALUES (?, ?, 1)
       ON CONFLICT (user_id, utc_day) DO UPDATE SET n = n + 1 WHERE n < ? RETURNING n`,
    ).get(req.user.id, day, limits.renamesPerDay);
    if (!counted) {
      res.set("Retry-After", String(Math.max(1, Math.ceil((Date.parse(`${day}T00:00:00Z`) + 86_400_000 - now()) / 1000))));
      throw new HttpError(429, `You have tried to change your name ${many(limits.renamesPerDay)} times today, which is the most for one day. You can try again after 00:00 UTC.`);
    }
    // The account's own name, in other capitals, is not taken.
    if (db.prepare("SELECT 1 FROM users WHERE name = ? AND id != ?").get(name, req.user.id)) {
      throttle.addressFailed(address);
      throw new HttpError(409, "That name is taken.");
    }
    saveUser(db.prepare("UPDATE users SET name = ? WHERE id = ?").run(name, req.user.id));
    res.json({ user: publicUser(userById(db, req.user.id)) });
  }));
}

/** Adds DELETE /api/me to `app`. `ctx` is createApp's, described in server/app.js. */
export function registerAccountDeletion(app, {
  ADMIN_STAYS, checkPassword, db, deleteAccount, jsonOnly, providerOf, signOutBrowser, twoAtATime,
}) {
  // Deletes the signed-in person's account, confirmed with their password: { password }. JSON
  // only, like sign-in, since a wrong password here is counted the same way.
  app.delete("/api/me", jsonOnly, twoAtATime(async (req, res) => {
    if (req.user.role === "admin") throw new HttpError(409, ADMIN_STAYS);
    const { pass_hash } = db.prepare("SELECT pass_hash FROM users WHERE id = ?").get(req.user.id) ?? {};
    if (pass_hash == null) throw new HttpError(401, "Please sign in."); // deleted a moment ago
    if (pass_hash === "") throw new HttpError(409, `This account has no password. Confirm with ${providerOf(req.user)} instead.`);
    const password = textSent(req.body?.password);
    // The page tells this 401 from one for a session that has ended by wrong_password.
    const wrong = new HttpError(401, "Wrong password.", { wrong_password: true });
    // No account has a longer password, so it is refused before it is counted or hashed.
    if (passwordTooLong(password)) throw wrong;
    await checkPassword(req, res, req.user.name, password, pass_hash, wrong);
    // Nothing is awaited from here to the delete. The role is asked again, after the hash.
    if (userById(db, req.user.id)?.role === "admin") throw new HttpError(409, ADMIN_STAYS);
    const answer = deleteAccount(req.user.id);
    signOutBrowser(req, res);
    res.json(answer);
  }));
}
