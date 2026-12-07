# MCPTestConvertor: commands

Every command runs in a terminal (PowerShell) **inside the MCPTestConvertor folder**, unless it says "in GameTest".

```powershell
cd C:\My_Project\PlayWright\MCPTestConvertor
```

Each conversion makes **one new Excel file** for that scope, in
`output\<scope>\<scope>-<date-time>.xlsx`, with a coverage report next to it (`...-coverage.xlsx`).
Nothing is merged and nothing is overwritten. GameTest's own workbook is never touched.

---

## Run a game by its name (no paths)

| What | Command |
|---|---|
| Run the newest workbook of a game | `npm run gametest "Last One Standing"` |
| With options (same as `npm run suite`) | `npm run gametest -- "Last One Standing" --headed --cases TC-280` |
| Browsers side by side / one after another | add `--parallel` / `--no-parallel` |
| Every game: newest workbook, enabled cases, last run | `npm run gametest list` |
| Open the newest Results.xlsx of a game | `npm run gametest report "Last One Standing"` |

- The name can be loose: "Last One Standing", "last-one-standing" and "last one" all find `output\last-one-standing\`.
  The newest workbook there is used (never the `-coverage` report, an Excel lock file or a backup).
- Options with `--` need npm's `--` first: `npm run gametest -- "<game>" --headed`. The game name alone works without it.
- **Per-game options without touching Excel:** `output\<game>\run.yaml` is made on the first run, every option empty
  (= use the workbook's BrowserConfig / Settings sheets). Fill in what this game needs:
  ```yaml
  browsers: [Edge, Chrome]   # or: all - runs these even if Enabled = 0 in BrowserConfig
  parallel: true             # browsers at the same time (balance-check cases are SKIPPED)
  workers: 1
  headed: true
  cases:                     # e.g. [TC-280, TC-285]
  tags:
  repeat:
  ```
  Options on the command line win over run.yaml. The workbook itself is never changed.
- The full-path command in GameTest (`npm run suite -- "<file>.xlsx"`) still works as before.

## Testiny (main way): one game folder at a time

Needs the Windows user variable `TESTINY_API_KEY` (System > Environment Variables > User variables). Open a new terminal after setting it.

| What | Command |
|---|---|
| See the game folders and how many cases each has | `npm run testiny -- folders` |
| Convert a game folder (subfolders included) into a new workbook | `npm run testiny -- convert "Last One Standing"` |
| Convert and run it in GameTest straight away | `npm run testiny -- convert "Last One Standing" --run --headed` |
| What changed in Testiny since the last pull, last run result | `npm run testiny -- status "Last One Standing"` |
| Bring Testiny changes in (only new / changed cases; same workbook) | `npm run testiny -- update "Last One Standing"` |
| Update and send what the rules cannot convert to the AI | `npm run testiny -- update "Last One Standing" --ai` |
| Update and run | `npm run testiny -- update "Last One Standing" --run` |
| Also write PARTIAL cases | add `--include-partial` |
| Run random pattern cases several times | add `--run --repeat 3` |

- Cases are named like in Testiny: **TC-292**. The workbook is `output\last-one-standing\last-one-standing-<date-time>.xlsx`.
- `update` keeps the same file: a backup of the previous version goes to `backups\`, a **Changes** sheet lists what happened
  (added / changed / removed in Testiny / new, not convertible / now partial). Removed cases are switched off, never deleted.
  QA's own edits on unchanged cases (e.g. Enabled) are kept. A case only counts as "changed" when its text changed in Testiny.
- `update` also tries again the cases that could not be converted last time (the rules may have learned them since).
- **Close the workbook in Excel first.** If it is open, `update` stops straight away (before calling Testiny or the AI).
- **Long cases** (more than 10 min, e.g. "every symbol 3 in a row" = up to 800 spins) are written **switched off**, tagged
  `long`, with **EstimatedMin** and a note. Set `Enabled = 1` to run one; its time limit is raised to fit. The limit is
  `longCaseMinutes` in `config\settings.yaml`.
- **Random pattern cases** ("set autoplay till 70 and observe the pattern"): autoplay runs, then every round's board and
  payout is checked against the paytable; any wrong pay is in the Rounds sheet with its board and a screenshot.

## AI conversion and learning (the local MCP learns)

The local rules always convert first. **If they fully convert less than 60% of a folder** (`ai.convertBelowPercent` in
`config\settings.yaml`), the AI gets the PARTIAL / MANUAL cases (needs the Windows user variable `ANTHROPIC_API_KEY`):

1. For each phrase the rules could not convert, the AI proposes a phrase rule (rows in GameTest's vocabulary) or says why it
   is manual.
2. Every proposal is checked: GameTest's vocabulary, and **no invented expected values** (a number in Value must be written in
   the case or come from `config\games.yaml`).
3. The case is converted again with the proposals; only if it becomes fully converted are they kept, in
   `rules\ai-candidates.yaml`. **The next conversion uses them without AI.** Those cases are tagged `ai`.
4. A candidate moves to `rules\learned.yaml` once its steps **pass** in a GameTest run (`npm run learn` or `npm run heal`), or
   when QA approves it.

| What | Command |
|---|---|
| Normal: AI only below 60% | `npm run testiny -- convert "Last One Standing"` (the line "AI step: ..." says what happened) |
| Always use the AI / never | add `--ai` / `--no-ai` |
| Learn from the latest run (proven rules, AI candidates -> learned) | `npm run learn -- "Last One Standing"` |
| See the AI candidate rules | `npm run learn -- list` |
| QA approves / removes one | `npm run learn -- approve ai-1234abcd` / `npm run learn -- reject ai-1234abcd` |

- **On `update`** the AI starts by itself for every new or changed case the local rules could not convert, whatever the
  folder's %. A case the AI already answered is not sent again until its text changes in Testiny (`--ai` sends it anyway).
- The console shows the AI's effort in one line, e.g.
  `AI step:   local rules 58% (below 60%) -> AI converted 3 of 10 -> now 71% fully automated (+13%)`.
  Per-case details: add `--show` (they are also in the coverage report / Changes sheet).
- Without a key nothing is called: the report's **AI** sheet lists the cases that would go to the AI.
- **Temporary demo key:** without `ANTHROPIC_API_KEY`, the user variable `demo_key` is used with the Claude relay in
  `ai.demoBaseUrl` (`config\settings.yaml`, llmsrelay.com). The AI line then says `... via demo relay`. When the real key is
  back, set `ANTHROPIC_API_KEY` (it always wins) and delete the `demoBaseUrl` line.
- A key that is not a Claude key (Claude keys start with `sk-ant-`) is named in the message, and the AI step stops after
  the first bad-key answer. After adding or changing the key, open a **new terminal**.
- `--no-write` (preview) never calls the AI unless you add `--ai`. At most `ai.maxCasesPerRun` (40) cases per run.

## Add a rule yourself (no YAML editing)

When a case stays PARTIAL / MANUAL because of wording, teach the converter the phrase:

```powershell
npm run rule -- test "Spin/autoplay disabled"
npm run rule -- add "set balance to $100" --row "Action=OpenGame, Text={n}"
npm run rule -- add "bet is blocked" --row "Assert=state, Target=plus, Value=disabled" --row "Assert=state, Target=minus, Value=disabled"
npm run rule -- add "music is off" --manual "Sound cannot be checked by GameTest"
npm run rule -- list balance
npm run rule -- remove learned-001
```

- `test` shows what a phrase becomes now (as a step and as an expected result), with the rule that made each row.
- `add` takes the phrase as written in Testiny. Numbers in it become `{n}`, `{n2}`, `{n3}` ... in order (so `$100` also
  matches `$250`) unless you add `--exact`. Put the phrase and rows in **'single quotes'**: in double quotes Git Bash
  turns `$0.01` into the shell's name and `$1000` into `000` (the command stops and says so). A row is `Column=value, ...` with MainSheet column names. A row with only Assert/Value is a check.
  The rows are checked against GameTest's vocabulary before anything is saved.
- `--pattern "<regex>"` instead of a phrase for wording that varies, e.g. `"(click|tap) (the )?{button} twice"`.
- Rules go to `rules\learned.yaml` and win over the built-in ones. The next `npm run testiny -- update "<folder>"`
  converts the PARTIAL / MANUAL cases again with them. Not convertible on update = PARTIAL / MANUAL, not written.

### Low balance ($0.00, balance below the bet)

| Testiny wording | GameTest rows |
|---|---|
| click Setting > Balance > $100 (while loading), set balance to $100 | step 1 `OpenGame` Text `100` (demo balance for this case) |
| click bet amount and select 100.00 | `SelectBet` Text `100.00` + Assert `BET` |
| click spin, if no win the balance should be $0.00 | `SpinUntil` Target `zero balance` Text `3` + Assert `BALANCE 0`: after a win the game opens again with $100 (3 tries, then RETEST) |
| Spin disabled | Assert `state` Target `spin` Value `disabled` |
| low balance / insufficient balance message shown | Assert `text` Value from `lowBalanceText` (config\games.yaml) |
| Balance less than current bet | `OpenGame` Text `lowBalance` (0.5) + click spin |

## After a run with failures: heal (built to find real bugs)

```powershell
npm run heal -- "Last One Standing"
```
```powershell
npm run heal -- "Last One Standing" --rerun
```

The healer reads the latest GameTest run of that workbook and sorts every failed step:

| Verdict | Meaning | Healed? |
|---|---|---|
| **POSSIBLE GAME BUG** | a check failed (balance, win, paytable, popup ...) | **never** - verify manually |
| **PROVEN STEP FAILED** | the step's rule passed in earlier runs, so the automation works: likely the game | **never** - verify manually |
| **HEAL PROPOSED** | the step comes from a **new** rule (new vocabulary / feature, never passed yet) and failed on HOW it acts | yes, with `--rerun` |
| HEALED / HEAL DID NOT HELP | result of the rerun | |

- A heal may only change **how** a step acts (Target, X/Y, Key, DurationMs, or a wait before it), **never** Assert,
  Value or Text. This is enforced in code.
- `--rerun` runs only the healed cases again; heals that pass are applied to the workbook (backup first) and saved in
  `rules\heals.yaml`, so the next conversion includes them (the local MCP learned them). Passing steps mark their
  rules as proven (`rules\proven.json`).
- Order: the **AI healer first** when `ANTHROPIC_API_KEY` is set (`ai:` in `config\settings.yaml`), otherwise the local
  healer. Report: `output\<scope>\heal\heal-report-<date-time>.xlsx`.

From Claude Code (MCP): *"List the Testiny folders"*, *"Convert the Last One Standing folder"*, *"Update Last One
Standing from Testiny"*, *"What's the status of Last One Standing?"*, *"Heal the failures of the last run"*.

---

## Convert a manual test-case Excel

| What | Command |
|---|---|
| Convert a whole file (scope name = file name) | `npm run convert -- "C:\path\to\Testiny-Export.xlsx"` |
| Give the scope a name (folder + file name) | `npm run convert -- samples\testiny-sol-reactor-control-panel.xlsx --name "Sol Reactor control panel"` |
| Only some cases | `npm run convert -- samples\testiny-sol-reactor-control-panel.xlsx --ids 2808,4391` |
| Everything except some cases (e.g. already run) | `npm run convert -- samples\testiny-sol-reactor-control-panel.xlsx --exclude-ids 2808,4391` |
| Use a game other than the one in the Testiny folder | `npm run convert -- samples\testiny-sol-reactor-control-panel.xlsx --game GOLDEN_BOOT_ALPHA --name "Golden Boot control panel"` |
| Also write PARTIAL cases (QA finishes them in Excel) | `npm run convert -- samples\testiny-sol-reactor-control-panel.xlsx --include-partial` |
| Write the new cases OFF (Enabled = 0) so QA reviews them first | `npm run convert -- samples\testiny-sol-reactor-control-panel.xlsx --disable` |
| Just look, write no files | `npm run convert -- samples\testiny-sol-reactor-control-panel.xlsx --no-write` |
| Skip GameTest's check of the new file (faster) | `npm run convert -- samples\testiny-sol-reactor-control-panel.xlsx --no-check` |
| Print the rows made for every case | `npm run convert -- samples\testiny-sol-reactor-control-panel.xlsx --no-write --show` |

Options can be combined:

```powershell
npm run convert -- samples\testiny-sol-reactor-control-panel.xlsx --name "Sol Reactor turbo" --ids 2834,2835,2836,2837
```

Notes:
- Paths with spaces need `"quotes"`. IDs can be written `2808` or `T2808`.
- Cases from a manual Excel are called `T` + Testiny ID (2808 → `T2808`); cases pulled from the Testiny API are `TC-` + ID, as in Testiny. They are **on** (Enabled = 1, ready to run) unless you use `--disable`.
  The default is `newCasesEnabled` in `config\settings.yaml`.
- At the end it prints the new file, the coverage report and the GameTest command to run it.

## Other commands

| What | Command |
|---|---|
| List the cases in a manual Excel (ID, title, number of steps) | `npm run cases -- samples\testiny-sol-reactor-control-panel.xlsx` |
| Show GameTest's vocabulary (actions, checks, buttons) | `npm run vocab` |
| Run the converter's own tests | `npm test` |
| Check the code for type errors | `npm run typecheck` |
| Refresh GameTest's vocabulary after GameTest changes (in GameTest) | `npm run vocab:export` |
| Rebuild GameTest's empty template (in GameTest) | `npm run workbook:template` |

## Tester package (zip for QA: no source, no git, no Node install)

```powershell
npm run package
npm run package -- --games "Last One Standing"
```

- Makes `dist\GameTest-Tester-<date>.zip` (about 50 MB). It contains `gametest.cmd`, this computer's
  `node.exe`, GameTest and the gametest runner bundled and minified (no `.ts` source), the Playwright and
  exceljs packages, the newest workbook + `run.yaml` of each game, and `SETUP-GUIDE.md` for testers.
- Never inside: `.auth` (login), keys, `.env`, local results. The build stops if any of them slip in.
- Testers unzip it, then run `.\gametest check`, `.\gametest login` and `.\gametest "<game>"`. Everything is in
  the guide (source: `package-template\SETUP-GUIDE.md`).
- Updated test cases: send a new zip, or only the new workbook into `games\<game>\` (the newest one runs).
- Rebuild after GameTest code changes; a workbook-only change needs no rebuild.

### macOS and Linux packages

```powershell
npm run package -- --platform mac-arm64
npm run package -- --platform mac-arm64,mac-x64,linux-x64
npm run package -- --platform all
```

| Platform | Who | Makes |
|---|---|---|
| `win-x64` (default) | Windows 10/11 | `dist\GameTest-Tester-<date>.zip` (unchanged) |
| `mac-arm64` | Macs with Apple M chips | `dist\GameTest-Tester-mac-arm64-<date>.tar.gz` |
| `mac-x64` | Intel Macs | `dist\GameTest-Tester-mac-x64-<date>.tar.gz` |
| `linux-x64` | 64-bit Linux desktops | `dist\GameTest-Tester-linux-x64-<date>.tar.gz` |

- Mac/Linux need the official Node archive of the **same version as this PC's Node** in `.node-cache\`
  (gitignored): `node-v<ver>-darwin-arm64.tar.gz`, `-darwin-x64.tar.gz`, `-linux-x64.tar.xz` from
  `https://nodejs.org/dist/v<ver>/`. Missing: the build stops and prints the URL; `--fetch-node` downloads it.
  Every archive is checked against nodejs.org's `SHASUMS256.txt`. After updating Node on this PC, fetch again.
