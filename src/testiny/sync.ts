/**
 * Testiny game folder <-> converted GameTest workbook.
 *
 *   convert: pull the folder (and its subfolders) -> rules conversion -> a NEW workbook + testiny-sync.json
 *   update:  pull again -> only new / changed cases are converted again -> the SAME workbook is updated
 *            (backup first, Changes sheet), removed cases are switched off
 *   status:  what is converted, what changed in Testiny since the last pull, the last GameTest run
 *
 * testiny-sync.json (next to the workbook) remembers, per Testiny case: its TestCaseID, content fingerprint,
 * modified time and conversion status. Content is compared, so a case only counts as changed when its text did.
 */
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { settings } from '../config.ts';
import { convertCases, writable } from '../convert/index.ts';
import { runCasesPipeline, type PipelineOptions, type PipelineResult } from '../pipeline.ts';
import { scopeSlug, updateWorkbook, type Change, type UpdateResult } from '../output/workbookWriter.ts';
import type { ConvertedCase, ManualCase } from '../types.ts';
import { runExcelList } from '../validate/runExcelList.ts';
import { aiConvert, type AiRunResult } from '../ai/convertAi.ts';
import { casesOfFolder, contentHash, findFolder, listFolders, listProjects, toManualCase, type FolderRef } from './client.ts';

export interface SyncCase {
  testCaseId: string;
  title: string;
  hash: string;
  modifiedAt: string;
  status: string;
  inWorkbook: boolean;
  /** text fingerprint the AI already answered (update does not send the same text again) */
  aiTried?: string;
}

export interface SyncState {
  folder: string;
  folderId: number;
  projectId: number;
  projectName: string;
  scope: string;
  workbook: string;
  pulledAt: string;
  cases: Record<string, SyncCase>;
}

const syncFile = (scope: string) => path.join(settings().outputDir, scopeSlug(scope), 'testiny-sync.json');

export function readSync(scope: string): SyncState | undefined {
  const f = syncFile(scope);
  return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as SyncState) : undefined;
}

function writeSync(state: SyncState) {
  const f = syncFile(state.scope);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(state, null, 2));
}

/** Folder title without emoji, used as the default scope: "🤠 Last One Standing" -> "Last One Standing". */
const cleanTitle = (t: string) => t.replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '').replace(/\s+/g, ' ').trim();

async function pull(folder: string, project?: string): Promise<{ ref: FolderRef; manual: ManualCase[]; hashes: Map<string, { hash: string; modifiedAt: string }> }> {
  const ref = await findFolder(folder, project);
  const rows = await casesOfFolder(ref);
  const hashes = new Map<string, { hash: string; modifiedAt: string }>();
  const manual = rows.map(({ tc, folderPath }) => {
    const mc = toManualCase(tc, folderPath);
    mc.idPrefix = 'TC-';
    mc.source = { kind: 'testiny-api', projectId: tc.project_id, modifiedAt: tc.modified_at, etag: tc._etag };
    hashes.set(mc.id, { hash: contentHash(mc), modifiedAt: tc.modified_at });
    return mc;
  });
  return { ref, manual, hashes };
}

const sourceLabel = (ref: FolderRef) => `Testiny: ${ref.project.name} / ${ref.path(ref.folder.id)} (folder ${ref.folder.id})`;

export interface FolderOptions extends PipelineOptions {
  project?: string;
}

/** convert: the whole folder into a NEW workbook (like an Excel conversion) + remember it for update. */
export async function convertFolder(folder: string, opts: FolderOptions = {}): Promise<PipelineResult & { sync: string }> {
  const { ref, manual, hashes } = await pull(folder, opts.project);
  const scope = opts.name?.trim() || cleanTitle(ref.folder.title);
  const r = await runCasesPipeline(manual, sourceLabel(ref), { ...opts, name: scope });
  if (r.workbook) {
    const state: SyncState = {
      folder: ref.path(ref.folder.id),
      folderId: ref.folder.id,
      projectId: ref.project.id,
      projectName: ref.project.name,
      scope,
      workbook: r.workbook,
      pulledAt: new Date().toISOString(),
      cases: Object.fromEntries(
        r.cases.map((c) => [
          c.manualId,
          { testCaseId: c.testCaseId, title: c.title, hash: hashes.get(c.manualId)!.hash, modifiedAt: hashes.get(c.manualId)!.modifiedAt, status: c.status, inWorkbook: r.written.includes(c.testCaseId), aiTried: r.ai?.answered.includes(c.manualId) ? hashes.get(c.manualId)!.hash : undefined },
        ]),
      ),
    };
    writeSync(state);
  }
  return { ...r, sync: syncFile(scope) };
}

export interface UpdateFolderResult extends UpdateResult {
  scope: string;
  changes: Change[];
  counts: Record<string, number>;
  excelList?: { ok: boolean; tests: number; output: string };
  runCommand: string;
  cases: ConvertedCase[];
  ai: AiRunResult;
}

