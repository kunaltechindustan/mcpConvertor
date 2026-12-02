# MCPTestConvertor: Plan

## Decisions (agreed 2026-11-27)
- GameTest gets `scripts/export-vocab.cjs` + `npm run vocab:export` (also inside `workbook:enhance`, and as
  `pretest` / `preexcel` / `preexcel:headed` hooks in warn-only mode). No engine code changed.
- TestCaseID = `T` + Testiny ID (T2808).
- AI fallback = the host Claude via MCP (no API key). An API batch mode can come later.
- Cases that are not fully automatable: **report only** (not written to the workbook).
- PlayWindow / playWindow (added to GameTest on 2026-11-27) are covered by phrase rules.
- **2026-11-30: one new workbook per conversion (no merging).** QA works scope by scope (one manual
  test-case Excel per scope/scenario, sometimes per game). Each conversion starts from GameTest's empty
  template `test-data/template/GameAutomation.template.xlsx` (`templateFile` in config/settings.yaml), holds only
  its own cases and the games they use, and goes to `output\<scope>\<scope>-<date-time>.xlsx` (`--name`);
  never overwritten. A game missing from the template is reported, and its cases are not written. `--exclude-ids` skips
  cases already done. The run command printed is GameTest's `npm run suite -- "<file>"`.
  Disabled-only workbooks: `excel:list` says "No tests found"; that counts as OK, because the workbook was still read and checked.

## Status
Phases 0–3 built: 57 sample cases → 26 AUTO, 14 PARTIAL, 17 MANUAL; all 26 AUTO pass in GameTest (pilot 2026-11-27).
Per-scope new workbooks since 2026-11-30; GameTest's `excel:list` accepts them. See README.md and COMMANDS.md.

Converts plain-English manual test cases (Testiny exports) into MainSheet step rows for GameTest
(`C:\My_Project\PlayWright\GameTest`). Separate project: GameTest's code and workbook are never edited by it.

## 1. What the input really looks like (Testiny export, 57 cases, Sol Reactor > Control Panel)

| Finding | Impact on the converter |
|---|---|
| Columns: Folder, Test case ID, Title, Precondition, Steps, Expected result, Priority, Type, … | Reader maps these by header name, not position |
| **50 of 57 cases have no Steps**; the *Title* is the action ("Tap + button once") | Title is parsed as the step; Steps used when present |
| 8 cases have no Expected result ("Verify Spin button visible…") | The check comes from the title ("visible" → `state visible`) |
| Expected results hold several checks split by `;` or new lines | Each part becomes its own Assert row |
| Noise: `@qa`, `- ` bullets, typos ("refersh", "slick") | Cleaned + synonym/fuzzy matching |
| Folder `☀️ Sol Reactor > Control Panel` | Game = Sol Reactor → `SOL_REACTOR_BETA`; Tag = `control-panel` |

### First-pass triage of the 57 cases (my estimate, to be confirmed by the pilot)

- **Automatable now (~38)**: menu/cross, Info, bet popup, SelectBet, + / −, turbo 1→2→3→1, spin states
  (idle/hover/disabled during spin), Space key, Reload, balance default/format/after spin, autoplay
  start/counter/stop, Buy Bonus visible/opens.
- **Partial (~10)**: steps convert, but one check has no GameTest equivalent (e.g. "reels spin visibly
  faster", "music icon shows off state", "min/max bet": needs the game's bet levels).
- **Manual only (~9)**: sound actually stops, "visually distinct", ante mode (empty case), bonus game,
  balance reaches $0.00, buy-bonus cost deduction.

Partial/manual ones are never guessed. They are listed in a **Coverage report** with the reason, plus
a **GameTest gap list** (e.g. `BuyBonus`, `SpinUntilWin`, a "bet went up" relative check, low-balance setup)
that you can decide to add to GameTest later.

## 2. How it fits with GameTest

```
GameTest (owner of the vocabulary)            MCPTestConvertor (reads only)
  npm run vocab:export ──► vocab.json  ──────►  loads vocab each request (GAMETEST_PATH)
  npm run excel:list    ◄── validates  ◄──────  output/<scope>/<scope>-<date-time>.xlsx (NEW, from the template)
```

- `vocab.json` (generated from `actionNames.ts`, `assertions.ts`, `actionDispatcher.ts`, `html.ts`,
  `workbookReader.ts`): actions, targets (`spin, menu, plus, minus, turbo, buyBonus, betValue, autoplay`,
  `text:`, `bet:`, `autoplay:`), checks + allowed values (incl. new `PlayWindow` / `playWindow`), screens,
  columns, rules, example rows SR_001–SR_014, `version`. Major version change → converter warns.
- **Needs a small GameTest change (your OK required):** `scripts/export-vocab.cjs` + `npm run vocab:export`,
  called from `workbook:enhance`. Nothing else in GameTest changes.

## 3. Conversion pipeline (rules first, AI only for leftovers)

1. **Read** Testiny xlsx → normalized cases (`id, title, pre, steps[], expected[], folder, priority`).
2. **Split** into atomic phrases (title/steps = actions, expected = checks).
3. **Match rules** (`rules/phrases.yaml`): patterns with placeholders and synonyms, e.g.
   - `tap|click {button}` → `MouseClick | Target {button}`
   - `select bet {n}` → `SelectBet | Text {n} | Assert BET | Value {n}`
   - `hamburger|three lines|≡` → target `menu`; `cross` → `state not:menu`
   - `open game in fullscreen|maximize the game` → `PlayWindow | Fullscreen | Assert playWindow Fullscreen`
   - `exit fullscreen` → `PlayWindow Normal`; `show bets/guidelines sidebar` → `PlayWindow Sidebar`
   - `{x} visible` → `Assert | Target {x} | state visible`
   - `popup opens` → `Assert popup …`; `balance 2 decimals` → `Assert text ^\$[\d,]+\.\d{2}$`
4. **Assemble** a case: step 1 always `OpenGame`; IDs, Screenshot, OnFail (`Stop` on actions that later
   steps depend on, `Continue` on checks), Description = the original sentence.
5. **Validate** every row against vocab.json (same rules as `workbookReader.ts`).
6. **Leftovers → AI** (only unmatched phrases, with vocab + examples as context). AI must answer
   with vocab terms only, or `MANUAL: <reason>`. **AI never invents expected values** (balance, bet, win).
7. **Review & learn**: QA approves/edits suggestions → approved ones saved to `rules/learned.yaml`,
   so the next run needs less AI.
8. **Write** a NEW workbook per conversion from GameTest's empty template (only this scope's cases,
   `Enabled=1` by default, `--disable` for a QA review first) + a coverage report next to it; then run GameTest's `excel:list` on it.

