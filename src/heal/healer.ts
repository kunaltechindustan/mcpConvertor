/**
 * Auto-heal after a GameTest run - built to FIND real bugs, not to hide them.
 *
 *   1. Learn: every rule whose step PASSED is marked proven (rules/proven.json).
 *   2. Sort every failed step:
 *      - a CHECK failed (balance, win, paytable, popup ...)          -> possible GAME BUG, never healed
 *      - an ACTION failed on a step of a PROVEN rule                  -> possible GAME BUG (it worked before), never healed
 *      - an ACTION failed on a step with no rule (written by hand)    -> left to the person who wrote it
 *      - an ACTION failed on a step of a NEW rule (new vocab/feature) -> heal candidate
 *   3. Heal candidates: the AI healer first (when ANTHROPIC_API_KEY is set), otherwise the local healer.
 *      A heal may change only HOW a step is done (Target, X/Y, Key, DurationMs, an extra wait before it),
 *      never WHAT is checked (Assert, Value) or the test input (Text). Enforced in code below.
 *   4. --rerun: the healed cases run again in GameTest; a heal that passes is applied to the workbook
 *      (backup first) and remembered in rules/heals.yaml, so the next conversion uses it without any AI.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import ExcelJS from 'exceljs';
import YAML from 'yaml';
import { projectRoot, settings } from '../config.ts';
import { aiHealer } from '../ai/provider.ts';
import { promoteProven } from '../ai/convertAi.ts';
import { stamp } from '../output/workbookWriter.ts';
import type { StepRow } from '../types.ts';

const PROVEN = path.join(projectRoot, 'rules', 'proven.json');
const HEALS = path.join(projectRoot, 'rules', 'heals.yaml');

/** Fields a heal may change. Assert / Value (what is checked) and Text (the test input) are never touched. */
export const HEALABLE_FIELDS = ['Target', 'X', 'Y', 'Key', 'DurationMs'] as const;
const PROTECTED_FIELDS = ['Assert', 'Value', 'Text', 'TestCaseID'] as const;

export type Verdict = 'possible game bug' | 'proven step failed' | 'hand-written step' | 'heal candidate' | 'healed' | 'heal did not help' | 'no heal found';

export interface StepFailure {
  testCaseId: string;
  stepId: number;
  action: string;
  target: string;
  assert: string;
  error: string;
  rules: string[];
  newRules: string[];
  kind: 'check' | 'action';
  verdict: Verdict;
  why: string;
  heal?: Heal;
}

export interface Heal {
  by: 'ai' | 'local';
  /** what the heal does, in words */
  what: string;
  /** new value for healable fields of the failed step */
  set?: Partial<Record<(typeof HEALABLE_FIELDS)[number], string | number>>;
  /** extra step inserted before the failed one (a wait only) */
  before?: StepRow;
}

interface ProvenStore {
  [ruleId: string]: { passes: number; lastPass: string; cases: string[] };
}

export function readProven(): ProvenStore {
  return fs.existsSync(PROVEN) ? (JSON.parse(fs.readFileSync(PROVEN, 'utf8')) as ProvenStore) : {};
}

