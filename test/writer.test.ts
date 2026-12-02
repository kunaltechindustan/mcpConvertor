import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import { projectRoot } from '../src/config.ts';
import { convertCases } from '../src/convert/index.ts';
import { readTestiny } from '../src/input/testinyReader.ts';
import { scopeSlug, stamp, writeNewWorkbook } from '../src/output/workbookWriter.ts';
import { runPipeline } from '../src/pipeline.ts';

// write into a temp output folder so tests never touch output\
process.env.OUTPUT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mcptc-'));
const SAMPLE = path.join(projectRoot, 'samples', 'testiny-sol-reactor-control-panel.xlsx');

const ids = async (file: string, sheet: string) => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const out: string[] = [];
  wb.getWorksheet(sheet)!.eachRow((r, i) => i > 1 && out.push(String(r.getCell(1).value)));
  return out;
};

test('scope names and timestamps', () => {
  assert.equal(scopeSlug('Sol Reactor control panel'), 'sol-reactor-control-panel');
  assert.equal(scopeSlug('Testiny-Export Game Studio.xlsx'), 'testiny-export-game-studio');
  assert.match(stamp(new Date(2026, 10, 30, 9, 5, 7)), /^2026-11-30-09-05-07$/);
});

test('--ids and --exclude-ids pick exact IDs (T-prefix or plain)', async () => {
  const manual = await readTestiny(SAMPLE);
  assert.deepEqual(convertCases(manual, { ids: ['T2808', '4391'] }).cases.map((c) => c.manualId), ['2808', '4391']);
  const rest = convertCases(manual, { excludeIds: ['2808', 'T4391'] }).cases.map((c) => c.manualId);
  assert.equal(rest.length, 55);
  assert.ok(!rest.includes('2808') && !rest.includes('4391'));
});

test('each conversion makes its own new workbook with only its cases', async () => {
  const when = Date.now();
  const a = await runPipeline(SAMPLE, { name: 'Scope A', ids: ['2808', '4391'], check: false });
  const b = await runPipeline(SAMPLE, { name: 'Scope A', ids: ['2817'], check: false });
  assert.ok(a.workbook && b.workbook && a.workbook !== b.workbook, 'second run must not overwrite the first');
  assert.equal(path.basename(path.dirname(a.workbook!)), 'scope-a');
  assert.match(path.basename(a.workbook!), /^scope-a-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}(-\d+)?\.xlsx$/);
  assert.ok(fs.statSync(a.workbook!).mtimeMs >= when - 1000);
  assert.deepEqual(await ids(a.workbook!, 'TestCases'), ['T2808', 'T4391']);
  assert.deepEqual(await ids(b.workbook!, 'TestCases'), ['T2817']);
  assert.deepEqual([...new Set(await ids(a.workbook!, 'MainSheet'))], ['T2808', 'T4391']);
  assert.deepEqual(await ids(a.workbook!, 'Games'), ['SOL_REACTOR_BETA']);
  assert.ok((await ids(a.workbook!, 'BrowserConfig')).length > 0, 'setup sheets come from the template');
  assert.ok(a.report && fs.existsSync(a.report) && path.dirname(a.report) === path.dirname(a.workbook!));
  assert.match(a.runCommand!, /^npm run suite -- ".*scope-a-.*\.xlsx" --headed/);
});

test('a game missing from the template is reported, its cases not written', async () => {
  const [ok] = convertCases(await readTestiny(SAMPLE), { ids: ['2808'] }).cases;
  const ghost = { ...ok, testCaseId: 'T9999', gameId: 'GHOST_GAME' };
  const w = await writeNewWorkbook([ok, ghost], { scope: 'Missing game' });
  assert.deepEqual(w.missingGames, ['GHOST_GAME']);
  assert.deepEqual(w.written, ['T2808']);
  assert.match(w.skipped[0].reason, /GHOST_GAME is not in the template/);
});
