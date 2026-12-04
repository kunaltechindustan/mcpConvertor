/**
 * Run a converted game by its name - no workbook paths.
 *
 *   npm run gametest "Last One Standing"                 newest workbook of output\last-one-standing\ in GameTest
 *   npm run gametest -- "Last One Standing" --headed     options as for npm run suite: --headed --cases --tags --repeat --browsers --parallel --no-parallel
 *   npm run gametest list                                every game folder: newest workbook, enabled cases, last run
 *   npm run gametest report "Last One Standing"          opens the newest Results.xlsx of that game
 *
 * Per-game defaults: output\<game>\run.yaml (made on the first run, every option empty = use the workbook's own
 * BrowserConfig / Settings sheets). Command-line options win over run.yaml. `npm run suite -- "<file>.xlsx"` in
 * GameTest still works as before.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import ExcelJS from 'exceljs';
import YAML from 'yaml';
import { settings } from './config.ts';
import { scopeSlug } from './output/workbookWriter.ts';

/** Browser names allowed in run.yaml -> GameTest BrowserConfig BrowserType. */
const BROWSERS: Record<string, string> = { edge: 'msedge', msedge: 'msedge', chrome: 'chrome', firefox: 'firefox', webkit: 'webkit', safari: 'webkit', chromium: 'chromium' };

export interface RunOptions {
  browsers?: string[] | string | null;
  parallel?: boolean | null;
  workers?: number | null;
  headed?: boolean | null;
  cases?: string[] | string | null;
  tags?: string[] | string | null;
  repeat?: number | null;
}

const RUN_YAML = `# Run options for this game: gametest "<game>"
# Leave an option empty to use the workbook's own sheets (BrowserConfig, Settings).
# Options on the command line (--headed, --cases ...) win over this file.

browsers:      # Edge, Chrome, Firefox, WebKit (Safari engine) - e.g. [Edge, Chrome] - or: all
parallel:      # true = the browsers run at the same time, one window each (balance-check cases are then SKIPPED)
workers:       # test cases at the same time inside one browser (keep 1: one shared demo wallet)
headed:        # true = watch the browsers
cases:         # only these cases, e.g. [TC-280, TC-285] - empty = every enabled case
tags:          # only cases with these tags, e.g. [smoke]
repeat:        # run every case this many times (random outcomes)
`;

// Tester package (GameTest-Tester zip): its launcher sets these, so no settings.yaml / npm is needed there
const pkg = {
  games: process.env.GAMETEST_GAMES?.trim(), // games\ folder of the package (instead of output\)
  results: process.env.GAMETEST_RESULTS?.trim(), // results\ folder of the package
  suite: process.env.GAMETEST_SUITE?.trim(), // run-suite.js of the package (instead of npm run suite)
};
/** How the user types the command: "npm run gametest" here, "gametest" in the tester package. */
export const CMD = process.env.GAMETEST_CMD?.trim() || 'npm run gametest';

const outputDir = () => path.resolve(pkg.games || settings().outputDir);

/** Newest results\<date-time>_<workbook name>\ folder with a Results.xlsx for this workbook. */
export function latestResults(workbook: string, results = pkg.results || path.join(settings().gametestPath, 'results')): string | undefined {
  if (!fs.existsSync(results)) return undefined;
  const name = path.basename(workbook, '.xlsx').replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').slice(0, 60);
  const dir = fs
    .readdirSync(results)
    .filter((d) => d.endsWith(name) && fs.existsSync(path.join(results, d, 'Results.xlsx')))
    .sort()
    .at(-1);
  return dir ? path.join(results, dir) : undefined;
}
const list = (v: unknown) => (v === null || v === undefined || v === '' ? [] : Array.isArray(v) ? v.map(String) : String(v).split(',')).map((s) => s.trim()).filter(Boolean);

/** Game folders in output\ that hold at least one converted workbook. */
export function gameFolders(): string[] {
  if (!fs.existsSync(outputDir())) return [];
  return fs
    .readdirSync(outputDir(), { withFileTypes: true })
    .filter((d) => d.isDirectory() && newestWorkbook(path.join(outputDir(), d.name)))
    .map((d) => d.name)
    .sort();
}

