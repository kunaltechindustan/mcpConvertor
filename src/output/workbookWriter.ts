import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { settings } from '../config.ts';
import type { ConvertedCase } from '../types.ts';

export interface WriteResult {
  file: string;
  folder: string;
  written: string[];
  /** cases not written, with why (e.g. their game is not in the template's Games sheet) */
  skipped: { testCaseId: string; reason: string }[];
  /** GameIDs the cases need that the template's Games sheet does not have */
  missingGames: string[];
}

const cellText = (v: ExcelJS.CellValue) => (v === null || v === undefined ? '' : typeof v === 'object' && 'richText' in v ? v.richText.map((t) => t.text).join('') : String(v));

export const scopeSlug = (name: string) =>
  name
    .toLowerCase()
    .replace(/\.xlsx$/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60) || 'scope';

/** Local time as yyyy-mm-dd-hh-mm-ss. */
export function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

/** output\<slug>\<slug>-<stamp><suffix>.xlsx, never an existing file. */
export function outputPath(scope: string, suffix = '', when = new Date()): { folder: string; file: string; base: string } {
  const slug = scopeSlug(scope);
  const folder = path.join(settings().outputDir, slug);
  fs.mkdirSync(folder, { recursive: true });
  let base = `${slug}-${stamp(when)}`;
  for (let n = 2; fs.existsSync(path.join(folder, `${base}${suffix}.xlsx`)); n++) base = `${slug}-${stamp(when)}-${n}`;
  return { folder, file: path.join(folder, `${base}${suffix}.xlsx`), base };
}

function headerMap(ws: ExcelJS.Worksheet): Map<string, number> {
  const m = new Map<string, number>();
  ws.getRow(1).eachCell((c, n) => m.set(cellText(c.value).replace(/\s+/g, '').toLowerCase(), n));
  return m;
}

function put(ws: ExcelJS.Worksheet, at: number, values: Record<string, unknown>) {
  const cols = headerMap(ws);
  const row = ws.getRow(at);
  for (const [k, v] of Object.entries(values)) {
    const n = cols.get(k.toLowerCase());
    if (n && v !== undefined && v !== '') row.getCell(n).value = v as ExcelJS.CellValue;
  }
  row.commit();
}

/** BrowserConfig BrowserType for each name allowed in settings run.browsers. */
const BROWSER_TYPES: Record<string, string> = { edge: 'msedge', msedge: 'msedge', chrome: 'chrome', firefox: 'firefox', webkit: 'webkit', safari: 'webkit', chromium: 'chromium' };

/** settings.yaml run: which BrowserConfig rows are on, Settings ParallelBrowsers and Workers (new workbooks only). */
export function applyRunDefaults(wb: ExcelJS.Workbook, run = settings().run) {
  if (!run) return;
  const list = (Array.isArray(run.browsers) ? run.browsers : String(run.browsers ?? 'Edge').split(',')).map((b) => b.trim().toLowerCase()).filter(Boolean);
  const all = list.includes('all');
  const unknown = list.filter((b) => b !== 'all' && !BROWSER_TYPES[b]);
  if (unknown.length) throw new Error(`config/settings.yaml run.browsers: unknown browser(s) ${unknown.join(', ')} - use Edge, Chrome, Firefox, WebKit or all`);
  const want = new Set(list.map((b) => BROWSER_TYPES[b]));
  const bc = wb.getWorksheet('BrowserConfig');
  if (bc) {
    const cols = headerMap(bc);
    const type = cols.get('browsertype');
    const enabled = cols.get('enabled');
    if (type && enabled)
      bc.eachRow((r, n) => {
        const t = cellText(r.getCell(type).value).trim().toLowerCase();
        if (n > 1 && t) r.getCell(enabled).value = all ? (t === 'chromium' ? 0 : 1) : want.has(t) ? 1 : 0;
      });
  }
  const st = wb.getWorksheet('Settings');
  if (st) {
    const values: Record<string, number> = { parallelbrowsers: run.parallelBrowsers ? 1 : 0, workers: Math.max(1, Number(run.workers ?? 1)) };
    st.eachRow((r, n) => {
      const k = cellText(r.getCell(1).value).trim().toLowerCase();
      if (n > 1 && k in values) r.getCell(2).value = values[k];
    });
  }
}

/**
 * Writes ONE new workbook for this conversion, from GameTest's empty template
 * (test-data/template/GameAutomation.template.xlsx): only these cases, and in the Games sheet only the
 * games they use. Never merges into or overwrites another workbook.
 */