- The package has a `gametest` shell launcher and `node/node`, packed as `.tar.gz` by the build itself so both
  stay executable. The launcher clears the macOS quarantine flag on its first run.
- Guides: `package-template\SETUP-GUIDE-mac.md` / `SETUP-GUIDE-linux.md` (shipped as `SETUP-GUIDE.md`).
- On Mac/Linux, runs use Chrome automatically when Edge is missing (unless `run.yaml` or `--browsers` names
  browsers). Login: Chrome, else Edge, else Playwright's Chromium (`gametest browsers chromium`).
- Real Safari cannot be automated; WebKit (`gametest browsers`) is its engine.
- These packages are built on Windows and **cannot be run-tested here**: try one on a real Mac before sending it out.

## Run the new file in GameTest (with the full path)

Shorter: `npm run gametest "<game>"` in MCPTestConvertor (above). With the path, go to GameTest first:

```powershell
cd C:\My_Project\PlayWright\GameTest
```

| What | Command |
|---|---|
| Run all enabled cases in the file | `npm run suite -- "C:\My_Project\PlayWright\MCPTestConvertor\output\sol-reactor-control-panel\sol-reactor-control-panel-2026-11-30-11-30-00.xlsx"` |
| Watch it in a visible browser | `npm run suite -- "<file>.xlsx" --headed` |
| Only some cases | `npm run suite -- "<file>.xlsx" --cases T2808,T4391` |
| Only one browser (ID from the BrowserConfig sheet) | `npm run suite -- "<file>.xlsx" --browsers EDGE_01` |
| All together | `npm run suite -- "<file>.xlsx" --headed --cases T2808 --browsers EDGE_01` |

