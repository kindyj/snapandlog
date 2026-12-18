# The front end: how the rules were arrived at

This file is the record of how the rules in `docs/front-end.md` were arrived at; read it only when you need the evidence behind a rule; nothing here is an instruction.

## Files

- `test/encoding.test.js` came after a lone Windows-1252 byte was found in the review of PR #183.

## Security headers

- The security headers were added 2026-12-01 (issue #32 finding 5).

## Versioned files and the new-version notice

- Versioned addresses came in on 2026-12-01 (issue #137).
- The four files kept in memory came to 107,506 + 9,203 + 44,635 + 946,307 = 1,107,651 bytes, about 1.1 MB, at 2026-12-01.
- Dot segments (`/./app.js`, `/vendor/%2e%2e/app.js`) have been redirected since #150.
- The commit hash at `/api/version`, which the notice is kept apart from, was added by PR #131 for the deploy script.
- **The notice on an API call.** Seen in headless Chromium against a local server (2026-12-01): the page loaded its script and stylesheet by their versioned addresses with no policy violation in the console; after the server was restarted with a changed `app.js`, a failed sign-in from the open page showed the notice once (a second call did not add another), as text, with the name typed in the form still there; after a reload it was gone; the vendored loader and wasm loaded at their versioned addresses and the wasm compiled.
- **The check on coming back to the front (#211).** Switching to another app and back is the case that failed on 2026-12-02. Seen in headless Chromium against a local server (2026-12-02): on the scanner screen, with the server restarted on a changed `app.js`, a return inside 5 minutes made no request, a return after the clock was moved on 6 minutes made one request to `/api/version` and showed the notice once (the screen unchanged), and Reload brought the new page (a different `app.js?v=`), no console messages.
- **What a browser keeps after sign-out** was added 2026-12-03 (issue #235); a browser signed out without asking has got it on its next call since 2026-12-03 (issue #239).
  - The reviewer of PR #240 observed, on 2026-12-03, in Playwright's Chromium (Chrome 158) against a throwaway local Node server, not the app: responses cached for a year stayed cached after a plain 401, and a 401 carrying `Clear-Site-Data: "cache"` cleared them all and logged the console line `Cleared data types: "cache"`. Safari and Firefox were not tried, and nothing was tried through Cloudflare on the live site or in the app itself.

## The sign-up boxes and the consent screen (issues #114, #260 and #65)

- `label.agree` was `label.check` until the second review of #271, which found it shared the class with the Weight screen's "Repeats every year" box (#269's `.check`, 18 px words, centred): the consent's words came out at 18 px and the Weight box took this rule's padding and top alignment. The Weight screen's box is `.yearly` now, as #269 drew it.
- The walk of 2026-12-06 in Chromium driven by Playwright, against `server/index.js` with `FAKE_AI=1`, `FAKE_GOOGLE=1` and `FAKE_MAIL=1`, once with `OPEN_SIGNUP=1` and once with a `FAMILY_CODE`, at 390x844 and 320x844, light and dark, on both paths: each box line 44 px tall at least (the consent's 333 to 490 px, being long), words 16 px, box 24x24, no sideways scroll, no CSP message in the console (only the 401 of `/api/me` before signing in); Create account with the boxes unticked sent nothing; a tap on the words ticked the box; the invite field only with the code; in open mode a password account saw the locked notice on Log a food and on the label screen, and a Google account saw the Estimate button. The consent screen for an account with none recorded: shown at sign-in in all four, Settings open past it, Today not, "Agree and go on" with the box unticked sent nothing, ticked it recorded the consent and went on to Today. The rule was `label.check` then, `label.agree` now.

## The Log a food screen (issue #107; renamed from "Log a meal" in #204)

- The meal-part buttons (`.slots`, #204): at 320 px the four need about 256 px of the 288 there (measured 78 + 55 + 62 + 61 plus gaps at 320, one line). The sticky bar and the routes row were unchanged by #204.
- Before the Label button (#207, PR #210, 2026-12-02), this doc said: "Search (issue #106) does not exist yet, so the row has three buttons. `.routes` is a flex row of equal buttons (`flex: 1; min-width: 0`), so a fourth is one more child. At 320 px wide four would be about 66 px each: check that "Barcode" fits at 16 px before adding it." and, for very narrow screens, "`.routes` wraps (`flex: 1 1 84px`, so one to three buttons per line)". PR #210 added the Label button and the rule that lays the buttons out two a line at 420 px or less.

## Forgetting an account in the page

- This section's heading was "Forgetting an account in the page (review of PR #269)".
- `forgetAccountData()` has also cleared `authEmail`, `forgot` and `emailForm` since #5.
- Before the epoch was tied to a held account, a link opened signed out stayed on "Checking the link…" whenever the lookup answered after the failed `/api/me` at start (seen in Chromium with the lookup held back 1 second), and a Confirm or a new password pressed in that moment was done on the server with nothing said (the review of #269, round two).
- The two walks seen in headless Chromium (2026-12-06) with two accounts in one tab: Lou on Weight with the editor open and a weight typed, his weigh-ins answered 4 seconds late, signed out and Rita signed in meanwhile; and Rita signed out everywhere from elsewhere, a tap answered 401 ("Please sign in."), and Lou signed in with his weigh-ins answered late. In each, nothing of the other account showed at any point, the editor was closed and the weight field empty.
- The start-up check overtaken by a sign-in (#272), walked in headless Chromium (2026-12-09) against a local server. The browser held Lou's session; a link with an unknown token was opened, and the start-up's `/api/me` was answered by the server at once but held back from the page. Then came Continue and Nia's sign-in, and the held answer was let go.
  - Before the fix, with Lou's 200: Settings said "Signed in as Lou" with Lou's calorie goal (1500) in the goal field, while the session was Nia's (her goal is 2600).
  - Before the fix, with a 401 (Lou signed out everywhere from elsewhere first): the page went straight to the sign-in screen.
  - After the fix, with the 200: Settings still said "Signed in as Nia" with 2600, also after moving to Today and back.
  - After the fix, with the 401: the page kept Nia, but the 401 carried the server's removal of the dead cookie (#239), and the browser applied it over Nia's. It held no cookie after that, and Nia's next request (the Weight tab) was answered 401 and showed the sign-in screen with "Please sign in.".
