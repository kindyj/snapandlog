// Signing in through a provider: Google on the website, and Sign in with Apple and Sign in with Google in
// the iPhone app (issues #51 and #351). createApp adds each part to its one router stack by calling its
// register function where its routes were registered, so the order is as it was:
//   - registerGoogleWebsite, in the ordered part before the sign-in check: /auth/google, linking and
//     deleting with Google, the way back from Google, and the second half of its sign-up (GET and POST
//     /api/signup), with the helpers only they use (the flow cookie, the address Google sends people back
//     to, the word for the page on the way back, the throttle's check of the visitor, reading the flow);
//   - registerAppleSignedOut and registerGoogleAppSignedOut, there too: each one's nonce, sign-in and
//     second half of its sign-up, for the iPhone app;
//   - registerGoogleUnlink, among the signed-in routes: DELETE /api/me/google, for the page and the app;
//   - registerAppleSignedIn and registerGoogleAppSignedIn, there too: deleting an account with Apple, and
//     linking Google and deleting an account with it, from the iPhone app.
// Each is called at every start; the `if` on a switch (google, apple or googleApp) came here with the
// routes under it, unchanged (GET and POST /api/signup and DELETE /api/me/google are under none).
// These stay in server/app.js and come in ctx: the sign-up cookie (SIGNUP_COOKIE) and
// its clearing, which signing out uses too; the sweep of half-finished sign-ups and its timer; finding
// one (findPending) and finishing it (finishSignup), which the three providers share; each app
// provider's check that a request is the app's, its nonces (made at their place in start-up) and its
// check of a token, which its two halves share; deleting an account, signing out, and the throttle.
// server/google.js and server/apple.js are still the only files that talk to Google and Apple, which
// these routes reach only through ctx. Nothing at module level here keeps state: the module is
// evaluated once, and every app a process builds shares it.
import { HttpError } from "./app-helpers.js";
import { currentUser, randomToken, readCookie, safeEqual, sessionMark, setCookie, sha, startSession, userById } from "./auth.js";
import { GoogleError } from "./google.js";
import { clientAddress } from "./throttle.js";

/**
 * Blanks the address on a linked Google account's row, at its sign-in. The app keeps no Google address
 * (openDb blanks those kept before); this clears one written by the code before this during a deploy's
 * overlap, when the two run side by side.
 */
function forgetGoogleEmail(db, subject) {
  db.prepare("UPDATE identities SET email = '' WHERE provider = 'google' AND subject = ? AND email != ''").run(subject);
}

/**
 * Adds the website's Google routes, before the sign-in check, to `app`. `ctx` is createApp's, described where
 * it is built in server/app.js.
 */
