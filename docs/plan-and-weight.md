# The plan and the weight log

The calorie goal and the calculated plan, the weight log and its averages, the projected clothing sizes, and the suggested goal weights.

The routes are in `server/plan-weight-routes.js` (`registerPlanWeight`), apart from `GET /api/days/:day`, which is with the meal routes in `server/meal-routes.js`, and the arithmetic in `server/plan.js`.

## The goal and the plan

- Weight is stored and shown in pounds.
- The calorie goal is either a fixed number or a calculated plan (issue #14; the logic was ported from a spreadsheet, the source of "the sheet" below).
  - A plan is on when `users.plan_start_day` is set.
  - The goal is then TDEE (Mifflin-St Jeor times an activity factor; the plan form names the equation and links its paper, so a change to it changes those words) minus the deficit that loses `pace_pct` percent of body weight a week, rounded to the nearest 100.
  - The fixed goal is used until the person has logged a weight.
- **Age comes from the year of birth alone** (`users.birth_year`, since 2026-12-22; before, the whole date).
  - `ageOn` in `server/plan.js` takes the birthday as 2 July, the middle of the year, so the age is at most 183 days (0.501 years) from the real one and still goes up day by day. At 5 kcal a year of age at rest and the highest activity (1.9), that is at most 4.8 kcal a day. The goal is rounded to 100, so it is the same as from the exact date, or one step of 100 away when the unrounded figure is within 4.8 of a rounding edge.
  - Adults only: a plan is refused only when the year rules out 18 or more on its first day, or an age under 120 (`adultOn`: that year less the birth year is under 18, or over 120). Someone who turns 18 later that year is let through, because the year cannot tell them from someone who already has; sign-up has its own 18-or-older box.
  - `birth_year` is a whole number from 1900 to 2100, refused otherwise with "birth_year: Give the year you were born, from 1900 to 2100." Both forms ask for a number from 1900 to this year ("Birth year").
  - Older code (a TestFlight build, or a page left open) sends `birth_date`: `withBirthYear` reads its year and drops the rest, and the answer says `birth_year` alone. That build then shows no birth date and asks for one again before it saves a plan, and everything else in it works, so `MIN_APP_VERSION` was not raised. Take `withBirthYear` out once no such build is in use (TestFlight ends a build 90 days after its upload).
- Every plan calculation uses the 7-day average weight, falling back to the last weigh-in. A day with no weigh-in must never count as zero.
- The weight log's average beside each weigh-in is worked out in one pass, by `weekAverages` in `server/plan.js` (issue #78), and must give exactly what `weightOn` gives for that day. Do not call `weightOn` once per weigh-in: for 4,000 weigh-ins that took 15 seconds and held up every other request meanwhile.
- The pace can be picked as a goal weight and a date to reach it by.
  - `PUT /api/plan` with a `goal_day` ignores any pace sent and works the pace out, as the goal line's own formula solved for the pace, so the line lands on the goal weight on that day.
  - It is worked out once, when the plan is saved, from the weight on the plan's start day, and stored in `users.pace_pct` beside `users.goal_day`; weigh-ins changed later do not move it until the plan is saved again.
  - A date that needs more than 1% a week is saved, not refused: the pace is not capped. The `pace_faster_than_advised` field of the user in every answer that carries one (not a column; worked out by `paceAboveAdvised` in `server/plan.js`) is true when the pace is above 1% a week (with 1e-9 of slack, so a pace worked out to exactly 1% is not flagged), and the screens then add "That is faster than usually advised." after the pace: the page's plan line and the line under the date, and in the iPhone app Today's plan line (`PlanLine`) and the line under the date (`GoalForm.paceLine`), which both work the same test out from `pace_pct`. Nothing else changes with the pace. The worked-out pace is always under 700% a week, so the goal line never reaches zero.
  - Saving a plan with an ordinary pace clears `goal_day`.
- Three plan rules are not in the sheet: a floor on the goal (1,200 kcal female, 1,500 male), adults only (18+), and the pace sent as a number (`pace_pct` in `PUT /api/plan` with no `goal_day`, and so every pace in the page's list) is held to 1% a week at most (`MAX_CHOSEN_PACE_PCT`) (above 700 the goal line would fall below zero); a pace worked out from a goal date is not capped, and is flagged above 1% (see above).
- The goal moves when the person is off the goal-weight line (issue #15; the sheet's "Goal Miss Adjustment").
  - `missAdjustment` in `server/plan.js` spreads the miss over 14 days: (goal weight for the day less the 7-day average) times 3,500 over 14 is added to the goal, so being under the line gives calories back and being over it cuts more.
  - Either way it is at most half the deficit; the sheet capped only the giving back.
  - It is applied before the rounding to 100 and the floor.
  - It is zero on a day with no weigh-in in the 7 days ending on it, because an old weight against a line that kept falling would cut the goal of anyone who stopped weighing in.
  - The sheet's +/-20 kcal "Did lose weight" ratchet is not built.

## Sizes and goal weights

- The Weight screen projects pants waist sizes (issue #22; from the same spreadsheet).
  - The person gives one pair, a waist size and the weight it fitted at (`users.waist_in`, `users.waist_weight_lb`).
  - Waist is assumed to shrink in proportion to weight, so each size two inches down has a weight, and its date is the first day the goal-weight line reaches that weight.
  - No plan, or a pace of zero, means weights but no dates. It is a rule of thumb, and the screen says so.
- Shirt sizes are projected the same way from `users.shirt_size` and `users.shirt_weight_lb` (issue #23), by a rule Josh chose on 2026-11-30: the sizes count up from XXS as equal steps in weight, so an XL (6 steps) at 222 lb makes an L fit by 185 lb. No study backs it; he judged it good enough.
- Both projections share `goalLine` in `server/plan.js`. Their sizes are rows of the road (below, #109), and the pair each hangs off is set in the editor behind "Edit" (`sizeEntry` in `public/app.js`, one for both).
- Settings suggests goal weights for a man's height (issue #24), from Martin Berkhan's formula for maximum muscular potential: height in cm less 100 is the weight in kg at 5% body fat, and each 5 points of body fat above that adds 5% of that weight, so 5 ft 7 in gives 155, 162 and 170 lb.
  - It is worked out in `public/app.js` as the height is typed, and nothing is stored; tapping one fills the goal weight field.
  - The formula covers men only, so women see no suggestion.

## The Weight screen: the road to the goal (issue #109)

Design C, "Road to goal", built 2026-12-06 with the decisions Josh left on the issue that day; where they and the issue's body differ, the decisions hold.

- **What the screen is, top to bottom.** One row to log a weight (the day, the weight, Save); a lead card; "What comes next", the road; the chart (120 px high); and the weigh-in log behind one row ("All 21 weigh-ins"), where each weigh-in has Change (which fills the top row with its day and weight) and Delete.
  - The log shows the newest 365; `GET /api/weights` also gives `weigh_ins`, how many there are in all.
- **The day to log for** is a word ("Today", "Yesterday", "Wed, Dec 2", and with its year when it is not this year: "Sun, Nov 30, 2025") with a real `<input type="date">` laid over it unseen (`.daypick`), so a tap on the word is a tap on the field and a phone opens its own picker.
  - A desktop browser opens its picker only from its icon, so a click also calls `showPicker()`.
  - The field's `min` is 2000-01-01 and its `max` the phone's today. A day outside them is refused on the page in its own words ("That day has not come yet." or "Pick a day from Jan 1, 2000 on."), as a browser's own message would point at a field nobody sees, and the day there was is kept.
  - The weight field's placeholder is "Weight", with "lb" written after the field, so nothing is cut at 320 px; on a screen too narrow for one line, Save takes a line of its own.
  - The field is never narrower than its placeholder (`min-width` in `.logrow .logweight`), so Save moves down before the word is cut: seen in Edge and Chrome at 320, 360 and 390 px.
- **The lead card.** Losing: the pounds to go, a bar from the start weight to the goal weight filled to the 7-day average, and one sentence on the average against today's point on the goal line.
  - The bar's words are "Start 248 lb" and "Goal 198 lb" under its two ends and the next milestone's weight over its tick; every 10 lb mark and size between start and goal has a tick, the next one thicker.
  - Widths and tick places are set through `h()`'s `style` (`el.style.cssText`), which the page's CSP allows.
  - Goal reached: "Goal reached", the bar full.
  - No goal weight (Josh): the 7-day average leads, with a "Set a goal weight" link that opens Settings at the calculated plan with the goal weight field focused (`openGoalWeight`), and nothing read from the goal line (no "above today's goal").
  - Gaining: the average leads, and a line says how far below the goal weight it is.
- **The road is worked out on the server**, by `roadToGoal` in `server/plan.js`, from the phone's day (`?today=` on `GET /api/weights`, the only "today" used; without it `road` is null).
  - It is pure: no clock, no database. The page only draws its `rows`.
  - Each row is one of `start`, `now`, `mark` (a 10 lb mark), `waist`, `shirt` (a smaller size, as the projections give them), `date` (a special date) and `goal`.
  - The goal weight is always the last row (Josh).
- **10 lb marks fall on round numbers** (`tenPoundMarks`): every multiple of 10 strictly between the start weight and the goal weight, so a start of 248 gives 240, 230 and on, never 238.
  - With no goal weight (no plan, or a plan without one) only the next two marks below the average are rows, and only the next two smaller sizes of each kind not yet reached (Josh said two marks; the sizes are cut the same way so the list has an end).
  - With no goal weight the shirt sizes are first cut to the three below the size given (`SHIRT_SIZES_WITHOUT_GOAL`), so fewer than two may be left ahead; sizes already reached stay as rows.
  - While gaining there are no marks.
- **Days on rows.** A weight not reached yet shows the first day the goal line is at or under it (`goalLine(...).dayFor`). Behind the line, that day can already be gone; the row then says "Was due Mon, Nov 2".
  - The goal row shows the goal date the person picked (`users.goal_day`) when the plan has one, as the pace worked out again from it can land a day off.
  - The goal line is read only when it ends at a goal weight: a plan, a pace above zero, and a goal weight not above the start.
  - With no goal weight there are no dates and no weights from the line (Josh, 2026-12-06): the marks and sizes show their weight only, a special date its name and day only, and the page says "Set a goal weight to see when you should reach each one."
  - With a goal weight and a pace of zero, it says "Choose a weekly pace above zero in Settings to see dates."
- **Reached.** A weight reached shows the first weigh-in day its 7-day average was at or under it ("Reached Thu, Oct 1"; `firstDaysAtOrUnder`, one pass of `weekAverages`).
  - Only days with a weigh-in are looked at, so one reached on a day without a weigh-in (an old weigh-in leaving the week) has no day and comes after the passed rows that have one.
  - The day is when they got to it this time: the first weigh-in day after the last one whose shown average was above the weight.
  - So a weight they were under once, climbed back over and are under again counts from the second time, whether that was before the plan began or after (200 lb in January, 262 in August, 250 when the plan began: a size at 250.1 lb was reached on the plan's first day, not in January), and a weight they were never above counts from their first weigh-in.
  - A weight whose last weigh-in day still shows above it (reached only as an old weigh-in left the week) says "Reached" with no day.
- **Every weight is compared as it is shown, to a tenth of a pound.** The 7-day average, the start and each size's weight are rounded before any mark is placed or anything is called reached, and so is each weigh-in day's average in `firstDaysAtOrUnder`.
  - So "Start 230 lb" is never above a "230 lb, Reached" row, and "Now 190 lb" never sits beside "Next 190 lb": an average that shows 190 has reached 190.
  - The goal line itself starts from the start weight unrounded.
- **Order.** Rows reached or gone by are `passed` and come first, in the order they were reached; the page folds them into one line, "✓ 3 milestones reached, 1 date passed", that opens (a plan's start alone says "Where you started").
  - Then now; then the rest by day (on a line) or, with no line, the weights heaviest first and then the dates by day (after now: the next marks and sizes, which are what the person is working toward, then the dates); then the goal.
  - The page shows the next four, then "Show all (N more)".
  - One row is `next`, the first weight after now (never a date): it is highlighted with "Next" and its tick is the bar's labelled one.
- **Special dates** (table `special_dates`: `user_id`, `name`, `day`, `yearly`). A name and one day the person types: a holiday, a trip (its first day), a birthday.
  - "Repeats every year" makes it yearly; it then shows on its next day on or after today (`nextYearly`), and a 29 February falls on the 28th in a year without one.
  - A date shows the weight the goal line has that day. With no line to read (no plan, no goal weight, pace zero, gaining, before the plan began, or after the goal date) it shows its name and day only.
  - So a weight from the line is never under the goal weight, never at or under 0 lb, and never for a day before the plan began (a test tries 2,000 random plans).
  - A one-off date that has gone by is folded with the passed rows.
  - "Add a date" offers the next four US holidays from the phone's day (`holidaySuggestions` in `public/app.js`, pure and tested as it stands), less any name the person has.
  - The holidays: New Year's Day, Martin Luther King Jr. Day (third Monday of January), Valentine's Day, Presidents' Day (third Monday of February), Easter, Mother's Day (second Sunday of May), Memorial Day, Father's Day (third Sunday of June), Independence Day, Labor Day, Halloween, Thanksgiving and Christmas Day.
  - Easter is the Gregorian date, by the anonymous algorithm, tested against Gauss's from 2000 to 2100 and the published dates for 2026 to 2035.
  - The holidays that move each year are filled in for their next day and not ticked as repeating, since a repeating date keeps its month and day. A tap only fills the form; what is saved is still a name and a day, ticked as repeating for the ones on the same date every year.
  - `POST /api/special-dates`, `PUT /api/special-dates/:id` and `DELETE /api/special-dates/:id`, body `{ name, day, yearly }` (strict: nothing else).
  - `day` is a real date from 2000 to 2100, or from 1900 to 2100 when it repeats: a birthday is typed with its real year, and only its month and day place it on the road (the year is kept, and shown nowhere but the editor's field). The page's day field takes years from 1900 as soon as "Repeats every year" is ticked.
  - The name is cleaned by `cleanDateName` in `server/app-helpers.js`: bidi controls and lone surrogates are taken out, control characters and line or paragraph separators become spaces, runs of white space one space, the ends trimmed.
  - A name with nothing that shows is a 400, "Give the date a name.": it needs a letter, digit, punctuation mark or symbol that is not default-ignorable and not the braille blank (U+2800), so a name of only combining marks, tag characters or Hangul fillers is refused.
  - At most `LIMITS.specialDateChars` (60) characters, counted on the name as kept, and `LIMITS.specialDates` (50) dates an account; the 51st is a 429.
  - Every query names the signed-in person's id, so another person's date and one that is not there answer alike: 404, "That date is no longer saved." A change or delete that finds the account gone answers 401, as the other routes do.
  - The page shows a name only as text.
  - `GET /api/weights` gives `special_dates` (id, name, day, yearly) beside `road`. They are in the data export as `special_dates` (name, day, `every_year`) and go with the account.
- **The editor.** One "Edit" button on the road opens "Your dates and sizes" in its place: the special dates, each with Change and Remove, "Add a date", and the waist and shirt pairs, each with Change and Remove. "Done" closes it.
- Every tap target on the screen is at least 44 px high, and no text is under 16 px.
- Tested with `test/road.test.js` (the arithmetic, the API, another person, cleaning, the limit, the holidays), and in `test/api.test.js` (the export, account deletion, a late body), `test/db.test.js` and `test/dbsize.test.js` (refused when full; a change and a delete still served).
- `roadToGoal` adds about 56 ms to `GET /api/weights` for 10,000 weigh-ins (measured 2026-12-06), against 118 ms the report and size projections already took.
- Seen in headless Chromium at 390 and 320 px, dark and light, for no plan, a plan with no goal weight, a losing plan, the goal reached and a gaining plan, with `FAKE_AI=1`. Not seen on a phone.

## The protein goal

- Each person has a daily protein goal (issue #85). The rule is Josh's (2026-12-01): 1 gram of protein per pound of GOAL body weight (`users.goal_weight_lb`), or a number of the person's own.
- `proteinGoal` in `server/plan.js` works it out (the default rounded to a whole gram) and returns `goal_g`, `default_g` and `own`.
- Only the person's own number is stored, in `users.protein_goal_g` (INTEGER, NULL for none). The default is worked out every time, so it follows the goal weight when that changes.
- `PUT /api/protein-goal` takes exactly one field, `protein_goal_g`: a whole number from 10 to 2,000, or null (`{ "protein_goal_g": null }`), which clears the own number and goes back to the default. Anything else, an extra field included, is a 400.
  - 2,000 is above the biggest default (a 1,500 lb goal weight, the plan's maximum), so every default is a number the person could also type.
  - It only updates the `users` row, so it is still served when the database is full (`test/dbsize.test.js`).
- `publicUser` gives `protein_goal_g` (the own number only); the column is in the data export and in the list `USER` in `server/auth.js` that loads the signed-in person.
- An own number that is not an integer from 10 to 2,000 (written into the database by hand: a fraction, a negative, text) is treated as absent, never served as the goal (`validProteinGoal`); a worked-out default below 1 g is no goal either.
- `users.protein_goal_g` is one of the "bad integer in a column the app reads" cases the docs admit elsewhere: an integer above 2^53 there breaks that person's sign-in as `users.calorie_goal` would, and nothing was done about it.
- `GET /api/days/:day` gives `protein_goal_g` (the goal in force, or null) and `protein_goal_own` (true when it is the person's own number).
- Today shows a slim bar and one line under the macros ("118 g protein left of 180 g", or "N g protein over"), built by `proteinLine` in `public/app.js`.
- Settings has a card (`proteinCard`) whose placeholder is the default and which says in words what the default is.
- Open questions for the owner (issue #85 left two things undecided; the choice that decides least was taken in each):
  1. A person with no goal weight and no number of their own has NO protein goal. Today shows protein as before and Settings points at the two ways to get one. Nothing is made up from the current weight.
     - A person on a fixed calorie goal has no goal weight field in Settings (it is shown only in the calculated plan form), so such a person gets a protein goal only by typing a number or by setting up the plan; whether the fixed form should ask for a goal weight is not decided.
     - A goal weight left from an earlier plan still counts after the person switches back to a fixed goal, because turning the plan off keeps it.
  2. The goal is only shown. "Use up the N left" and everything else are unchanged.
- Tested with `test/protein-goal.test.js` (default, own number, clearing, no goal weight, hostile values, another person, export) and in `test/dbsize.test.js` (full database).
- Seen in headless Chromium at 390 px wide with `FAKE_AI=1`: the bar and line on Today, the Settings card, saving an own number and the line changing at once. Not seen on an iPhone or in Safari.