Results: `GameTest\results\<date-time>\Results.xlsx` (Summary + Steps sheets). Open the latest HTML report with `npm run excel:report`.
If the login has expired, sign in again yourself with `npm run auth`.

## Win tracking (paytable / pattern checks)

GameTest reads every round from the game server (board, win lines, scatters, free spins) and checks it against the
game's rules in two sheets of its workbook: **Paytable** (symbol, pay × bet for 3 / 4 / 5 in a row) and **GameRules**
(grid, scatter, trigger, anticipation, max win ...). Pay = paytable value × bet: 3 × J = 0.5 → $0.50 at $1, $5.00 at $10.

| What | Where / command |
|---|---|
| Add a game's paytable and rules | GameTest `Paytable` + `GameRules` sheets (Help sheet explains every rule). Example script: `node scripts\add-last-man-standing.cjs` (in GameTest) |
| Steps that use it | `Spin`, `SpinMany` (Text = spins), `SpinUntil` (Target = scatters=2, win, nowin, trigger, anticipation, line:9x3, cover:3 ...), `BuyBonus` (Target = draw ...), `Replay` (Target = mode, Text = event ID or event@amount), with `Assert winRules` |
| Rare outcomes (4-5 scatters, Gold 5 in a row, max win) | `Replay | <mode> | Text <event>`: plays a stored round of the game (studio Replay menu, events 0-150000) and checks it. Ask the math team for event IDs |
| Bonus that waits for the player | GameRules `ContinueKey` (Last Man Standing: `Space` presses FIRE in the draw) |
| After a change in GameTest | `npm run vocab:export` and `npm run workbook:template` (in GameTest), then convert again |
| Results | `Results.xlsx`: **Rounds** sheet (every board, win line, expected vs server vs screen) and **Coverage** sheet (which symbol × in-a-row was seen and paid right) |