export function registerGoogleWebsite(app, {
  SIGNUP_COOKIE, SIGNUP_PATH, SIGNUP_SECONDS, checkThrottle, db, deleteAccount, findPending, finishSignup, fromThisSite, google, jsonOnly,
  keptGoogle, limits, publicUrl, seconds, secureCookies, signOutBrowser, smallBody, throttle,
}) {
  // ---------- sign-in with Google ----------
  //
  // The person is sent to Google and comes back to /auth/google/callback with a code, which
  // google.identify turns into who they are. What happens next depends on who that is:
  //   - a Google account already linked to one of ours: they are signed in to it;
  //   - a Google account nobody has linked: they still owe a name and the invite code, so
  //     they are kept in pending_signups and the page asks for both (POST /api/signup);
  //   - a signed-in person who asked to link it (from Settings): it is linked to them.
  // An account is found by Google's own id for the person, never by an email address. An
  // existing account is never joined to a Google account because the two share an email.
  //
  // These are pages the browser visits, not API calls, so each ends by sending the browser
  // back to the app with a short word (?auth=...) that the page turns into a message.

  // The flow cookie is named, set and cleared as the sign-up cookie is, for the same reasons (SIGNUP_COOKIE
  // and clearSignupCookie in server/app.js).
  const FLOW_COOKIE = secureCookies ? "__Host-oauth" : "oauth";
  const FLOW_PATH = secureCookies ? "/" : "/auth/google";
  const FLOW_SECONDS = 10 * 60;
  const redirectUri = `${publicUrl}/auth/google/callback`;
  function clearFlowCookie(res) {
    setCookie(res, FLOW_COOKIE, "", { maxAge: 0, path: FLOW_PATH, secure: secureCookies });
    if (secureCookies) setCookie(res, "oauth", "", { maxAge: 0, path: "/auth/google", secure: true });
  }
  const backToApp = (res, word) => res.redirect(303, word ? `/?auth=${word}` : "/");

  /**
   * The visitor's throttle key, or null when their address has failed too often lately (see
   * checkThrottle in server/app.js). These routes are pages, so a refusal is a word on the way back, not a 429.
   */
  function googleVisitor(req) {
    const { key } = clientAddress(req);
    return throttle.addressBlocked(key) ? null : key;
  }

  // One sign-in in progress is three secrets kept in a cookie on the person's own browser.
  // `state` proves the reply from Google belongs to the browser that asked; `nonce` ties
  // Google's ID token to this one sign-in; `verifier` is the PKCE secret.
  //
  // `link` is false for a sign-in. For a link it is the mark of the session that asked for
  // it, and the link happens only if the browser still holds that session when it comes
  // back. The cookie is not signed, so without the mark anyone able to plant a cookie on a
  // signed-in person's browser (on open Wi-Fi, say) could plant a sign-in of their own
  // marked as a link, and their Google account would be linked to that person's account.
  // They cannot know the mark, because they do not have the person's session.
  //
  // `del` is the same kind of mark, for a deletion confirmed with Google: the account is
  // deleted only if the browser still holds the session that asked.
  function beginGoogle(req, res, link, del = false) {
    // A visitor the throttle has already shut out is told now, not after choosing an account at
    // Google. A deletion has a word of its own, so the page says it on the delete card.
    if (!googleVisitor(req)) return backToApp(res, del ? "toomanydelete" : "toomany");
    const flow = { state: randomToken(), nonce: randomToken(), verifier: randomToken(), link, del };
    setCookie(res, FLOW_COOKIE, Buffer.from(JSON.stringify(flow)).toString("base64url"), {
      maxAge: FLOW_SECONDS, path: FLOW_PATH, secure: secureCookies,
    });
    res.set("Cache-Control", "no-store").redirect(303, google.authUrl({ ...flow, redirectUri }));
  }
  function readFlow(req) {
    try {
      const flow = JSON.parse(Buffer.from(readCookie(req, FLOW_COOKIE) ?? "", "base64url").toString("utf8"));
      const ok = ["state", "nonce", "verifier"].every((k) => typeof flow[k] === "string" && flow[k].length >= 20);
      return ok ? flow : null;
    } catch {
      return null;
    }
  }

  if (google) {
    app.get("/auth/google", (req, res) => beginGoogle(req, res, false));

    // Linking starts from a form on the Settings screen. It is a POST so that another site
    // cannot start it: the session cookie is SameSite=Lax, which a cross-site POST does not
    // carry. A request the browser marks as cross-site is refused besides (issue #111), as
    // for deleting, so the cookie rule is not the only thing in the way.
    app.post("/auth/google/link", (req, res) => {
      if (!fromThisSite(req)) return backToApp(res, "linkothersite");
      if (!currentUser(db, req, secureCookies)) return backToApp(res, "signin");
      beginGoogle(req, res, sessionMark(req, secureCookies));
    });

    // Deleting an account that has only Google, from a form on the Settings screen: a POST for
    // the same reason as linking. A password account confirms with its password instead. Going
    // to Google and back is the whole confirmation, so another site must not be able to start
    // it: besides SameSite=Lax, a request the browser marks as cross-site is refused here.
    app.post("/auth/google/delete", (req, res) => {
      if (!fromThisSite(req)) return backToApp(res, "othersite");
      const user = currentUser(db, req, secureCookies);
      if (!user) return backToApp(res, "notdeleted");
      if (user.role === "admin") return backToApp(res, "admin");
      if (user.has_password) return backToApp(res, "usepassword");
      beginGoogle(req, res, false, sessionMark(req, secureCookies));
    });

    app.get("/auth/google/callback", async (req, res) => {
      res.set("Cache-Control", "no-store");
      const flow = readFlow(req);
      clearFlowCookie(res);
      // Anyone can hold a cookie and a state that match (written by hand, or handed out by
      // /auth/google, which signing the cookie would not change), and have the server carry
      // any code they like to Google's token endpoint with the client secret. So a code Google
      // does not vouch for counts against the visitor like a wrong password (issue #81), and
      // one address gets at most ten in 15 minutes. A state that does not match is not
      // counted: it never reaches Google, and only a real person with an old tab sends one.
      // So another site cannot get its visitors counted by making their browsers load this
      // address: an image or a frame carries no flow cookie (SameSite=Lax), and a page cannot
      // know the state of a real one, which lives in an HttpOnly cookie and the address to Google.
      const visitor = googleVisitor(req);
      if (!visitor) return backToApp(res, flow?.del ? "toomanydelete" : "toomany");
      const { state, code } = req.query;
      if (!flow || typeof state !== "string" || !safeEqual(state, flow.state)) return backToApp(res, "expired");
      if (typeof code !== "string" || !code) return backToApp(res, "cancelled");

      let who;
      // Counted before Google is asked, so a burst sent at once cannot all pass the check above
      // before any of it is counted. Taken back once Google vouches for the person, or when the
      // failure was Google's own (down, too slow, its keys unreadable): no made-up code causes
      // one, and a Google outage must not also shut people out of signing in with a password.
      throttle.addressFailed(visitor);
      try {
        who = await google.identify({ code, verifier: flow.verifier, nonce: flow.nonce, redirectUri });
      } catch (err) {
        if (err instanceof GoogleError && err.outage) throttle.addressForgiven(visitor);
        console.error(`Google sign-in failed: ${err.message}`);
        return backToApp(res, "failed");
      }
      throttle.addressForgiven(visitor);
      // Nothing is awaited from here. Google's id as the database keeps it; null while sign-in with
      // Google cannot tell anyone's own account from a new one (keptGoogle in server/app.js).
      who = keptGoogle(who);
      if (!who) return backToApp(res, "unavailable");
      const owner = db
        .prepare("SELECT user_id FROM identities WHERE provider = 'google' AND subject = ?")
        .get(who.subject);

      if (flow.del) {
        // Deleted only for the account this browser is signed in to, still in the session that
        // asked, and only when the Google account that came back is the one linked to it.
        const user = currentUser(db, req, secureCookies);
        if (!user || typeof flow.del !== "string" || !safeEqual(flow.del, sessionMark(req, secureCookies))) return backToApp(res, "notdeleted");
        if (user.role === "admin") return backToApp(res, "admin");
        if (user.has_password) return backToApp(res, "usepassword");
        if (owner?.user_id !== user.id) return backToApp(res, "wrongaccount");
        // No test of how recently the person signed in to Google: Google cannot be asked to
        // make them sign in again, and says when they last did only for a verified app with
        // "Session age claims" on. So this proves the browser is signed in to the linked Google
        // account, which is as strong as signing in to this app with it.
        const answer = deleteAccount(user.id);
        signOutBrowser(req, res);
        return backToApp(res, answer.apple_by_hand ? "deletedapple" : "deleted");
      }

      if (flow.link) {
        // Linked to whoever this browser is signed in as, and nobody the cookie could name.
        const user = currentUser(db, req, secureCookies);
        if (!user) return backToApp(res, "signin");
        if (typeof flow.link !== "string" || !safeEqual(flow.link, sessionMark(req, secureCookies))) return backToApp(res, "expired");
        if (owner) return backToApp(res, owner.user_id === user.id ? "linked" : "taken");
        if (user.google_email != null) return backToApp(res, "already");
        db.prepare("INSERT INTO identities (provider, subject, user_id) VALUES ('google', ?, ?)").run(who.subject, user.id);
        return backToApp(res, "linked");
      }

      if (owner) {
        forgetGoogleEmail(db, who.subject);
        startSession(db, res, owner.user_id, secureCookies, limits.sessions);
        return backToApp(res, "");
      }

      // No address: only Google's id and the name it gave, the suggestion for the account's name.
      const token = randomToken();
      db.prepare(
        "INSERT INTO pending_signups (token_hash, provider, subject, name, expires_at) VALUES (?, 'google', ?, ?, ?)",
      ).run(sha(token), who.subject, who.name.slice(0, 30), seconds() + SIGNUP_SECONDS);
      setCookie(res, SIGNUP_COOKIE, token, { maxAge: SIGNUP_SECONDS, path: SIGNUP_PATH, secure: secureCookies });
      backToApp(res, "signup");
    });
  }

  function pendingSignup(req) {
    const row = findPending(readCookie(req, SIGNUP_COOKIE), "google");
    if (!row) throw new HttpError(410, "That took too long. Sign in with Google again.");
    return row;
  }

  // Who is part-way through signing up, so the page can suggest a name. `email` is always "": Google's
  // address is not kept.
  app.get("/api/signup", (req, res) => {
    const { provider, name } = pendingSignup(req);
    res.json({ provider, email: "", name });
  });

  // The second half of signing up through Google, on the page.
  app.post("/api/signup", jsonOnly, smallBody, (req, res) => {
    const address = checkThrottle(req);
    finishSignup(req, res, pendingSignup(req), address);
  });
}

