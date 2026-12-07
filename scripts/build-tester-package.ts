/**
 * Builds the tester package - no source code, no git, no npm, no Node install needed.
 *
 *   npm run package                                  Windows: dist\GameTest-Tester-<date>.zip (every converted game)
 *   npm run package -- --games "Last One Standing"   only these games (comma separated)
 *   npm run package -- --platform mac-arm64          macOS Apple Silicon: dist\GameTest-Tester-mac-arm64-<date>.tar.gz
 *   npm run package -- --platform mac-arm64,mac-x64,linux-x64    several (or: --platform all)
 *   npm run package -- --platform all --fetch-node   ...and download the missing Node binaries from nodejs.org first
 *
 * Platforms: win-x64 (default), mac-arm64, mac-x64, linux-x64.
 * win-x64 copies this computer's node.exe. The others need the official Node archive of the SAME version
 * (node-v<ver>-darwin-arm64.tar.gz, -darwin-x64.tar.gz, -linux-x64.tar.xz) in .node-cache\ - put it there yourself,
 * or pass --fetch-node (download from nodejs.org, checked against its SHASUMS256.txt).
 *
 * Inside (folder GameTest-Tester):
 *   gametest.cmd / gametest   the one command testers use (Windows / macOS + Linux shell script, executable)
 *   node\node.exe / node/node Node for that platform (testers need no Node install)
 *   app\                      GameTest + the gametest runner, bundled and minified by esbuild, + node_modules (Playwright, exceljs)
 *   games\<game>\             newest converted workbook + run.yaml of each game
 *   results\                  run results (empty)
 *   SETUP-GUIDE.md            one-time setup for testers (the guide of that platform)
 * Never inside: .auth\ (the login), keys, .env, results of this computer.
 * macOS / Linux are packed as .tar.gz written by this script, so gametest and node keep their executable bit.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawnSync } from 'node:child_process';
import { build, type BuildOptions } from 'esbuild';
import { projectRoot, settings } from '../src/config.ts';
import { findGame, gameFolders, newestWorkbook } from '../src/gametest.ts';

const argv = process.argv.slice(2);
const opt = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

/** Target platforms: npm --os/--cpu, the nodejs.org archive, the launcher and the guide of each. */
const PLATFORMS = {
  'win-x64': { os: 'win32', cpu: 'x64', node: '', launcher: 'gametest.cmd', guide: 'SETUP-GUIDE.md' },
  'mac-arm64': { os: 'darwin', cpu: 'arm64', node: 'darwin-arm64.tar.gz', launcher: 'gametest', guide: 'SETUP-GUIDE-mac.md' },
  'mac-x64': { os: 'darwin', cpu: 'x64', node: 'darwin-x64.tar.gz', launcher: 'gametest', guide: 'SETUP-GUIDE-mac.md' },
  'linux-x64': { os: 'linux', cpu: 'x64', node: 'linux-x64.tar.xz', launcher: 'gametest', guide: 'SETUP-GUIDE-linux.md' },
} as const;
type Platform = keyof typeof PLATFORMS;

const platArg = (opt('platform') ?? 'win-x64').toLowerCase();
const platforms = (platArg === 'all' ? Object.keys(PLATFORMS) : platArg.split(',').map((s) => s.trim()).filter(Boolean)) as Platform[];
const badPlat = platforms.filter((p) => !(p in PLATFORMS));
if (badPlat.length) throw new Error(`Unknown --platform ${badPlat.join(', ')} - use ${Object.keys(PLATFORMS).join(', ')} or all`);

const gametest = settings().gametestPath;
const d = new Date();
const p2 = (n: number) => String(n).padStart(2, '0');
const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const dist = path.join(projectRoot, 'dist');
const nodeCache = path.join(projectRoot, '.node-cache');
const tpl = path.join(projectRoot, 'package-template');

