# Run_Game_Config

How converted workbooks run in GameTest. The values live in `config/settings.yaml` under `run:`. The converter
writes them into every NEW workbook. QA can still change the workbook's BrowserConfig and Settings sheets
afterwards, and `update` keeps whatever is in the workbook.

```yaml
run:
  browsers: [Edge]          # Edge (default), Chrome, Firefox, WebKit - or: all
  parallelBrowsers: false   # true = browsers at the same time
  workers: 1                # test cases at the same time inside one browser
```

Per game, without editing Excel: `output\<game>\run.yaml` (made on the first `npm run gametest "<game>"`)
has the same options plus headed / cases / tags / repeat. It wins over the workbook for that game's runs.

## Browsers

| Computer | Supported browsers |
|---|---|
| Windows / Linux | Edge (default), Chrome, Firefox, WebKit (the Safari engine, not real Safari) |
| Mac | Chrome, Edge, Firefox, WebKit (Safari engine). Real Safari cannot be automated by Playwright; WebKit is the closest |

- `browsers: [Edge]` = Edge only (the default).
- `browsers: [Edge, Chrome]` = the browsers you list.
- `browsers: all` = Edge, Chrome, Firefox and WebKit.
- Chrome and Edge must be installed on the computer. Firefox and WebKit come with Playwright (`npx playwright install`).

## Parallel run

| Setting | What happens |
|---|---|
| `parallelBrowsers: false` (default) | One browser after another: all cases in Edge, then all in Chrome ... |
| `parallelBrowsers: true` | Every enabled browser runs at the same time, one window each (`npm run suite`) |
| `workers: 1` (default) | One test case at a time inside each browser |

- In the workbook these are Settings `ParallelBrowsers` (0 / 1) and `Workers`.
- `npm run suite -- "<file>.xlsx" --parallel` or `--no-parallel` overrides the setting for one run.

**Cases that may fail in a parallel run are skipped, not failed.** Every game uses one shared demo wallet, so
balance checks (`balanceDelta`, `serverBalance`, `BALANCE`) would see another game's bets and wins. In a parallel
run these cases (and any case tagged `serial`) are marked SKIPPED with the reason "parallel execution may fail".
Run them afterwards with `--no-parallel`.