### "Every symbol is shown" cases (e.g. TC-280) - any game

| What | How |
|---|---|
| Converted to | `SpinUntil | symbols | Text 60 | Assert symbolsSeen`: spins until every symbol code (Paytable + scatter + wilds + GameRules `OtherSymbols`) has landed on a server board, max 60 spins in the case |
| All seen | PASS (Last One Standing: all 14 seen in about 7 spins) |
| A rare symbol did not land | **RETEST** (yellow in Results.xlsx, a `RETEST` line in the terminal and a note in the HTML report): not a failure, re-run the case or check that symbol by hand |
| A code the rules do not know | FAIL (possible game bug, or add it to GameRules `OtherSymbols`) |
| Artwork (does GD look like Gold?) | Manual visual check: every board that shows a new symbol has a screenshot in the Rounds sheet, next to its server codes |
| New game | Needs its Paytable + GameRules sheets in GameTest first (`npm run vocab:export`); until then the case stays PARTIAL with "add its Paytable + GameRules sheets" |

"Force X" in a manual case becomes "spin until X" (wins and scatters cannot be forced). The spin budgets are in
`config\games.yaml` → `spinDefaults` (spinBudget, rareBudget, manySpins, coverSpins). Long cases may need a bigger
Settings > `TestTimeoutMin` in GameTest.