export async function writeNewWorkbook(cases: ConvertedCase[], opts: { scope: string; enabled?: boolean; when?: Date }): Promise<WriteResult> {
  const s = settings();
  const template = path.join(s.gametestPath, s.templateFile);
  if (!fs.existsSync(template)) throw new Error(`GameTest template not found: ${template}. Run "npm run workbook:template" in GameTest.`);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(template);
  const games = wb.getWorksheet('Games');
  const tc = wb.getWorksheet('TestCases');
  const main = wb.getWorksheet('MainSheet');
  if (!games || !tc || !main) throw new Error(`${template} needs Games, TestCases and MainSheet sheets`);

  // Games sheet: keep only the games these cases use
  const gameRows = new Map<string, number>();
  games.eachRow((r, n) => n > 1 && cellText(r.getCell(1).value).trim() && gameRows.set(cellText(r.getCell(1).value).trim(), n));
  const needed = [...new Set(cases.map((c) => c.gameId).filter(Boolean))];
  const missingGames = needed.filter((g) => !gameRows.has(g));
  const usable = cases.filter((c) => c.gameId && gameRows.has(c.gameId));
  const skipped = cases
    .filter((c) => !usable.includes(c))
    .map((c) => ({ testCaseId: c.testCaseId, reason: c.gameId ? `game ${c.gameId} is not in the template's Games sheet` : 'no game (folder not in config/games.yaml)' }));
  const used = new Set(usable.map((c) => c.gameId));
  for (const n of [...gameRows.entries()].filter(([id]) => !used.has(id)).map(([, n]) => n).sort((a, b) => b - a)) games.spliceRows(n, 1);
  // win-tracking rules (Paytable / GameRules sheets, GameID in column A): keep only the games used
  for (const name of ['Paytable', 'GameRules']) {
    const ws = wb.getWorksheet(name);
    if (!ws) continue;
    const drop: number[] = [];
    ws.eachRow((r, n) => {
      const id = cellText(r.getCell(1).value).trim();
      if (n > 1 && id && !used.has(id)) drop.push(n);
    });
    for (const n of drop.sort((a, b) => b - a)) ws.spliceRows(n, 1);
  }

  // IDs must be unique inside this file
  const seen = new Set<string>();
  let tcRow = 2;
  let mainRow = 2;
  const written: string[] = [];
  for (const c of usable) {
    if (seen.has(c.testCaseId.toUpperCase())) {
      skipped.push({ testCaseId: c.testCaseId, reason: 'duplicate TestCaseID in this conversion' });
      continue;
    }
    seen.add(c.testCaseId.toUpperCase());
    const enabled = c.long ? 0 : opts.enabled === undefined ? s.newCasesEnabled : opts.enabled ? 1 : 0;
    put(tc, tcRow++, {
      TestCaseID: c.testCaseId,
      Title: c.title,
      GameID: c.gameId,
      Enabled: enabled,
      Tags: c.tags,
      EstimatedMin: c.estimatedMin,
      Notes: c.long ? `LONG (~${c.estimatedMin} min): switched off by default - set Enabled = 1 to run it` : '',
    });
    for (const r of c.rows) put(main, mainRow++, r as Record<string, unknown>);
    written.push(c.testCaseId);
  }

  const out = outputPath(opts.scope, '', opts.when);
  applyRunDefaults(wb);
  if (written.length) await wb.xlsx.writeFile(out.file);
  return { file: written.length ? out.file : '', folder: out.folder, written, skipped, missingGames };
}

const lastDataRow = (ws: ExcelJS.Worksheet) => {
  let last = 1;
  ws.eachRow((r, n) => {
    if ((r.values as unknown[]).some((v) => v !== null && v !== undefined && String(cellText(v as ExcelJS.CellValue)).trim() !== '')) last = n;
  });
  return last;
};

export interface Change {
  testCaseId: string;
  change: 'added' | 'changed' | 'removed in Testiny' | 'now partial/manual' | 'new, not convertible' | 'unchanged';
  title: string;
  status: string;
  details: string;
}

export interface UpdateResult {
  file: string;
  backup: string;
  updated: string[];
  added: string[];
  retired: string[];
  skipped: { testCaseId: string; reason: string }[];
}

/**
 * Updates an existing converted workbook IN PLACE (after a backup copy in <folder>\backups\):
 *  - upsert: new cases are appended; changed cases get fresh steps (TestCases row kept, so QA's Enabled stays)
 *  - retire: cases removed in Testiny or no longer convertible are switched off (Enabled 0) with a note, never deleted
 *  - cases not named here are not touched (QA's own edits stay)
 *  - a "Changes" sheet lists what this update did (newest first)
 */