/** Adds Sign in with Apple's routes before the sign-in check to `app`. `ctx` is createApp's, described in server/app.js. */
export function registerAppleSignedOut(app, {
  SIGNUP_SECONDS, appOnly, apple, appleIdentity, appleNonces, appleRefreshToken, checkThrottle, db, findPending, finishSignup, jsonOnly, limits, publicUser,
  seconds, secureCookies, smallBody,
}) {
  if (apple) {
    // A nonce for a sign-in. Nothing is stored and no body is read. A visitor the throttle has shut
    // out is told now, before Apple's sheet, as /auth/google does.
    app.post("/api/apple/nonce", appOnly, (req, res) => {
      checkThrottle(req);
      res.json({ nonce: appleNonces.issue("signin"), expires_in: appleNonces.seconds });
    });

    // { identity_token, nonce, name?, authorization_code? }. The code, which an older app does not
    // send, becomes the refresh token that is revoked when the account is deleted. `name` is the given name Apple handed the app at the first
    // authorization (it is not in the token); it is kept only as the suggestion for the sign-up's name.
    app.post("/api/apple/signin", appOnly, jsonOnly, smallBody, async (req, res) => {
      const address = checkThrottle(req);
      const who = await appleIdentity(req, address, "signin", "");
      const refreshToken = await appleRefreshToken(req.body?.authorization_code, who.subject);
      // Nothing is awaited from here.
      const owner = db.prepare("SELECT user_id FROM identities WHERE provider = 'apple' AND subject = ?").get(who.subject);
      if (owner) {
        // Kept to show which Apple account is linked. A token with no address leaves the one kept.
        if (who.email) db.prepare("UPDATE identities SET email = ? WHERE provider = 'apple' AND subject = ?").run(who.email, who.subject);
        // The newest one: an earlier one stops working when the person takes the app off their Apple account.
        if (refreshToken) db.prepare("UPDATE identities SET refresh_token = ? WHERE provider = 'apple' AND subject = ?").run(refreshToken, who.subject);
        const token = startSession(db, res, owner.user_id, secureCookies, limits.sessions);
        return res.json({ user: publicUser(userById(db, owner.user_id)), token });
      }
      const signupToken = randomToken();
      const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 30) : "";
      db.prepare(
        "INSERT INTO pending_signups (token_hash, provider, subject, email, name, expires_at, refresh_token) VALUES (?, 'apple', ?, ?, ?, ?, ?)",
      ).run(sha(signupToken), who.subject, who.email, name, seconds() + SIGNUP_SECONDS, refreshToken);
      res.json({ needs_signup: true, signup_token: signupToken, email: who.email, name, expires_in: SIGNUP_SECONDS });
    });

    // The second half: { signup_token, name?, adult, health_consent, consent_version, familyCode?, tag? }.
    // The name may be left out or empty, and is then made up (#336): Apple gives the app a name only
    // at its first sign-in to this app, so asking for one would block anyone who signed in before.
    app.post("/api/apple/signup", appOnly, jsonOnly, smallBody, (req, res) => {
      const address = checkThrottle(req);
      const pending = findPending(typeof req.body?.signup_token === "string" ? req.body.signup_token : "", "apple");
      if (!pending) throw new HttpError(410, "That took too long. Sign in with Apple again.");
      finishSignup(req, res, pending, address, { nameOptional: true });
    });
  }
}