/** Newest real workbook in a game folder: no -coverage report, no Excel lock file (~$), nothing from backups\. */
export function newestWorkbook(folder: string): string | undefined {
  if (!fs.existsSync(folder)) return undefined;
  return fs
    .readdirSync(folder)
    .filter((f) => f.toLowerCase().endsWith('.xlsx') && !f.startsWith('~$') && !/-coverage\.xlsx$/i.test(f))
    .map((f) => path.join(folder, f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
}

/** "Last One Standing", "last-one-standing" or "last one" -> the one matching game folder (or a clear error). */
export function findGame(name: string, folders = gameFolders()): string {
  const want = scopeSlug(name);
  if (!folders.length) throw new Error(`No converted games in ${outputDir()} yet - convert one first: npm run testiny -- convert "<Testiny folder>"`);
  const exact = folders.find((f) => f === want);
  if (exact) return exact;
  const words = want.split('-').filter(Boolean);
  const flat = (s: string) => s.replace(/-/g, '');
  const hits = folders.filter((f) => f.includes(want) || flat(f).includes(flat(want)) || words.every((w) => f.split('-').includes(w)));
  if (hits.length === 1) return hits[0];
  const known = folders.map((f) => `  ${f}`).join('\n');
  if (!hits.length) throw new Error(`No converted game matches "${name}". Games:\n${known}`);
  throw new Error(`"${name}" matches several games - be more specific:\n${hits.map((f) => `  ${f}`).join('\n')}`);
}

/** output\<game>\run.yaml (created with every option empty on the first run). */
export function runOptions(folder: string): { file: string; opts: RunOptions; created: boolean } {
  const file = path.join(folder, 'run.yaml');
  let created = false;
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, RUN_YAML);
    created = true;
  }
  const opts = (YAML.parse(fs.readFileSync(file, 'utf8')) ?? {}) as RunOptions;
  const bad = list(opts.browsers).filter((b) => b.toLowerCase() !== 'all' && !BROWSERS[b.toLowerCase()]);
  if (bad.length) throw new Error(`${file}: unknown browser(s) ${bad.join(', ')} - use Edge, Chrome, Firefox, WebKit or all`);
  return { file, opts, created };
}

/** GameTest environment + npm run suite arguments for one run (command line first, then run.yaml). */
export function suiteArgs(workbook: string, opts: RunOptions, cli: string[]): { args: string[]; env: Record<string, string>; using: string[] } {
  const has = (f: string) => cli.includes(`--${f}`);
  const args = ['run', 'suite', '--', workbook, ...cli];
  const env: Record<string, string> = {};
  const using: string[] = [];
  const browsers = list(opts.browsers).map((b) => b.toLowerCase());
  if (browsers.length && !has('browsers')) {
    const types = browsers.includes('all') ? ['msedge', 'chrome', 'firefox', 'webkit'] : [...new Set(browsers.map((b) => BROWSERS[b]))];
    env.BROWSER_TYPES = types.join(',');
    using.push(`browsers ${list(opts.browsers).join(', ')}`);
  }
  if (typeof opts.parallel === 'boolean' && !has('parallel') && !has('no-parallel')) {
    env.PARALLEL_BROWSERS = opts.parallel ? '1' : '0';
    using.push(`parallel ${opts.parallel}`);
  }
  if (Number(opts.workers) >= 1) {
    env.WORKERS = String(Math.floor(Number(opts.workers)));
    using.push(`workers ${env.WORKERS}`);
  }
  if (opts.headed === true && !has('headed')) {
    args.push('--headed');
    using.push('headed');
  }
  for (const k of ['cases', 'tags'] as const)
    if (list(opts[k]).length && !has(k)) {
      args.push(`--${k}`, list(opts[k]).join(','));
      using.push(`${k} ${list(opts[k]).join(', ')}`);
    }
  if (Number(opts.repeat) > 1 && !has('repeat')) {
    args.push('--repeat', String(Math.floor(Number(opts.repeat))));
    using.push(`repeat ${opts.repeat}`);
  }
  return { args, env, using };
}

const quote = (a: string) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
const cellText = (v: ExcelJS.CellValue) => (v === null || v === undefined ? '' : typeof v === 'object' && 'richText' in v ? v.richText.map((t) => t.text).join('') : String(v));
const when = (file: string) => {
  const d = fs.statSync(file).mtime;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** Enabled cases in a workbook's TestCases sheet. */
async function enabledCases(file: string): Promise<number> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.getWorksheet('TestCases');
  if (!ws) return 0;
  let col = 0;
  ws.getRow(1).eachCell((c, n) => /^enabled$/i.test(cellText(c.value).trim()) && (col = n));
  let n = 0;
  ws.eachRow((r, i) => i > 1 && cellText(r.getCell(1).value).trim() && /^(1|true|yes)$/i.test(cellText(r.getCell(col || 2).value).trim()) && n++);
  return n;
}

