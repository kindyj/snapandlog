# The front end

The security headers and Content-Security-Policy every response carries, HSTS, how the page's script, stylesheet and vendored files are versioned, and the notice that a new version is available.

## Files

- `test/encoding.test.js` checks that every text file under `public/` (`.js`, `.css`, `.html`, `.webmanifest`) is strict UTF-8. A lone Windows-1252 byte, written by a tool that used the system code page, shows in the browser as a replacement character.

## The home page before the script (kindyj/snapandlog#157)

- `public/index.html` holds the name, what the app does, what a Google sign-in is used for and a link to `/privacy` inside `<div id="app">`. Google's check of the sign-in branding reads the home page for the name and these (https://support.google.com/cloud/answer/13807376, read 2026-12-30).
- `render()` in `public/app.js` replaces everything in `#app`, so the text shows until the app first draws, and stays if the script does not run.
- `test/home-page-name.test.js` holds the name, the sentences and the link, and the manifest's two names.

## Security headers

- Every response carries security headers, set by `securityHeaders` in `server/app.js` (issue #32 finding 5): nosniff, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`, a Permissions-Policy that allows the camera (the barcode scanner) and nothing else, and a Content-Security-Policy that allows nothing.
- Two handlers in `server/front-end-routes.js` loosen the CSP: the static pages' ("The legal pages" below), to a short policy of their own, and the page route, to `pageCsp`:
  - script and style from the site itself;
  - WebAssembly (`'wasm-unsafe-eval'`, for the vendored barcode reader);
  - `data:` and `blob:` images (photo previews, and decoding a photo when `createImageBitmap` cannot);
  - while Google sign-in is on, Google's origin in `form-action` (`GOOGLE_ORIGIN` in `server/google.js`), because "Link a Google account" is a form POST answered with a redirect to Google, and browsers hold the redirect to `form-action`; without it the button does nothing and says nothing;
  - `https://static.cloudflareinsights.com` in `script-src`, Cloudflare's Web Analytics script. Cloudflare adds a `<script>` for it to the page on its way to a browser, and nothing in the repo loads it. Without that host the browser blocks it on every page load and the analytics go dark.
- That source is the host alone, because the script's address is `/beacon.min.js/v<version>`, which a source ending in `/beacon.min.js` does not match.
- The script reports to `/cdn-cgi/rum` on this site, so `connect-src 'self'` covers it. Cloudflare's CSP page also lists `cloudflareinsights.com` for `connect-src`, but the script sends there only when its settings carry no `version`, and the tag Cloudflare adds here carries one (read from the script, and seen posting to the page's own origin in Chromium, 2026-12-01).
- The page route answers `/` and `/index.html`, in any capitals and with or without one more slash at the end, with the page made at start, `no-store`.
  - Another spelling that still leads to the file (`/index%2ehtml`, `//index.html`, `/./index.html`) is not redirected. `express.static` sends `public/index.html` as it is on disk, with `max-age=0` and the policy that allows nothing, so its script and stylesheet are blocked and the app does not start.