/** update: only new / changed cases are converted again; the same workbook is updated (backup + Changes sheet). */
export async function updateFolder(folder: string, opts: FolderOptions = {}): Promise<UpdateFolderResult> {
  const { ref, manual, hashes } = await pull(folder, opts.project);
  const scope = opts.name?.trim() || cleanTitle(ref.folder.title);
  const state = readSync(scope);
  if (!state || !fs.existsSync(state.workbook)) throw new Error(`No converted workbook for "${scope}" yet - run first: npm run testiny -- convert "${folder}"`);
  // before any Testiny / AI call: an open workbook would throw all that work away at the end
  if (opts.write !== false) {
    try {
      fs.closeSync(fs.openSync(state.workbook, 'r+'));
    } catch (e) {
      if (['EBUSY', 'EPERM', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) throw new Error(`${state.workbook} is open in Excel - close it and run the update again (nothing was changed)`);
    }
  }

  const isNew = (id: string) => !state.cases[id];
  const isChanged = (id: string) => !!state.cases[id] && state.cases[id].hash !== hashes.get(id)!.hash;
  // new / changed cases, plus cases that were not convertible last time (the rules may have learned them since)
  const fresh = manual.filter((m) => isNew(m.id) || isChanged(m.id) || !state.cases[m.id].inWorkbook);
  const first = convertCases(fresh, opts).cases;
  // AI step for the new / changed cases, when the WHOLE folder is below the threshold (or --ai)
  const freshIds = new Set(fresh.map((m) => m.id));
  const autoKept = Object.entries(state.cases).filter(([id, sc]) => !freshIds.has(id) && manual.some((m) => m.id === id) && sc.status === 'AUTO').length;
  const folderPct = (list: ConvertedCase[]) => (manual.length ? Math.round(((autoKept + list.filter((c) => c.status === 'AUTO').length) / manual.length) * 100) : 100);
  const overall = folderPct(first);
  // AI on update: every new / changed case the local rules could not convert goes to the AI automatically (whatever the
  // folder %). A case the AI already answered is not sent again while its text is unchanged (--ai sends it anyway).
  const aiIds = new Set(
    first
      .filter((c) => c.status !== 'AUTO')
      .filter((c) => opts.ai === true || state.cases[c.manualId]?.aiTried !== hashes.get(c.manualId)!.hash)
      .map((c) => c.manualId),
  );
  const wantAi = opts.ai !== false && aiIds.size > 0;
  const { cases, ai } = await aiConvert(fresh, first, { ...opts, force: wantAi, skip: !wantAi, folderPercent: overall, onlyIds: aiIds, reason: 'update' });
  ai.autoPercent = overall;
  ai.afterPercent = folderPct(cases);
  const changes: Change[] = [];
  const upsert: ConvertedCase[] = [];
  const retire: { testCaseId: string; reason: string }[] = [];
  for (const c of cases) {
    const was = state.cases[c.manualId];
    const ok = writable(c, opts.includePartial);
    const why = c.notes.filter((n) => n.kind !== 'info').map((n) => n.message).slice(0, 2).join('; ');
    const neu = isNew(c.manualId);
    const edited = isChanged(c.manualId);
    if (ok) {
      upsert.push(c);
      const inBook = was?.inWorkbook;
      changes.push({ testCaseId: c.testCaseId, change: inBook ? 'changed' : 'added', title: c.title, status: c.status,
        details: neu ? 'new in Testiny' : inBook ? 'steps converted again from the new Testiny text' : 'converted now (was not convertible before)' });
    } else {
      if (was?.inWorkbook) retire.push({ testCaseId: c.testCaseId, reason: `Changed in Testiny and now ${c.status}: ${why} - switched off until reviewed` });
      if (neu || edited || was?.inWorkbook)
        changes.push({ testCaseId: c.testCaseId, change: neu ? 'new, not convertible' : 'now partial/manual', title: c.title, status: c.status, details: why || 'not fully convertible' });
    }
  }
  const present = new Set(manual.map((m) => m.id));
  for (const [id, sc] of Object.entries(state.cases))
    if (!present.has(id)) {
      if (sc.inWorkbook) retire.push({ testCaseId: sc.testCaseId, reason: 'Removed from the Testiny folder - switched off (kept for history)' });
      changes.push({ testCaseId: sc.testCaseId, change: 'removed in Testiny', title: sc.title, status: sc.status, details: 'no longer in the folder' });
    }

  const res = await updateWorkbook(state.workbook, { upsert, retire, changes });
  // remember the new state (removed cases are dropped from the sync file; their workbook rows stay, switched off)
  for (const c of cases)
    state.cases[c.manualId] = {
      testCaseId: c.testCaseId,
      title: c.title,
      hash: hashes.get(c.manualId)!.hash,
      modifiedAt: hashes.get(c.manualId)!.modifiedAt,
      status: c.status,
      inWorkbook: res.added.includes(c.testCaseId) || res.updated.includes(c.testCaseId) || (state.cases[c.manualId]?.inWorkbook ?? false),
      // the AI answered this exact text: do not send it again until it changes in Testiny
      aiTried: ai.answered.includes(c.manualId) ? hashes.get(c.manualId)!.hash : state.cases[c.manualId]?.aiTried,
    };
  for (const id of Object.keys(state.cases)) if (!present.has(id)) delete state.cases[id];
  state.pulledAt = new Date().toISOString();
  writeSync(state);

  const counts = { AUTO: 0, PARTIAL: 0, MANUAL: 0 } as Record<string, number>;
  for (const c of cases) counts[c.status]++;
  const out: UpdateFolderResult = { ...res, scope, changes, counts, cases, ai, runCommand: `npm run gametest -- "${path.basename(path.dirname(state.workbook))}" --headed` };
  if (opts.check !== false) out.excelList = runExcelList(state.workbook);
  return out;
}

export interface FolderStatus {
  scope: string;
  folder: string;
  workbook?: string;
  pulledAt?: string;
  inTestiny: number;
  converted: Record<string, number>;
  inWorkbook: number;
  changedSinceLastPull: string[];
  newSinceLastPull: string[];
  removedSinceLastPull: string[];
  lastRun?: { folder: string; passed: number; failed: number; cases: string[] };
}

/** status: converted vs Testiny now, and the last GameTest run of this workbook. */
export async function folderStatus(folder: string, opts: FolderOptions = {}): Promise<FolderStatus> {
  const { ref, manual, hashes } = await pull(folder, opts.project);
  const scope = opts.name?.trim() || cleanTitle(ref.folder.title);
  const state = readSync(scope);
  const st: FolderStatus = {
    scope,
    folder: ref.path(ref.folder.id),
    workbook: state?.workbook,
    pulledAt: state?.pulledAt,
    inTestiny: manual.length,
    converted: { AUTO: 0, PARTIAL: 0, MANUAL: 0 },
    inWorkbook: 0,
    changedSinceLastPull: [],
    newSinceLastPull: [],
    removedSinceLastPull: [],
  };
  if (!state) return st;
  for (const sc of Object.values(state.cases)) {
    st.converted[sc.status] = (st.converted[sc.status] ?? 0) + 1;
    if (sc.inWorkbook) st.inWorkbook++;
  }
  for (const m of manual) {
    const was = state.cases[m.id];
    if (!was) st.newSinceLastPull.push(`TC-${m.id}`);
    else if (was.hash !== hashes.get(m.id)!.hash) st.changedSinceLastPull.push(`TC-${m.id}`);
  }
  const present = new Set(manual.map((m) => m.id));
  for (const [id, sc] of Object.entries(state.cases)) if (!present.has(id)) st.removedSinceLastPull.push(sc.testCaseId);
  st.lastRun = await lastRun(state.workbook);
  return st;
}

/** Newest GameTest results folder for this workbook (run-suite names it <date>_<workbook name>). */
async function lastRun(workbook: string): Promise<FolderStatus['lastRun']> {
  const results = path.join(settings().gametestPath, 'results');
  if (!fs.existsSync(results)) return undefined;
  const name = path.basename(workbook, '.xlsx').replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').slice(0, 60);
  const dir = fs
    .readdirSync(results)
    .filter((d) => d.endsWith(name) && fs.existsSync(path.join(results, d, 'Results.xlsx')))
    .sort()
    .at(-1);
  if (!dir) return undefined;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(path.join(results, dir, 'Results.xlsx'));
  const sum = wb.getWorksheet('Summary');
  let passed = 0;
  let failed = 0;
  const cases: string[] = [];
  sum?.eachRow((r, n) => {
    if (n === 1) return;
    const vals = (r.values as unknown[]).map((v) => String(v ?? ''));
    const status = vals.find((v) => v === 'PASS' || v === 'FAIL');
    if (status === 'PASS') passed++;
    if (status === 'FAIL') {
      failed++;
      cases.push(String(r.getCell(6).value ?? ''));
    }
  });
  return { folder: path.join(results, dir), passed, failed, cases };
}

/** folders: every project / folder the key can see, with test case counts (incl. subfolders). */
export async function allFolders(): Promise<{ project: string; path: string; depth: number; cases: number }[]> {
  const out: { project: string; path: string; depth: number; cases: number }[] = [];
  for (const p of await listProjects()) {
    const folders = await listFolders(p.id);
    const byId = new Map(folders.map((f) => [f.id, f]));
    const pathOf = (id: number): string[] => {
      const f = byId.get(id);
      return f ? [...pathOf(f.testcase_folder_parent_id), f.title.trim()] : [];
    };
    for (const f of folders.sort((a, b) => pathOf(a.id).join('>').localeCompare(pathOf(b.id).join('>')))) {
      const ref = await findFolder(pathOf(f.id).join(' > '), p.name).catch(() => undefined);
      const cases = ref ? (await casesOfFolder(ref)).length : 0;
      out.push({ project: p.name, path: pathOf(f.id).join(' > '), depth: pathOf(f.id).length - 1, cases });
    }
  }
  return out;
}