const step = (s: string) => console.log(`\n== ${s}`);
const run = (cmd: string, args: string[], cwd: string) => {
  // npm is npm.cmd on Windows: run it through the shell as one command line
  const r = cmd === 'npm' ? spawnSync(`npm ${args.join(' ')}`, { cwd, stdio: 'inherit', shell: true }) : spawnSync(cmd, args, { cwd, stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${r.status})`);
};
const tarExe = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
const ver = (m: string) => JSON.parse(fs.readFileSync(path.join(gametest, 'node_modules', m, 'package.json'), 'utf8')).version;

// ---- 0. games to ship
const wanted = (opt('games') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const games = wanted.length ? wanted.map((g) => findGame(g)) : gameFolders();
if (!games.length) throw new Error('No converted games in output\\ - convert one first');

// ---- Node of another platform: the official archive of this Node version, checked against SHASUMS256.txt
const nodeArchive = (p: Platform) => `node-${process.version}-${PLATFORMS[p].node}`;
async function ensureNodeArchive(p: Platform): Promise<string> {
  const name = nodeArchive(p);
  const file = path.join(nodeCache, name);
  const base = `https://nodejs.org/dist/${process.version}`;
  if (!fs.existsSync(file)) {
    if (!argv.includes('--fetch-node'))
      throw new Error(`${p} needs ${name} (official Node ${process.version}) in ${nodeCache}\n  Download: ${base}/${name}\n  or run again with --fetch-node`);
    fs.mkdirSync(nodeCache, { recursive: true });
    console.log(`  downloading ${base}/${name}`);
    const res = await fetch(`${base}/${name}`);
    if (!res.ok) throw new Error(`${base}/${name}: HTTP ${res.status}`);
    fs.writeFileSync(`${file}.part`, Buffer.from(await res.arrayBuffer()));
    fs.renameSync(`${file}.part`, file);
  }
  const sums = path.join(nodeCache, `SHASUMS256-${process.version}.txt`);
  if (!fs.existsSync(sums)) {
    const res = await fetch(`${base}/SHASUMS256.txt`);
    if (!res.ok) throw new Error(`${base}/SHASUMS256.txt: HTTP ${res.status} (needed to check ${name})`);
    fs.writeFileSync(sums, await res.text());
  }
  const want = fs.readFileSync(sums, 'utf8').split('\n').find((l) => l.trim().endsWith(`  ${name}`))?.split(/\s+/)[0];
  const got = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (!want || want !== got) throw new Error(`${file}: SHA-256 does not match nodejs.org SHASUMS256.txt - delete it and download again`);
  console.log(`  ${name}: SHA-256 OK`);
  return file;
}

/** bin/node + LICENSE out of the official archive into <out>/node/. */
function extractNode(archive: string, to: string) {
  const top = path.basename(archive).replace(/\.tar\.(gz|xz)$/, '');
  const tmp = path.join(dist, '.node-extract');
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  run(tarExe, ['-xf', archive, '-C', tmp, `${top}/bin/node`, `${top}/LICENSE`], dist);
  fs.mkdirSync(to, { recursive: true });
  fs.copyFileSync(path.join(tmp, top, 'bin', 'node'), path.join(to, 'node'));
  fs.copyFileSync(path.join(tmp, top, 'LICENSE'), path.join(to, 'LICENSE'));
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ---- .tar.gz with real Unix modes (Windows' tar.exe cannot set the executable bit)
async function writeTarGz(dir: string, top: string, file: string, executable: Set<string>) {
  const mtime = Math.floor(Date.now() / 1000);
  const oct = (n: number, len: number) => `${n.toString(8).padStart(len - 1, '0')}\0`;
  const header = (name: string, size: number, mode: number, type: string) => {
    const h = Buffer.alloc(512);
    h.write(name.slice(0, 100), 0, 'utf8');
    h.write(oct(mode, 8), 100);
    h.write(oct(0, 8), 108);
    h.write(oct(0, 8), 116);
    h.write(oct(size, 12), 124);
    h.write(oct(mtime, 12), 136);
    h.write('        ', 148); // checksum: spaces while summing
    h.write(type, 156);
    h.write('ustar\0', 257);
    h.write('00', 263);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    return h;
  };
  const pad = (size: number) => Buffer.alloc((512 - (size % 512)) % 512);
  /** pax header for names over 100 bytes or non-ASCII (every macOS / Linux tar reads it). */
  function* entry(name: string, size: number, mode: number, type: string): Generator<Buffer> {
    if (Buffer.byteLength(name) > 100 || /[^\x20-\x7e]/.test(name)) {
      const body = ` path=${name}\n`;
      let len = Buffer.byteLength(body);
      while (String(len).length + Buffer.byteLength(body) !== len) len = String(len).length + Buffer.byteLength(body);
      const pax = Buffer.from(`${len}${body}`, 'utf8');
      yield header(`PaxHeader/${name.slice(-80).replace(/[^\x20-\x7e]/g, '_')}`, pax.length, 0o644, 'x');
      yield pax;
      yield pad(pax.length);
    }
    yield header(name, size, mode, type);
  }
  function* walk(rel: string): Generator<Buffer> {
    const abs = path.join(dir, rel);
    for (const e of fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        yield* entry(`${top}/${r}/`, 0, 0o755, '5');
        yield* walk(r);
      } else if (e.isFile()) {
        const data = fs.readFileSync(path.join(abs, e.name));
        yield* entry(`${top}/${r}`, data.length, executable.has(r) ? 0o755 : 0o644, '0');
        yield data;
        yield pad(data.length);
      }
    }
  }
  function* all(): Generator<Buffer> {
    yield* entry(`${top}/`, 0, 0o755, '5');
    yield* walk('');
    yield Buffer.alloc(1024); // end of archive
  }
  await pipeline(Readable.from(all()), zlib.createGzip({ level: 9 }), fs.createWriteStream(file));
}

// ---- one package per platform
async function buildPackage(plat: Platform) {
  const P = PLATFORMS[plat];
  const win = plat === 'win-x64';
  // Windows keeps its old place and name; the others are staged in dist\<platform>\
  const stage = win ? dist : path.join(dist, plat);
  const out = path.join(stage, 'GameTest-Tester');
  const app = path.join(out, 'app');
  const archive = path.join(dist, win ? `GameTest-Tester-${stamp}.zip` : `GameTest-Tester-${plat}-${stamp}.tar.gz`);
  console.log(`\n######## ${plat}`);
  const nodeSrc = win ? '' : await ensureNodeArchive(plat); // fail early, before the long steps

  step(`Clean ${out}`);
  fs.rmSync(out, { recursive: true, force: true });
  fs.rmSync(archive, { force: true });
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

  // ---- 3. runtime packages: the same versions GameTest uses (for another OS: npm --os/--cpu picks its optional packages)
  step('Install runtime packages (Playwright test runner, exceljs)');
  fs.writeFileSync(
    path.join(app, 'package.json'),
    JSON.stringify({ name: 'gametest-tester-app', private: true, dependencies: { '@playwright/test': ver('@playwright/test'), exceljs: ver('exceljs') } }, null, 2),
  );
  const target = win ? [] : [`--os=${P.os}`, `--cpu=${P.cpu}`];
  run('npm', ['install', '--omit=dev', '--no-audit', '--no-fund', '--no-package-lock', ...target], app);
  if (!win) fs.rmSync(path.join(app, 'node_modules', '.bin'), { recursive: true, force: true }); // Windows .cmd shims; unused there

  // ---- 4. Node itself
  if (win) {
    step(`Copy Node ${process.version}`);
    fs.mkdirSync(path.join(out, 'node'));
    fs.copyFileSync(process.execPath, path.join(out, 'node', path.basename(process.execPath)));
  } else {
    step(`Node ${process.version} for ${plat} (${path.basename(nodeSrc)})`);
    extractNode(nodeSrc, path.join(out, 'node'));
  }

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
  if (win) fs.copyFileSync(path.join(tpl, P.launcher), path.join(out, P.launcher));
  else fs.writeFileSync(path.join(out, P.launcher), fs.readFileSync(path.join(tpl, P.launcher), 'utf8').replace(/\r\n/g, '\n')); // sh needs LF
  fs.copyFileSync(path.join(tpl, P.guide), path.join(out, 'SETUP-GUIDE.md'));
  fs.mkdirSync(path.join(out, 'results'));
  fs.writeFileSync(
    path.join(out, 'VERSION.txt'),
    `GameTest-Tester ${win ? '' : `${plat} `}${stamp}\nNode ${process.version}, Playwright ${ver('@playwright/test')}\nGames:\n${games.map((g) => `  ${g}: ${path.basename(newestWorkbook(path.join(out, 'games', g))!)}`).join('\n')}\n`,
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

  // ---- 8. archive: Windows .zip (Windows' own tar makes .zip files); macOS / Linux .tar.gz with executable bits
  step(`Pack ${archive}`);
  if (win) {
    if (process.platform === 'win32') run(tarExe, ['-a', '-c', '-f', archive, 'GameTest-Tester'], stage);
    else run('zip', ['-qr', archive, 'GameTest-Tester'], stage);
  } else {
    await writeTarGz(out, 'GameTest-Tester', archive, new Set([P.launcher, 'node/node']));
  }
  console.log(`\nDone: ${archive} (${(fs.statSync(archive).size / 1048576).toFixed(0)} MB)\nTesters: unpack, then follow SETUP-GUIDE.md`);
  return archive;
}

const made: string[] = [];
for (const p of platforms) made.push(await buildPackage(p));
if (made.length > 1) console.log(`\nAll packages:\n${made.map((f) => `  ${f}`).join('\n')}`);