/** Adds the app's Google routes before the sign-in check to `app`. `ctx` is createApp's, described in server/app.js. */
export function registerGoogleAppSignedOut(app, {
  SIGNUP_SECONDS, checkThrottle, db, findPending, finishSignup, googleApp, googleAppIdentity, googleAppOnly, googleNonces, jsonOnly, limits,
  publicUser, seconds, secureCookies, smallBody,
}) {
  if (googleApp) {
    // A nonce for a sign-in. Nothing is stored and no body is read. A visitor the throttle has shut
    // out is told now, before Google's page, as /auth/google does.
    app.post("/api/google/nonce", googleAppOnly, (req, res) => {
      checkThrottle(req);
      res.json({ nonce: googleNonces.issue("signin"), expires_in: googleNonces.seconds });
    });

    // { id_token, nonce }. The suggested name comes from the token, as on the website. An app that asks
    // Google for the address gets it in the token too; it is not kept, and `email` is always "".
    app.post("/api/google/signin", googleAppOnly, jsonOnly, smallBody, async (req, res) => {
      const address = checkThrottle(req);
      const who = await googleAppIdentity(req, address, "signin", "");
      // Nothing is awaited from here.
      const owner = db.prepare("SELECT user_id FROM identities WHERE provider = 'google' AND subject = ?").get(who.subject);
      if (owner) {
        forgetGoogleEmail(db, who.subject);
        const token = startSession(db, res, owner.user_id, secureCookies, limits.sessions);
        return res.json({ user: publicUser(userById(db, owner.user_id)), token });
      }
      const signupToken = randomToken();
      const name = who.name.slice(0, 30);
      db.prepare(
        "INSERT INTO pending_signups (token_hash, provider, subject, name, expires_at) VALUES (?, 'google', ?, ?, ?)",
      ).run(sha(signupToken), who.subject, name, seconds() + SIGNUP_SECONDS);
      res.json({ needs_signup: true, signup_token: signupToken, email: "", name, expires_in: SIGNUP_SECONDS });
    });

    // The second half: { signup_token, name, adult, health_consent, consent_version, familyCode?, tag? }.
    app.post("/api/google/signup", googleAppOnly, jsonOnly, smallBody, (req, res) => {
      const address = checkThrottle(req);
      const pending = findPending(typeof req.body?.signup_token === "string" ? req.body.signup_token : "", "google");
      if (!pending) throw new HttpError(410, "That took too long. Sign in with Google again.");
      finishSignup(req, res, pending, address);
    });
  }
}

