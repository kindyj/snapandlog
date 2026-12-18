# The plan and the weight log: how the rules were arrived at

This file is the record of how the rules in `docs/plan-and-weight.md` were arrived at; read it only when you need the evidence behind a rule; nothing here is an instruction.

## The goal and the plan

- The calculated plan was added 2026-11-30 (issue #14).
- A day with no weigh-in counting as zero was the bug in the spreadsheet the logic was ported from.
- The weight log's averages have been worked out in one pass by `weekAverages` since 2026-12-01 (issue #78). Calling `weightOn` once per weigh-in, as before, took 15 seconds for 4,000 weigh-ins and held up every other request meanwhile; the one pass took 23 ms.
- Picking the pace as a goal weight and a date was added 2026-11-30.
- The goal-miss adjustment was added 2026-12-01 (issue #15).

## Sizes and goal weights

- The waist-size projection was added 2026-11-30 (issue #22).
- The shirt sizes became rows of the road with issue #109.
- The suggested goal weights were added 2026-11-30 (issue #24).

## The Weight screen: the road to the goal (issue #109)

- **What the screen is.** The chart became smaller than before (120 px high). The log already showed the newest 365 before #109; `weigh_ins` on `GET /api/weights` came with it.
- **Days on rows.** Josh's rule of 2026-12-06 that with no goal weight there are no dates and no weights from the line was kept to the letter in the review of #269.
- **Reached.** Which day counts as reached (the first weigh-in day after the last one whose shown average was above the weight) was settled in the review of #269, over two rounds.
- **Tests.** Every mutation the review of #269 listed, and one for each fix, fails `test/road.test.js`.

## The protein goal

- Added 2026-12-02 (issue #85).
