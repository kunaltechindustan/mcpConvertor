# GameTest - Setup Guide for Testers

GameTest plays Stake Engine games in a real browser, runs the test cases from an Excel workbook and writes
the results to Excel. This package has everything inside: you do **not** need Node, npm, git or any code.

---

## 1. What your computer needs (check once)

| Needed | Why | How to get it |
|---|---|---|
| Windows 10 or 11 (64-bit) | the package is built for Windows | - |
| Microsoft Edge | tests run in Edge by default; also used for the login if Chrome is missing | comes with Windows |
| A Stake Engine account in our team | the tests open the games from the team's studio | ask your lead to add your Google account |
| Excel (or any .xlsx viewer) | to read Results.xlsx | Office / LibreOffice |
| Internet | games and login are online | - |
| ~250 MB free disk | the package + results | - |

Optional, only if a game is set to run in them:

| Optional | How to get it |
|---|---|
| Google Chrome | install normally from google.com/chrome |
| Firefox / WebKit (Safari engine) | `gametest browsers` (step 5) |

---

## 2. Unzip (once)

1. Right-click the zip > **Properties** > tick **Unblock** (if shown) > OK. Otherwise Windows may block `gametest.cmd`.
2. Right-click > **Extract All...** to a simple folder, e.g. `C:\GameTest-Tester`.
   Avoid OneDrive / Desktop folders that sync: results write many files.
3. Open the folder. You should see:

```
GameTest-Tester\
  gametest.cmd      <- the only command you use
  SETUP-GUIDE.md    <- this guide
  VERSION.txt       <- package date and the games inside
  games\            <- one folder per game (its test workbook + run.yaml)
  results\          <- your test results appear here
  app\  node\       <- the program itself (don't change)
```

---

## 3. Open a terminal in that folder (every time)

In File Explorer, open `GameTest-Tester`, click the address bar, type `powershell` and press Enter.

Check it is ready:

```powershell
.\gametest check
```

`MISSING  Stake Engine login` is expected the first time: that is step 4.

---

## 4. Sign in to Stake Engine (first time, and when the login expires)

```powershell
.\gametest login
```

1. A Chrome window opens (Edge, if Chrome is not installed) on the Stake Engine sign-in page.
2. Tick the agreements, click **Google** and sign in with your own account.
3. Do nothing else. When the login works, the window closes by itself and the terminal says **Login saved**.

You have up to 10 minutes. The login is saved in the hidden `.auth` folder and every run reuses it.
**Never send the `.auth` folder to anyone** - it is your logged-in session.

If Google says *"This browser or app may not be secure"*: close the window and run `.\gametest login` again.

---

## 5. Firefox / WebKit (only if needed)

Only when a game's `run.yaml` or workbook asks for Firefox or WebKit:

```powershell
.\gametest browsers
```

Downloads both browsers once (a few hundred MB).

---

## 6. Run tests (daily use)

| What | Command |
|---|---|
| Games in this package + their last run | `.\gametest list` |
| Run every enabled case of a game | `.\gametest "Last One Standing"` |
| ...and watch the browser | `.\gametest "Last One Standing" --headed` |
| Only some cases | `.\gametest "Last One Standing" --cases TC-280,TC-285` |
| Only cases with a tag | `.\gametest "Last One Standing" --tags smoke` |
| Every case 3 times (random games) | `.\gametest "Last One Standing" --repeat 3` |
| Open the newest Results.xlsx | `.\gametest report "Last One Standing"` |

The game name is loose: `"last one standing"`, `"Last One"` or `last-one-standing` all work.

### Per-game options without typing them every time

Open `games\<game>\run.yaml` in Notepad:

```yaml
browsers: [Edge, Chrome]   # Edge, Chrome, Firefox, WebKit - or: all
parallel: false            # true = the browsers run at the same time
headed: true               # watch the browsers
cases: [TC-280]            # only these cases (empty = every enabled case)
```

Leave an option empty to use the workbook's own settings. Command-line options win over `run.yaml`.

---

## 7. Reading the results

Each run makes `results\<date-time>_<workbook>\`:

| File | What |
|---|---|
| `Results.xlsx` | **Start here.** Summary per case, every step, screenshots, every game round |
| `html-report\index.html` | Playwright report (double-click) - videos / traces of failed cases |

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
| `Not signed in yet` / tests fail at the start with a login error | `.\gametest login` |
| `'gametest' is not recognized` | you are not in the GameTest-Tester folder; or type `.\gametest` (with `.\`) |
| Windows protected your PC / blocked | step 2.1 (Unblock), then extract again |
| `No converted game matches "..."` | `.\gametest list` shows the exact names |
| `the workbook is open in Excel` | close the workbook in Excel and run again |
| A case is RETEST again and again | check it by hand and tell your lead |
| `Executable doesn't exist ... firefox/webkit` | `.\gametest browsers` |

---

## 9. New games or updated test cases

Your lead sends either a new zip (extract it to a new folder and run `.\gametest login` once there),
or just a workbook: put it in `games\<game>\`. The newest workbook in a game folder is always the one that runs.

Send failures to your lead with the whole `results\<date-time>_...` folder zipped.
