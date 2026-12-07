# GameTest - Setup Guide for Testers (Linux x64)

GameTest plays Stake Engine games in a real browser, runs the test cases from an Excel workbook and writes
the results to Excel. This package has everything inside: you do **not** need Node, npm, git or any code.

## 1. What your computer needs

| Needed | How to get it |
|---|---|
| 64-bit Linux (x86_64) with a desktop (the login opens a visible browser), glibc 2.28+ (Ubuntu 20.04+, Debian 10+, Fedora 29+) | - |
| **Google Chrome** (recommended) or Microsoft Edge | the vendor's .deb / .rpm (installs to `/opt/google/chrome` or `/opt/microsoft/msedge`) |
| A Stake Engine account in our team | ask your lead to add your Google account |
| LibreOffice Calc or Excel | to read Results.xlsx |

Tests use Edge by default; **if Edge is not installed they run in Chrome automatically**.
Firefox / WebKit (optional): `./gametest browsers`. If they then fail to start with missing libraries, an admin runs
once, in the GameTest-Tester folder: `sudo ./node/node app/node_modules/@playwright/test/cli.js install-deps firefox webkit`
(not needed for Chrome / Edge).

## 2. Unpack and check (once)

```sh
tar -xzf ~/Downloads/GameTest-Tester-linux-x64-*.tar.gz -C ~
cd ~/GameTest-Tester
./gametest check
```

If you see `permission denied`: `chmod +x ~/GameTest-Tester/gametest ~/GameTest-Tester/node/node`.

## 3. Sign in (first time, and when the login expires)

```sh
./gametest login
```

A Chrome window (Edge without Chrome) opens on the Stake Engine sign-in page: tick the agreements, click **Google**,
sign in. The window closes by itself and the terminal says **Login saved** (saved in the hidden `.auth` folder -
never send it to anyone). No Chrome and no Edge: `./gametest browsers chromium`, then `./gametest login`
(Google may refuse it; installing Chrome is the better fix).

## 4. Daily use

| What | Command |
|---|---|
| Games + last run | `./gametest list` |
| Run a game | `./gametest "Last One Standing"` (`--headed`, `--cases TC-280,TC-285`, `--tags smoke`, `--repeat 3`) |
| Open the newest Results.xlsx | `./gametest report "Last One Standing"` (uses `xdg-open`) |
| Per-game options | `games/<game>/run.yaml` (browsers, parallel, headed, cases) |

Results: `results/<date-time>_<workbook>/Results.xlsx` (start here) and `html-report/index.html`.
PASS = worked, FAIL = report it with the screenshot, RETEST = not enough evidence (run again or check by hand),
SKIPPED = not run (e.g. balance checks in a parallel run).

New games or cases: a new package (unpack to a new folder, `./gametest login` once there), or just a workbook
into `games/<game>/` - the newest workbook in a game folder is the one that runs.
