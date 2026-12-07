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
 * macOS / Linux: <root>/gametest (shell script), node/node, the rest the same. Browsers are found where Playwright's
 * channels look for them on each OS; without Edge (common on a Mac) runs use Chrome, and without both the login can
 * use Playwright's Chromium (gametest browsers chromium).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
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

const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const home = os.homedir();
// Where Playwright's channel 'chrome' / 'msedge' looks for the installed browsers on each OS
const pf = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean) as string[];
const found = (...rel: string[]) => pf.some((d) => rel.some((r) => fs.existsSync(path.join(d, r))));
const anyExists = (...files: string[]) => files.some((f) => fs.existsSync(f));
const hasChrome = () =>
  isWin ? found('Google\\Chrome\\Application\\chrome.exe')
  : isMac ? anyExists('/Applications/Google Chrome.app', path.join(home, 'Applications', 'Google Chrome.app'))
  : anyExists('/opt/google/chrome/chrome');
const hasEdge = () =>
  isWin ? found('Microsoft\\Edge\\Application\\msedge.exe')
  : isMac ? anyExists('/Applications/Microsoft Edge.app', path.join(home, 'Applications', 'Microsoft Edge.app'))
  : anyExists('/opt/microsoft/msedge/msedge');
// Playwright's own browsers (gametest browsers): its default cache folder per OS
const msPlaywright = process.env.PLAYWRIGHT_BROWSERS_PATH?.trim()
  || (isWin ? path.join(process.env.LOCALAPPDATA ?? '', 'ms-playwright') : isMac ? path.join(home, 'Library', 'Caches', 'ms-playwright') : path.join(home, '.cache', 'ms-playwright'));
const hasPwBrowser = (name: string) => fs.existsSync(msPlaywright) && fs.readdirSync(msPlaywright).some((d) => d.startsWith(`${name}-`));
/** Browser for the login: Chrome, else Edge, else Playwright's Chromium (macOS / Linux without either). */
const loginChannel = () => (hasChrome() ? 'chrome' : hasEdge() ? 'msedge' : hasPwBrowser('chromium') ? 'chromium' : '');
const CHANNEL_NAME: Record<string, string> = { chrome: 'Chrome', msedge: 'Edge', chromium: 'Chromium (Playwright)' };

/** Any game workbook: login reads Team / StudioURL / LoginURL from its Settings sheet. */
async function anyWorkbook(): Promise<string | undefined> {
  const { gameFolders, newestWorkbook } = await import('../gametest.ts');
  const first = gameFolders()[0];
  return first ? newestWorkbook(path.join(games, first)) : undefined;
}

const days = (file: string) => Math.floor((Date.now() - fs.statSync(file).mtimeMs) / 86_400_000);

async function check(): Promise<boolean> {
  const { gameFolders } = await import('../gametest.ts');
  const login: [string, boolean, string] = ['Stake Engine login', fs.existsSync(authFile), fs.existsSync(authFile) ? `saved ${days(authFile)} day(s) ago (gametest login to renew)` : 'missing -> gametest login'];
  const gameRow: [string, boolean, string] = ['Games', gameFolders().length > 0, gameFolders().join(', ') || `none in ${games}`];
  const rows: [string, boolean, string][] = isWin
    ? [
        ['Microsoft Edge', hasEdge(), 'needed: runs use Edge by default (comes with Windows)'],
        ['Google Chrome', hasChrome(), 'optional: only for games set to Chrome (login uses Edge without it)'],
        ['Firefox / WebKit', hasPwBrowser('firefox') && hasPwBrowser('webkit'), 'optional: only for games set to Firefox/WebKit -> gametest browsers'],
        login,
        gameRow,
      ]
    : [
        // macOS / Linux: Edge is not built in - Chrome is enough (runs switch to Chrome when Edge is missing)
        ['Microsoft Edge', hasEdge(), hasEdge() ? 'runs use Edge by default' : hasChrome() ? 'not installed: runs use Chrome instead (fine)' : 'needed: install Edge or Google Chrome'],
        ['Google Chrome', hasChrome(), hasChrome() ? 'used for the login' : hasEdge() ? 'optional: login uses Edge without it' : 'needed: install Google Chrome or Edge'],
        ['Firefox / WebKit', hasPwBrowser('firefox') && hasPwBrowser('webkit'), `optional: only for games set to Firefox/WebKit${isMac ? ' (WebKit = Safari engine)' : ''} -> gametest browsers`],
        login,
        gameRow,
      ];
  console.log('');
  for (const [what, ok, note] of rows) console.log(`  ${ok ? 'OK     ' : 'MISSING'}  ${what.padEnd(20)} ${note}`);
  const ready = (isWin ? hasEdge() : hasEdge() || hasChrome()) && fs.existsSync(authFile) && gameFolders().length > 0;
  console.log(`\n  ${ready ? 'Ready. Run a game: gametest list, then gametest "<game>"' : 'Not ready yet - fix the MISSING lines marked "needed" / "missing" above.'}\n`);
  return ready;
}