## Using it from Claude Code (MCP tools)

Open Claude Code in the MCPTestConvertor folder (`.mcp.json` connects the tools), then just type things like:

- *"Convert samples/testiny-sol-reactor-control-panel.xlsx as scope 'Sol Reactor control panel' and write the new workbook."*
- *"Convert C:\path\to\Autoplay.xlsx without writing anything and tell me which cases are PARTIAL and why."*
- *"Make a workbook for scope 'Sol Reactor bets' with only cases 2825, 2828, 2829."*
- *"Convert it as scope 'Sol Reactor autoplay' but keep the cases switched off, I want to review them first."*
- *"Convert the file again but leave out 2808 and 4391, they already ran."*
- *"Convert this case: title 'Open game in fullscreen and spin', expected 'Spin works in fullscreen', game SOL_REACTOR_BETA."*
- *"What actions and checks does GameTest have for the autoplay button?"*

**Finishing PARTIAL cases (Claude helps, QA decides):**
1. *"Help me finish the PARTIAL cases in samples/testiny-sol-reactor-control-panel.xlsx."*
   Claude suggests rows for each unconverted phrase, using only GameTest names, and checks them with `validate_rows`.
2. Check the suggestion. Say what to change, or *"OK for T2809"*.
3. *"Write scope 'Sol Reactor control panel' with T2809 using those rows."* → a new workbook with your approved rows.

