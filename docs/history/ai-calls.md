# AI calls: how the rules were arrived at

This file is the record of how the rules in `docs/ai-calls.md` were arrived at; read it only when you need the evidence behind a rule; nothing here is an instruction.

## Who may call it

- The email rule (an account made by open sign-up that is not an admin needs a confirmed email address or a linked Google account before any AI call) has applied since 2026-12-06.

## The free AI program (issue #65)

- The program was added 2026-12-06.
- **When it starts.** That an account the email rule holds gets no seat at the launch was chosen on 2026-12-07, in the review of PR #279.
- **What is a use.** That a free call which still holds its worst case (a lost connection) stays a use dates from 2026-12-07, the second review of PR #279. Josh later kept it (2026-12-07, #278).
- **The order of the checks.** The checks and the insert of the call's row have been one write transaction (`BEGIN IMMEDIATE`) since 2026-12-07, the third review of PR #279. Before, two processes each let an account through at once: 16 estimates sent to both gave 4 answers instead of 3; tested with two app threads on one database file.
- **The budget.** The separate refusal for a budget filled only by calls still under way ("Too many free AI requests are under way right now. Try again in a minute.") dates from 2026-12-07, the second review of PR #279: before, 3 calls under way at once could tell everyone else to come back on the 1st.
- **What a call holds while its cost is not known** changed 2026-12-07, in the review of PR #279. Before, each such call held a flat 15 cents until the 1st, so a timed-out serving guess on Haiku held about 180 times what it could cost, and a 400 held 15 cents for a request with no tokens.
  - **Nothing, once known to have no tokens.** That undici's connect timeout (`UND_ERR_CONNECT_TIMEOUT`) covers the TLS handshake was seen 2026-12-07 on Node 22.23.5 against a server that took the connection and never answered the TLS hello, which got the hello and nothing more.
  - A call that never left the server has not been a use since 2026-12-07, in the third review of PR #279: before, an outage in which the API's address was refused held each call's worst case, and 68 such calls held the $100.
  - Before 2026-12-07 only a call's last request was looked at, so a call whose earlier request was lost though its last was answered with an error status was let go of.
  - **Until the UTC month ends, or the admin lets it go.** A lost connection was given back before 2026-12-07, so one account could make 74 calls through an outage, each holding up to $1.34, and lock free uses for everyone until the 1st.
  - **Letting go of held calls** was added 2026-12-07, in the second review of PR #279.
- **Prices.** The two cases of a model with no price date from 2026-12-07, the second review of PR #279.
  - **A model the app is set to call.** Before, such a model was counted at the highest prices known, and with `CLAUDE_MODEL` set to a dearer model than those, real spend passed the budget by 68 to 110%.
  - **An answer from a model nobody set.** Before 2026-12-07, in the first review of PR #279, one such call stopped free uses for everyone until the 1st.
- **Where a call runs** is counted since 2026-12-07, in the third review of PR #279. The reading that a workspace whose allowed geos leave out `"global"` would refuse every call sent with `inference_geo: "global"` was that review's.
- **Token counts** changed 2026-12-07, in the third review of PR #279.
  - A count of 2^53 was stored before, and reading it then failed.
  - Why a call's own worst case is a safe ceiling for its counts: production's estimates by 2026-12-01 used about 3,000 tokens in and at most 1,442 out, about 4 cents at most on Opus 5.5 at the list price, against $1.15 held for a short estimate.
  - Before, `1e300` locked free uses for the month, and the admin could not undo it.
- **The waiting line.** The 409 for an account the email rule holds dates from 2026-12-07, in the review of PR #279.
- **What a holder is told.**
  - Since 2026-12-07, in the second review of PR #279, Settings shows `left_text` under `heading`: Settings used to show a holder's day count under "AI estimates this month".
  - Since 2026-12-07, in the review of PR #279, the page has no words of its own for the uses: it used to hold the words for a day's uses, which told a curious reader of the page that a daily tier exists.
