# The live site on a real iPhone (AWS Device Farm)

Drives https://snapandlog.com in Safari on a real iPhone in AWS Device Farm with Appium, one step
per run (issues #144 and #135). Run by hand from this machine; nothing here runs in `npm test` or
CI, and the app gains no dependency.

It lives under `scripts/`, not `test/`, because `node --test` with no arguments runs every
`.js`/`.mjs` file under any `test/` folder (`**/test/**/*.{cjs,mjs,js}`, one of the default
patterns of Node 22 and of Node 26). Keep file names here clear of `*.test.*`, `*-test.*`,
`*_test.*`, `test-*` and `test.*` for the same reason.

## What it costs

$0.17 a device minute (aws.amazon.com/device-farm/pricing, as read 2026-12-01). The account had
1,000 free trial minutes on 2026-12-06. What each run took is in "What one run takes" below.

## Files

| File | Runs on | What it does |
| --- | --- | --- |
| `run.mjs` | the Device Farm host | the steps, against the phone through Appium |
| `webdriver.mjs` | the host | the few W3C WebDriver commands `run.mjs` sends, with `fetch` (no client library) |
| `log-filters.mjs` | the host | writes Appium's log filter rules for the packed secrets |
| `testspec.yml` | the host | Device Farm's test spec: Node 24, Appium 3, the XCUITest driver, Safari |
| `pack.mjs` | this machine | builds the test package (`npm pack`, then a ZIP), secrets only when asked |
| `df.mjs` | this machine | uploads, schedules a run, waits, downloads every artifact, cleans up (below) |
| `scan.mjs` | this machine | looks for secrets in what a run handed back (the canary check) |
| `local.mjs` | this machine | refuses paths inside the repo; reads which secrets a package carries |
| `zip.mjs` | both | writes and reads ZIPs with Node's zlib |

## Setting up (once; done 2026-12-06)

The AWS CLI must be signed in as a user allowed Device Farm. Device Farm's API is in us-west-2.

```bash
aws devicefarm create-project --region us-west-2 --name snapandlog --default-job-timeout-minutes 10
aws devicefarm create-device-pool --region us-west-2 --project-arn <project arn> \
  --name "iPhone 17 iOS 26.3.1" \
  --rules '[{"attribute":"ARN","operator":"IN","value":"[\"arn:aws:devicefarm:us-west-2::device:08F72C60B7B24959BF218606D3F29E69\"]"}]'
```

A static pool (a list of ARNs) takes no `--max-devices`. To move to a newer phone, find one with
`aws devicefarm list-devices --region us-west-2 --filters attribute=PLATFORM,operator=EQUALS,values=IOS`
and make a pool for it; `POOL` in `df.mjs` names the one used.

## Running a step

Use a scratch folder outside the repo: `pack.mjs` and `df.mjs` refuse an `--out`, a `--package` or
an account file inside it, and `.gitignore` covers the package names as a second guard.

```bash
OUT=/path/outside/the/repo
node scripts/device-farm/pack.mjs --out "$OUT/pkg"                       # no secrets: smoke only
node scripts/device-farm/df.mjs --step smoke --package "$OUT/pkg/snapandlog-device-farm.zip" --out "$OUT/runs"
```

`df.mjs` prints the run's progress every 30 seconds, then the job's result, the device minutes it
used, the trial minutes left, and where it put the artifacts: Device Farm's own logs, the video,
the screenshots, and `steps.log`, `result.json` and `appium.log` inside the customer-artifacts ZIP.

What `df.mjs` decides by itself, from the steps and from what the package carries (it reads the
package's `secrets/` folder, not its file name):

- **No video** when the package carries any secret, or a step is `signup` or `canary`. No flag
  turns it back on; `--no-video` turns it off for the other runs too.
- **The run is deleted** from Device Farm once its artifacts are downloaded when the package
  carries the invite code. `--keep-run` keeps it; `--delete-run` deletes any other run.
- **The local package is deleted** once it is uploaded, if it carries a secret, or when `df.mjs`
  stops before that. Pack again for the next run.
- **Both uploads are deleted** on every way out: done, failed, Ctrl-C or SIGTERM. A run still
  going is stopped first (it still pays its setup and teardown), and so is one whose progress
  could not be read five times in a row. A delete that fails is printed with what to delete by hand.
- `--timeout <minutes>` caps the job: whole minutes from 5 to 15, default 8.

The steps (`--step`):

- `smoke`: opens the site, waits for the sign-in screen, checks the title, the heading, the form,
  "Create a new account" and "Sign in with Google", reads `GET /api/version` from Safari, records
  Safari's user agent and screen size, and takes a screenshot. Needs no account and no secret.
- `canary`: the leak check (below). Needs `--invite <canary file> --account <account file>`.
- `signup`: makes the throwaway account with the real invite code and checks it reaches Today.
  Needs `--invite <invite code file> --account <account file>`.
- `download`: signs in, Settings, "Download my data", then records what Safari does: screenshots,
  and the phone's own screen as XML (`download-native-*.xml`). If Safari asks whether to download
  the file, it taps Download (#135 check 1). Needs `--account`.
- `delete`: #135 check 4, password half. Signs in, Settings, "Delete my account…": the first tap
  must send nothing; a wrong password must say "Wrong password." and keep the account; the right
  one must sign out with the deleted notice; signing in again must say "Wrong name or password.".
  **Deletes the account.** Needs `--account`.

`pack.mjs --make-account <file>` writes a new throwaway name and password; keep the file outside
the repo. Sign-ups are capped at 10 a day for everyone and 3 a day per network, and a deleted
account does not give its place back (`docs/accounts-and-sign-in.md`), so make one account and
take it through `signup`, `download` and then `delete`, which also removes it.

Name several steps, comma-separated, to run them in one job: `--step signup,download,delete`.
Each job pays its own setup and teardown (below), so one job with three steps costs little more
than one with one.

### If a run stops between `signup` and `delete`

The throwaway account is then still on the live site, and it holds a sign-up place for the day.
Its name and password are in the account file. Delete it with the `delete` step, packing that
same file (`pack.mjs --out "$OUT/pkg" --account <account file>`, then `df.mjs --step delete`), or
by hand: sign in at https://snapandlog.com with the name and password from the file, then
Settings, "Delete my account…", the password, "Delete everything for good". Signing in again
must then say "Wrong name or password.". Keep the account file until then: the app has no admin
delete, so an account whose password is lost can only be deleted on the live database, which is
Josh's call (file an issue labelled `needs: josh` with the `dftrial-` name; screenshots of Settings
show it as "Signed in as dftrial-…").

## What one run takes

Measured 2026-12-06 on an iPhone 17 with iOS 26.3.1 (Safari 26.3), Appium 3.1.0 on a macOS host:

| Run | Device minutes, total | Metered | Wall clock |
| --- | --- | --- | --- |
| `smoke` | 8.44 to 8.52 | 0.64 to 0.66 | about 10 min |
| `canary` | 8.38 | 0.66 | about 10 min |
| `signup` | 8.43 | 0.67 | about 10 min |
| `download,delete` | 8.70 | 0.92 | about 10 min |
| `signup,download,delete` | 9.14 to 9.33 | 1.15 to 1.32 | about 10.5 min |

Most of a run is Device Farm's own teardown suite (about 7.5 minutes), then setup; the steps
themselves take well under a minute. `get-run` reports `deviceMinutes` as `total` and `metered`
(API_DeviceMinutes: `metered` is "only the sum of metered minutes"). The trial balance
(`get-account-settings`, `trialMinutes.remaining`) went down by the metered figure: seven runs took
6.00 of the 1,000 trial minutes against 60.9 total. AWS's "Stopping a run" page says setup and
teardown are billed, and the pricing page does not say when the clock starts, so a paid account
may be charged the total: count about $1.60 a run at the total, about $0.22 at the metered
figure. Which one a paid account is charged was not seen: the account is still on its trial.

## What it can and cannot check (2026-12-06)

- Checked on the phone: the sign-in screen, `GET /api/version` from Safari, sign-up with the
  invite code to Today, a wrong invite code refused, Settings, the two-step delete with a wrong
  and then the right password, and signing in again refused. The last run (`signup,download,delete`,
  20:41 UTC) ran the code as committed, with video off and the run deleted by `df.mjs` itself.
- "Download my data": Safari asks "Do you want to download “snapandlog-export-<date>.json” on
  “snapandlog.com”?" with View and Download; after Download the page shows no error and the
  address bar's icon turns into a download arrow. Whether the file was saved cannot be seen:
  Device Farm's iPhones refuse to open the Files app (`Unable to launch com.apple.DocumentsApp
  because it is restricted`). Not tried: Safari's own list of downloads, or "View" to read it.
- The Safari tab Appium drives is a Private tab (`IsPrivate=true` in the phone's own screen),
  which a person's usually is not: anything that depends on storage kept between visits behaves
  as in private browsing.
- Not tried: Add to Home Screen and the app opened from its icon, the camera, the photo picker,
  Google sign-in (it would need a real Google account on a shared phone), a slow connection.

## Secrets

The invite code and the throwaway password reach the phone's host only inside the test package
(`secrets/` in the `.tgz`). Device Farm has no other way in that keeps them out of a record: a
run's `environmentVariables` are stored on the run and returned by `get-run`. Anyone in the AWS
account allowed `devicefarm:GetUpload` or `ListUploads` on the project can download a package
while it exists, so `df.mjs` deletes both uploads on every way out, and deletes the local package
once it is uploaded ("Running a step").

What keeps them out of the output:

- `run.mjs` never prints them; a command that carries one sends `X-Appium-Is-Sensitive: true`
  (appium.io/docs/en/3.0/developing/sensitive, Appium 2.18 and later), and its error never
  repeats the server's message.
- `testspec.yml` starts Appium with `--log-filters`, rules that `log-filters.mjs` writes to `/tmp`
  on the host from the packed secrets, so Appium writes `**SECURE**` in their place.
- Both are needed. Appium logs every request body at info level, and its remote debugger logs the
  arguments of the `type` atom it runs in Safari. In the canary run of 2026-12-06 (Appium 3.1.0,
  XCUITest driver 10) the header masked the request body and the driver's `setValue()` line, and
  only the log filter masked the remote debugger's `Executing atom 'type' with 'args=[...]'` line.
  Appium's startup line says only `Loaded 2 filtering rules`, not the rules.
- A `text` log filter matches whole words only, so a secret that begins or ends with a character
  such as `-` gets a `pattern` rule instead, and `pack.mjs --make-account` makes hex passwords.
- No screenshot is taken while the invite field holds the code (`shot()` refuses), and the field
  is emptied before the failure screenshot.
- The invite field is `type="text"` (`public/app.js`), so the phone's screen shows the code while
  it is in the field, and so does the video: in the canary run one frame (about half a second)
  showed it, as sharp as the screenshots. A password field shows dots, but iOS shows the last
  character typed for a moment, and a video was never checked for it. So `df.mjs` records no
  video for any run whose package carries a secret, or that types the invite code
  (`executionConfiguration.videoCapture` false), and deletes a run that carried the invite code
  once its artifacts are downloaded.

What the canary run of 2026-12-06 found, file by file (`scan.mjs`, both the canary and the
throwaway password): every text artifact CLEAN. That is Device Farm's test spec output, its
timestamped output and shell script, the customer-artifacts ZIP (`appium.log`, `steps.log`,
`result.json`, the two screenshots), the device's syslog (about 170 MB), the TCP dump (headers of
the phone's own traffic, no payloads) and the message log. The video was the one leak: that run
was made before `df.mjs` turned the video off by itself.

### The canary check: run it first whenever this harness or its logging changes

A canary is a fake secret in a file (the 2026-12-06 one has the form `CANARY-snl-<24 hex>`).
Pack it in the invite code's place, run the `canary` step (one wrong invite code: the throttle
allows 10 failures per network in 15 minutes), and search everything the run handed back:

```bash
node scripts/device-farm/pack.mjs --out "$OUT/pkg" --invite <canary file> --account <account file>
node scripts/device-farm/df.mjs --step canary --package "$OUT/pkg/snapandlog-device-farm-with-secrets.zip" --out "$OUT/runs"
node scripts/device-farm/scan.mjs "$OUT/runs/<run folder>" <canary file> <account file>
```

`scan.mjs` prints each file as CLEAN or LEAKED, and the form it found (as typed, one character at
a time, base64 and others), never the secret. Use the real invite code only once every file is
CLEAN. It cannot judge pictures: `canary-1-marker-in-invite-field.png` shows how the field
displays a harmless marker, which is how it would display the code on screen. `df.mjs` deletes
the package once it is uploaded, so keep the canary and account files to pack again.