/** Adds DELETE /api/me/google, a signed-in route, to `app`. `ctx` is createApp's, described in server/app.js. */
export function registerGoogleUnlink(app, {
  db, hasWayInBesidesGoogle, publicUser,
}) {
  // Unlinks the person's Google account. Refused when that would leave no way in that works now: no
  // password, and no Apple account while Apple sign-in is on (#51, #337; an account with Apple then
  // signs in only in the iPhone app). An account with no Google account linked has nothing to unlink:
  // it is answered as it is, before that check, which would otherwise tell it that Google is its only
  // way in.
  app.delete("/api/me/google", (req, res) => {
    if (req.user.google_email == null) return res.json({ user: publicUser(req.user) });
    if (!hasWayInBesidesGoogle(req.user)) {
      throw new HttpError(
        409,
        req.user.apple_email == null
          ? "Google is the only way into this account, so it cannot be unlinked."
          : "Sign in with Apple is switched off, so Google is the only way into this account and it cannot be unlinked.",
      );
    }
    db.prepare("DELETE FROM identities WHERE user_id = ? AND provider = 'google'").run(req.user.id);
    res.json({ user: publicUser(userById(db, req.user.id)) });
  });
}

/** Adds the signed-in Apple routes to `app`. `ctx` is createApp's, described in server/app.js. */
export function registerAppleSignedIn(app, {
  ADMIN_STAYS, appOnly, apple, appleIdentity, appleNonces, checkThrottle, db, deleteAccount, jsonOnly, secureCookies, signOutBrowser,
}) {
  // Deleting an account that has no password and a linked Apple account, from the iPhone app (#51):
  // confirmed by a fresh Apple sign-in to that same Apple account. What the Google deletion proves
  // (the person can sign in to the linked account at the provider now, in the session that asked),
  // with a nonce bound to the session's mark in place of the flow cookie's `del`. The app asks for
  // the nonce, has Apple's sheet sign the person in again with nonceClaim(nonce), and sends
  // { identity_token, nonce, authorization_code? }. The code lets Apple be told, whatever was kept at
  // sign-in. A password account confirms with its password (DELETE /api/me).
  if (apple) {
    app.post("/api/me/delete/apple/nonce", appOnly, (req, res) => {
      checkThrottle(req);
      res.json({ nonce: appleNonces.issue("delete", sessionMark(req, secureCookies)), expires_in: appleNonces.seconds });
    });
    app.post("/api/me/delete/apple", appOnly, jsonOnly, async (req, res) => {
      if (req.user.role === "admin") throw new HttpError(409, ADMIN_STAYS);
      if (req.user.has_password) throw new HttpError(409, "This account has a password. Confirm with your password instead.");
      const linked = db.prepare("SELECT subject FROM identities WHERE user_id = ? AND provider = 'apple'").get(req.user.id);
      if (!linked) throw new HttpError(409, "This account has no Apple account linked to it.");
      const address = checkThrottle(req);
      const who = await appleIdentity(req, address, "delete", sessionMark(req, secureCookies));
      // Nothing is awaited from here to the delete. The session, the role and the link are asked
      // again, after Apple's keys may have been fetched.
      const user = currentUser(db, req, secureCookies);
      if (user?.id !== req.user.id) throw new HttpError(401, "Please sign in.");
      if (user.role === "admin") throw new HttpError(409, ADMIN_STAYS);
      const still = db.prepare("SELECT subject FROM identities WHERE user_id = ? AND provider = 'apple'").get(user.id);
      // Another Apple account that signed in fine is not a made-up token: not counted, as for Google.
      if (!still || !safeEqual(still.subject, who.subject)) {
        throw new HttpError(403, "That is not the Apple account linked to this one. Nothing was deleted.", { wrong_account: true });
      }
      const answer = deleteAccount(user.id, req.body?.authorization_code);
      signOutBrowser(req, res);
      res.json(answer);
    });
  }
}

