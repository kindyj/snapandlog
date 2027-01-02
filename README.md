# Snap and Log

Snap and Log is a calorie tracker. You photograph a meal on your phone, Claude (Anthropic's AI) estimates the foods, calories, protein, carbs and fat, you correct the estimate, and it is saved to your day. A packaged food can be scanned by its barcode instead and looked up in Open Food Facts and USDA FoodData Central. It also keeps a daily calorie goal, which it can work out from your weight, and a weight log. The website runs at https://snapandlog.com; a native iPhone app is being built in `ios/`.

## Layout

- `server/`: the Node.js server (Express, and SQLite through `node:sqlite`); `server/app.js` builds the app (`createApp`) and calls each area's module (`server/*-routes.js`), which holds that area's routes.
- `public/`: the whole website, plain HTML, CSS and one JavaScript module, with no build step and no framework.
- `ios/`: the iPhone app (SwiftUI), with its pure logic and tests in `ios/Packages/SnapLogCore`.
- `test/`: the server's tests. `scripts/`: helpers run by hand, most of them for the live site's Azure hosting.
- `CLAUDE.md` is the map of the code and the rules that hold everywhere; `docs/` has the detail, one file per area.

## Run it locally, with no keys

You need Node.js 22 (22.13 or later) or Node.js 26.

```sh
npm install
FAKE_AI=1 FAKE_MAIL=1 FAMILY_CODE=letmein npm run dev
```

Then open http://localhost:3000 and make an account, with `letmein` as the invite code.

- `FAKE_AI=1` sends nothing to Anthropic: a photo estimate gives a canned meal, and every food lookup, label read and barcode gives peanut butter.
- `FAKE_MAIL=1` writes each email, link and all, to a file in `data/fake-mail/` instead of sending it. An email goes up to 20 seconds after it is asked for.
- `FAMILY_CODE` is the invite code sign-up asks for. With neither it nor `OPEN_SIGNUP=1`, nobody can sign up. An account made with `OPEN_SIGNUP=1` instead needs a confirmed email address, or a linked Google or Apple account, before it can use the AI.
- The database is `data/calories.db`. `npm run dev` restarts the server when a file changes.

In Windows PowerShell, set each one first (`$env:FAKE_AI = "1"`, and so on), then run `npm run dev`. `.env.example` lists the main settings (`CLAUDE.md` and `docs/` name the rest); copy it to `.env`, which the server reads at start. `FAKE_GOOGLE=1` and `FAKE_APPLE=1` stand in for Google and Apple sign-in; `CLAUDE.md` says how.

## Tests

```sh
npm test
```

This runs the server's tests with Node's test runner. They need no API key: Claude and the other outside services are stood in for. A few backup tests need Node 22.16 or later, and are skipped, with the reason, on an older Node. `npm run lint` and `npm run typecheck` check the TypeScript.

The iPhone app's tests run on macOS in GitHub Actions (`.github/workflows/ios.yml`), and those of its pure logic also on Linux (`.github/workflows/ios-core.yml`).

## Licence

Copyright (C) 2026 Joshua Michael Kindy. Licensed under the GNU Affero General Public License, version 3 only (AGPL-3.0-only): see `LICENSE`. `NOTICE` lists what the licence does not cover (the name "Snap and Log", the app's icon, Google's "G" logo) and where the third-party licence notices are.

If you run a modified version for other people over a network, section 13 of the AGPL requires you to offer those people its source code. The simplest way is a "Source code" link in the page (and in the app's Settings) that points at your copy of the code.

## Contributions and issues

Outside contributions are not being taken yet.

Issue and pull request numbers in comments and docs (such as `#31`), and the hashes of this project's own commits and the ids of its workflow runs in the docs, refer to the private repository this code was published from, and are not available here.

## Reporting a security problem

Report it privately, by email to privacy@snapandlog.com, the address on the site's privacy page (https://snapandlog.com/privacy). Please do not open a public issue for it. See `SECURITY.md`.