export async function updateWorkbook(
  file: string,
  opts: { upsert: ConvertedCase[]; retire: { testCaseId: string; reason: string }[]; changes: Change[]; when?: Date },
): Promise<UpdateResult> {
  const s = settings();
  const when = opts.when ?? new Date();
  const backupDir = path.join(path.dirname(file), 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const backup = path.join(backupDir, `${path.basename(file, '.xlsx')}-before-update-${stamp(when)}.xlsx`);
  fs.copyFileSync(file, backup);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const tc = wb.getWorksheet('TestCases')!;
  const main = wb.getWorksheet('MainSheet')!;
  const games = new Set<string>();
  wb.getWorksheet('Games')?.eachRow((r, n) => n > 1 && games.add(cellText(r.getCell(1).value).trim()));
  const tcCols = headerMap(tc);
  const idCol = tcCols.get('testcaseid') ?? 1;
  const tcRowOf = (id: string) => {
    let at = 0;
    tc.eachRow((r, n) => n > 1 && cellText(r.getCell(idCol).value).trim().toUpperCase() === id.toUpperCase() && (at = n));
    return at;
  };
  const res: UpdateResult = { file, backup, updated: [], added: [], retired: [], skipped: [] };

  // 1) drop the old steps of every case that gets new ones
  const replaceIds = new Set(opts.upsert.map((c) => c.testCaseId.toUpperCase()));
  const mainId = headerMap(main).get('testcaseid') ?? 1;
  const drop: number[] = [];
  main.eachRow((r, n) => n > 1 && replaceIds.has(cellText(r.getCell(mainId).value).trim().toUpperCase()) && drop.push(n));
  for (const n of drop.sort((a, b) => b - a)) main.spliceRows(n, 1);

  // 2) write the new / changed cases
  let mainRow = lastDataRow(main) + 1;
  for (const c of opts.upsert) {
    if (!games.has(c.gameId)) {
      res.skipped.push({ testCaseId: c.testCaseId, reason: `game ${c.gameId || '?'} is not in this workbook's Games sheet` });
      continue;
    }
    const at = tcRowOf(c.testCaseId);
    const notes = c.long ? `LONG (~${c.estimatedMin} min): switched off by default - set Enabled = 1 to run it` : '';
    if (at) {
      // changed: keep QA's Enabled choice, refresh the rest
      put(tc, at, { Title: c.title, GameID: c.gameId, Tags: c.tags, EstimatedMin: c.estimatedMin, Notes: notes || ' ' });
      res.updated.push(c.testCaseId);
    } else {
      put(tc, lastDataRow(tc) + 1, {
        TestCaseID: c.testCaseId,
        Title: c.title,
        GameID: c.gameId,
        Enabled: c.long ? 0 : s.newCasesEnabled,
        Tags: c.tags,
        EstimatedMin: c.estimatedMin,
        Notes: notes,
      });
      res.added.push(c.testCaseId);
    }
    for (const r of c.rows) put(main, mainRow++, r as Record<string, unknown>);
  }

  // 3) switch off what Testiny removed / what no longer converts
  for (const r of opts.retire) {
    const at = tcRowOf(r.testCaseId);
    if (!at) continue;
    put(tc, at, { Enabled: 0, Notes: r.reason });
    res.retired.push(r.testCaseId);
  }

  // 4) Changes sheet, newest update first
  let ch = wb.getWorksheet('Changes');
  if (!ch) {
    ch = wb.addWorksheet('Changes');
    ch.columns = [
      { header: 'Updated', width: 20 },
      { header: 'TestCaseID', width: 12 },
      { header: 'Change', width: 20 },
      { header: 'Title', width: 50 },
      { header: 'Status', width: 10 },
      { header: 'Details', width: 80 },
    ];
    ch.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ch.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF245A81' } };
    ch.views = [{ state: 'frozen', ySplit: 1 }];
  }
  const rows = opts.changes.filter((c) => c.change !== 'unchanged').map((c) => [stamp(when), c.testCaseId, c.change, c.title, c.status, c.details]);
  if (!rows.length) rows.push([stamp(when), '', 'no changes', '', '', 'Testiny has no new, changed or removed cases since the last pull']);
  ch.spliceRows(2, 0, ...rows);

  try {
    await wb.xlsx.writeFile(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EBUSY') throw new Error(`${file} is open in Excel - close it and run the update again (nothing was changed; backup: ${backup})`);
    throw e;
  }
  return res;
}
