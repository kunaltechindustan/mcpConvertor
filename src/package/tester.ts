/**
 * The `gametest` command of the tester package (GameTest-Tester zip). Bundled into app\tester.mjs by
 * scripts/build-tester-package.ts; testers never see this source.
 *
 *   gametest check                      is this computer ready? (browsers, login, games)
 *   gametest login                      sign in to Stake Engine once (saved in .auth\, reused by every run)
 *   gametest browsers                   download Firefox + WebKit (only if a game should run in them)
 *   gametest list                       games in this package, newest workbook, last run
 *   gametest "Last One Standing"        run a game (options: --headed --cases --tags --repeat --parallel ...)
 *   gametest report "Last One Standing" open the newest Results.xlsx of that game
 *
 * Package layout: <root>\gametest.cmd, node\node.exe, app\ (bundled code + node_modules), games\, results\, .auth\
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(process.env.GAMETEST_ROOT?.trim() || path.join(path.dirname(process.execPath), '..'));
const app = path.join(root, 'app');
const games = path.join(root, 'games');
const authFile = path.join(root, '.auth', 'state.json');
const pwCli = path.join(app, 'node_modules', '@playwright', 'test', 'cli.js');

// GameTest (config/env.ts, evidence.ts) and gametest.ts read these: results, login and games live in the package folder
Object.assign(process.env, {
  GAMETEST_ROOT: root,
  GAMETEST_GAMES: games,
  GAMETEST_RESULTS: path.join(root, 'results'),
  GAMETEST_SUITE: path.join(app, 'scripts', 'run-suite.js'),
  GAMETEST_CMD: 'gametest',
  GAMETEST_PACKAGE: '1',
});

const pf = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean) as string[];
const found = (...rel: string[]) => pf.some((d) => rel.some((r) => fs.existsSync(path.join(d, r))));
const hasChrome = () => found('Google\\Chrome\\Application\\chrome.exe');
const hasEdge = () => found('Microsoft\\Edge\\Application\\msedge.exe');
const msPlaywright = path.join(process.env.LOCALAPPDATA ?? '', 'ms-playwright');
const hasPwBrowser = (name: string) => fs.existsSync(msPlaywright) && fs.readdirSync(msPlaywright).some((d) => d.startsWith(`${name}-`));

/** Any game workbook: login reads Team / StudioURL / LoginURL from its Settings sheet. */
async function anyWorkbook(): Promise<string | undefined> {
  const { gameFolders, newestWorkbook } = await import('../gametest.ts');
  const first = gameFolders()[0];
  return first ? newestWorkbook(path.join(games, first)) : undefined;
}

const days = (file: string) => Math.floor((Date.now() - fs.statSync(file).mtimeMs) / 86_400_000);

async function check(): Promise<boolean> {
  const { gameFolders } = await import('../gametest.ts');
  const rows: [string, boolean, string][] = [
    ['Microsoft Edge', hasEdge(), 'needed: runs use Edge by default (comes with Windows)'],
    ['Google Chrome', hasChrome(), 'optional: only for games set to Chrome (login uses Edge without it)'],
    ['Firefox / WebKit', hasPwBrowser('firefox') && hasPwBrowser('webkit'), 'optional: only for games set to Firefox/WebKit -> gametest browsers'],
    ['Stake Engine login', fs.existsSync(authFile), fs.existsSync(authFile) ? `saved ${days(authFile)} day(s) ago (gametest login to renew)` : 'missing -> gametest login'],
    ['Games', gameFolders().length > 0, gameFolders().join(', ') || `none in ${games}`],
  ];
  console.log('');
  for (const [what, ok, note] of rows) console.log(`  ${ok ? 'OK     ' : 'MISSING'}  ${what.padEnd(20)} ${note}`);
  const ready = hasEdge() && fs.existsSync(authFile) && gameFolders().length > 0;
  console.log(`\n  ${ready ? 'Ready. Run a game: gametest list, then gametest "<game>"' : 'Not ready yet - fix the MISSING lines marked "needed" / "missing" above.'}\n`);
  return ready;
}

async function login() {
  const workbook = await anyWorkbook();
  if (!workbook) throw new Error(`No game workbook in ${games} - the login needs one (it holds the Stake Engine team).`);
  const channel = hasChrome() ? 'chrome' : 'msedge';
  console.log(`Opening ${channel === 'chrome' ? 'Chrome' : 'Edge'} for the Stake Engine sign-in...`);
  const r = spawnSync(process.execPath, [pwCli, 'test', '-c', 'playwright.auth.config.js'], {
    cwd: app,
    stdio: 'inherit',
    env: { ...process.env, WORKBOOK: workbook, AUTH_CHANNEL: channel },
  });
  if (r.status === 0) console.log(`\nLogin saved (${authFile}). Next: gametest list`);
  process.exitCode = r.status ?? 1;
}

function browsers() {
  console.log('Downloading Firefox and WebKit for Playwright (a few hundred MB, once per computer)...');
  const r = spawnSync(process.execPath, [pwCli, 'install', 'firefox', 'webkit'], { cwd: app, stdio: 'inherit' });
  process.exitCode = r.status ?? 1;
}

function help() {
  console.log(`
GameTest - run Stake Engine game tests

  gametest check                        is this computer ready?
  gametest login                        sign in to Stake Engine (first time, and when the login expires)
  gametest list                         games in this package and their last run
  gametest "<game>"                     run a game, e.g.  gametest "Last One Standing"
  gametest "<game>" --headed            ...and watch the browser
  gametest "<game>" --cases TC-280      ...only these cases (comma separated)
  gametest report "<game>"              open the newest Results.xlsx of that game
  gametest browsers                     download Firefox + WebKit (only if a game uses them)

Per-game options without the command line: games\\<game>\\run.yaml
Results: results\\<date-time>_<workbook>\\Results.xlsx (+ html-report)
`);
}

async function mainTester() {
  const [first, ...rest] = process.argv.slice(2);
  const cmd = (first ?? '').toLowerCase();
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') return help();
  if (cmd === 'check') return void (process.exitCode = (await check()) ? 0 : 1);
  if (cmd === 'login') return login();
  if (cmd === 'browsers') return browsers();
  if (cmd !== 'list' && cmd !== 'report' && !fs.existsSync(authFile)) throw new Error('Not signed in yet - run: gametest login');
  const { main } = await import('../gametest.ts');
  await main([first!, ...rest]);
}

mainTester().catch((e) => {
  console.error(`\n${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
