# GameTest - Setup Guide for Testers (macOS)

GameTest plays Stake Engine games in a real browser, runs the test cases from an Excel workbook and writes
the results to Excel. This package has everything inside: you do **not** need Node, npm, Homebrew, git or any code.

---

## 1. What your Mac needs (check once)

| Needed | Why | How to get it |
|---|---|---|
| macOS 13.5 (Ventura) or newer | the bundled Node needs it | Apple menu > System Settings > General > Software Update |
| The right package for your chip | Apple menu > **About This Mac**: *Chip Apple M1/M2/M3/M4...* = `mac-arm64`, *Processor Intel* = `mac-x64` | ask your lead for the other one if it does not match |
| **Google Chrome** (recommended) or Microsoft Edge | the login and the tests run in it | google.com/chrome (or microsoft.com/edge) - install normally into Applications |
| A Stake Engine account in our team | the tests open the games from the team's studio | ask your lead to add your Google account |
| Excel or Numbers | to read Results.xlsx | Office / App Store |
| Internet, ~400 MB free disk | games and login are online | - |

Tests use Edge by default. **If Edge is not installed they run in Chrome automatically** - nothing to set.

Optional, only if a game is set to run in them:

| Optional | How to get it |
|---|---|
| Firefox / WebKit | `./gametest browsers` (step 5) |

**Safari:** Playwright cannot drive the real Safari app. **WebKit** is Safari's engine and is the closest you can
test automatically (step 5). Check Safari-only look and feel by hand.

---

## 2. Unpack (once)

1. Double-click `GameTest-Tester-mac-...tar.gz` in Downloads. Finder unpacks it to a `GameTest-Tester` folder.
2. Move that folder to your home folder (Finder > Go > Home), so it is `~/GameTest-Tester`.
   Avoid iCloud-synced Desktop / Documents: results write many files.
3. Inside you should see:

```
GameTest-Tester/
  gametest          <- the only command you use
  SETUP-GUIDE.md    <- this guide
  VERSION.txt       <- package date, platform and the games inside
  games/            <- one folder per game (its test workbook + run.yaml)
  results/          <- your test results appear here
  app/  node/       <- the program itself (don't change)
```

Terminal instead of Finder (same result):

```sh
tar -xzf ~/Downloads/GameTest-Tester-mac-*.tar.gz -C ~
```

---

## 3. Open Terminal in that folder (every time)

Open **Terminal** (Applications > Utilities, or Spotlight: Cmd+Space, type *Terminal*) and type:

```sh
cd ~/GameTest-Tester
```

Check it is ready:

```sh
./gametest check
```

`MISSING  Stake Engine login` is expected the first time: that is step 4.

### If macOS blocks it

The first `./gametest` removes the macOS "downloaded from the internet" flag by itself. If you still see
*"cannot be opened because the developer cannot be verified"*, *"zsh: permission denied"* or *"operation not permitted"*, run
once (copy it exactly):

```sh
xattr -dr com.apple.quarantine ~/GameTest-Tester
chmod +x ~/GameTest-Tester/gametest ~/GameTest-Tester/node/node
```

Then `./gametest check` again. Never double-click `gametest` in Finder - always run it in Terminal.
If macOS asks *"Terminal would like to access files in ..."*, click **Allow**.

---

## 4. Sign in to Stake Engine (first time, and when the login expires)

```sh
./gametest login
```

1. A Chrome window opens (Edge, if Chrome is not installed) on the Stake Engine sign-in page.
2. Tick the agreements, click **Google** and sign in with your own account.
3. Do nothing else. When the login works, the window closes by itself and the terminal says **Login saved**.

You have up to 10 minutes. The login is saved in the hidden `.auth` folder and every run reuses it.
**Never send the `.auth` folder to anyone** - it is your logged-in session.

If Google says *"This browser or app may not be secure"*: close the window and run `./gametest login` again.

No Chrome and no Edge, and you cannot install them? `./gametest browsers chromium`, then `./gametest login`
uses Playwright's own Chromium. Google refuses that more often - installing Chrome is the better fix.

---

## 5. Firefox / WebKit (only if needed)

Only when a game's `run.yaml` or workbook asks for Firefox or WebKit (WebKit = the Safari engine):

```sh
./gametest browsers
```

Downloads both browsers once (a few hundred MB).

---

## 6. Run tests (daily use)

| What | Command |
|---|---|
| Games in this package + their last run | `./gametest list` |
| Run every enabled case of a game | `./gametest "Last One Standing"` |
| ...and watch the browser | `./gametest "Last One Standing" --headed` |
| Only some cases | `./gametest "Last One Standing" --cases TC-280,TC-285` |
| Only cases with a tag | `./gametest "Last One Standing" --tags smoke` |
| Every case 3 times (random games) | `./gametest "Last One Standing" --repeat 3` |
| Open the newest Results.xlsx | `./gametest report "Last One Standing"` |

The game name is loose: `"last one standing"`, `"Last One"` or `last-one-standing` all work.

### Per-game options without typing them every time

Open `games/<game>/run.yaml` in TextEdit (right-click > Open With > TextEdit):

```yaml
browsers: [Chrome, WebKit] # Edge, Chrome, Firefox, WebKit - or: all
parallel: false            # true = the browsers run at the same time
headed: true               # watch the browsers
cases: [TC-280]            # only these cases (empty = every enabled case)
```

Leave an option empty to use the workbook's own settings. Command-line options win over `run.yaml`.
On a Mac without Edge, don't list `Edge` here (or install Edge).

---

## 7. Reading the results

Each run makes `results/<date-time>_<workbook>/`:

| File | What |
|---|---|
| `Results.xlsx` | **Start here.** Summary per case, every step, screenshots, every game round |
| `html-report/index.html` | Playwright report (double-click) - videos / traces of failed cases |

Status colours in Results.xlsx:

| Status | Meaning | What to do |
|---|---|---|
| PASS (green) | the case worked | - |
| FAIL (red) | the game or the step did not behave as expected | check the error + screenshot; report it |
| RETEST (yellow) | not enough evidence in this run (e.g. a symbol never appeared) - not a failure | run the case again, or check by hand |
| SKIPPED | not run (e.g. balance checks in a parallel run) | run it again without parallel |

---

## 8. When something goes wrong

| Message | Fix |
|---|---|
| `Not signed in yet` / tests fail at the start with a login error | `./gametest login` |
| `zsh: command not found: gametest` | type `./gametest` (with `./`), and `cd ~/GameTest-Tester` first |
| `permission denied` / `developer cannot be verified` / `operation not permitted` | step 3, *If macOS blocks it* |
| `bad CPU type in executable` | wrong package for your chip: get `mac-arm64` (Apple M chips) or `mac-x64` (Intel) |
| `Chromium distribution 'msedge' is not found` | the game is set to Edge in `run.yaml`: install Edge, or change it to `Chrome` |
| `Chromium distribution 'chrome' is not found` | install Google Chrome into Applications |
| `No converted game matches "..."` | `./gametest list` shows the exact names |
| `the workbook is open in Excel` | close the workbook in Excel and run again |
| A case is RETEST again and again | check it by hand and tell your lead |
| `Executable doesn't exist ... firefox/webkit` | `./gametest browsers` |

---

## 9. New games or updated test cases

Your lead sends either a new package (unpack it to a new folder and run `./gametest login` once there),
or just a workbook: put it in `games/<game>/`. The newest workbook in a game folder is always the one that runs.

Send failures to your lead with the whole `results/<date-time>_...` folder zipped (right-click > Compress).