const splitRules = (v: unknown) =>
  String(v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

const text = (v: ExcelJS.CellValue): string =>
  v === null || v === undefined ? '' : typeof v === 'object' && 'richText' in v ? v.richText.map((t) => t.text).join('') : typeof v === 'object' && 'text' in v ? String(v.text) : String(v);

async function sheetRows(file: string, name: string): Promise<Record<string, string>[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.getWorksheet(name);
  if (!ws) return [];
  const head: string[] = [];
  ws.getRow(1).eachCell((c, n) => (head[n] = text(c.value).replace(/\s+/g, '')));
  const out: Record<string, string>[] = [];
  ws.eachRow((r, n) => {
    if (n === 1) return;
    const o: Record<string, string> = {};
    head.forEach((h, i) => h && (o[h] = text(r.getCell(i).value).trim()));
    if (Object.values(o).some(Boolean)) out.push(o);
  });
  return out;
}

/** Newest GameTest results folder whose name ends with the workbook name (npm run suite names them so). */
export function latestResults(workbook: string): string | undefined {
  const results = path.join(settings().gametestPath, 'results');
  if (!fs.existsSync(results)) return undefined;
  const name = path.basename(workbook, '.xlsx').replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').slice(0, 60);
  const dir = fs
    .readdirSync(results)
    .filter((d) => d.endsWith(name) && fs.existsSync(path.join(results, d, 'Results.xlsx')))
    .sort()
    .at(-1);
  return dir ? path.join(results, dir) : undefined;
}

/** A check (Assert ...) failed, or GameTest's win rules found a wrong round: about the GAME, not the automation. */
const isCheckFailure = (err: string) =>
  /^Assert |expected ".*" but|broke a rule|win rules|paytable|finalWin|scatter|anticipation|max win|WIN on screen|did not happen in \d+ spins/i.test(err);

/** The local healer: well-known "how" problems and their safe fixes. */
function localHeal(f: StepFailure, row: StepRow): Heal | undefined {
  const e = f.error;
  const dur = Number(row.DurationMs ?? 0);
  if (/did not become idle|did not finish within|Timeout \d+ ?ms exceeded.*(waitIdle|idle)/i.test(e))
    return { by: 'local', what: 'Give the step more time (DurationMs x2)', set: { DurationMs: Math.max(dur * 2, 300_000) } };
  if (/No \/wallet\/play call|not shown or not clickable|is not shown\/clickable|button "[^"]+" is not shown/i.test(e))
    return { by: 'local', what: 'Wait until the game is idle before this step', before: { Action: 'WaitIdle', DurationMs: 120_000, Description: 'Healed: wait until the game is idle' } };
  if (/Timeout \d+ ?ms exceeded|not visible|did not appear/i.test(e))
    return { by: 'local', what: 'Wait 2 s before this step (element appears late)', before: { Action: 'Wait', DurationMs: 2000, Description: 'Healed: the element appears late' } };
  return undefined;
}

/** Throws if a heal tries to change what is checked. */
export function assertSafe(heal: Heal) {
  for (const k of Object.keys(heal.set ?? {})) if (!(HEALABLE_FIELDS as readonly string[]).includes(k)) throw new Error(`Heal refused: it changes ${k} (only ${HEALABLE_FIELDS.join(', ')} may change)`);
  const b = heal.before;
  if (b) {
    for (const k of PROTECTED_FIELDS) if (b[k] !== undefined && b[k] !== '') throw new Error(`Heal refused: the inserted step sets ${k}`);
    if (!/^(wait|waitidle|hover)$/i.test(String(b.Action ?? ''))) throw new Error(`Heal refused: only Wait / WaitIdle / Hover may be inserted (got ${b.Action})`);
  }
}

export interface HealReport {
  results: string;
  workbook: string;
  proven: { learned: string[]; total: number; promoted: string[] };
  failures: StepFailure[];
  report: string;
  healedWorkbook?: string;
  rerun?: { ok: boolean; folder?: string };
  applied: string[];
}

/**
 * Reads the run (Results.xlsx + the workbook it used), learns proven rules, sorts failures and proposes heals.
 * With rerun: runs the healed cases again; heals that pass are applied to `workbook` and remembered.
 */
/** proven per rule AND action: a rule's click passing does not prove its wait works */
const key = (rule: string, action: string) => `${rule}|${String(action ?? '').toLowerCase()}`;

export interface LearnResult {
  results: string;
  /** rule|action pairs proven for the first time by this run */
  learned: string[];
  /** AI candidate rules moved to learned.yaml because all their steps passed */
  promoted: string[];
  proven: ProvenStore;
  steps: Record<string, string>[];
  rowOf: (tc: string, step: string) => Record<string, string> | undefined;
}

/**
 * The local MCP learns from a GameTest run: every rule whose step PASSED is proven (rules/proven.json), and AI candidate
 * rules whose steps all passed move to rules/learned.yaml. Runs inside heal, or alone: npm run learn -- "<scope>".
 */
export async function learnFromRun(workbook: string, resultsDir?: string): Promise<LearnResult> {
  const results = resultsDir ?? latestResults(workbook);
  if (!results) throw new Error(`No GameTest results for ${path.basename(workbook)} yet - run it first (npm run suite -- "${workbook}")`);
  const used = fs.existsSync(path.join(results, 'workbook-used.xlsx')) ? path.join(results, 'workbook-used.xlsx') : workbook;
  const steps = await sheetRows(path.join(results, 'Results.xlsx'), 'Steps');
  const main = await sheetRows(used, 'MainSheet');
  const rowOf = (tc: string, step: string) => main.find((r) => r.TestCaseID === tc && String(Number(r.StepID)) === String(Number(step)));
  const proven = readProven();
  const learned: string[] = [];
  const day = new Date().toISOString().slice(0, 10);
  for (const s of steps.filter((x) => x.Status === 'PASS')) {
    for (const rule of splitRules(rowOf(s.TestCaseID, s.StepID)?.Rule)) {
      const id = key(rule, s.Action);
      if (!proven[id]) learned.push(id);
      const p = (proven[id] ??= { passes: 0, lastPass: day, cases: [] });
      p.passes++;
      p.lastPass = day;
      if (!p.cases.includes(s.TestCaseID)) p.cases.push(s.TestCaseID);
    }
  }
  fs.writeFileSync(PROVEN, JSON.stringify(proven, null, 2));
  const promoted = promoteProven(new Set(Object.keys(proven)));
  return { results, learned, promoted, proven, steps, rowOf };
}

export async function heal(workbook: string, opts: { results?: string; rerun?: boolean; headed?: boolean } = {}): Promise<HealReport> {
  // 1) learn proven rules from passed steps (before judging failures: a rule proven in this run counts)
  const { results, steps, rowOf, proven, learned, promoted } = await learnFromRun(workbook, opts.results);

  // 2) sort failures
  const ai = aiHealer();
  const failures: StepFailure[] = [];
  for (const s of steps.filter((x) => x.Status === 'FAIL')) {
    const row = rowOf(s.TestCaseID, s.StepID) ?? {};
    const rules = splitRules(row.Rule);
    const newRules = rules.filter((r) => !proven[key(r, s.Action)] || r.startsWith('learned-'));
    const f: StepFailure = {
      testCaseId: s.TestCaseID,
      stepId: Number(s.StepID),
      action: s.Action,
      target: s.Target,
      assert: s.Assert,
      error: s.Error,
      rules,
      newRules,
      kind: isCheckFailure(s.Error) ? 'check' : 'action',
      verdict: 'heal candidate',
      why: '',
    };
    if (f.kind === 'check') {
      f.verdict = 'possible game bug';
      f.why = 'A check failed (what the game showed or paid is not what was expected). Checks are never healed - a manual tester should verify this step.';
    } else if (!rules.length) {
      f.verdict = 'hand-written step';
      f.why = 'This step was not made by a converter rule; the person who wrote it should look at it.';
    } else if (!newRules.length) {
      f.verdict = 'proven step failed';
      f.why = `Rule(s) ${rules.join(', ')} already passed with ${f.action} in earlier runs, so the automation is known to work: this may be a game issue. Not healed - verify manually.`;
    } else {
      // 3) heal: AI first when available, else local
      const healRow = row as unknown as StepRow;
      const proposal = (ai ? await ai.proposeHeal(f, healRow).catch(() => undefined) : undefined) ?? localHeal(f, healRow);
      if (proposal) {
        assertSafe(proposal);
        f.heal = proposal;
        f.why = `New rule(s) ${newRules.join(', ')} (new vocabulary / feature, never passed before): ${proposal.what}${proposal.by === 'ai' ? ' (AI healer)' : ''}`;
      } else {
        f.verdict = 'no heal found';
        f.why = `New rule(s) ${newRules.join(', ')} but no known safe fix for: ${f.error.slice(0, 120)}${ai ? '' : ' (AI healer is off: no ANTHROPIC_API_KEY or groq_demo_key)'}`;
      }
    }
    failures.push(f);
  }

  const rep: HealReport = { results, workbook, proven: { learned, total: Object.keys(proven).length, promoted }, failures, report: '', applied: [] };

  // 4) rerun healed cases
  const toHeal = failures.filter((f) => f.heal);
  if (opts.rerun && toHeal.length) {
    const healed = path.join(path.dirname(workbook), 'heal', `${path.basename(workbook, '.xlsx')}-healed-${stamp()}.xlsx`);
    await writeHealed(workbook, healed, toHeal, true);
    rep.healedWorkbook = healed;
    const args = ['run', 'suite', '--', `"${healed}"`, '--cases', [...new Set(toHeal.map((f) => f.testCaseId))].join(',')];
    if (opts.headed) args.push('--headed');
    const r = spawnSync(`npm ${args.join(' ')}`, { cwd: settings().gametestPath, stdio: 'inherit', shell: true });
    const folder = latestResults(healed);
    rep.rerun = { ok: r.status === 0, folder };
    const after = folder ? await sheetRows(path.join(folder, 'Results.xlsx'), 'Summary') : [];
    const passedCases = new Set(after.filter((x) => Object.values(x).includes('PASS')).map((x) => x.TestCaseID));
    const good = toHeal.filter((f) => passedCases.has(f.testCaseId));
    for (const f of toHeal) f.verdict = passedCases.has(f.testCaseId) ? 'healed' : 'heal did not help';
    if (good.length) {
      const backup = path.join(path.dirname(workbook), 'backups', `${path.basename(workbook, '.xlsx')}-before-heal-${stamp()}.xlsx`);
      fs.mkdirSync(path.dirname(backup), { recursive: true });
      fs.copyFileSync(workbook, backup);
      await writeHealed(workbook, workbook, good, false);
      remember(good);
      rep.applied = good.map((f) => `${f.testCaseId} step ${f.stepId}`);
    }
  } else if (opts.rerun) rep.rerun = { ok: true };

  rep.report = await writeReport(rep);
  return rep;
}

/** Copies the workbook with heals applied; onlyHealedCases switches every other case off (for the rerun). */
async function writeHealed(from: string, to: string, heals: StepFailure[], onlyHealedCases: boolean) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(from);
  const main = wb.getWorksheet('MainSheet')!;
  const head = new Map<string, number>();
  main.getRow(1).eachCell((c, n) => head.set(text(c.value).replace(/\s+/g, '').toLowerCase(), n));
  const col = (k: string) => head.get(k.toLowerCase())!;
  for (const f of heals) {
    let at = 0;
    main.eachRow((r, n) => n > 1 && text(r.getCell(col('TestCaseID')).value) === f.testCaseId && Number(text(r.getCell(col('StepID')).value)) === f.stepId && (at = n));
    if (!at) continue;
    const row = main.getRow(at);
    for (const [k, v] of Object.entries(f.heal!.set ?? {})) row.getCell(col(k)).value = v as ExcelJS.CellValue;
    if (f.heal!.before) {
      // StepID between the previous step and this one, so it runs right before it
      const ins = main.insertRow(at, []);
      const b = { ...f.heal!.before, TestCaseID: f.testCaseId, StepID: f.stepId - 0.5, Enabled: 1, OnFail: 'Stop', Screenshot: 0, Rule: 'heal' };
      for (const [k, v] of Object.entries(b)) if (head.has(k.toLowerCase())) ins.getCell(col(k)).value = v as ExcelJS.CellValue;
    }
    row.commit();
  }
  if (onlyHealedCases) {
    const tc = wb.getWorksheet('TestCases')!;
    const ids = new Set(heals.map((f) => f.testCaseId));
    const th = new Map<string, number>();
    tc.getRow(1).eachCell((c, n) => th.set(text(c.value).replace(/\s+/g, '').toLowerCase(), n));
    tc.eachRow((r, n) => {
      if (n > 1) r.getCell(th.get('enabled')!).value = ids.has(text(r.getCell(th.get('testcaseid')!).value)) ? 1 : 0;
    });
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  await wb.xlsx.writeFile(to);
}

/** Heals that worked, so the next conversion of the same rule already includes them (no AI needed). */
function remember(good: StepFailure[]) {
  const doc = (fs.existsSync(HEALS) ? YAML.parse(fs.readFileSync(HEALS, 'utf8')) : null) ?? { heals: [] };
  for (const f of good)
    for (const rule of f.newRules)
      doc.heals.push({ rule, action: f.action, learnedFrom: `${f.testCaseId} step ${f.stepId}`, date: new Date().toISOString().slice(0, 10), what: f.heal!.what, set: f.heal!.set, before: f.heal!.before, by: f.heal!.by });
  fs.writeFileSync(HEALS, `# Heals that fixed a step of a NEW rule after a failed run (written by npm run heal -- ... --rerun).\n# The converter applies them to that rule's rows. Heals never change Assert / Value / Text.\n${YAML.stringify(doc)}`);
}

export interface SavedHeal {
  rule: string;
  action: string;
  what: string;
  set?: Heal['set'];
  before?: StepRow;
}

export function savedHeals(): SavedHeal[] {
  return fs.existsSync(HEALS) ? ((YAML.parse(fs.readFileSync(HEALS, 'utf8')) ?? {}).heals ?? []) : [];
}

async function writeReport(rep: HealReport): Promise<string> {
  const dir = path.join(path.dirname(rep.workbook), 'heal');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `heal-report-${stamp()}.xlsx`);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Failures');
  ws.columns = [
    { header: 'TestCaseID', width: 11 },
    { header: 'StepID', width: 7 },
    { header: 'Action', width: 12 },
    { header: 'Target', width: 16 },
    { header: 'Assert', width: 12 },
    { header: 'Verdict', width: 20 },
    { header: 'Why', width: 80 },
    { header: 'Heal', width: 40 },
    { header: 'Rules', width: 26 },
    { header: 'Error', width: 70 },
  ];
  const FILL: Record<string, string> = {
    'possible game bug': 'FFF8D7D7',
    'proven step failed': 'FFFCE4D6',
    healed: 'FFD9F2D9',
    'heal candidate': 'FFFFF2CC',
    'heal did not help': 'FFF8D7D7',
    'no heal found': 'FFEDEDED',
    'hand-written step': 'FFEDEDED',
  };
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF245A81' } };
  for (const f of rep.failures) {
    const r = ws.addRow([f.testCaseId, f.stepId, f.action, f.target, f.assert, f.verdict, f.why, f.heal?.what ?? '', f.rules.join(', '), f.error]);
    r.getCell(6).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: FILL[f.verdict] ?? 'FFFFFFFF' } };
    r.alignment = { wrapText: true, vertical: 'top' };
  }
  const info = wb.addWorksheet('About');
  info.columns = [{ width: 30 }, { width: 110 }];
  info.addRows([
    ['GameTest run', rep.results],
    ['Workbook', rep.workbook],
    ['Rules proven by this run', rep.proven.learned.join(', ') || 'none new'],
    ['Proven rules in total', rep.proven.total],
    ['AI rules promoted to learned.yaml', rep.proven.promoted.join(', ') || '-'],
    ['Healed workbook (rerun)', rep.healedWorkbook ?? '-'],
    ['Heals applied to the workbook', rep.applied.join(', ') || '-'],
    ['Policy', 'Only steps of NEW rules (new vocabulary / feature) are healed, and only HOW they act (Target, X/Y, Key, DurationMs, a wait before). Failed checks and failed steps of proven rules are reported as possible game bugs for a manual tester - never healed.'],
  ]);
  await wb.xlsx.writeFile(file);
  return file;
}