/** Adds the app's signed-in Google routes to `app`. `ctx` is createApp's, described in server/app.js. */
export function registerGoogleAppSignedIn(app, {
  ADMIN_STAYS, checkThrottle, db, deleteAccount, googleApp, googleAppIdentity, googleAppOnly, googleNonces, jsonOnly, publicUser,
  secureCookies, signOutBrowser,
}) {
  // Google from the iPhone app's Settings (#351): linking, and deleting an account that has no
  // password. Each takes a fresh Google sign-in with a nonce bound to the session that asked, as
  // Apple's deletion does; the website does the same through /auth/google/link and /auth/google/delete
  // with its flow cookie. Unlinking is DELETE /api/me/google, above, for the page and the app alike.
  if (googleApp) {
    // A nonce for linking, bound to this session; nothing is stored and no body is read.
    app.post("/api/me/google/nonce", googleAppOnly, (req, res) => {
      checkThrottle(req);
      res.json({ nonce: googleNonces.issue("link", sessionMark(req, secureCookies)), expires_in: googleNonces.seconds });
    });
    // { id_token, nonce }: links that Google account to this one, with the website's rules: a Google
    // account opens at most one account, and an account has at most one Google account.
    app.post("/api/me/google", googleAppOnly, jsonOnly, async (req, res) => {
      const address = checkThrottle(req);
      const who = await googleAppIdentity(req, address, "link", sessionMark(req, secureCookies));
      // Nothing is awaited from here to the insert. The session is asked again, after Google's keys may have been fetched.
      const user = currentUser(db, req, secureCookies);
      if (user?.id !== req.user.id) throw new HttpError(401, "Please sign in.");
      const owner = db.prepare("SELECT user_id FROM identities WHERE provider = 'google' AND subject = ?").get(who.subject);
      // A good sign-in to a Google account that cannot be linked is not a made-up token: not counted.
      if (owner && owner.user_id !== user.id) {
        throw new HttpError(409, "That Google account already opens a different account here, so it was not linked.");
      }
      if (!owner) {
        if (user.google_email != null) throw new HttpError(409, "A Google account is already linked. Unlink it first to link another.");
        db.prepare("INSERT INTO identities (provider, subject, user_id) VALUES ('google', ?, ?)").run(who.subject, user.id);
      }
      res.json({ user: publicUser(userById(db, user.id)) });
    });

    app.post("/api/me/delete/google/nonce", googleAppOnly, (req, res) => {
      checkThrottle(req);
      res.json({ nonce: googleNonces.issue("delete", sessionMark(req, secureCookies)), expires_in: googleNonces.seconds });
    });
    // { id_token, nonce }: deletes an account that has no password and a linked Google account, once
    // the person has signed in again to that same Google account. What /auth/google/delete proves on
    // the website, no more: Google cannot be made to ask for the password again (#112).
    app.post("/api/me/delete/google", googleAppOnly, jsonOnly, async (req, res) => {
      if (req.user.role === "admin") throw new HttpError(409, ADMIN_STAYS);
      if (req.user.has_password) throw new HttpError(409, "This account has a password. Confirm with your password instead.");
      const linked = db.prepare("SELECT subject FROM identities WHERE user_id = ? AND provider = 'google'").get(req.user.id);
      if (!linked) throw new HttpError(409, "This account has no Google account linked to it.");
      const address = checkThrottle(req);
      const who = await googleAppIdentity(req, address, "delete", sessionMark(req, secureCookies));
      // Nothing is awaited from here to the delete. The session, the role and the link are asked
      // again, after Google's keys may have been fetched.
      const user = currentUser(db, req, secureCookies);
      if (user?.id !== req.user.id) throw new HttpError(401, "Please sign in.");
      if (user.role === "admin") throw new HttpError(409, ADMIN_STAYS);
      const still = db.prepare("SELECT subject FROM identities WHERE user_id = ? AND provider = 'google'").get(user.id);
      // Another Google account that signed in fine is not a made-up token: not counted, as on the website.
      if (!still || !safeEqual(still.subject, who.subject)) {
        throw new HttpError(403, "That is not the Google account linked to this one. Nothing was deleted.", { wrong_account: true });
      }
      const answer = deleteAccount(user.id);
      signOutBrowser(req, res);
      res.json(answer);
    });
  }
}
