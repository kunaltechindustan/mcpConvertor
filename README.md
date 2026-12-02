# MCPTestConvertor

Turns plain-English manual test cases (Testiny exports) into **GameTest** MainSheet step rows.
Rules first (no AI, no cost); what the rules can't convert is reported with the reason, and can be
finished with Claude through the MCP tools. **Every conversion makes its own new workbook** (one per scope),
started from GameTest's empty template. Nothing is merged, and GameTest's own workbook is never touched.

**All commands with examples: [COMMANDS.md](COMMANDS.md)**

## Setup (once)

```powershell
npm install
```

In GameTest, make the vocabulary file (also runs automatically with `workbook:enhance` and before test runs):

```powershell
cd C:\My_Project\PlayWright\GameTest; npm run vocab:export
```

## Convert (CLI, no AI)

```powershell
npm run convert -- samples\testiny-sol-reactor-control-panel.xlsx --name "Sol Reactor control panel"
```

Options: `--name "<scope>"` · `--ids 2808,4391` · `--exclude-ids 2830` · `--game SOL_REACTOR_BETA` ·
`--include-partial` · `--disable` · `--no-write` · `--no-check` · `--show` (see COMMANDS.md)

Writes a new folder per scope, a new dated file per run (never overwritten):
- `output\<scope>\<scope>-<yyyy-mm-dd-hh-mm-ss>.xlsx`: a fresh workbook from
  `GameTest\test-data\template\GameAutomation.template.xlsx` with **only this conversion's cases**
  (TestCaseID = `T` + Testiny ID, switched on unless `--disable`) and only the games they use. A game missing from
  the template is reported, and its cases are not written.
- `output\<scope>\<scope>-<...>-coverage.xlsx`: Summary, Cases (AUTO / PARTIAL / MANUAL + why), Not converted,
  GameTest gaps, Rows preview, Chosen values

The command prints how to run the new workbook in GameTest:

```powershell
cd C:\My_Project\PlayWright\GameTest; npm run suite -- "C:\My_Project\PlayWright\MCPTestConvertor\output\sol-reactor-control-panel\<file>.xlsx" --headed
```

## Use from Claude Code (MCP)

`.mcp.json` in this folder registers the server. Open Claude Code in this folder and ask e.g.
*"convert samples/testiny-sol-reactor-control-panel.xlsx and help me finish the PARTIAL cases"*.

| Tool | What it does |
|---|---|
| `get_vocabulary` | GameTest actions, targets, checks, allowed values, example cases |
| `read_test_cases` | Lists cases in a Testiny export |
| `convert_test_cases` | Rules conversion; status + rows + notes per case (writes nothing) |
| `convert_text` | Converts one case typed in chat |
| `validate_rows` | Checks rows against GameTest's rules |
| `save_rule` | Saves a QA-approved phrase mapping to `rules/learned.yaml` |
| `write_to_workbook` | Writes ONE new workbook for a scope (`name`, `ids`, `excludeIds`) + coverage report, runs `excel:list`; accepts QA-approved `overrides` |

## Status of a case

- **AUTO**: every phrase converted and validated → written to the new workbook
- **PARTIAL**: some phrases not converted or a config value missing → report only (`--include-partial` to write)
- **MANUAL**: not automatable today (sound, timing, visuals, forced wins/bonus, low balance) → report + GameTest gap

## Teaching it new wording

- `rules/synonyms.yaml`: QA words for buttons, popups, turbo speeds, screens; typos; filler words
- `rules/phrases.yaml`: phrase patterns → rows (`{button}`, `{n}`, `{game.pickBet}`, `{state.bet}`, `{prev.bet}` ...)
- `rules/learned.yaml`: added by `save_rule` (QA-approved)
- `config/games.yaml`: Testiny folder → GameID, and the test values the converter may choose
  (pick bet, autoplay count, min/max bet)

Expected values are never invented: they come from the case text, `config/games.yaml`, the Games sheet or
earlier steps (e.g. "bet increases" → `BET >1`).

## Develop

```powershell
npm test
```

```powershell
npm run typecheck
```

Node 22.18+ runs the TypeScript directly (no build step). See `docs/PLAN.md` for the design and phases.
