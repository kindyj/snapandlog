This file is the record of how the rules in `docs/deploy.md` were arrived at. Read it only when you need the evidence behind a rule. Nothing here is an instruction.

# Deploying: history

## Files

- `GET /api/version` was added on 2026-12-02 for the deploy script (`test/version.test.js`).

## Before a deploy

- **The plan's memory.** As a B1 the plan often sat near its memory limit (issue #149). The command was run on 2026-12-02 and printed a five-minute average and maximum for the last hour.
- **Why 85%.** The 85% is chosen, not measured against a failed build. The figures behind it are the B1's: it is above the 80 to 82% a real deploy went through at (the third run, below) and below the B1's nightly peak of 93 to 97%, and the B1's usual level was about 80% on 2026-12-01 and 02.
- **The B2's usual level:** the hourly average was 51.5 to 61% from 17:00 UTC on 2026-12-03 to 17:00 UTC on 2026-12-06 (read 2026-12-06; also in "Memory on the plan" in `docs/hosting.md`).
- **The B1's nightly peak**, on 2026-12-01, 02 and 03: two spikes, at about 07:20 and 07:35 UTC (five-minute maxima of 97 and 98% on 2026-12-03), back to the usual level by 07:45 (#245). The B1's peak hour had been 07:00 UTC since Nov 19.
- **A setting change and a deploy back to back** took the site down for about 14 minutes on 2026-11-30, and for 23 on 2026-12-01 (issue #75).
  - The activity log shows the app's settings written at 16:52:12 UTC through the Azure CLI (client id `04b07795-8ddb-461a-bbee-02f9e1bf7b46`), from the same address as that day's other changes, 9 seconds before the deploy of #73 at 16:52:21 (the send time is from #75's own record; the deployment record is gone).
  - Kudu's container id is `2c7620c04085` in the deployments of 16:11, 16:20 and 16:35 and `3942a5699dab` from 17:14, so Kudu restarted in between.
  - That the write cut the build off is inferred, not shown, and which setting it was the log does not say.
  - The three deploys at 16:11, 16:20 and 16:35 came 20 to 40 seconds after #67, #68 and #71 were merged, and all succeeded. Deployment records carry no deployer (`OneDeploy`, author `N/A`), so they cannot be told apart otherwise.

## The deploy script

- The script was added 2026-12-01 and revised 2026-12-02 after three reviews and the real runs (issues #75, #72, #53, #160, #174, #129).
- The 150-second wait before sending was 144, 147 and 145 seconds on the three real runs.
- **Step 2, `--byte-copy`.** `PRAGMA integrity_check` catches few torn copies: in the reviewer's offline trial it passed 146 of 164 (#129), which is why the default is now the app's own backup. On the first real run the first byte copy was discarded by the listing ("the database was written to while it was being copied") and the second kept.
- **Step 3.** On the first real run Kudu accepted the POST with the App Service token (202).
- **Step 4, the two records,** seen live on 2026-12-02: sent 05:26:28, temporary record 05:26:30, build record 05:26:34, the temporary one gone by 05:28:08.
- **Step 4, `SCM-DEPLOYMENT-ID`.** On 2026-12-02 08:09 the live Kudu also sent `SCM-DEPLOYMENT-ID`, whose value was the build record's own id. When this was first written it had been seen once; the third run (10:03) followed it too.
- **Step 4, the 5-minute silence.** In all ten builds of 2026-12-01 and 02, 93 to 106 log lines each, the longest silence was 43 seconds, and the builds took 37 to 68 seconds.
- **Step 4, "still watching".** Until #174 the check ran once per pass of the watch, and with every answer taking 25 seconds the reviewer's fake was silent for 136 seconds.
- **Step 5.** The restart (`site/wwwroot/node_modules` newer than the build) came 64 seconds after the build on 2026-12-02.
- **Ctrl-C, deleting a file the download has open.** What Windows does when the stop deletes the unfinished copy while the download still has it open, tried on 2026-12-02 on Windows 10 with Node 22: nothing fails. Node opens the file so that it can be deleted while open; the delete succeeds at once and the file is gone from the folder, and the stream goes on writing into the deleted file with no error (a small scratch script showed this; that the next statSync of the vanished file then throws is read, not run). That is why the stop aborts the download first rather than relying on an error.
- **Ctrl-C just after the write stream is built (#197).** A stream on its own did leave the file behind (50 of 50 tries, Windows 10, Node 22.23.5). In the script it did not: the main flow deletes the copy again in its `finally`, after the pipeline settles. What did happen was that the stop ended the run before the stream was closed, so a real exit could race the open; a stray `.partial` from a real exit was not seen (40 of 40 clean, in a small script), and the next run deletes unfinished copies. So the stop now says "Stopping..." at once, then waits for the download's streams to close and deletes the copy again.
- **Which guards a test defends** was found by taking each out in turn and running the stop tests; `-` meant nothing failed.

## What the script's guards rest on

- The observations of 2026-12-02 behind the guards:
  - `lastModifiedTimeUtc` moved at once with a settings write (01:46:33, in it and in the activity log) and did not move with a deploy (02:02).
  - The app's start time (`node_modules`) moved after a deploy (02:04:44) and after a setting change (`_del_node_modules` at 01:48:38).

## The real runs

- **What the first real run showed** (2026-12-02, 05:16 to 05:30 UTC, commit `0d59fc1`, with `--no-prune`; #160):
  - Proven: Kudu accepts the upload POST with the App Service token (202); the database copy works (0.45 MB, `integrity_check ok`; the first attempt was discarded because the database was written while it was copied, the second was kept); the wait before sending was 144 seconds; `/api/version` works on Azure and named `0d59fc1`; the app restarted about a minute after each build and logged `Running commit 0d59fc1`; the start-up backups were stored by the streamed uploader.
  - Found: the script followed Kudu's temporary record, read its going as the build dying, sent the zip a second time and ended FAILED with exit 2, while both builds had succeeded (ended 05:20:14 and 05:27:49) and the site named `0d59fc1` throughout. Fixed in #160: the build's own record is followed, any build since the send that runs or succeeded overrules a dead verdict, and the site is looked at before any FAILED. The fake Kudu in `test/deploy-flow.test.js` now lists records the way the live one did, and the run is a scenario there that must end exit 0 with one zip.
- **What the second real run showed** (2026-12-02, zip sent at 08:09 UTC, commit `dd68e97`, the script as merged in #166, prune on): one zip, exit 0, and the first live prune.
  - Proven: the wait before sending was 147 seconds and the whole run took about 6 minutes; Kudu answered 202 with `Location` and `SCM-DEPLOYMENT-ID` (`3506127d-…`), and that id was the build record's own; one new OneDeploy record, received 08:09:07 and ended 08:09:48; the app restarted at 08:10:56 and logged `Running commit dd68e97` at 08:11:06; the start-up backup was stored at 08:12:16; the prune deleted `public/vendor/barcode-detector.LICENSE`, which now answers 404, while `public/vendor/barcode-detector.LICENSE.txt` and `/licenses.html` answer 200; `icacls` on the copies' folder showed the owner alone; the plan's memory was 65 to 78% throughout.
  - Found: "last log line -2 s ago": Kudu stamps the log by its own clock, which ran ahead of this machine's. The age is now never below zero. The script then found its record by inference; it now follows the id.
- **What the third real run showed** (2026-12-02, zip sent at 10:03:32 UTC, commit `7be60ad`, the script as merged in #171): one zip, exit 0, nothing to prune. The plan's memory was 80 to 82% beforehand.
  - Proven: the wait before sending was 145 seconds; the script followed `SCM-DEPLOYMENT-ID` to the build record, the first time following the id was seen working live; that record was received at 10:03:38 and finished at 10:04:28; the app started again at 10:05:33 and logged `Running commit 7be60ad`; the start-up backup was stored at 10:06:43; the site named the new commit.
- **The backup on request (#129) on Azure** (read 2026-12-03 from Kudu's listing of `data/backup-requests` and the app's log): the folder held 11 answers and no `.request` or `.taken`, and the request made at 16:48:32 UTC was taken at 16:48:42, stored as `calories-2026-12-03T16-48-42Z.db` and answered at 16:48:43.

## Running it

- That "has gone" on a healthy deploy is harmless: on the reviewer's fake no second zip went and the run ended exit 0.

## When Kudu is not answering

- **What happened on 2026-12-03** (all UTC; #245 has the whole record). Azure moved the app to a new machine at 07:39, four minutes after the plan's memory read 98%; nothing in the activity log asked for it. Kudu's container started on the new machine at 07:45, answered two dry runs, and by 08:20 answered with 500 and an empty body after 42 to 44 seconds (`Server: Kestrel`), every time it was asked through the day, while the site answered 200. Kudu for the other two apps on the plan gave no answer within 200 seconds when asked at 14:08 to 14:16. A restart of the app at 13:59, with Josh's go-ahead, did not bring it back, nor did four writes to the FTP settings at 15:41 to 15:46 (those are not app settings, which are what was seen to restart Kudu). Scaling the plan from B1 to B2 at 16:39 put the apps on a new instance, and Snap and Log was unreachable for about a minute; Kudu answered again at 16:45, and the deploy went out at 16:52 with exit 0. Why Kudu stopped, and whether it would have come back by itself, is not known.

## By hand

- That each of the four by-hand deploys of 2026-12-02 left one OneDeploy record was read by the reviewer of PR #166.

## What a deploy does on the host

- On 2026-12-02 the list held 10 deployments, the oldest from 16:11 on 2026-12-01, and the failed one of 16:52 was not among them, record and log both gone, though older ones were kept.
- Files deleted from the repo stayed on the host (#72): `public/invert-test.html` stayed public after #71 until it was deleted by hand.
- On 2026-12-02 the host held one file the repo had deleted: `public/vendor/barcode-detector.LICENSE`, renamed to `barcode-detector.LICENSE.txt` by #121, which the script's deploy of 08:09 that day deleted, its first live prune (git log reports a rename, not a deletion, unless asked with `--no-renames`). Besides it there were only Azure's own files, `hostingstart.html` among them.

## When the host stops the app

- **Seen in the platform log before the host was looked at** (`/home/LogFiles/*_docker.log`, 2026-12-08 and 09; #344): every one of the 11 stops in those two days ran the whole grace, "Stopping container" to "Deleting container" taking 5.0 to 6.6 seconds, after "Container is terminating. Grace period: 5 seconds." Before #283 the app had no SIGTERM handler, so a SIGTERM that reached `node` would have ended it at once.
- **Seen on the host on 2026-12-18** (#344), over SSH (`az webapp create-remote-connection`, az 2.83, with Kudu's basic sign-in off), with the startup command still `node server/index.js`. Nothing on the app was changed.
  - `ps -ef` at 17:51 UTC: PID 1 `/bin/sh /opt/startup/startup.sh` (PPID 0); `sshd` listener, `bash /run-diag.sh`, `/usr/sbin/cron` and `node server/index.js` (PID 1947), each with PPID 1; `./DiagServer` a child of `run-diag.sh`. `/bin/sh` is `/usr/bin/dash`, `node` is `/usr/local/bin/node`, v22.24.0. No zombies.
  - `/proc/1/status`: `SigCgt 0000000000010002`, SIGINT and SIGCHLD only, so no SIGTERM handler. `/proc/1947/status` (`node`): `SigCgt 0000000100004602`, SIGTERM among them (`0x4000`, signal 15).
  - `/opt/startup/init_container.sh` starts sshd, cron and `/run-diag.sh`, runs `eval oryx create-script -appPath /home/site/wwwroot -output /opt/startup/startup.sh -defaultApp=/opt/startup/default-static-site.js -userStartupCommand '$@'`, prints the script after `Running `, and ends `exec $STARTUP_COMMAND_PATH`. PID 1's start time (16:53:51) is the entry point's, 22 seconds before the app's log printed `Running #!/bin/sh` (16:54:13): the shell took over PID 1 by `exec`.
  - The start script's last line: `PATH="$PATH:/home/site/wwwroot" node server/index.js`. Oryx's source writes a user startup command that is not a file in the app as `"PATH=\"$PATH:" + sourcePath + "\" " + command` (`ExtendPathForCommand`, `src/startupscriptgenerator/src/common/fsvalidation.go`, last changed 2022-08-16; called from the else branch of `GenerateEntrypointScript` in `src/startupscriptgenerator/src/node/scriptgenerator.go`), which matches.
  - The two stops on that machine that day both ran the whole grace: 16:53:08.42 to 16:53:13.60 (5.18 s) and 16:54:40.15 to 16:54:45.22 (5.08 s). No app log on the host (`*_default_docker.log`, 2026-12-16 to 18) held `SIGTERM: stopping` or `Stopped:`, though every process since #283 was deployed (2026-12-09) had the handler. So the host signals PID 1 alone, as `docker stop` does, and the shell, with no handler, never got it either.
  - In the container's own dash, `sh -c 'echo shell=$$; PATH="$PATH:/home/site/wwwroot" exec sh -c "echo after-exec=\$\$; echo \$PATH | tr : \"\\n\" | tail -1"'` printed `shell=2088`, `after-exec=2088` and `/home/site/wwwroot`: with an assignment before it, `exec` still replaces the shell, and the `PATH` reaches the new program.
- **Seen after the startup command was changed** (2026-12-18; the az rest PATCH of `appCommandLine` alone at 18:23:59 UTC):
  - About 30 seconds after the PATCH the host still ran the old container: PID 1 the shell, `node` up for 1 h 30 min, the start script ending with the old line. `appCommandLine` read back as `exec node server/index.js`, the access rules still numbered 23, and the app's `lastModifiedTimeUtc` read 18:23:58.
  - The platform log then showed the restart: "Starting container" at 18:24:32, "Site started" at 18:24:57, and the old container "Container is terminating. Grace period: 5 seconds" at 18:25:18, deleted at 18:25:23 (5.17 s, the whole grace; it ran the old command, and the app's log had no `SIGTERM: stopping`).
  - The app's log at 18:24:50 printed the new start script, ending `PATH="$PATH:/home/site/wwwroot" exec node server/index.js`, and `Running commit 2f4f498.` at 18:24:55.
  - `ps -ef` at 18:33: PID 1 `node server/index.js` (PPID 0, started 18:24:31), with sshd, `bash /run-diag.sh` and cron its children. `/proc/1/status` `SigCgt 0000000100004602`. No zombies. `/opt/startup/startup.sh` ended with the `exec` line.
  - The old container was deleted 84 seconds after the PATCH, so a look on the host before then still saw the old process.
- **Seen at the next deploy** (commit `a7a0504`, 2026-12-18), the first stop of a container started with the new command (`21e651f5775a`, started 18:24:32 UTC):
  - The new container started at 18:58:35 and printed the start script ending `PATH="$PATH:/home/site/wwwroot" exec node server/index.js` at 18:58:55, `Running commit a7a0504.` at 18:59:01, and "Site started" at 18:59:03.
  - The old container: "Container is terminating. Grace period: 5 seconds" at 18:59:23.467, "Stopping container" at 18:59:23.473, "Deleting container" at 18:59:23.670. That is 0.2 seconds from "Stopping container" to "Deleting container", against the whole grace at every stop before: 5.0 to 6.6 seconds on 2026-12-08 and 09, 5.08 to 5.18 on 2026-12-18.
  - The app's log at 18:59:23.532: `[Previous Container] SIGTERM: stopping. No new AI call is taken; none is under way.` and then `[Previous Container] Stopped: no AI call was under way.`
  - In the new container, PID 1 is `node server/index.js` (started 18:58:34), with no zombies.
- **Read, not tried on the host:** Node registers `SignalExit` for SIGINT and SIGTERM with `SA_RESETHAND`, and it calls `raise(signo)` (`src/node.cc`, v22.x); a handler set from JavaScript replaces it. libuv reaps a child with `waitpid(process->pid, ...)` for each process it started (`src/unix/process.c`, v1.x). Docker's Node image's best practices (`nodejs/docker-node`, `docs/BestPractices.md`): "Node.js was not designed to run as PID 1 which leads to unexpected behaviour when running inside of Docker. For example, a Node.js process running as PID 1 will not respond to `SIGINT` (`CTRL-C`) and similar signals."