async function login() {
  const workbook = await anyWorkbook();
  if (!workbook) throw new Error(`No game workbook in ${games} - the login needs one (it holds the Stake Engine team).`);
  const channel = isWin ? (hasChrome() ? 'chrome' : 'msedge') : loginChannel();
  if (!channel)
    throw new Error('No browser for the sign-in: install Google Chrome (recommended) or Microsoft Edge, then run gametest login again.\n'
      + 'No way to install one? Run: gametest browsers chromium   (Playwright\'s Chromium; Google may refuse to sign in there)');
  if (channel === 'chromium') console.log('Chrome and Edge are not installed: using Playwright\'s Chromium. If Google refuses the sign-in, install Google Chrome.');
  console.log(`Opening ${CHANNEL_NAME[channel]} for the Stake Engine sign-in...`);
  const r = spawnSync(process.execPath, [pwCli, 'test', '-c', 'playwright.auth.config.js'], {
    cwd: app,
    stdio: 'inherit',
    env: { ...process.env, WORKBOOK: workbook, AUTH_CHANNEL: channel },
  });
  if (r.status === 0) console.log(`\nLogin saved (${authFile}). Next: gametest list`);
  process.exitCode = r.status ?? 1;
}

/** gametest browsers [firefox webkit chromium]: Playwright's own browsers (default Firefox + WebKit). */
function browsers(which: string[]) {
  const allowed = ['firefox', 'webkit', 'chromium'];
  const names = which.map((w) => w.toLowerCase()).filter((w) => !w.startsWith('--'));
  const bad = names.filter((n) => !allowed.includes(n));
  if (bad.length) throw new Error(`Unknown browser ${bad.join(', ')} - use: gametest browsers [${allowed.join(' ')}]`);
  const list = names.length ? names : ['firefox', 'webkit'];
  const label = list.map((n) => n[0]!.toUpperCase() + n.slice(1)).join(' and ');
  console.log(`Downloading ${label} for Playwright (a few hundred MB, once per computer)...`);
  const r = spawnSync(process.execPath, [pwCli, 'install', ...list], { cwd: app, stdio: 'inherit' });
  process.exitCode = r.status ?? 1;
}

/**
 * macOS / Linux: Edge is often not installed. When this game would run in the workbook's browsers (no --browsers,
 * no browsers in run.yaml), Edge is missing and Chrome is there, run it in Chrome instead of failing.
 */
async function chromeInsteadOfEdge(first: string, rest: string[]) {
  if (isWin || hasEdge() || !hasChrome() || rest.includes('--browsers') || process.env.BROWSER_TYPES?.trim()) return;
  const { findGame, runOptions } = await import('../gametest.ts');
  let browsersSet = false;
  try {
    const opts = runOptions(path.join(games, findGame(first))).opts;
    browsersSet = Array.isArray(opts.browsers) ? opts.browsers.length > 0 : !!opts.browsers;
  } catch {
    return; // unknown game etc.: main() reports it
  }
  if (browsersSet) return;
  process.env.BROWSER_TYPES = 'chrome';
  console.log('Edge is not installed on this computer: running in Chrome (set browsers in run.yaml to choose).\n');
}

function help() {
  const s = path.sep === '\\' ? '\\' : '/';
  const extra = isWin ? '' : '\n  gametest browsers chromium            Playwright\'s Chromium: login fallback when Chrome and Edge are missing';
  console.log(`
GameTest - run Stake Engine game tests

  gametest check                        is this computer ready?
  gametest login                        sign in to Stake Engine (first time, and when the login expires)
  gametest list                         games in this package and their last run
  gametest "<game>"                     run a game, e.g.  gametest "Last One Standing"
  gametest "<game>" --headed            ...and watch the browser
  gametest "<game>" --cases TC-280      ...only these cases (comma separated)
  gametest report "<game>"              open the newest Results.xlsx of that game
  gametest browsers                     download Firefox + WebKit (only if a game uses them)${extra}

Per-game options without the command line: games${s}<game>${s}run.yaml
Results: results${s}<date-time>_<workbook>${s}Results.xlsx (+ html-report)
`);
}

async function mainTester() {
  const [first, ...rest] = process.argv.slice(2);
  const cmd = (first ?? '').toLowerCase();
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') return help();
  if (cmd === 'check') return void (process.exitCode = (await check()) ? 0 : 1);
  if (cmd === 'login') return login();
  if (cmd === 'browsers') return browsers(rest);
  if (cmd !== 'list' && cmd !== 'report' && !fs.existsSync(authFile)) throw new Error('Not signed in yet - run: gametest login');
  if (cmd !== 'list' && cmd !== 'report') await chromeInsteadOfEdge(first!, rest);
  const { main } = await import('../gametest.ts');
  await main([first!, ...rest]);
}

mainTester().catch((e) => {
  console.error(`\n${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