**Teaching it (so next time it works without AI): the save_rule flow**
1. After you approve a mapping: *"Save that as a rule: 'menu panel opens' = check popup MENU."*
2. Claude calls `save_rule`, checks the rows and adds the rule to `rules/learned.yaml`.
3. The next conversion converts that wording by rules alone. To undo, delete the rule from `rules/learned.yaml`.

Claude never invents expected values (balance, bet, win). If a value is not in the case, the config or an earlier step,
the case stays PARTIAL.

## Typical scope workflow

1. **Convert the scope** (one manual Excel = one scope):
   `npm run convert -- "C:\path\to\Sol Reactor autoplay.xlsx" --name "Sol Reactor autoplay"`
2. **Review in Excel**: open the new file in `output\sol-reactor-autoplay\`, read the `-coverage.xlsx` next to it
   (why cases are PARTIAL/MANUAL). The cases are on: set `Enabled = 0` on the TestCases sheet for any you
   don't want to run (or convert with `--disable` and switch on only the ones you have checked).
3. **Run it in GameTest**: `npm run suite -- "<new file>.xlsx" --headed`
4. **Read the results**: `GameTest\results\<date-time>\Results.xlsx`.
5. Next time, skip what already ran: convert again with `--exclude-ids ...`. That makes another new dated file.
