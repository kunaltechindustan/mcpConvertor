/**
 * Builds the tester package: dist\GameTest-Tester-<date>.zip - no source code, no git, no npm, no Node install needed.
 *
 *   npm run package                                  every converted game (newest workbook each)
 *   npm run package -- --games "Last One Standing"   only these games (comma separated)
 *
 * Inside the zip (folder GameTest-Tester):
 *   gametest.cmd          the one command testers use
 *   node\node.exe         this computer's Node (testers need no Node install)
 *   app\                  GameTest + the gametest runner, bundled and minified by esbuild, + node_modules (Playwright, exceljs)
 *   games\<game>\         newest converted workbook + run.yaml of each game
 *   results\              run results (empty)
 *   SETUP-GUIDE.md        one-time setup for testers
 * Never inside: .auth\ (the login), keys, .env, results of this computer.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { build, type BuildOptions } from 'esbuild';
import { projectRoot, settings } from '../src/config.ts';
import { findGame, gameFolders, newestWorkbook } from '../src/gametest.ts';

const argv = process.argv.slice(2);
const opt = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

const gametest = settings().gametestPath;
const d = new Date();
const p2 = (n: number) => String(n).padStart(2, '0');
const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const dist = path.join(projectRoot, 'dist');
const out = path.join(dist, 'GameTest-Tester');
const app = path.join(out, 'app');
const zip = path.join(dist, `GameTest-Tester-${stamp}.zip`);

const step = (s: string) => console.log(`\n== ${s}`);
const run = (cmd: string, args: string[], cwd: string) => {
  // npm is npm.cmd on Windows: run it through the shell as one command line
  const r = cmd === 'npm' ? spawnSync(`npm ${args.join(' ')}`, { cwd, stdio: 'inherit', shell: true }) : spawnSync(cmd, args, { cwd, stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${r.status})`);
};

// ---- 0. games to ship
const wanted = (opt('games') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const games = wanted.length ? wanted.map((g) => findGame(g)) : gameFolders();
if (!games.length) throw new Error('No converted games in output\\ - convert one first');

step(`Clean ${out}`);
fs.rmSync(out, { recursive: true, force: true });
fs.rmSync(zip, { force: true });
fs.mkdirSync(app, { recursive: true });

// ---- 1. GameTest, bundled: one minified file per Playwright entry point (config, setup/teardown, specs, run-suite)
step('Bundle GameTest (esbuild, minified)');
const external = ['@playwright/test', 'playwright', 'playwright-core', 'exceljs'];
const common: BuildOptions = { bundle: true, minify: true, platform: 'node', target: 'node22', format: 'cjs', external, legalComments: 'none', logLevel: 'warning', absWorkingDir: gametest };
const entries: [string, string][] = [
  ['playwright.config.ts', 'playwright.config.js'],
  ['playwright.auth.config.ts', 'playwright.auth.config.js'],
  ['src/engine/globalSetup.ts', 'src/engine/globalSetup.js'], // playwright.config.js: require.resolve('./src/engine/globalSetup')
  ['src/engine/globalTeardown.ts', 'src/engine/globalTeardown.js'],
  ['tests/excel/excel-runner.spec.ts', 'tests/excel/excel-runner.spec.js'],
  ['tests/auth/login.setup.ts', 'tests/auth/login.setup.js'],
  ['scripts/run-suite.cjs', 'scripts/run-suite.js'],
];
for (const [from, to] of entries) await build({ ...common, entryPoints: [path.join(gametest, from)], outfile: path.join(app, to) });

// ---- 2. the gametest command (this project's src/package/tester.ts + gametest.ts), bundled as ESM
step('Bundle the gametest command');
await build({
  bundle: true, minify: true, platform: 'node', target: 'node22', format: 'esm', legalComments: 'none', logLevel: 'warning',
  external: ['exceljs'],
  entryPoints: [path.join(projectRoot, 'src', 'package', 'tester.ts')],
  outfile: path.join(app, 'tester.mjs'),
  // exceljs is CommonJS: give the ESM bundle a require()
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});

// ---- 3. runtime packages: the same versions GameTest uses
step('Install runtime packages (Playwright test runner, exceljs)');
const ver = (m: string) => JSON.parse(fs.readFileSync(path.join(gametest, 'node_modules', m, 'package.json'), 'utf8')).version;
fs.writeFileSync(
  path.join(app, 'package.json'),
  JSON.stringify({ name: 'gametest-tester-app', private: true, dependencies: { '@playwright/test': ver('@playwright/test'), exceljs: ver('exceljs') } }, null, 2),
);
run('npm', ['install', '--omit=dev', '--no-audit', '--no-fund', '--no-package-lock'], app);

// ---- 4. Node itself
step(`Copy Node ${process.version}`);
fs.mkdirSync(path.join(out, 'node'));
fs.copyFileSync(process.execPath, path.join(out, 'node', path.basename(process.execPath)));

// ---- 5. games: newest workbook + run.yaml
step(`Games: ${games.join(', ')}`);
for (const g of games) {
  const from = path.join(settings().outputDir, g);
  const to = path.join(out, 'games', g);
  fs.mkdirSync(to, { recursive: true });
  const wb = newestWorkbook(from)!;
  fs.copyFileSync(wb, path.join(to, path.basename(wb)));
  if (fs.existsSync(path.join(from, 'run.yaml'))) fs.copyFileSync(path.join(from, 'run.yaml'), path.join(to, 'run.yaml'));
  console.log(`  ${g}: ${path.basename(wb)}`);
}

// ---- 6. launcher, guide, version, empty results
step('Launcher and guide');
const tpl = path.join(projectRoot, 'package-template');
for (const f of fs.readdirSync(tpl)) fs.copyFileSync(path.join(tpl, f), path.join(out, f));
fs.mkdirSync(path.join(out, 'results'));
fs.writeFileSync(
  path.join(out, 'VERSION.txt'),
  `GameTest-Tester ${stamp}\nNode ${process.version}, Playwright ${ver('@playwright/test')}\nGames:\n${games.map((g) => `  ${g}: ${path.basename(newestWorkbook(path.join(out, 'games', g))!)}`).join('\n')}\n`,
);

// ---- 7. nothing private may be inside
const bad: string[] = [];
const walk = (dir: string) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === '.auth') bad.push(f);
      else walk(f);
    } else if (/^\.env(\.|$)|state\.json$|\.ts$/i.test(e.name) && !f.includes('node_modules')) bad.push(f);
  }
};
walk(out);
if (bad.length) throw new Error(`Private or source files in the package:\n${bad.join('\n')}`);

// ---- 8. zip (Windows' own tar makes .zip files)
step(`Zip ${zip}`);
const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'zip';
if (process.platform === 'win32') run(tar, ['-a', '-c', '-f', zip, 'GameTest-Tester'], dist);
else run('zip', ['-qr', zip, 'GameTest-Tester'], dist);
console.log(`\nDone: ${zip} (${(fs.statSync(zip).size / 1048576).toFixed(0)} MB)\nTesters: unzip, then follow SETUP-GUIDE.md`);