- There is no `'unsafe-inline'`, so the page must never have an inline script, a `style` attribute or a `<style>`. `h()` in `public/app.js` sets `style` through `el.style.cssText`, which CSP allows.
- A blocked style attribute fails silently, and the calorie bar then shows full.
- Anything new the page loads (a font, another origin, a worker) needs its directive in `pageCsp`, or it fails with only a console message.
- The tests check the headers and look for inline styles in the source; no test runs a real browser.
- A link from an email (issue #5) carries its one-use token in the fragment, `/#verify=<token>` or `/#reset=<token>`, which a browser never sends to a server or in a `Referer`.
  - `takeMailLink` in `public/app.js` reads it at start, before anything else, and again on `hashchange` (a link opened in a tab already on the app changes only the fragment and does not load the page again).
  - It takes it off the address bar and the tab's history entry (`history.replaceState`), so it is not left on screen, in that entry, or for anything that reads the address later. Whether the browser's own history list keeps the address as it was first opened has not been checked.
  - It then asks whose account the link is for (`lookUpMailLink`, `POST /api/email/link`) and shows "Checking the link…" until the answer names it; Confirm and the new-password form come only after.
  - A 429 (too many wrong links from the network) shows "This link could not be checked just now" and no form; see "Throttles" in `docs/accounts-and-sign-in.md`.
  - Since any other site can open the page with a fragment of its choosing, a token of the wrong shape is never sent (it shows the dead-link message at once), and one link is asked about at most once in a tab, unless the answer was no answer (a 429, or no connection).
  - `Referrer-Policy: same-origin` stays as it is. See `docs/accounts-and-sign-in.md`.
- With `COOKIE_SECURE=1` every response also sends `Strict-Transport-Security: max-age=31536000`, with no `includeSubDomains` and no `preload`, so it binds snapandlog.com alone.
  - A browser that has seen it will not use plain http there for a year, and if the certificate ever lapsed, visitors could not click past the warning.
  - Before the app sent it, the live site sent no HSTS at all, so Cloudflare's own HSTS setting was off; keep it off, so there is one source.

## Versioned files and the new-version notice

- The page's script, stylesheet and the two vendored barcode files are kept by address, so a deploy cannot leave a browser on old code (issue #137).
  - The reason: Cloudflare's Browser Cache TTL, whose documented default is 4 hours, replaces an origin `Cache-Control` shorter than it. Before #137 `/app.js` reached browsers as `public, max-age=14400` through Cloudflare (read from the live site 2026-12-01: `cf-cache-status` EXPIRED or MISS) although the origin sent express.static's default `max-age=0`.
  - `.js`, `.css` and `.png` are on Cloudflare's default list of cached extensions, and `.wasm` and `.webmanifest` are not (live: both `cf-cache-status: DYNAMIC`, `max-age=0`). The dashboard setting itself was not read.
- `frontEnd()` in `server/app.js` reads `app.js`, `style.css`, `vendor/barcode-detector.js` and `vendor/zxing_reader.wasm` once at start, tags each by its bytes (`photoTag`, the photo scheme) and keeps the bytes in memory (about 1.1 MB at 2026-12-01).
- The page carries `app.js?v=<tag>` and `style.css?v=<tag>`, and three `<meta>` tags (`front-end-version`, `vendor-barcode-v`, `vendor-wasm-v`) that `app.js` reads to put `?v=` on the two vendored files' addresses. Only server-made base64url tags are written into the page.
- A handler in `server/front-end-routes.js`, not `express.static`, sends those four files from the bytes in memory, so what is marked immutable is always the bytes its tag names, whatever is on disk later (a deploy puts new files in `site/wwwroot` while the old process still runs; a rollback; a hand edit).
- An address whose `v` is that file's tag is `public, max-age=31536000, immutable`. The bare address or any other `v` (an old page after a deploy, a new one reaching a rolled-back server, a repeated or array `v`) gets the same bytes as `no-cache`, status 200, never a 404.
- The `ETag` is the tag (strong), so a revalidation is a 304; HEAD works; a `Range` header is ignored and the whole file answered with 200, so no partial answer is marked immutable.
- Another spelling of the address (`/app%2ejs`, `//app.js`, `/vendor//x.js`, and dot segments, #150: `/./app.js`, `/vendor/%2e%2e/app.js`) is redirected (308) to the plain one, query kept, so it does not reach `express.static` and its default headers. It is resolved with `path.posix.normalize`, and only a result that is one of the four names is redirected, so the target is never off-site.
  - Capitals are not redirected: `/APP.JS` goes on to `express.static`. On Windows, whose file system ignores capitals, that sends the file from disk with `max-age=0`; a file system that tells them apart has no such file, and the answer is a 404.
- The security headers come from the earlier middleware and are unchanged. A query string does not change `script-src 'self'`.
- `test/api.test.js` edits all four files on disk after start (in a copy of `public/`, through `publicRoot`) and checks the bytes sent are still the ones at start.
- Not versioned, on purpose: the icons, `manifest.webmanifest`, `google-g.svg`, `licenses.html`, the three legal pages, the support page and `legal.css` keep `max-age=0` with an ETag. They change rarely, nothing breaks if a phone keeps one for 4 hours, and the page names them without a version.
- The vendored files change only when replaced (`.github/vendored.json`), and are versioned because a new reader with an old copy of its wasm would not load.
- Cloudflare, from its documentation (nothing here was tried through Cloudflare):
  - a response whose `Cache-Control` is `no-cache`, `no-store`, `private` or `max-age=0` is not cached at the edge;
  - the default cache key includes the query string, so `app.js?v=<tag>` is its own entry and a deploy changes the address;
  - because the immutable answer is always the bytes its tag names, a deploy needs no purge: nothing at the edge can hold other bytes under a tag;
  - Browser Cache TTL (default 4 hours) is documented to override an origin `Cache-Control` that is shorter than it, and to apply when the origin sends none; a one-year `max-age` is longer, so it stands.
  - Not documented: whether it also rewrites `no-cache`. That could bite in two places: a new page reaching an old server during a rollback (its `?v=<new>` address answers `no-cache` with old bytes and might be kept 4 hours in the browser under it), and the icons and manifest, which sit at 4 hours today. No page this build sends asks for a bare address.
  - Setting Browser Cache TTL to "Respect Existing Headers" would remove the doubt; only Josh can (issue filed).
- Every `/api` answer, errors included, carries `X-Front-End-Version` (a tag of the four tags).
  - `api()` in `public/app.js` compares it with the `front-end-version` meta the page was loaded with, and on a difference puts "A new version is available. Reload." above the app, once, with a Reload button.
  - It never reloads by itself, since that could lose a meal being typed, and it does not re-render, so nothing being typed is touched. A tab left open across a deploy shows it on its next API call.
  - It shows after any deploy that changes one of the four files (wording or style only, too), and not after a server-only deploy. That is on purpose, and separate from the commit hash at `/api/version` for the deploy script, which changes on every deploy and must not nag open tabs.
  - Seen in headless Chromium against a local server (2026-12-01): versioned addresses with no policy violation, the notice once after a restart on a changed `app.js`, gone after a reload (evidence: `docs/history/front-end.md`). Not seen: the barcode scanner with a camera, and an iPhone.
- The page also asks when it comes back to the front (issue #211), because a screen that makes no API call, such as the scanner before a code is looked up, would never hear of a deploy.
  - `makeVersionWatch` in `public/app.js` listens for `visibilitychange` (to visible) and `pageshow` (which also fires for a page restored from the back-forward cache) and asks `GET /api/version` with `cache: "no-store"` and no cookies.
  - That route needs no sign-in (so the sign-in screen is checked too) and sits before the sign-in check and before every throttle (nothing in it reads or counts toward the sign-in or sign-up throttle).
  - It is `no-store`, so Cloudflare does not keep it (its documented rule for `no-store`; not tried through Cloudflare), and carries `X-Front-End-Version` like every `/api` answer.
  - The notice is the same one, put up by the same function as `api()`'s, once.
  - The first check is 5 minutes after the page loaded and then at most once every 5 minutes (`Date.now`).
  - After a request that fails (offline, or cut off at 10 seconds) the next return may ask again after 30 seconds. After an answer that is not a 200, or has no header (401, 403, 5xx), it waits the interval.
  - No answer changes the screen or signs anyone out; nothing is shown for a failure. Once the notice is up the page asks no more.
  - A check is cut off after 10 seconds (an `AbortController` with a timer that exists only while the request is out), and that counts as a failure: silent, retried after 30 seconds. `AbortSignal.timeout` was not used because older phones lack it, and the app declares no browser floor of its own, so this works in any browser that has `fetch`.
  - The watch does not rely on that alone: a check that has been out for more than 10 seconds by the page's own clock (a phone suspended mid-request, a half-open socket) is given up on, and the next return starts a new one, so one that never settles cannot stop every later check.
  - A clock set back (so that now is earlier than the last ask) counts the wait as over, instead of stopping checks until it catches up.
  - There is no timer: while the page is hidden nothing runs, so an idle open tab costs the server nothing, and a tab that is shown costs one tiny request (a one-field JSON body plus headers) per return to the front per 5 minutes.
  - A timer while visible was left out: the scanner on a phone with the screen on can stay visible for hours, but a phone that auto-locks makes the page hidden, and switching to another app and back is the case #211 is about. A timer would add traffic from every open tab, all day, for a person who is watching the screen and can reload by hand.
  - `test/stale-page.test.js` runs the page's logic with a controlled clock, and the request against the real server signed out.
  - Seen in headless Chromium against a local server on the scanner screen (2026-12-02): no request on a return inside 5 minutes, one request and the notice once after 6 (evidence: `docs/history/front-end.md`).
  - Not checked: an installed home-screen app on iOS or Android. Whether such an app fires `visibilitychange` when switched back to is the web platform's documented behaviour for pages (the Page Visibility API), but how iOS treats a home-screen web app that is suspended and resumed was not tried; if it does not fire, the notice still comes at the next API call.
- What a browser keeps after sign-out (issue #235). Every `/api` answer is `Cache-Control: no-store`, set by the middleware that sets `X-Front-End-Version`, so meals, weigh-ins and the like are not written to a browser's cache (errors and 404s too).
  - A route that wants more sets its own header over it, and only a meal's photo does: `GET /api/meals/:id/thumb?v=<tag>` stays `private, max-age=31536000, immutable` (so signed in, a photo is still kept for a year); without the tag it is `private, no-cache`. The export keeps its own `no-store`.
  - Every response that signs this browser out or deletes the account also sends `Clear-Site-Data: "cache"` (`clearBrowserCache` in `server/app.js`). `signOutBrowser` calls it, which covers `POST /api/logout`, `DELETE /api/me` and the Google deletion's callback redirect, and `POST /api/logout/all` calls it too.
  - It is never sent to a request from the iPhone app (`fromApp`, #281). The app empties its own photo cache instead, at sign-out, at sign-in and when a 401 says its sign-in has ended (`forgetAccount` in `ios/SnapAndLog/App/AppModel.swift`), because the server does not ask it to.
  - A refused deletion (wrong password) does not send it, as the person is still signed in.
  - Only the `"cache"` type: cookies end by their own `Set-Cookie`, and `"storage"` is left out because localStorage holds only `weightUnit` (a display choice) and `adTag` (an ad tag, removed at sign-up), neither of them account data, and the app stores no theme there.
  - A browser signed out without asking (signed out everywhere from another device, the account deleted elsewhere, the 51st-session eviction) gets it on its next call (issue #239).
  - A sign-in that simply runs out after its 30 days is covered too (issue #241). `startSession` in `server/auth.js` gives the session cookie the same `Max-Age` as the session's life, so the browser stops sending it as the session ends. It also sets a marker, `__Host-was-in=1` (bare `was-in` over http), with a `Max-Age` of 395 days: the 30 days plus the year a browser may keep a photo (`PHOTO_CACHE_SECONDS`, shared with the photo route). The marker's value is the same for everyone and signs nobody in. On the next call the 401 below finds the marker (`hadSession`), sends `Clear-Site-Data` and clears it (alone, if no session cookie came), so the call after carries nothing and gets nothing. Its attributes and removal are in `docs/accounts-and-sign-in.md`.
  - A browser signed in before the marker existed is given it on the answer to a signed-in call that carried none (the `/api` check, `setSeenCookie`). A request that carries it, or comes from the app, gets nothing; requests already under way together from a browser that sent none can each be given it.
  - Not covered: a browser whose cookies were cleared by hand; one that makes no call for more than 395 days after the marker was set; and one already signed in before the marker existed that makes no signed-in call before its sign-in ends.
  - The check: the `/api` check in `server/app.js` that answers 401 "Please sign in." sends `Clear-Site-Data` only when the request carried a session cookie (under the name this site reads: `__Host-sid` over https) that names no live session, or the marker above with no live session. For a dead session cookie it also sends a `Set-Cookie` that clears that cookie and the marker; for a request that carried only the marker, a `Set-Cookie` that clears only the marker, so a late answer cannot delete the session cookie of a sign-in made since.
  - A cookie whose value never named any session, a forged or malformed one, counts the same as one that ended. A live session never gets it.
  - A request with neither a session cookie nor the marker gets neither, a cross-site request cannot make a browser send a cookie it does not hold, and with the cookies cleared the next call carries none, so a browser is asked once and not in a loop.
  - Every route behind that check behaves the same, the photo's included.
  - Not covered: a 401 made inside a route after the check passed (an account deleted while a body was arriving) sends neither, and the next call does; a bare `sid` over https is not read, so it gets neither; browsers that ignore the header (below); and the open tab in Chrome may still show photos until it is reloaded (crbug 364634040), which the app does not reload.
  - Tested through the routes in `test/session.test.js`.
  - Seen working only outside the app: in Chromium (Chrome 158) against a throwaway local Node server, 2026-12-03, a 401 carrying `Clear-Site-Data: "cache"` cleared responses cached for a year, which a plain 401 did not (evidence: `docs/history/front-end.md`).
  - Not tried: Safari and Firefox, anything through Cloudflare on the live site, and the app itself.
  - By Chrome's documented hangs (in the table below), a browser whose session ended may stall for some seconds on its first `/api/me` at page load, once per dead session.
  - The W3C spec does not say whether a redirect (the Google deletion's 303) or an error response is processed; the Google deletion path is tested only for the header being sent.
  - Not tested in any real browser: that a photo is gone from the cache afterwards in Chrome, Firefox or Safari.
  - A browser older than those in the table below, and Firefox 94 to 137, ignore it, which is why the API's `no-store` stands on its own and a photo already cached there stays until the cache is cleared by hand.
  - Which browsers honour it, from MDN's page for the header and its compatibility data (read 2026-12-03): over https (or localhost) only, and:

| Browser and versions | What MDN says |
| --- | --- |
| Chrome, Edge and Opera, from 61 | Supported. In Chrome the `"cache"` type is marked partial in every version that has it, and 63 and 64 have no entry for it (read again 2026-12-03). |
| Chrome 61 and 62 | `"cache"`: "may prevent a page from fully loading" (crbug 41343050), and hangs of some seconds (crbug 40233601). |
| Chrome 65 to 126 | `"cache"`: the hangs. |
| Chrome 127 and later | `"cache"`: the hangs, and "some requests may still come from cache unless the tab is reloaded or the page opens in a new tab" (crbug 364634040). |
| Firefox, from 63 | Supported; the `"cache"` type was removed from 94 to 137 and is back in 138 and later. |
| Safari 17 and later (iOS Safari the same) | Supported; the `"cache"` type is plain. |

- Under `npm start`, the page and the four versioned files are read, and the files' tags worked out, once, at start. An edit to one of them after that is not served at its usual address until a restart.
  - Every other file in `public/` (the static pages, the icons, `manifest.webmanifest`, `legal.css`, the licence texts in `vendor/`) is served from disk, so an edit to it is sent on the next request, without a restart.
  - So is `public/index.html` at a spelling that goes on to `express.static`, such as `/index%2ehtml` ("Security headers" above).
  - Under `npm run dev` only (`npm_lifecycle_event` is `dev` and the site is not a real one; `npm start`, which Azure runs, never), `frontEndFromDisk` reads the four files and the page from disk on every request and answers the four `no-cache` (the page is `no-store` either way), so edit and refresh works.
  - The immutable answer is never given then, and `X-Front-End-Version` is worked out from the files on each request too, so an edit shows no false "new version" notice (issue #150).
  - The condition is `frontEndFromDiskOn` in `server/app.js`, tested, including that it is off on a real site.

## The sign-up boxes and the consent screen (issues #114, #260 and #65)

- Both sign-up screens draw the two boxes with `signupBoxes` in `public/app.js`, and so does "Before you go on" for an account whose newest consent is not to the wording in force (`viewConsent`, drawn by `render()` in place of every view but Settings while `needs_consent` is true; the tabs stay).
- "Before you go on" can come up in the middle of something, as `api()` asks for the account again after each AI use. It stands in front of the view and never takes its place: `state.view` and what the view holds stay, and agreeing shows them again. `goTab` keeps the view in `state.behindConsent` while Settings is open past it, and leads Today and Weight back to it, whether the consent is still asked or was agreed to elsewhere in the meantime. `showBehindConsent` shows it once the consent is given: Today and Weight load again and the message kept from before is dropped there. A 409 to agreeing shows the new wording in place (`showNewConsent`), since a reload loses what is not saved. `test/consent-in-front.test.js`.
- The consent's words come from `/api/config` (`consent.text`), never from the page's own copy, and its `version` is sent back.
- Each box is `required`, so the browser itself stops a form with one unticked and nothing is sent; the server checks them too.
- The invite code field is drawn only when `/api/config` says `signup` is not `open`.
- What is ticked is kept in `state.authBoxes`, `state.signup` and `state.consentForm`, each forgotten with the account (`forgetAccountData`).
- `test/open-signup-page.test.js` runs these screens and `render()` cut out of the page, as `test/forget-account.test.js` does.
- `label.agree` in `public/style.css`: the whole line, box and words, is the tap target, at least 44 px tall, words at 16 px (the general `label` size) in the ink colour, the box 24 px with `accent-color` the brand green. The general `input` rule's width, padding and border are undone for it.
- Keep `label.agree` to these boxes. The Weight screen's "Repeats every year" box has its own class, `.yearly` (18 px words, centred); when the two shared a class, each took the other's rule.
- Seen in Chromium driven by Playwright (2026-12-06), against `server/index.js` with `FAKE_AI=1`, `FAKE_GOOGLE=1` and `FAKE_MAIL=1`, once with `OPEN_SIGNUP=1` and once with a `FAMILY_CODE`, at 390x844 and 320x844, light and dark, on both paths and on the consent screen (what was checked: `docs/history/front-end.md`).
- Not seen: Safari, an iPhone, a screen reader. Not seen in a browser either: the 18-or-older box on "Before you go on" and the consent's longer wording, both added after that walk (the same `checkBox` and the same rule; `test/open-signup-page.test.js` checks what the screen draws and sends).

## The legal pages (issue #141)

- The privacy policy, the consumer health data privacy policy and the terms of use are served at `/privacy`, `/health-data` and `/terms`, signed out as well as in. Google's consent screen and TestFlight's external testing need a public privacy policy address, and Washington's My Health My Data Act wants the health policy behind a link of its own.
- The Markdown in `docs/legal/` is the source. `node scripts/legal-pages.mjs` writes `public/privacy.html`, `public/health-data.html` and `public/terms.html` from it, and the pages are committed, as `licenses.html` is.
  - Why committed HTML and not Markdown turned into HTML by the server: the server stays a file sender with nothing new to parse at start, a wording change shows in review as an HTML diff, and `scripts/` is never loaded by the server.
  - The script reads only the Markdown it needs: `#`, `##` and `###` headings, flat `- ` lists, paragraphs, tables, `**bold**`, code spans, `[words](address)` links to a page of the site, an https address or a `mailto:`, and bare https and email addresses, which it links. It escapes the rest, and stops, naming the line, on anything else (a quote, a numbered list, an indented line, raw HTML, an `http:` address), so nothing in a policy is dropped or made into markup by surprise.
  - `test/legal-pages.test.js` fails when a page is not exactly what the script makes from its Markdown: change the Markdown and run the script in the same commit.
  - The same test fails while a `{{TOKEN}}` or a `[JOSH:` note is left in a Markdown file or a page, and the script exits 1 then. No deploy step checks this; the deploy relies on CI being green on main.
- `STATIC_PAGES` in `server/front-end-routes.js` serves them, with `licenses.html`, under their own policy, `default-src 'none'; style-src 'self'; img-src 'self'; frame-ancestors 'none'`, before `express.static`. Another spelling (a trailing slash, `.html`, capitals, a percent-encoded letter) is redirected (308) to the one address, so it does not reach `express.static` and its deny-all policy.
  - Doubled slashes at the start and dot segments are not redirected here, as they are for the versioned files. `//privacy.html` and `/./privacy.html` go on to `express.static`, which sends the file under the deny-all policy, so its stylesheet is blocked; `//privacy` and `/./privacy` are a 404, since no file has that name.
- They load `/style.css` (the bare address, so `no-cache`; see "Versioned files" above), `/legal.css` and `/icon.svg`, and nothing else: no script, so a link is the only thing that moves.
- They are always dark, as `licenses.html` is: `style.css` is dark unless a script says otherwise, and a page with no script cannot read the choice made in Settings ("Dark by default" below).
- Below 640 px a table becomes one card per row, each cell headed by its column's name (`data-label`, written by the script), because the retention and sharing tables are too wide for a phone.
- Linked, each policy on its own link (`legalLinks` in `public/app.js`), from the sign-in screen, both sign-up screens (with a password and with Google), "Before you go on" and Settings; they open in a new tab, so a half-filled form is kept. The consent box's words do not link to the health policy yet: that needs a new `HEALTH_CONSENT` version.
- **The support page** is `/support`, made from `docs/support.md` by the same script, held to it by the same test and served the same way. App Store Connect needs a support address that leads to contact information.
  - `LEGAL_PAGES` in the script is the three legal pages; `SITE_PAGES` is those and the support page, which has no effective date.
  - It gives support@snapandlog.com. A request about a person's data goes to the address in the privacy policy, and the page sends people there for that.
  - It names buttons and cards of the website and the iPhone app ("Forgot password?", "Email address", "Download my data", "Download my photos", "Delete my account"): change it when one is renamed or moves. `test/legal-pages.test.js` checks each name in the code that shows it, in `public/app.js` and in the iPhone app.
  - `legalLinks` links to it wherever it links to the policies.
- Each of the four pages links to the other three at its foot. The iPhone app links to all four on its sign-in screen, "Finish signing up", "Before you go on" and Settings (`LegalLinks`, `docs/ios.md`), in `legalLinks`' words and order; `test/legal-pages.test.js` compares the two.
- Seen in headless Chromium against a local server (2026-12-08), at 390x844 and 1280x900: the pages styled, no console message, the table as cards on the phone and as a table on the desktop, and the links on the sign-in screen. Not seen: Safari, an iPhone, a screen reader.

## Dark by default, with Light a choice (kindyj/snapandlog#90)

- Josh's rule (2026-12-02): dark by default, even on a device set to light, with light a choice in Settings, and no white flash on opening. So no colour in `style.css` follows `prefers-color-scheme`.
- `:root` in `style.css` is the dark set and `:root[data-appearance="light"]` the light one. A new colour gets a value in both, and in the iPhone app's `Theme.swift`; `test/appearance.test.js` fails otherwise, and when words fall under 4.5 to 1 in either look.
- `app.js` sets the attribute as the first thing it does (`showAppearance(savedAppearance())`), from `localStorage` (`appearance`). The card is `appearanceCard`, after the AI card. The choice is the device's: never sent to the server, not in the data export, and kept when an account signs out. The privacy policy's table of browser storage lists it.
- **No white flash:** every page has `<meta name="color-scheme" content="dark">`, for the moment before the stylesheet comes, and the manifest's `background_color`, the installed app's opening screen, is the dark page colour.
- **Someone who chose Light sees the empty page dark until `app.js` runs,** since nothing before it can read the choice: the policy allows no inline script. The rule forbids a white flash, not a dark one, and a second script file in the page's head, to be versioned and fetched before anything is drawn, was not judged worth it.
- The Smart Invert rule on photos still asks for the device's setting; the comment there says why.
- Seen in Chromium with the device set to light and the page's policy on (2026-12-23): dark first, Light at once and after a reload, dark while `app.js` was held back, Dark again, and the privacy, support and licences pages dark with Light chosen; no message in the console. Not seen: Safari, an iPhone, the installed app's opening screen.

## The Log a food screen (issue #107; renamed from "Log a meal" in #204)

- A row of four buttons (`.slots`, Breakfast, Lunch, Dinner, Snacks, one pressed) sits under the heading (#204). See `docs/meals-photos-export.md`.
  - Each button is as wide as its word (`flex: 1 1 auto`, padding 2 px), not an equal share: at 320 px the four fit on one line, where equal shares of 66 px could not hold "Breakfast" at 16 px.
  - It wraps only at very large text. Seen at 390x844, 320x568 and 320x300, light and dark.
- `viewCompose` in `public/app.js` is design 2, "Photo first":
  - a dashed photo target at least 290 px tall (`.phototarget`, with a camera icon drawn as SVG by `cameraIcon`, so it takes the text colour in both palettes);
  - a two-row description box with the optional weight field;
  - the buttons under "Or without the AI" (`.routes`: Barcode, Label, Again, Numbers);
  - and the Estimate with AI button in `.composebar` at the bottom of the screen.
  - With a photo added, the photo (`.preview`, never cropped) with "Change photo" and "Remove" takes the target's place; Remove brings the target back.
- `.routes` is a wrapping flex row (`flex: 1 1 84px; min-width: 0` on each button): one row where the four fit; two a line at 420 px wide or less (`flex-basis: calc(50% - 4px)`, so two by two, not three and one); one a line at 230 px or less.
- Search (issue #106) does not exist yet; it would be one more child of `.routes`. The 420 px and 230 px rules are sized for four buttons (a fifth lays out 2, 2 and 1): check 320 px and 195 px before adding one.
- The bar is `position: sticky; bottom: 0`, not fixed, on purpose. It sits in the page's flow, so it hides nothing and the page can always be scrolled to it; when a phone's keyboard shrinks the view, the bar scrolls with the page instead of being lost behind or above the keyboard.
  - `.compose` is a flex column about one screen tall (`min-height: calc(100dvh - 100px - env(safe-area-inset-bottom))`: `#app` keeps 16 px above and 84 px plus the safe area below).
  - The bar has `margin-top: auto` and a negative bottom margin that takes back those 84 px, so it rests at the very bottom of a short screen and the page is then exactly one screen tall. Its bottom padding adds `env(safe-area-inset-bottom)`.
  - The error line (`state.error`) is the first line inside the bar, above the button, so it is always in view.
- The buttons carry an `aria-label` that starts with the short visible word ("Barcode: scan a packaged food", "Label: read a Nutrition Facts label from a photo", "Again: log a past meal again", "Numbers: enter the numbers myself"), because the short words alone may not be clear to a new person (untested).
- Seen in Chromium at 390x844 and 320x568, light and dark (2026-12-02, before the Label button was added): the bar's bottom equals the viewport's, no horizontal scroll, no CSP message, the last content clears the bar at the end of the scroll, and Barcode, Again and Numbers lead to the scanner, the log-again list and the blank meal. Not seen: an iPhone, so not the keyboard.
- While the AI is not on for the account (`ai_needs_email`, issue #65; `docs/accounts-and-sign-in.md`), the photo target, the description box and the Estimate button are not drawn: `aiLockedNotice` takes their place, with how to turn the AI on and a "Go to Settings" button, and the routes row stays. The label screen does the same with its two photo cards and "Read the label with AI".
- Very narrow screens (200% text zoom on a phone is about 195 px wide): `.routes` wraps (above), the weight field and its unit wrap onto two lines inside `.compose`, and the error in the bar has `max-height: min(6em, 25dvh)` with `overflow-y: auto`, so a long error scrolls inside the bar and the Estimate button stays on the screen.
  - To check for sideways scroll, compare `scrollWidth` with `clientWidth`, not `innerWidth`, which includes the scrollbar.
  - Checked at 195x422, 260x568, 320x568 and 390x844, light and dark, before the Label button was added: no sideways scroll, and a 300-character error makes the bar 188 px of 568 (211 px of 422 at 195 px wide).

## The Weight screen (issue #109)

- Design C, "Road to goal". What it shows and why is in "The Weight screen: the road to the goal" in `docs/plan-and-weight.md`; the page draws the rows `GET /api/weights` sends (`road`) and works nothing out but the US holiday suggestions (`holidaySuggestions`).
- The day to log for is a word with a real date field laid over it unseen (`.daypick`: the input is `position: absolute; inset: 0; opacity: 0`), so a tap on the word is a tap on the field. Nothing is drawn over the field, so no click goes to the word instead.
- The bar's fill and its ticks are placed with `h()`'s `style` (`left:` and `width:` in percent, through `el.style.cssText`), which the CSP allows; there is no `style` attribute. A special date's name goes in only as a text node, as every text does through `h()`.
- `h()` flattens one level of arrays only: an array inside an array shows as "[object HTMLDivElement]". Spread an inner `.map(...)` (`...rows.map(...)`) when it sits in an array with other children.
- Seen in headless Chromium at 390 and 320 px wide, dark and light (2026-12-06): no sideways scroll, no tap target under 44 px, no text under 16 px, no CSP message in the console. Not seen on a phone.

## The AI uses left and the admin screen (issue #65)

- `state.user.ai` (from `/api/me`; "The free AI program" in `docs/ai-calls.md`) is null for an admin and before the program starts, and then nothing below is drawn.
- Otherwise, under "Estimate with AI", and under "Read the label with AI", one line says what is left ("2 of 3 free AI uses left this month.", or "... left today." for a holder).
- With none left, or the shared budget spent (`shared_out`), or the budget not countable (`paused`), the photo target, the description and the button are not drawn, and `aiOutNotice` says why and when they come back, in the phone's own time, with what works without the AI. The label screen does the same and keeps "Skip the AI".
- On "Use up what's left" the lookup button stays, because a food looked up before is answered with no AI, and the line under it says so.
- Settings' AI card has the same line, and a holder's `note` with `{date}` put in. A holder's `notice` is a card on Today until OK (`POST /api/me/ai-notice`).
- The server refuses whatever the page shows.
- After every call that may use one (`AI_USE` in `public/app.js`: the estimate, the lookup, "Ask again" and the label read), answered or refused, `api()` asks `/api/me` again before it returns, so the count on screen is the server's. A failure of that ask is ignored; a session found over by it makes the answer stale.
- The admin screen is not in `public/`. `admin/admin.js` is an ES module that `GET /admin.js` sends only to an admin's session (read at start like the page's files, or from disk under `npm run dev`; `no-store`); anyone else gets Express's own 404 for a missing file.
  - `adminModuleCard` in `public/app.js` loads it with `import("/admin.js")` when an admin opens Settings, and draws its `labelsCard({ h, api, render })` (the reported labels, "Reporting another person's label" in `docs/barcodes-and-food-data.md`) and `card({ h, api, render })` (the free AI program); `forgetAccountData` calls its `forget()`.
  - So the page everyone loads holds none of the program's words, and the word "seat" is in none of the page's files (a test reads them).
  - `script-src 'self'` covers the import. It uses the page's classes only, and sets no style.
- `Dockerfile` copies `admin/` beside `public/`; a deploy is a `git archive`, which carries it.

## Forgetting an account in the page

- `forgetAccountData()` in `public/app.js` is the one place the page lets go of an account: it clears every slot of `state` that holds anything of one (what was loaded, what was being typed, what is open on any screen) and sends the view back to Today.
- It is called when a session ends (`api()` on a 401, a download's 401, signing out, deleting the account, a password reset from an email link, a failed start) and when one begins (signing in or up: `beginAccount` calls it before the new person is set), so nothing of one account is drawn for the next in the same tab.
- It also clears the email address typed when making an account (`authEmail`), the "Forgot password?" screen (`forgot`) and the email card on Settings (`emailForm`) (#5), and the name card on Settings (`nameForm`, #336).
- Kept, each for its reason: `authMode`, `authName` (the user name typed on this device's sign-in screen, as a browser keeps it; a password account's new name from the name card is put there too), `config`, `goodbye`, `busy`, and `mailLink`, a link from an email that was opened: it names its own account, whoever is signed in, and the start-up code forgets an account (a failed `/api/me`) while such a link is still being looked up.
- An answer can arrive after its account was forgotten: Lou's weigh-ins asked for, Lou signs out and Rita signs in before they come. `api()` notes `accountEpoch` (the account generation) when it sends, and an answer that arrives after it has moved on throws a `StaleAnswer`.
  - The generation moves when `forgetAccountData()` lets go of an account that was held, and, whether or not an account was held, on every sign-in and sign-up (`beginAccount`, for the password sign-in, creating an account and the Google sign-up's second half) and on "Save new password".
  - "Save new password" moves it from nobody because it signs this browser out while the start-up's `/api/me`, sent with the session held until then, may still be out. That answer, landing afterwards, is thrown away: it does not put the earlier account on the page, and the sign-in that follows is kept.
  - A sign-in moves it even from nobody because a request sent before it went with whatever session the browser held then. The start-up's `/api/me` is answered before the sign-in goes out (below), but what the start-up asks next is not: once `/api/me` says Lou, it asks for Lou's day while a waiting sign-in goes out. Landing after the sign-in, that day would put Lou's meals over the new session (#272).
  - Forgetting with nobody held moves nothing: a page never signed in whose start-up `/api/me` fails forgets the account (the start-up's `catch` runs before a waiting sign-in is sent), and a request already out from the sign-in screen, such as "Forgot password?", keeps its answer.
  - The start-up's `catch` returns on a stale answer without forgetting anything or going on: whatever moved the generation (a sign-in, a sign-out, a password reset, a 401 elsewhere) has the page and draws it.
  - The sign-in and create-account screens wait for the start-up's `/api/me` (`startCheck` in `public/app.js`) to answer or fail before they send, under the "Signing in…" overlay. A late 401 carries the server's removal of the dead cookie (`Set-Cookie` with `Max-Age=0`, #239), which the browser applies whenever it lands; sent first, the sign-in's own cookie would be wiped and the next request answered 401. The check is released before the start-up's own handling of its answer runs, so a waiting sign-in goes out after it. A check that never answers holds the sign-in until the browser gives up the request. The Google sign-up's second half is drawn only after the start-up is over and does not wait; the Google buttons are links and send nothing from the page.
  - A stale answer (`err.stale`) is one `run()` shows nothing for and every `catch` that shows a message passes up (`if (err.stale || !state.user) throw err;`).
  - A screen that keeps its own object (`state.again === a`, `state.finish === f`) already ignores an answer for an object no longer on screen.
  - The requests whose answers hold nothing of the account signed in pass `{ anyAccount: true }` to `api()` and are kept even when an account is forgotten, or another signs in, while they are out: the config at start (a sign-in waits for the start-up check, which is asked after the config, so the config lands before the sign-in; the flag keeps it should the generation move for any other reason), and the three of a link from an email (`lookUpMailLink`, whose account the link is for; Confirm, `/api/email/verify`; "Save new password", `/api/password/reset`).
- `test/forget-account.test.js` fails when a slot is added to `state` and is neither cleared nor in its kept list, when a slot is used but not listed in `state`, and when anything but `forgetAccountData` sets the user to nobody. It runs the page's own `api`, `run`, `forgetAccountData` and `lookUpMailLink` for a late answer, a 401 and a mail link looked up across a forget; and the start-up code, the sign-in screen and the Google sign-up's second half for the start-up check and sign-ins. For a sign-in and for a create-account alike, it checks that nothing is sent while the start-up's `/api/me` is out and that the request goes out once that answers with a 401 or fails; for a sign-in only, the same with a 200 for Lou's account, with the config still out, and that Lou's day, asked for after that 200, is thrown away when it lands after Nia's sign-in. With "Save new password" answered while `/api/me` is out, a 200 for Lou's account landing afterwards puts nobody on the page, and a sign-in pressed before it lands is kept. Two further tests: a sign-in pressed once the start-up check has settled while Lou's day is still out (the start-up must end and ask for nothing more after Nia's sign-in and her day), and the start-up's config being kept when the generation moves while it is out (the `anyAccount` flag). For each of a sign-in, a create-account and the Google sign-up's second half, it checks that the answer to a request sent before it is thrown away though no account was held.
- Seen in headless Chromium (2026-12-06) with two accounts in one tab, signed out and in while an answer was late: nothing of the other account showed at any point, the editor was closed and the weight field empty (the two walks: `docs/history/front-end.md`).
