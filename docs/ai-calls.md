# AI calls

How Claude is called: the model, who may call it, the admin's comparison of models, the weight of the food, `max_tokens` and fitting a reply, what is recorded, the spend limit, calls that failed before an answer, and the calls under way when the process is stopped.

## Files

- `test/analyze.test.js` drives the real Claude request path: the real analyzers, given a real SDK client whose `fetch` is a stub that keeps each request and answers with a canned Messages API response.
  - It checks the request as sent (`max_tokens`, the schema, the beta header) and every way a reply can fail, with no key and no spend.
  - `makeAnalyzer`, `makeFoodLookup` and `makeLabelReader` take that `client` for tests; the server never passes one.
  - It also runs `per100Problem` and the sum behind "Use up the N left" (`useUpSplit` in `public/app.js`), cut out of its source text because that file runs only in a browser; if either is renamed, the test fails and says so.
- `test/serving-guess.test.js` drives the serving-size guess (below) through the real guesser and the app, with a stubbed `fetch`.
- `test/aicap.test.js` checks which Claude calls use one of a person's daily estimates, and how failing calls are held back.
- `test/free-ai.test.js` drives the free AI program (below) through the HTTP API: the seats, the monthly uses, the budget, the line, the warning email and the admin routes, and two apps in threads of their own on one database file, as in a deploy's overlap. It also drives the SIGTERM handler (`server/shutdown.js`) and a database locked by another connection.

## The model

- Claude is called with the `claude-sonnet-5-6` model (`DEFAULT_MODEL` in `server/analyze.js`; `claude-opus-5-5` before 2026-12-24) unless `CLAUDE_MODEL` says otherwise, through the official `@anthropic-ai/sdk`, with a zod schema so the reply is always the same JSON shape.

## Who may call it

- An account made by open sign-up that is not an admin needs a confirmed email address or a linked Google account first (issue #65).
  - `startAiCall` refuses it before the cap, before any `ai_calls` row and before anything is sent: 403 with `needs_email: true`.
  - Every Claude call starts there, so a new kind of call needs no check of its own as long as it does too.
  - The rule and who it covers are in `docs/accounts-and-sign-in.md`, "The AI needs a confirmed address or Google"; `test/open-signup.test.js` checks every route.
- Once the free AI program has started, an account that is not an admin is held to its seat's daily uses or to its free uses a month and the shared budget, in the same place (next section).

## The free AI program (issue #65)

The rules are Josh's, on #65; what #65 did not say was chosen as the smallest safe thing and is marked "chosen" here. The code is the section "the free AI program" in `server/app.js`, and its routes (the admin screen's, and `POST /api/me/ai-notice`) are in `server/ai-routes.js`; the admin screen is `admin/admin.js`.

- **When it starts.** The first start of the server with `OPEN_SIGNUP=1` on a database is the launch: `ai_program.launched_at` is set and every account then, admins aside, is given a seat (`how = 'launch'`) whose 30 days start then.
  - That can be more than the seat count, as #65 says ("every other account that exists on launch day starts in a seat").
  - An account the email rule holds gets none (`MAY_USE_AI`, the rule as the line applies it; chosen: a seat it cannot use would sit unused). Such an account exists at the launch only if `OPEN_SIGNUP=1` ran on a server without this code; it joins the line once it confirms an address or links Google.
  - Before the launch nothing here applies and everyone has the daily cap of 20.
  - After it the program stays on, also if sign-up is closed again (chosen: closing sign-up is about new accounts, not about what existing ones were promised).
  - `test/free-ai.test.js` checks that invite-made accounts get a seat, the admin none, and that a later start gives none.
- **The numbers** are the one row of `ai_program`, read at every use, edited on the admin screen with no restart. `PUT /api/admin/program` takes all five, as whole numbers:

| Column | Default | Range `PUT /api/admin/program` takes |
| --- | --- | --- |
| `seat_count` (seats) | 10 | 0 to 1,000 |
| `seat_daily` (a seat's uses a day) | 10 | 0 to 100 |
| `free_monthly` (free uses a month) | 3 | 0 to 100 |
| `lapse_days` | 30 | 8 to 365 (from 8, so the email 7 days before comes at least a day into a seat) |
| `budget_cents` | 10,000 (the $100 floor) | 0 to $100,000 |

- **A seat holder** has `seat_daily` uses a UTC day, counted as the daily cap counts (`extra IS NULL AND unanswered IS NULL`), in place of the daily cap of 20, and outside the budget.
  - A seat is held while its row is not lost and a meal or a weigh-in was saved (`users.last_saved_at`: `POST` or `PUT /api/meals`, `PUT /api/weights/:day`) within `lapse_days`, or the seat is that new (`heldSeat`).
  - That is checked at every use, to the second; the seat tick marks it lost within a minute.
- **An account without a seat** has `free_monthly` free uses a UTC calendar month, from 00:00 UTC on the 1st, with no carry-over (`monthUses`).
  - Its calls are written with `ai_calls.free = 1`, and only those count, so the uses made while it held a seat are not taken from its month.
  - The daily cap of 20 stays as a backstop.
- **What is a use** (#65: "photo estimates, food lookups and label reads count the same"): the photo estimate, the food lookup, "Ask again" on a saved lookup and the label read.
  - Each counts as under the daily cap: an answered call, an answer the app could not use (cut off, unreadable, refused, "not a food"), and a call that ended kept with no answer (a timeout, the person's own 400 or 413).
  - A call that failed before an answer is given back, as under the cap, except a free call that still holds its worst case (a lost connection, next items): it may have been billed, so it stays a use, and one account can hold at most its 3 uses' worth. Josh kept this (2026-12-07, #278: "Keep it: it costs a use").
  - Not a use (chosen): a lookup answered from the recent lookups, which asks no AI.
  - Not a use: the serving guess (`extra = 2`), as under the daily cap (Josh, 2026-12-07, #278: "Keep it uncounted"). It is still refused when the uses or the budget are out, and is paid from the budget.
- **The order of the checks.** All are in `startAiCall`, in one write transaction with the insert of the call's row (`BEGIN IMMEDIATE`, which takes the database's write lock before the first read).
  - So a burst cannot pass them together, whether it reaches one process or two on the same database, as in a deploy's overlap (tested with two app threads on one database file).
  - The seat tick's filling of seats, an admin's seat given by hand and the admin's letting go of held calls are each one such transaction too.
  - The checks, in order: the email rule (403); then, for an account without a seat, a budget that cannot be counted (503), a budget spent (429), the month's uses (429), a budget filled by calls still under way (429, below); then the daily cap (a holder's is the seat's); then the unanswered window.
  - Before them, a process that is stopping refuses every call with a 503 "The server is restarting. Try again in a minute." ("When the process is stopped", below).
  - When another process (the other one of a deploy's overlap) holds the database's write lock past `busy_timeout` (5 seconds, `openDb`), the transaction fails with SQLITE_BUSY and the call is a 503 "The server is busy. Try again in a few seconds.", logged as `AI call refused: the database stayed locked`, not a 500 (#283; tested with a second connection holding `BEGIN IMMEDIATE`).
  - A refusal writes nothing and sends nothing.
  - 20 requests at once at the last free use make one call, and 20 accounts at once with room in the budget for 3 calls make 3 (both tested).
- **The budget** (#65: "$100 a month ... When it runs out, free uses stop for every account without a seat until the 1st, with a message that says the allowance is shared").
  - This UTC month's free spend is the `ai_spend` rows with `free = 1` (copied from the call at `recordUsage`, a row for each attempt Anthropic reports), each at its model's price in `PRICES`.
  - That is 1.1 times the price where the answer did not say it ran under global routing ("Where a call runs", below).
  - Added to it: what the free calls whose cost is not known hold (next item).
  - It is compared in millionths of a dollar, so the holds add up exactly.
  - When the spend and the holds of calls no longer under way reach the budget, every free use is refused with "This month's free AI uses have run out. They are shared by everyone who uses Snap and Log, and they come back on January 1 (midnight UTC)."
  - When the budget is reached only with the holds of calls still under way in this process (`inFlight`, whose cost is known within minutes), the refusal is "Too many free AI requests are under way right now. Try again in a minute." instead, and the account's allowance does not show the month as spent. So a few calls under way cannot tell everyone else to come back on the 1st.
  - A call starts while the spend and all the holds are under the budget, so the month can end past it by what the last calls under way cost, at most their worst cases.
  - A higher budget lets free uses in at once. Holders and admins are not held to it.
  - Admins see `budget_warning` on `GET /api/days/:day`, in red on Today. The admin screen shows the spend, the calls, and what is held for how many, with the way to let held calls go ("Letting go of held calls", below).
- **What a call holds while its cost is not known.** A free call's row holds the most that one call could cost (`ai_calls.reserve_microusd`, from `worstUsd` on its AI function, `ask.worstUsd` in `server/analyze.js`), worked out from the request itself:
  - its input at most: the UTF-8 bytes of the system prompt, the schema and the text sent (a token is at least one byte), 5,000 tokens a photo, and 2,000 more for the API's own wrapping (the message format, the structured output's instructions), which Anthropic does not count out;
  - the 5,000 a photo rests on the claude-api reference's model-migration guide: a full-resolution image uses "up to ~4784 tokens" on Opus 4.7 and later, and 4,784 at the limit on Sonnet 5 and Sonnet 5.6;
  - its `max_tokens` out;
  - at its model's price and at each model it may fall back to (Sonnet 5.6: Sonnet 5.5 and Sonnet 5; Sonnet 5.5: Sonnet 5; Opus 5.5: Opus 5 and Opus 4.8; Haiku has none; another model, two attempts at the highest prices known). Every one is counted: the default fallback picks one by the kind of decline and is "one level deep" (Anthropic's server-side fallback page, read 2026-12-24), so this errs high;
  - on every request the SDK may send: 1 plus its `maxRetries` (2 for the person's own calls, sent again after a timeout, a lost connection, a 408, 409, 429 or 5xx; 0 for the serving guess). The app sets `maxRetries` on every client it makes (the SDK's own default of 2, or 0 for the serving guess), so the worst case knows it;
  - all of it at 1.1 times the price, the US-only rate, since where a call will run is not known before its answer ("Where a call runs", below).
- **What the holds come to** (worked out 2026-12-24, on Sonnet 5.6): about $0.49 for an estimate with a short note and no photo, $0.72 with a photo and a 2,000-character note of 3-byte characters (about 16,200 tokens in, the largest input counted), $0.41 for the longest food lookup, $0.49 for a label read with both photos and $0.0009 for a serving guess.
  - The test of a total outage checks that the dearest 3, about $2.15, are under $2.20.
  - What they really cost is far less (production's estimates by 2026-12-01: about 3,000 tokens in and at most 1,442 out, a few cents, on the models of the time; not measured on Sonnet 5.6).
  - The FAKE_AI stand-ins hold what the real calls would.
  - A function that gives no worst case (only a test's stand-in) holds `LIMITS.freeCallReserveCents`, 15 cents.
- **How long a hold lasts:**
  - **Until the cost is known.** An answered call, usable or not, has its tokens recorded, and from then on it counts by them, not by its hold.
  - **Nothing, once known to have no tokens** (`AnalyzeError.noTokens`, then `release` sets the hold to 0): a call each of whose requests either never left the server or was answered by the API with an error status (any 4xx or 5xx, the spend limits and the 429s among them), whose reply carries no usage.
    - The fetch `ask` gives the SDK notes how each request of the call ended (`noting` and `neverSent` in `server/analyze.js`; a client a test gives is wrapped the same way).
    - Never left the server: no key (nothing is sent); Node's fetch failed with a cause from the system call that makes the connection (`syscall: "connect"`: ECONNREFUSED, ETIMEDOUT, ENETUNREACH...) or finds the host (`"getaddrinfo"`: ENOTFOUND, EAI_AGAIN).
    - Never left the server, too: undici's connect timeout (`UND_ERR_CONNECT_TIMEOUT`, which covers the TLS handshake, as seen 2026-12-07 on Node 22.23.5), or an AggregateError of only such errors (a host with several addresses).
    - A call that never left at all is also not a use (it is unanswered, `giveBack`), whatever the SDK made of the failure: undici's connect timeout is a timeout to the SDK.
    - Any request that may have reached the API keeps the call held and a use: a connection closed or reset once made (`UND_ERR_SOCKET`, ECONNRESET on read), the SDK's own timeout, an error with no cause, a 200 whose body was cut off on the way (tested, #283), and a call whose earlier request was so lost though its last was answered with an error status.
    - Whether Anthropic bills such a request is not in its docs: the errors page (platform.claude.com/docs/en/api/errors, read 2026-12-01; see "A call that failed before an answer") and the claude-api reference's `shared/error-codes.md` (read 2026-12-07) list the statuses and say nothing about billing but the 402 `billing_error`. So it counts as $0 on that reading, not on a verified fact.
  - **Until the UTC month ends, or the admin lets it go**: a call with no answer that came back (a timeout: the SDK stopped waiting, and the model may have run; or a connection lost once made: the reply may have been cut off after the model ran), a call left under way by a process that stopped, and an answer whose token counts cannot be believed ("Token counts", below).
    - A process the host stops with SIGTERM waits for its calls first ("When the process is stopped", below); one killed outright, or that outlasts the wait, leaves its calls held.
    - The app never learns what such a call cost (it reads no usage from Anthropic afterwards), so its worst case stays in the month it was made in.
    - Each is one of the account's uses, a lost connection too.
  - **What that costs:** in an outage between the app and Anthropic in which every free call ends in a connection lost once made or a timeout, one account holds at most its 3 uses' worth, about $2.15 at the dearest, and is then told its month is used.
    - A 5xx, a 429, a 404, a 409 or another status that turns the request away whatever was sent ("A call that failed before an answer", below) holds nothing and is not a use, nor does an outage in which no request leaves the server (the address not found, the connection refused or never made).
    - Many different accounts each doing that can hold the budget until the 1st. The admin's remedy is the next item; otherwise left as it is (named for Josh on PR #279).
  - **Letting go of held calls.** The admin screen shows what is held and on how many calls, and how many of them began over an hour ago (`LIMITS.heldReleaseMinutes`, 60; `ai_calls.held_at`, the call's start, kept only while it holds).
    - Those are over: a call still under way in this process is never let go, however old, and the SDK gives up on a call after at most 3 tries of 10 minutes each, with waits of at most 8 seconds between them unless the API asks for longer (SDK 1.14.0).
    - Its button, after a confirmation, sends `POST /api/admin/held/release` (an admin's alone; anyone else gets the 404 of an address the app does not have), which sets each such hold to 0 and logs how many and how much.
    - The screen says first to check this month's real spend in the Anthropic Console: a held call may have been billed, and once let go the budget no longer counts it.
    - Each stays one of its account's uses; only its hold goes.
    - Chosen over "raise the budget", which would leave the holds and lift the floor for the rest of the month.
  - Not counted (a known gap, from before the program): when the SDK sent a request again after a timeout or a lost connection and a later one was answered, or ended in an error status, only that last reply comes back; the earlier request may also have been billed. What closing it would take (Anthropic's Usage and Cost Analytics API and an Admin API key only Josh can create, or a hold for each lost try, which needs neither) is written up on #283; nothing is built.
- **Prices.** `PRICES` in `server/analyze.js` has every model the claude-api reference lists as current (`shared/models.md`), at its model table's prices (read 2026-12-07), and Sonnet 5.6 at the price on Anthropic's pricing page (platform.claude.com/docs/en/about-claude/pricing, read 2026-12-24), in dollars a million tokens:

| Models | Input | Output |
| --- | --- | --- |
| Fable 5.2, Mythos 5.2 | $8 | $40 |
| Fable 5.1, Mythos 5.1, Fable 5, Mythos 5 | $10 | $50 |
| Opus 5.5 | $4 | $20 |
| Opus 5, 4.8, 4.7 and 4.6 | $5 | $25 |
| Sonnet 5.6, 5.5 and 5 | $2 | $10 |
| Sonnet 4.6 | $3 | $15 |
| Haiku 5.5 | $0.10 | $0.50 |
| Haiku 4.5 | $1 | $5 |

- `test/analyze.test.js` holds the same table, so a price changed in one place fails it, and checks that every model the app is set to call by default has a price.
- Two cases of a model with no price:
  - **A model the app is set to call**: `CLAUDE_MODEL`, the serving guess's Haiku, or a fallback the app names for them (`models` on each AI function: Opus 5.5's Opus 5 and Opus 4.8, Sonnet 5.6's Sonnet 5.5 and Sonnet 5, Sonnet 5.5's Sonnet 5, Fable 5.2's and Fable 5.1's Opus 5 and Opus 4.8).
    - Free uses stop as when the budget cannot be read ("Fail closed", below): the budget could not count what the calls cost.
    - The admin's Today says which model and why, and to add its price or set `CLAUDE_MODEL` to a model that has one and restart.
    - It is known at start and only an admin's change ends it, so no single answer can stop free uses.
    - Holders, admins and everyone before the launch go on.
  - **An answer from a model nobody set** (one the API names in `response.model` or `usage.iterations`, or none named): its tokens are counted at the highest prices in `PRICES` (`costAtMostUsd`: $10 and $50 a million tokens, Fable 5.1's and Fable 5's), which may still be less than it cost.
    - Free uses go on; the admin's Today and the admin screen name the model (`spend.unpriced`) and say to add its price to `PRICES`, and each such call's log line says so.
- **Where a call runs.** Anthropic's pricing page ("Data residency pricing", read 2026-12-07; platform.claude.com/docs/en/about-claude/pricing):
  - "For Claude 4.6 and later models, specifying US-only inference through the `inference_geo` parameter incurs a 1.1x multiplier on all token pricing categories ... Global routing (the default) uses standard pricing"; models earlier than 4.6 "always use standard pricing".
  - The app sends no `inference_geo`, so the workspace's `default_inference_geo` decides (data residency page, read the same day: "Sets the fallback geo when `inference_geo` is omitted"; a workspace whose organization once opted out of global routing was set to `"us"` without anyone doing it).
  - Every answer says where it ran, `usage.inference_geo` ("us" or "global"), and `ai_spend.geo` keeps it.
  - `costAtMostUsd` counts 1.1 times the price for an answer that does not say `"global"` (`"us"`, a value the app does not know, or none), on every model but Haiku 4.5, the only one in `PRICES` earlier than 4.6.
  - The usage's attempts after a fallback name no geo, so the answer's covers them.
  - Every worst case is 1.1 times the price, Haiku 4.5's too.
  - **Not verified:** the "Snap and Log" workspace's own `default_inference_geo`, which only Josh can see, in the Anthropic Console, and whether a workspace default of `"us"` is billed as the parameter is: the pages word the 1.1x for the parameter; counting it so errs high. No real call was made to see what an answer reports.
  - Sending `inference_geo: "global"` with every request would make every call the list price, but by a reviewer's reading of the docs (not tried) a workspace whose allowed geos leave out `"global"` would then refuse every call with a 400; that is Josh's choice, not made here.
  - The spend shown to a person (`GET /api/usage`) and the admin's comparison still show the list price (left as they are: shown, never counted).
- **Token counts.** A count from the API is believed when it is a whole number from 0 that a JavaScript number holds exactly (below 2^53, so SQLite can read it back), or a string of up to 15 digits, read as that number (`tokenCount` in `server/analyze.js`).
  - An answer is not counted by its counts (`usageOf`) when any count is something else (below 0, a fraction, none, `"1e3"`, `1e300`; an attempt in `usage.iterations` that is not one, or `iterations` not a list), or when its counts would cost more than the call's own worst case (the hold it took, far above what a real call costs). After a fallback that bound is on the attempts in `usage.iterations`, each at its own model's price, whatever the top-level counts say (tested, #283).
  - Then its `ai_calls` row is marked `usage_unreadable`, its tokens stay NULL, nothing goes in `ai_spend`, and the log names the counts sent.
  - A free one keeps its hold, its own worst case, until the month ends or the admin lets it go, so a count no request could use never becomes spend that only the 1st can clear.
  - The admin's Today and the admin screen say how many such calls there are this month and what they hold.
- **Fail closed.** When `ai_spend` cannot be read, or the app is set to call a model with no price, free uses stop with a 503 "Free AI uses are stopped for now: the app cannot count what they have cost this month. Try again later."
  - The page says so, the admin's Today and the admin screen say why, and the log says it once (`Free AI program: free uses are stopped, because ...`).
  - Before the program starts, when only the admin screen reads the budget and nothing is stopped, the log and the admin screen say `Free AI program: not started, so nothing is stopped; once it starts, free uses stop for as long as this lasts: ...`.
  - They start again by themselves when `ai_spend` can be read; for a model with no price, once the app restarts with one.
  - A free call whose `ai_spend` rows could not be written is still counted, in memory until the process ends, and the admin is told on Today.
- **The waiting line.** Every account that is not an admin, holds no seat (or let one lapse), has saved a meal or weigh-in within `lapse_days`, and may use the AI (not held by the email rule), oldest first: from sign-up, or from when its seat lapsed, so a lapsed holder goes to the back (#65).
  - An account whose seat an admin took is not in the line until an admin gives it a seat again (chosen: otherwise the next tick would hand the seat straight back).
  - The seat tick (`seatTick`, every minute, at start and after every change on the admin screen), in one transaction, lets an admin's seat go, marks seats with no save for `lapse_days` lost (`lost_how = 'lapsed'`), and while fewer are held than `seat_count` gives the line's first accounts one (`how = 'line'`), with no claim step.
  - Lowering the count puts nobody out.
  - Lowering `lapse_days` ends at once, with no email, every seat already that long without a save, so the admin is asked first (#291; Josh, 2026-12-07: "Warn on the admin screen").
    - `PUT /api/admin/program` saves the numbers and runs the tick under them in one write transaction (`tickSeats`). When the figure is lower and that tick ends seats, both are rolled back and the answer is 409 with how many (`ends_seats`): "Saving 14 days ends 3 seats at once: each has gone 14 days or more without a meal or weight. Their holders are not emailed first."
    - The count is the tick's own, so it cannot differ from what the save ends. It includes a seat already past the old figure that no tick had marked yet (the tick runs once a minute).
    - The save goes through only when sent again with that count (`ends_seats: 3`). A PUT made without the screen gets the same 409.
    - If the count has changed by then (a holder saved, or another seat's day passed), the save is refused again with the new count, unless it has fallen to none: then nothing is asked, and the save goes through and ends none, as a lower figure that ends no seat does. So a save ends exactly the number the admin agreed to, or none; its answer says how many (`ended_seats`).
    - The admin screen shows the words in a confirm box ending "Save anyway?", and starts with "The number has changed since you were asked." when it asks again. Cancel saves nothing and keeps the numbers as typed. After the save it says "Saved. 3 seats ended."
    - Raising the figure, or a lower one that ends no seat, asks nothing.
    - `test/free-ai.test.js` checks the count against the seats a tick run by itself ends, the count changing in between, an account that is not an admin, and the screen.
  - An admin gives a seat by hand (`POST /api/admin/seats/:id`, `how = 'admin'`) only to an account that may use the AI. One the email rule holds gets 409 "That account cannot use the AI until it confirms an email address or links a Google account, so a seat would go unused.", as does an admin, an account that holds one, and any account before the launch.
- **What a holder is told.** `/api/me` has `ai`, null for an admin and before the launch, else `{per, allowed, used, left, renews_at, shared_out, paused, heading, left_text, out_text, note, notice}`.
  - Settings shows `left_text` under `heading` ("AI uses today" for a holder, "Free AI uses this month" for everyone else).
  - The page shows `left_text` ("7 of 10 AI uses left today.", "2 of 3 free AI uses left this month.") under the AI's button and in Settings.
  - It shows `out_text` once none can be used now ("You have used all 10 of today's AI uses. More come on {date}.", the month's, the shared budget's, or the paused one), with {date} as `renews_at` in the phone's own time.
  - The page has no words of its own for them; it shows the ones the server sends.
  - `notice` is the message for a new holder, shown on Today until closed (`POST /api/me/ai-notice`, `seats.told`). Never "lifetime" (#65).
  - It reads: "Thank you for helping us test Snap and Log. You hold an early-adopter seat. It gives you 10 AI uses a day, free. You keep it for as long as you save a meal or a weight at least once every 30 days. After 30 days with neither, the seat ends and you have 3 free AI uses a month. You keep everything you have logged. Settings shows the date."
  - A holder is told the word "seat" and that it is an early-adopter seat (Josh, #290, 2026-12-07, over leaving it unsaid); an account that never held a seat is shown nothing of the seats (below).
  - `note` is Settings' line: "You hold an early-adopter seat, with 10 AI uses a day, free. Save a meal or a weight by {date} to keep it.", and after a seat ends "Your early-adopter seat, with 10 free AI uses a day, ended on {date}. You now have 3 free AI uses a month, and everything you logged is still here." The page puts the date in the phone's own time.
  - The words are written by the server; the page everyone loads holds none of them.
- **What an account that never held a seat is sent of the seats: nothing** (#65: "not advertised").
  - No text an account without a seat is sent says "seat" or names the line, though the one that ended a seat does (it goes to a former holder only) (a test reads `/api/me`, the export and the page's own files for the word).
  - The admin's code is `admin/admin.js`, outside `public/`, sent by `GET /admin.js` only to an admin's session; anyone else gets Express's own 404 for a missing file.
  - Every `/api/admin/program`, `/api/admin/seats/:id` and `/api/admin/held/release` route answers anyone else exactly as an address the app does not have (404 "Not found."; signed out, 401).
- **The email at 23 days** (#65: "one email to the holder at 23 days without use"). It goes in the email tick, to each holder whose seat lapses within 7 days, once per stretch between saves (`seats.warned_at`), only to the holder's own confirmed address (`email_verified_at`).
  - Nothing a request does sends it: the server's clock does, so it cannot be aimed at an address or sent more often.
  - It is counted with the confirming emails (`place("seat", ...)`: 3 an hour per address and the others' 60 a day), and with no room it is tried at a later tick.
  - The seat is marked warned only once the email is sent, so a send that failed is tried again (nobody can ask for this one).
  - One that failed, or was dropped from a full outbox, is tried again no sooner than `LIMITS.seatMailRetryMinutes` (6 hours) later, so an address that always fails cannot use up the day's emails. That wait is in memory, so a restart may try once more sooner (left as it is; named for Josh on PR #279).
  - Its subject is "Your early-adopter seat on Snap and Log is about to end"; it says the holder holds an early-adopter seat of 10 free AI uses a day, that the seat ends on a given day unless a meal or a weight is saved, and the 3 a month after it.
  - The full outbox is `LIMITS.mailOutbox` (200 emails waiting).
  - It is not sent once the seat has lapsed, though the seat tick has not yet marked it. It names no one and carries no token.
  - Not sent to a holder with no confirmed address, such as one with only Google: Google gives an address, but it was never confirmed by this app's link. Josh, 2026-12-07, #278: "The in-app notice is enough".
- **Before deploying.** The workspace's Anthropic spend limit must be above the free budget plus what seats can spend. See "Settings and the API key" in `docs/hosting.md`.
- **A rollback after the launch** to code from before the program (left as it is; a question for Josh on PR #279): the old code opens the database and works, but the program is off while it runs.
  - Every account has the daily cap of 20 and no budget.
  - A saved meal or weigh-in does not set `last_saved_at`, so a holder may lapse after rolling forward though they saved.
  - The free calls it makes have `free` NULL, so they never count toward a month or the budget.
  - The new columns (`reserve_microusd`, `held_at`, `ai_spend.declined`) are NULL on its rows, which hold nothing and count as calls.
  - The reviewer of PR #279 ran `main` on a database the launch had migrated, and the branch on it again: every start worked. That was before the two new columns, which old code does not read, so they do not change the result.

## The admin's comparison

- **Off unless `COMPARE_MODELS` names a model** (since 2026-12-24): an admin then gets the usual model's one estimate, with no `comparison`, as everyone does. The rest of this section is what happens when it is set.
- An admin's meal estimate is run on several models at once (issue #45), so Josh can judge whether a cheaper model is good enough.
- `POST /api/analyze` asks the usual model and each model in `COMPARE_MODELS` (comma-separated, such as `claude-opus-5-5,claude-haiku-5-5`) in parallel, and replies with the usual `estimate` plus `comparison`: every model's estimate, time, tokens and cost.
- The usual model's failure fails the request, as it would with no comparison; another model's failure is just that model's result.
- The screen shows them all, and "Use this one" starts the draft from another model's.
- Every answer is kept in `comparisons` and `comparison_results`; saving the meal fills in `comparisons.meal_id` and `picked_model`, so the meal as the person corrected it sits beside what each model said.
- A comparison counts once toward the daily cap; the other models' calls are `ai_calls` rows with `extra = 1`, which the usage total includes and the cap ignores.
- Food lookups and label reads are not compared. Nobody else's request changes at all.

## The serving-size guess (issue #213)

- A scanned product that no database gives a serving for (Open Food Facts, then the USDA borrow of #212, then the page's reader of the printed text have all had their chance) gets the AI's guess at the usual serving.
  - `makeServingGuesser` in `server/analyze.js` asks **Claude Haiku (`claude-haiku-5-5`)**, whatever `CLAUDE_MODEL` says (`server/index.js` builds it with no model).
  - It is given only the product's name (cut to 100 characters), brand (60) and calories per 100 g, between `<product>` tags. Control characters, line separators and angle brackets become spaces.
  - The system prompt says the tag holds data from a database anyone can edit and is never to be obeyed.
  - The reply is the zod schema `ServingSchema` (`serving_g`, `serving_text`), read as strictly as every other call.
  - `fitServingGuess` then keeps it only when `serving_g` is a number from 2 (`MIN_SERVING_G`, #212) to 5,000 (the largest serving a product is saved with), and cuts the text to 60 characters. Anything else is no guess, and the screen stays at "No serving size is known".
  - Not applied: "more than the package". The products table does not keep the package size, and the measurement found the package size made no difference to the guess, so it is not fetched or stored, and the prompt does not mention it.
  - `servingRequest` still takes an optional `quantity`, which the server never passes. `scripts/serving-guess-pilot.mjs` does, unless run with `--no-quantity`, to measure the package-size variant, so it is not dead code.
- **Whose product.** Only a shared product from a food database (Open Food Facts' in `off_products`, or USDA's in `products` with `user_id` empty; issue #120).
  - Never the person's own row, whatever its source (`edit` or `label`): they typed it or photographed the label and can type the serving, and a name they wrote must not be sent to the model.
  - A person with their own row over a shared one (a correction of its numbers, with no serving) is not guessed for either: they see "No serving size is known" with "Type the serving size". That costs them the guess; letting them have it would let anyone put text of their choosing into the prompt.
  - A store's own number (`storeBarcode`: weighed food, a store's own UPC-A or EAN-8) is refused with a 409 on the server, as well as skipped by the page.
- **Measured before it was built, 2026-12-02** (`scripts/serving-guess-pilot.mjs`), on 29 packaged products from Open Food Facts whose records carry a serving, the model given only what the feature has. With the prompt as shipped: 21 of 29 within 10%, 22 of 29 within 25%, 1 off by more than 50%, 1 with no serving given. Median latency 0.86 s, slowest 1.3 s.
  - Light snacks sold by volume, and mixes, are where it is badly off. It is a guess, and the screen says so.
  - Not tested: a store-brand or imported product (the products were mostly branded US packaged foods), and run-to-run spread (one run per variant).
  - The products, the other prompts and the worst cases: `docs/history/ai-calls.md`.
- **Model and price, read 2026-12-02.** API id `claude-haiku-5-5`, and its price for prompts up to 100,000 tokens, base input $0.10 / MTok and output $0.50 / MTok (over 100,000 tokens it is $0.50 and $2.50; a guess is under 1,000 tokens).
  - `costUsd` takes it from the `PRICES` table in `server/analyze.js` (`"claude-haiku-5-5": [0.1, 0.5]`, with the date read in the comment above it).
- **The call.** It gives up after 8 seconds (`SERVING_TIMEOUT_MS`; the guesses took 0.9 s at the median and 1.3 s at the slowest) and is never retried (`maxRetries: 0`; the SDK's default is two retries, so three billable requests to one call).
  - Both are set on the client `makeServingGuesser` builds, so the person's own estimates keep the defaults.
  - A test stubs `fetch` and counts one request for a 500.
- **The cap, and what counts.** The nearest cases (`aiCall` for lookups and label reads) count a call as one of the daily estimates. This one does not (the issue's default): its `ai_calls` row has `extra = 2` (the admin comparison's other models are `extra = 1`), which the cap's count ignores.
  - It is still refused over the person's daily cap and by the window for unanswered calls (`startAiCall` runs the same checks), and recorded with its tokens in `ai_calls` and `ai_spend`.
  - Its own bound is **30 attempts a UTC day** (`servingGuessesPerDay`), counted from the `ai_calls` rows with `extra = 2`.
  - `startAiCall` writes the row before the call, so every attempt that gets as far as the model is counted: answered, unreadable, refused, failed, timed out.
  - The row is never deleted, so saving a serving, which removes the guess, gives no attempt back. Counting the `serving_guesses` rows instead would let a loop of save, ask, save make unbounded calls (evidence: `docs/history/ai-calls.md`).
  - The check and the insert have nothing awaited between them, so a burst cannot pass the count together; 20 requests for one barcode make one call (`guessing`, in memory).
  - `servingGuesses` (2,000) bounds the stored guesses, not counting those a real serving has since replaced.
  - That is at least as strict as the photo estimate's cap, which counts `ai_calls` rows for the day in the same way and gives back only a call that failed before an answer; the guess's failures are not given back, only the unanswered window applies to them too.
- **Worst-case spend.** Per account per UTC day: at most 30 attempts, each one request (no retries).
  - The most a request can cost is its input, about 700 tokens with the system prompt, at $0.10 / MTok ($0.00007) plus 1,000 output tokens (`SERVING_MAX_TOKENS`, thinking included) at $0.50 / MTok ($0.0005): about $0.00057.
  - So **at most about $0.017 per account per day**, and about $0.0024 at the measured cost.
  - A call Anthropic refuses for the spend limit is a 503, counted in the unanswered window (10 in 15 minutes), which then holds the account back with no request sent (a test sends 14 scans against a spend limit: 10 reach the API, 4 do not). Nothing was run against a real spend limit.
  - A timed-out call that the model later finished may be billed although nothing was recorded; it is counted as an attempt, so it is inside the 30.
- **What is remembered.** `serving_guesses` (user, barcode, `serving_g` or NULL, text, UTC day; unique per user and barcode; deleted with the account) is written only when the call has an outcome, never before it.
  - So a crash or a restart mid-call leaves nothing, and a second request during the call sees an answer that is not there yet (not "asked, no answer").
  - A guess is kept. A refusal by the model (a 422) or an answer out of range is kept with no `serving_g` for 30 days (`servingRefusalDays`), then asked again.
  - A reply that was cut off or could not be read, an error and a timeout are not an answer and are not kept, so the next scan asks again; every such attempt still counts toward the 30.
  - `productOut` adds `serving_guess` and `guess_asked` to a product that has no serving and has a row here. It is never read for anyone else and never copied into the shared catalogue row, so the shared row, its `source` and its credit line are untouched.
  - The real serving wins: a catalogue row that gains one (the #212 borrow, or a database's later edit) is shown with it and the guess is ignored (and not counted toward the 2,000); the person's own typed or photographed serving (`saveOwnProduct`, any saved serving) deletes the row.
  - The export has a `serving_guesses` section; deleting the account takes the rows by the cascade (`test/db.test.js` and the delete-account test in `test/api.test.js` hold both).
  - A rollback to the code before this change, with rows in the table, was run on a file database on 2026-12-02: the old code opens it, deletes an account with rows in the table (the cascade), and the new code reads the rest back.
- **Why the page asks, not the lookup.** The page asks (`POST /api/foods/barcode/:code/serving-guess`, `askServingGuess` in `public/app.js`) after it has shown the product, once, when nothing gives a serving and the product is a database's and not marked asked.
  - The scan stays as fast as it was, the screen can say "Asking the AI for the usual one…", and a failure, the cap, the spend limit or a full database only leave the existing "No serving size is known" screen (the error is not shown).
  - The guess starts the amount at 1 serving unless the person has already typed one, and the screen says "This serving size is the AI's guess, not what is printed: 3 cookies (35g). Check it against the package, or give the real one.", with "Type the serving size" and "Photograph the label" still there.
  - "These numbers are wrong" does not fill the serving field from a guess. The "Use up what's left" screen's note says the serving is a guess.
- `FAKE_AI=1`: `fakeServingGuesser` answers 35 g, "3 cookies (35g)"; barcode `33333335` (`FAKE_NO_SERVING_BARCODE`) is a fake product with no serving to try it on.
- Not checked: Haiku against the live API beyond the 87 measuring calls (the route has only run against the stubbed `fetch` and the fake guesser); a real timeout (the stub throws the SDK's timeout error at once; the 8 seconds were not waited for); a real spend limit; a real phone; whether people read the "guess" line.

## The food lookup is a list of foods

- `POST /api/foods/lookup` (`FoodSchema`, `fitLookup` in `server/analyze.js`) returns 1 to 4 foods, each with its own name, calories and macros per 100 g, `unit_plural`, `unit_g` and a starting `share` by weight, plus a `title` for the whole and the notes sentence that carries the assumption about the split.
  - The prompt says to keep the four that matter most and name the rest in the notes; the server also cuts to 4 (`FOODS_MAX`) and prefixes the notes.
  - Each food is clamped as the single food always was.
  - `normalizeShares` makes the shares sum to 1: a missing, zero, negative or non-finite share counts as 0, and when none is above 0 the foods share equally.
- The answer's `food` keeps the fields it had (`name`, `kcal_per_100g` and the other numbers, `unit_plural`, `unit_g`, `notes`) as the blend at the starting shares (the measure is empty for a combination), and `foods` and `title` sit beside them. For one food the blend is the food itself.
  - Reason: a phone may hold the old `public/app.js` while the new server answers (the new-version notice in `docs/front-end.md` only asks for a reload on the next call, and gives no rule for response shapes), and that page reads only the old fields.
  - Drop them once no old page can be open.
- `FAKE_AI=1`: text containing "three" gives three foods, text containing the word "with" two, anything else the one peanut butter.
- A lookup is saved for the person (issue #251), and text that matches a saved one is answered from it: no Claude call, no `ai_calls` row, not counted toward the cap and served over it.
  - "Ask again" on a saved one is a real call (`food lookup again:` in the log), held to the cap and recorded like any. A reuse logs `food lookup reused:` with no tokens.
  - See "Recent lookups" in `docs/meals-photos-export.md`.
  - A field added to the answer must also go in `LookupAnswer` beside `fitLookup`, or saved answers come back without it.

## The weight of the food

- A photo estimate can be given the weight of the food (issue #157). The Log a food screen, and the check screen's "Ask the AI again", have an optional field "Weight of the food, without the plate" with a unit chooser: grams (the default), ounces or pounds.
- The field is text with `inputmode="decimal"`, not a number field: a number field drops a typed comma, or empties itself and the weight is silently left out.
  - Only digits with one point or comma are accepted; anything else shows an error.
  - Under the field, "= N g will be sent" shows what the unit makes of the number, which is kept as typed when the unit changes.
- `weightInGrams` in `public/app.js` is the one place a unit becomes grams (1 oz = 28.349523125 g, 1 lb = 453.59237 g, rounded to 0.01 g).
- `POST /api/analyze` takes `weight_g` and only grams, more than 0 and at most 20,000. Anything else (a string included) is a 400 from the route's schema, before the call counts toward the cap.
- The server rounds the weight to two places first (a weight that rounds to 0 is a 400).
- It is not pasted into `note`: `weightLine` in `server/analyze.js` adds its own paragraph before the description:
  - "Weight: the person weighed the food on a scale, without the plate, and it came to N g (for a drink, count a gram as a millilitre). Unless the person's description says it covers only part of the meal, that is everything in the photo. The foods' weights in your reply should add up to about N g."
- The system prompt is not touched (it already said to split a given whole-meal weight across the items), and with no weight the request is exactly what it was before the field existed (a test compares the text).
- The reply is never rescaled. When the foods' grams differ from the weight by more than 10%, the check screen shows both totals (`weightMismatch`, updated as the person edits a food's grams; shown only when every food has a weight) and changes nothing.
- The unit last chosen is kept in the browser's `localStorage` (`weightUnit`), not on the account, and the page works without storage.
- The weight is not saved on the meal. An admin's comparison sends it to every model and keeps it in `comparisons.weight_g` (NULL for none), and the data export includes it.
- The fake AI (`FAKE_AI=1`) scales its canned foods to add up to the weight.
- Not checked: what the real model does with the new line, whether its grams add up, and whether a weight makes estimates better (#74). Tried by hand only with `FAKE_AI=1` in Chromium at 390 px wide, not on an iPhone.

## max_tokens and fitting the reply

- Each kind of Claude call has its own `max_tokens`, thinking included (issue #32 finding 1):

| Call | `max_tokens` |
| --- | --- |
| Photo estimate, and each admin comparison model | 4,000 |
| Food lookup (a list of up to 4 foods; not measured, a limit only costs what is used) | 3,000 |
| Label read | 2,000 |
| Serving guess (`SERVING_MAX_TOKENS`, above) | 1,000 |

- The evidence: the 16 calls with tokens on production by 2026-12-01 used at most 1,442 output tokens (Opus at most 999; none were on Sonnet 5.6), and the longest estimate the limits below allow is about 2,500.
- A reply cut off at the limit (`stop_reason` `max_tokens`) answers 502 "The AI's answer was cut off. Try again."
- Only a reply with `stop_reason` `end_turn` is read, from its last text block. Sonnet 5.6 can stop with `schema_enforcement_failed` (HTTP 200, billed), and Anthropic says to discard that reply: it answers 502 as unreadable, with its tokens recorded (platform.claude.com/docs/en/build-with-claude/structured-outputs/troubleshooting, read 2026-12-24).
- `ai_calls` has no column for the kind of call, so the per-kind numbers can only be tuned from the log lines (`estimate ...:`, `food lookup:`, `label read ...:`).
- A reply is cut to fit, never refused for its length (issue #32 finding 1).
  - The SDK sends a zod `.max()` only as description text and checks it after the reply is paid for, so the schemas carry no `.max()`.
  - They tell the model the limits in words ("At most 120 characters.", and "List at most 30 items." in the estimate's system prompt).
  - After reading, `fitEstimate`, `fitFood` and `fitLabel` in `server/analyze.js` cut the reply to what `POST /api/meals` and `PUT /api/foods/barcode` accept.
  - Titles, names, portions, brands and serving texts go to 120 characters, ending in "…"; notes, which are only shown, to 500; the household measure to 60.
  - An estimate keeps its first 30 foods, and its notes then say how many were left out.
  - Every number in an estimate or a lookup is clamped into the routes' ranges, and a label's serving size to 0 to 5,000 g.
- A label's numbers for one serving are not cut in proportion to its serving size, because that cut a misread serving or calorie count into a product that looked right (190 kcal in a serving misread as 3.2 g became 28.8).
  - Each is only kept between 0 and 100,000 kcal or 10,000 g, more than the largest serving could hold.
  - Left as read, a misread pair is impossible per 100 g, and the label form refuses it (`per100Problem` in `public/app.js`) until the person corrects it; a number cut to its ceiling is impossible for every serving the app accepts, so that is refused too.
- A food with no name becomes "Unnamed food", because the editor drops a nameless food, calories and all, on save. A label or lookup with no product name is left empty for the person to type.
- The limits on what is saved are copies of those in `Meal` and `Item` in `server/meal-routes.js` and `ProductEdit` in `server/barcode-routes.js`. `test/analyze.test.js` saves replies that reach every one of them through those routes (17 limits when counted on 2026-12-01), so lowering one there alone fails it.
- Do not `.describe()` the estimate's `items` array: zod then sends the item schema as a `$ref` instead of inline.

## What is recorded

- Every call the API answered is recorded with its tokens in `ai_calls`, including those whose answer could not be used: cut off, unreadable (502 "The AI gave an answer the app could not read. Try again."), refused (422), and an admin comparison model's failure, whose tokens also go in `comparison_results`.
  - `AnalyzeError.usage` carries the tokens, `aiCall` and the comparison code record them, and their log lines end in ` failed`. They count in `/api/usage` and its cost.
  - To get there, `ask` gives `client.beta.messages.parse` an output format whose `parse` returns the text unchanged, because the SDK's own parse throws on a bad reply and its usage is lost with it; `readReply` then checks the shape with the zod schema.
  - A call the API never answered (a 5xx, no connection) has no tokens, and its row stays NULL and is marked `unanswered` (see below).
- A fallback (`fallbacks: "default"`, sent for every model but Haiku): when the model declines, the API runs the request again on another model in the same call, and `response.model` names the one that answered.
  - The top-level `usage` then covers only the attempt that answered, and `usage.iterations` lists every attempt, each billed at its own model's rates (the claude-api reference's model-migration guide, "Billing", read 2026-12-07: "`usage.iterations` is the per-attempt source of truth"; a declined attempt is reported whether or not it was billed, and whether it is depends on the kind of decline).
  - The entries' fields are from the installed SDK's types (1.14.0, `BetaMessageIterationUsage` and `BetaFallbackMessageIterationUsage`): `type` (`message` for a declined attempt, `fallback_message` for the one that answered), `model` (may be null on a `message` entry), `input_tokens`, `output_tokens`, and cache fields, which are 0 because the app sends no `cache_control`.
  - `ask` reads them into `usage.attempts`: `ai_calls` keeps the answer's tokens, and `ai_spend` gets a row for each attempt, so the budget counts every attempt reported, more than was billed when a declined one was not, never less.
  - A null model is counted at the highest prices known.
  - Not checked against a live fallback: `test/analyze.test.js` sends the documented shape through the stubbed `fetch`.
- `ai_spend` is what AI calls cost with no person on it, so spend totals survive a deletion: one row per call whose usage is known (UTC day, model, tokens, `extra`), and one more for each attempt a model declined before a fallback model answered (`declined = 1`; the admin screen's count of calls leaves those out).
  - `recordUsage` writes `ai_calls` first, then `ai_spend`; a failure to write `ai_spend` is logged (`ai_spend: could not record`) and never fails the request.
  - When the table is first made, and only then, it is filled from the `ai_calls` rows that have tokens, in the same transaction, so history from before is in it and nothing is counted twice.
  - Triggers refuse any UPDATE or DELETE.
  - Its `free` column marks a call of the free AI program, and the program's budget reads those rows (above); `/api/usage` and the daily cap still read `ai_calls`.

## The spend limit

- A spend limit is told apart from a bad photo and a busy moment (issue #115). In `ask` in `server/analyze.js`, before the general 400 and 429 branches, these all answer 503 "The AI is unavailable right now. You can still enter the meal by hand." and log `AI spend limit reached:` with Anthropic's own message:
  - a `BadRequestError` whose `apiMessage` starts `You have reached your specified` (a limit the customer set, for the organization or a workspace);
  - a `RateLimitError` whose `errorCode` is `enforced_spend_limit_reached` (the usage tier's monthly cap; "busy, try again in a minute" would be wrong there for up to a month);
  - any 402 (`billing_error` on Anthropic's errors page), matched by status alone, because the page gives no message for it.
- The 400 that an account with no prepaid credit left is said to get ("credit balance is too low") is NOT matched: its wording is in no page of Anthropic's docs that was read (errors, rate-limits), and a guessed prefix could swallow real bad-photo errors. It still says "could not read that photo".
- Confirmed from Anthropic's rate-limits and errors pages (read 2026-12-01) and the installed SDK's source (`APIError` sets `apiMessage`, `errorCode` and `details` from `error.error.details`).
- Not provoked on a live key: `test/analyze.test.js` uses the documented bodies through the stubbed `fetch`; the 402's body is invented to the documented type.
- The cap: such a call uses none of the person's daily estimates. `startAiCall` writes the capped `ai_calls` row before the call, and a spend-limit failure has no tokens (none recorded in `ai_spend`), so `giveBack` gives the place back by marking the row `unanswered` with the time (issue #125). Such calls count in the short window described in "A call that failed before an answer" below.
- Retries: the SDK retries every 429 twice, waiting about 0.5 s then 1 s, unless the reply says `x-should-retry: false`.
  - The server's client is built with `noRetryAtSpendLimit`, a `fetch` wrapper that adds that header to the tier cap's 429 only, so it is one request, not three (the test counts the stub's requests: 3 with the SDK's default, 1 with the wrapper; other 429s are still retried).
  - The 400 and 402 are not retried by the SDK anyway.
- Admins get `ai_warning` on `GET /api/days/:day`, in red on Today beside `backup_warning`; nobody else gets the field. It says when the limit was last seen and that it clears at the next estimate once the limit is raised.
  - It is this process's memory: it goes with a restart, and a call clears it only if the call began after the limit was seen (a counter orders them), so an admin comparison's other model, already under way, cannot clear it.
  - After the limit is raised the warning stays until someone makes an estimate.

## A call that failed before an answer

- A call that failed before an answer gives its place in the daily cap back (issue #125).
- A person's estimate is used up by a call Anthropic answered, which is recorded with tokens, usable or not (cut off, unreadable and refused all count), and by any failure not known to be pre-answer.
- `ask` in `server/analyze.js` marks the error `unanswered` (`unansweredError`) in exactly these branches:
  - a 5xx (`err.status >= 500`, which is every 500, 504 and 529);
  - a connection error that is not a timeout;
  - any 429 (busy or the tier cap), and the spend-limit and billing replies of #115;
  - a rejected key (401, 403);
  - a missing key: the SDK client is made without a key and throws a plain `Error` "Could not resolve authentication method" as it builds the request, before anything is sent;
  - any other error status that turns the request away whatever the person sent (#283): a 404 `not_found_error` (the errors page: "The requested resource was not found"; for this app, a model the account cannot use, a setting no request can change), a 409 `conflict_error` ("The request conflicts with the current state of a resource"), and a 422 or any other 4xx not marked `invalid_request_error`.
- That line is the published terms' (`docs/legal/terms-of-use.md`): a request the AI service refuses "because it cannot use what was sent, such as a photo it cannot read" is a use; one that fails because it "is busy, has a fault of its own or will not take the app's requests" is not. The decision and its reasons are on #283 (the code changed to match the terms; the terms did not change).
- `aiCall`, and the admin comparison for the usual model, call `giveBack` only for such an error with no tokens, which stamps `ai_calls.unanswered` with the Unix time from the app's clock (`now`). The cap counts rows with `extra IS NULL AND unanswered IS NULL`.
- Kept (not given back):
  - a client timeout (`APIConnectionTimeoutError`; the model may have run and been billed after the SDK stopped waiting; the SDK's timeout is its default 10 minutes);
  - a 400 the person caused (a photo the API cannot read); the spend-limit 400 is the exception, told apart by `spendLimitKind`;
  - a 413 `request_too_large` (what was sent is over the API's size limit; the app's own body limits make it unlikely), and another 4xx marked `invalid_request_error`, which the errors page (read 2026-12-09) says the API "might also use ... for other 4XX status codes not listed";
  - anything thrown after the response arrived (`fitEstimate`, reading `response.usage`, a bug).
- The row is still written before the call, so N requests at once are still bounded by the cap: each in-flight call holds a place until it ends, and a burst of ten at a cap of three sends three to Claude (tested with the stubbed calls held open, whichever way each ends).
- What Anthropic's documentation says about billing for these was read on 2026-12-01 (platform.claude.com/docs/en/api/errors and /handle-errors): it lists the statuses, says the 400 is also used for a spend limit you set, that a 504 or 500 can be a `timeout_error` and that the SDK retries connection errors, timeouts, 408, 409, 429 and 5xx; it says nothing on whether a failed request is billed.
  - So "unanswered" means only that no answer reached the app, not that nothing was billed; a 5xx after the model ran, for one, might be.
  - The 5xx and the lost connection are given back anyway, a risk of small extra spend that was not measured.
- Failures are not free retries. Unanswered rows are counted in a rolling window, `LIMITS.aiUnanswered` (10) in `LIMITS.aiUnansweredMinutes` (15) per person, by the time `giveBack` stamped, which the client cannot choose.
  - At 10 in the window the next call is a 429 "The AI has not answered your last 10 requests. Try again in N minutes." (N is when the oldest of them leaves the window, rounded up) and Claude is not asked.
  - Spend-limit failures count too, so after the owner raises a limit people are back within 15 minutes.
  - Calls still under way count in the same number, because any of them may turn out unanswered (`ai_calls.started`, the app's clock in seconds, set when the row is made and cleared by `finish` when a call ends kept, such as a timeout or the person's own 400; an answered call has tokens and a stamped one has its stamp, so neither is pending).
  - When the stamped ones alone are under 10 but with the pending ones reach it, the 429 says "You have too many AI requests under way. Wait a moment and try again."
  - A row left pending by a crash or restart counts only while its `started` is inside the window, so it ages out with it.
  - The query (`AI_COUNTS_SQL`, exported for the test) reads `utc_day >=` a day before the window's start, so a call that started before midnight and was stamped after it is still found, and it uses the `ai_calls_user_day` index (the test asserts the plan names the index, on 4,000 rows).
  - `utcToday` reads the app's injected clock too.
  - A person who has 10 calls in flight at once, answered or not, is refused the 11th until one ends.
- The worst case, per person per UTC day: at most the cap (20) answered or kept calls, plus starts that are under way or end unanswered, at most 10 in any 15 minutes (a start is counted from the moment it is made, so a burst cannot add to it).
  - The SDK is the default client (`maxRetries` 2, read in its source), so each start that fails with a 5xx, a lost connection or a 429 that is not the spend limit can be up to three attempts at Anthropic.
  - None of this was measured against a real outage.
  - The body limits and the 8 MB photo cap bound the cost of one request.
- An admin's comparison whose usual model fails unanswered gives its capped place back even when another model's answer was billed; that one is kept as an `extra` row, which never counted toward the cap. Left as it is.
- Old code (a rollback) counts the stamped rows against the cap, which only makes it stricter.
- The rows show in the export's `ai_calls` with no model or tokens, as unanswered calls always did.
- Not checked: against a real outage or a real missing key.

## When the process is stopped

- A process killed with a free call under way leaves that call held at its worst case (about $0.49 for an estimate with no photo) and one of its account's uses, until the month ends or an admin lets it go (#283).
- So on SIGTERM (`server/shutdown.js`, wired in `server/index.js`) the server:
  - takes no new connection (`server.close()`), and refuses every new AI call with a 503 "The server is restarting. Try again in a minute." before anything is written or sent (`app.locals.stopAiCalls`; a keep-alive connection that had a request under way stays open, so a request can still arrive on it);
  - waits for the AI calls under way (`inFlight` in `server/app.js`, every call `startAiCall` started, free or not), which end and are recorded as always, so a free one is counted at what it cost;
  - then waits, in what is left of the time, for every request under way to be answered, so the answers reach the people who asked;
  - then exits with 0. A call still under way when the time is up is logged with its `ai_calls` id ("Stopping with N AI calls still under way") and stays held.
- The wait is a second less than the host allows between SIGTERM and SIGKILL (`stopWaitMs`): 4 seconds on Azure as set today. The figure, its source, and the startup command that lets SIGTERM reach `node` there (`exec node server/index.js`, #344) are in "When the host stops the app" in `docs/deploy.md`.
- Tested by driving the handler and the app with a real server on 127.0.0.1 (`test/free-ai.test.js`), not by sending a signal. On Windows, as Node's docs on signal events say, SIGTERM can be listened for but never arrives (sending one ends the process unconditionally), so the handler never runs there; Ctrl-C (SIGINT) still stops the server at once in a terminal.