/** "5 PASS, 1 FAIL, 2 SKIPPED (2026-12-03 16:33)" from the newest Results.xlsx of a workbook. */
async function lastRun(workbook: string): Promise<string> {
  const dir = latestResults(workbook);
  if (!dir) return 'not run yet';
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(path.join(dir, 'Results.xlsx'));
  const counts: Record<string, number> = {};
  wb.getWorksheet('Summary')?.eachRow((r, i) => {
    if (i < 2) return;
    const s = cellText(r.getCell(8).value).trim();
    if (s) counts[s] = (counts[s] ?? 0) + 1;
  });
  const parts = ['PASS', 'FAIL', 'RETEST', 'SKIPPED'].filter((s) => counts[s]).map((s) => `${counts[s]} ${s}`);
  return `${parts.join(', ') || 'no results'} (${when(path.join(dir, 'Results.xlsx'))})`;
}

function openFile(file: string) {
  if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '""', `"${file}"`], { detached: true, stdio: 'ignore', shell: true, windowsVerbatimArguments: true }).unref();
  else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [file], { detached: true, stdio: 'ignore' }).unref();
}

export async function main(argv = process.argv.slice(2)) {
  const [first, ...rest] = argv;
  if (!first || first === '--help') {
    console.log(`Usage:\n  ${CMD} "<game>"                    run the newest workbook of that game\n  ${CMD.startsWith('npm') ? `${CMD} --` : CMD} "<game>" --headed       options: --headed --cases --tags --repeat --browsers --parallel --no-parallel\n  ${CMD} list                        games, newest workbook, last run\n  ${CMD} report "<game>"             open the newest Results.xlsx`);
    return;
  }

  if (first === 'list') {
    const folders = gameFolders();
    if (!folders.length) return console.log(`No converted games yet (${outputDir()}). Convert one: npm run testiny -- convert "<Testiny folder>"`);
    console.log('');
    for (const f of folders) {
      const wb = newestWorkbook(path.join(outputDir(), f))!;
      console.log(`${f}`);
      console.log(`  workbook  ${path.basename(wb)}  (${when(wb)}, ${await enabledCases(wb)} enabled cases)`);
      console.log(`  last run  ${await lastRun(wb)}`);
      console.log(`  run.yaml  ${fs.existsSync(path.join(outputDir(), f, 'run.yaml')) ? 'yes' : 'not yet (made on the first run)'}`);
    }
    console.log(`\nRun one:  ${CMD} "<game>"`);
    return;
  }

  if (first === 'report') {
    const name = rest.find((a) => !a.startsWith('--'));
    if (!name) throw new Error(`Which game? ${CMD} report "Last One Standing"`);
    const game = findGame(name);
    const wb = newestWorkbook(path.join(outputDir(), game))!;
    const dir = latestResults(wb);
    if (!dir) throw new Error(`${game} has not been run yet: ${CMD} "${game}"`);
    const file = path.join(dir, 'Results.xlsx');
    console.log(`Opening ${file}`);
    return openFile(file);
  }

  const game = findGame(first);
  const folder = path.join(outputDir(), game);
  const workbook = newestWorkbook(folder)!;
  const { file: yamlFile, opts, created } = runOptions(folder);
  const { args, env, using } = suiteArgs(workbook, opts, rest);
  console.log(`Game:      ${game}`);
  console.log(`Workbook:  ${path.basename(workbook)}  (newest, ${when(workbook)})`);
  console.log(`Options:   ${using.length ? `${using.join(', ')}  (run.yaml)` : 'from the workbook sheets'}${rest.length ? `  + command line: ${rest.join(' ')}` : ''}`);
  if (created) console.log(`           made ${yamlFile} - set this game's browsers / parallel / headed there`);
  if (fs.existsSync(path.join(folder, `~$${path.basename(workbook)}`))) console.log('Note:      the workbook is open in Excel - unsaved changes are not part of this run');
  console.log('');
  const r = pkg.suite
    ? spawnSync(process.execPath, [pkg.suite, ...args.slice(3)], { stdio: 'inherit', env: { ...process.env, ...env } }) // tester package
    : spawnSync(`npm ${args.map(quote).join(' ')}`, { cwd: settings().gametestPath, stdio: 'inherit', shell: true, env: { ...process.env, ...env } });
  console.log(`\nResults:   ${CMD} report "${game}"`);
  process.exitCode = r.status ?? 1;
}

if (!process.env.GAMETEST_PACKAGE && process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  });
}