Test values the case doesn't give (e.g. "select a bet value" → which one?) come from a per-game defaults
file (`config/games.yaml`: bet levels, default bet, start balance) and are marked *chosen value* in the
report.

## 4. Folder layout

```
MCPTestConvertor/
  package.json  tsconfig.json  .env.example  README.md
  config/   settings.yaml (GAMETEST_PATH, output dir, AI on/off)  games.yaml (folder→GameID, bet levels)
  rules/    phrases.yaml (hand-made)  synonyms.yaml  learned.yaml (QA-approved)
  src/
    vocab/      loadVocab.ts (+ version check)
    input/      testinyReader.ts  normalize.ts
    convert/    splitter.ts  ruleMatcher.ts  assembler.ts  aiFallback.ts
    validate/   validateRows.ts  runExcelList.ts
    output/     workbookWriter.ts  coverageReport.ts
    learn/      ruleStore.ts
    cli.ts      (npm run convert -- <file.xlsx>)
    mcp/server.ts (MCP tools below)
  test/       unit tests (vitest) on the 57 sample cases → expected rows
  samples/    the Testiny export (copy)
  output/     converted workbooks + reports (git-ignored)
```

Stack: Node 26 + TypeScript, `exceljs`, `zod`, `yaml`, `@modelcontextprotocol/sdk` (stdio), `vitest`.

## 5. MCP tools (same functions as the CLI)

| Tool | Does |
|---|---|
| `get_vocabulary` | Returns vocab.json (actions, targets, checks, rules, examples) |
| `read_test_cases` | Reads a Testiny export → normalized cases |
| `convert_test_case` | Rules → rows + list of unmatched phrases |
| `validate_rows` | Checks rows against vocab; returns problems |
| `save_rule` | Stores a QA-approved phrase → rows mapping in learned.yaml |
| `write_to_workbook` | Writes rows to a **copy** + coverage report; runs `excel:list` |

**AI fallback options:**
- **A. Host Claude (recommended to start):** QA uses the tools from Claude Code / Claude Desktop; for
  unmatched phrases the tool returns them + vocab, the chat Claude proposes rows, `validate_rows` checks
  them. No API key, no extra cost setup.
- **B. Batch with API key (later, for 1,200 cases):** `aiFallback.ts` calls `claude-sonnet-5-5` directly
  from the CLI. You put `ANTHROPIC_API_KEY` in `.env` yourself.

## 6. Phases & effort

| Phase | Scope | Effort |
|---|---|---|
| 0 | GameTest `vocab:export` (needs your OK) | ~0.5 day |
| 1 | Core: reader, splitter, rule matcher, assembler, validator, writer, coverage report, CLI | 2–3 days |
| 2 | MCP server + tools, register in Claude Code (`.mcp.json`) | ~1 day |
| 3 | Pilot: 20 of the 57 cases → run in GameTest → measure rule coverage & AI cost | 0.5–1 day |
| 4 | Learned rules + QA test-case template | ~1 day |
| 5 (later) | Local learner / self-heal (fix memory, embeddings, Ollama, Claude last); HOW only, never expected values; `HEALED` flag | 4–6 days |

Done for Phase 1–3 = the 57 sample cases convert with a coverage report, the output copy passes
`excel:list`, and the automatable pilot cases run green in GameTest.