- **The email at 23 days.**
  - Since 2026-12-07, in the review of PR #279, the seat is marked warned only once the email is sent: it was marked before, so a send that failed was never tried again, and nobody can ask for this one.
  - Not sending it to a holder with only Google was "a question for Josh" until his decision on 2026-12-07 (#278).
- **A rollback after the launch.** The reviewer of PR #279 ran `main` on a database the launch had migrated, and the branch on it again; every start worked (before the two new columns, which old code does not read).

## The admin's comparison

- Added 2026-11-30 (issue #45).

## The serving-size guess (issue #213)

- **Measured before it was built, 2026-12-02** (`scripts/serving-guess-pilot.mjs`): 29 packaged products from Open Food Facts whose records carry a serving (from search replies for the Kellogg's, Nabisco, Kraft and Quaker brands, and from products found in an earlier run; US-sold; a record whose gram serving did not agree with its own printed text was skipped; Oreo, at 34 g, was kept). The model was given only what the feature has.

  | | within 10% | within 25% | off by more than 50% | no serving given |
  | --- | --- | --- | --- | --- |
  | first prompt (it mentioned the package size, which is never sent) | 19 of 29 | 21 of 29 | 3 | 2 |
  | the prompt as shipped (that sentence removed), 8 s timeout, no retries | 21 of 29 | 22 of 29 | 1 | 1 |
  | the first prompt with the package size sent | 20 of 29 | 20 of 29 | 3 | 1 |

  The shipped prompt is no worse than the first; the difference between the two is one run each and is not shown to be real. Median latency 0.86 s, slowest 1.3 s. Worst cases with the shipped prompt (real, guess): Back To Nature crackers 16 g, 30 g; Quaker instant oatmeal 30 g, 43 g; Nabisco sandwich cookies 56 g, 34 g; a Kraft cheese product 21 g, 28 g. With the first prompt, Skinny Pop popcorn was 14 g and 18 g against 28 g and 4 g, a Quaker corn tortilla mix 31 g against 60 g. Light snacks sold by volume, and mixes, are where it is badly off. It is a guess, and the screen says so. Limits of the test: 29 products, not the 30 to 40 aimed at, because Open Food Facts's search answered 503 for much of the session and its country filter did not filter; the products are mostly branded US packaged foods, so a store-brand or imported product is untested; one run per variant, so run-to-run spread is unmeasured.
- **Model and price, read 2026-12-02.** API id `claude-haiku-5-5`: platform.claude.com/docs/en/about-claude/models/overview, the row "Claude API ID". Price: platform.claude.com/docs/en/about-claude/pricing, "Model pricing", the row "Claude Haiku 5.5 (for prompts up to 100,000 tokens)". The `PRICES` line for `claude-haiku-5-5` was already there from 2026-11-03 and was re-checked against the page. The final run of 29 calls cost about $0.0023 (about $0.00008 a call). 87 real calls were made in all for the measurements (58 for the first prompt and the package-size variant, 29 for the shipped prompt), about $0.007.
- **The cap, and what counts.** Counting the `ai_calls` rows, which are never deleted, closed the hole in the first version, which counted the `serving_guesses` rows: the review found a loop of PUT with no serving, ask, PUT with a serving made 100 calls.

## max_tokens and fitting the reply

- Per-kind `max_tokens` came in on 2026-12-01 (issue #32 finding 1); it was 16,000 for all.
- The food lookup's 3,000 was raised from 2,000 on 2026-12-04, when a lookup became a list of up to 4 foods.
- That the limits on what is saved fail `test/analyze.test.js` when lowered in `server/app.js` alone was checked 2026-12-01 by lowering each of the 17 in turn.

## What is recorded

- Until 2026-12-01 the rows of answered calls whose answer could not be used kept NULL tokens, and a cut-off or unreadable reply was a 500. The output format whose `parse` returns the text unchanged left the request sent the same as before.
- A call the API never answered has been marked `unanswered` since 2026-12-01.
- `ask` has read a fallback's attempts into `usage.attempts` since 2026-12-07 (the review of PR #279).
- `ai_spend` was added 2026-12-01. Its `free` column came 2026-12-06, and the rows for declined attempts (`declined = 1`) 2026-12-07.

## The spend limit

- Added 2026-12-01, issue #115. Before, the customer-set limit's 400 said "The AI could not read that photo. Try taking it again." and the tier cap's 429 said "The AI is busy right now. Try again in a minute.", which at the tier cap is wrong for up to a month.
- **The cap.** Since 2026-12-01 (issue #125) the place is given back by marking the row `unanswered` with the time rather than deleting it; before that it deleted the row.

## A call that failed before an answer

- Added 2026-12-01, issue #125.
- A missing key: until 2026-12-01 that reached the person as a 500, and the 503 "no API key" text was never reached.
- A 400 the person caused counted before #125 and still does; anything thrown after the response arrived is kept, as it was before.
- Giving back the 5xx and the lost connection although they might be billed was decided in the review of PR #134, 2026-12-01.
- `utcToday` was changed to read the app's injected clock at the same time.
- **The worst case.** An earlier version counted only the ended calls and let 20 start at once, twice the stated bound.
