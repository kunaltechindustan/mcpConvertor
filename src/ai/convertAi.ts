/**
 * AI conversion for what the local rules cannot convert - and the local MCP learns from it.
 *
 *  1. Local rules convert first (always).
 *  2. If fully converted (AUTO) cases are fewer than ai.convertBelowPercent of the folder (default 60%), the AI gets the
 *     PARTIAL / MANUAL cases: for each phrase the rules could not convert it proposes a phrase RULE (rows in GameTest's
 *     vocabulary), or says why the phrase cannot be automated.
 *  3. Every proposal is checked like a person's: rows must pass GameTest's vocabulary check, and an expected Value may only
 *     use numbers written in the case itself (or {game.x} values from config) - the AI never invents expected results.
 *  4. The case is converted AGAIN with the proposed rules. Only if it becomes fully converted are the rules kept:
 *     they go to rules/ai-candidates.yaml, so the next conversion uses them without any AI (the local MCP learned them).
 *  5. A candidate moves to rules/learned.yaml once its steps PASS in a GameTest run (npm run learn / npm run heal),
 *     or when QA approves it (npm run learn -- approve <id>).
 *
 * Without a key nothing is called: the result lists the cases that would go to the AI (AI queue).
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import YAML from 'yaml';
import { projectRoot, settings } from '../config.ts';
import { convertCases, type ConvertOptions } from '../convert/index.ts';
import { escapeRe, normalize } from '../input/normalize.ts';
import type { ConvertedCase, ManualCase, Rule, RuleRow, StepRow } from '../types.ts';
import { loadVocab, type Vocab } from '../vocab/loadVocab.ts';
import { validateRows } from '../validate/validateRows.ts';
import { aiAvailable, aiLabel, aiModel, callClaude, isAuthError, parseJson } from './claude.ts';

export const CANDIDATES = path.join(projectRoot, 'rules', 'ai-candidates.yaml');
const LEARNED = path.join(projectRoot, 'rules', 'learned.yaml');

export interface AiMapping {
  phrase: string;
  kind: 'action' | 'check' | 'manual' | 'ignore';
  rows?: RuleRow[];
  reason?: string;
}

export interface CandidateRule extends Rule {
  status: 'candidate';
  fromCase: string;
  addedAt: string;
  model: string;
}

export interface AiRunResult {
  /** AUTO share before the AI, in % */
  autoPercent: number;
  threshold: number;
  /** below the threshold (or forced): the AI step was wanted */
  wanted: boolean;
  /** the AI was actually called (key present / test transport) */
  ran: boolean;
  why: string;
  /** cases that went (or would go) to the AI */
  queue: string[];
  converted: string[];
  stillOpen: { testCaseId: string; why: string }[];
  candidates: string[];
  overLimit: string[];
  /** AUTO share after the AI, in % (same base as autoPercent) */
  afterPercent?: number;
  /** cases the AI really answered (for update: not sent again while their text is unchanged) */
  answered: string[];
  /** 'coverage' = below the threshold / --ai; 'update' = new or changed cases the rules could not convert */
  reason?: 'coverage' | 'forced' | 'update';
  /** the key did not work: the AI step stopped */
  stopped?: string;
}

// ------------------------------------------------------------------ helpers

const ruleId = (phrase: string) => `ai-${createHash('sha1').update(normalize(phrase)).digest('hex').slice(0, 8)}`;

/** Text of the whole case, for the "no invented numbers" check. */
const caseText = (m: ManualCase) => [m.title, m.precondition, ...m.steps, ...m.expected].join(' ');

/** Numbers an expected Value may use: written in the case, or 0 (">0", "=0"). Placeholders like {game.minBet} are fine. */
export function inventedNumbers(rows: RuleRow[], text: string): string[] {
  const allowed = new Set((text.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => String(Number(n.replace(',', '.')))));
  allowed.add('0');
  const bad: string[] = [];
  for (const r of rows) {
    // "at least one" style checks (>0, >=1, !=0) assert that something happened, not an amount
    if (/^(>=?|<=?|!=)\s*[01]$/.test(String(r.Value ?? '').trim())) continue;
    const v = String(r.Value ?? '').replace(/\{[^}]*\}/g, '');
    for (const n of v.match(/\d+(?:\.\d+)?/g) ?? []) if (!allowed.has(String(Number(n)))) bad.push(`${r.Assert ?? 'Value'} = ${r.Value}`);
  }
  return bad;
}

/** GameTest's vocabulary check on rule rows (placeholders replaced with sample values first). */
export function invalidRuleRows(rows: RuleRow[], vocab: Vocab): string[] {
  const sample = rows.map((r) => {
    const o: Record<string, unknown> = { TestCaseID: 'AI' };
    for (const [k, v] of Object.entries(r)) if (k !== 'if') o[k] = typeof v === 'string' ? v.replace(/\{[^}]*button[^}]*\}/g, 'spin').replace(/\{[^}]*\}/g, '1') : v;
    if (!o.Action) o.Action = 'Assert';
    return o as StepRow;
  });
  return validateRows([{ TestCaseID: 'AI', Action: 'OpenGame' }, ...sample], vocab).map((p) => p.message);
}

function systemPrompt(vocab: Vocab): string {
  const ex = ['click-button', 'popup-opens', 'select-bet-n', 'two-scatters', 'spin-until-win', 'manual-sound'];
  const phrases = (YAML.parse(fs.readFileSync(path.join(projectRoot, 'rules', 'phrases.yaml'), 'utf8')) as { rules: Rule[] }).rules.filter((r) => ex.includes(r.id));
  return [
    'You convert plain-English manual test cases for Stake Engine casino games into GameTest steps (Excel rows run by Playwright).',
    'You get ONE case and the phrases our rules could not convert. For each such phrase return a mapping:',
    '  kind "action" (something the tester does) or "check" (what must be seen) with rows, or "manual" with a reason when GameTest',
    '  cannot do it (sound, animation smoothness, visual judgement, real devices ...), or "ignore" for wording with nothing to do.',
    'Rows use ONLY these GameTest names. Columns: Action, Target, X, Y, Key, Text, DeltaX, DeltaY, DurationMs, Assert, Value, Description.',
    'A check-only row has no Action (only Assert + Value). Placeholders allowed in cells: {game.defaultBet} {game.pickBet} {game.minBet}',
    '{game.maxBet} {game.autoplayCount} {game.spinBudget} {game.manySpins} {game.startBalance} and {n} (a number written in the phrase).',
    'NEVER invent expected values: a number in Value must be written in the case itself or come from a {game.x} placeholder.',
    'Amounts WRITTEN in the case (bet 100, balance $50, 10 spins) always win: use the number as written. {game.x} placeholders are only',
    'for wording without a number ("minimum bet" = {game.minBet}, "maximum bet" = {game.maxBet}, "default bet" = {game.defaultBet}).',
    'A phrase stating what must be seen (disabled, greyed out, shown, message, balance ...) is a "check", never "ignore".',
    'Inputs (Text: bet to pick, spins to run) may use the {game.x} placeholders.',
    'IMPORTANT: your rows REPLACE everything our rules made for that phrase. If the phrase contains an action (tap, click, open ...)',
    'that is still needed, include its action row too, even when "Rows our rules already made" shows it (e.g. click INFO, then check popup INFO).',
    'Rules for kinds: a phrase where the tester DOES something (open, wait, click, tap, hit, spin, select) is never "ignore": map it to',
    'rows (OpenGame is already step 1; "wait for load" = WaitIdle). Use "manual" only when no GameTest row can do or check it.',
    'Common meanings: "not stuck / not freeze / keeps working" = {"Action":"WaitIdle","DurationMs":60000} then {"Action":"Spin","Assert":"played","Value":"1"};',
    '"click spin N times rapidly" = several {"Action":"MouseClick","Target":"spin"} rows then WaitIdle; "spin N times" = {"Action":"SpinMany","Text":"N"};',
    'Replay needs a stored event ID written in the case (Text "42"); without one, a forced outcome is SpinUntil (rare -> manual: needs event IDs).',
    '"balance correct" = {"Assert":"balanceDelta"} after a Spin row; "popup closes" = {"Assert":"popup","Value":"NONE"}.',
    'Low balance: {"Action":"OpenGame","Text":"100"} = open the game with a $100 demo balance (goes into step 1); with SelectBet 100 then',
    '{"Action":"SpinUntil","Target":"zero balance","Assert":"BALANCE","Value":"0"} the balance reaches $0.00 (a win opens the game again).',
    'text / notext Values are JavaScript regexes, already case-insensitive: never write (?i) or other inline flags.',
    '',
    `ACTIONS:\n${vocab.actions.map((a) => `- ${a.name}: ${a.description} (needs ${a.needs || '-'}; e.g. ${a.example})`).join('\n')}`,
    `CHECKS (Assert) with Value kind:\n${vocab.checks.map((c) => `- ${c.name} [${c.valueKind}]: ${c.description}; e.g. ${c.examples.join(', ')}`).join('\n')}`,
    `GAME BUTTONS (Target): ${vocab.enums.gameButtons.join(', ')}; or text:<words on screen>, X/Y in %.`,
    `POPUPS: ${(vocab.enums.popup ?? []).join(', ')}.  SCREENS: ${vocab.enums.screens.join(', ')}.  SpinUntil conditions: ${(vocab.enums.spinUntil ?? []).join(', ')}.`,
    '',
    `EXAMPLE RULES (our format):\n${YAML.stringify(phrases.map(({ id, kind, rows, reason }) => ({ id, kind, rows, reason })))}`,
    'Answer with JSON only: {"mappings": [{"phrase": "<exact phrase as given>", "kind": "action", "rows": [{"Action": "...", ...}]},',
    ' {"phrase": "...", "kind": "manual", "reason": "..."}]}',
  ].join('\n');
}

function userPrompt(m: ManualCase, c: ConvertedCase): string {
  const open = c.notes.filter((n) => n.kind !== 'info' && n.phrase).map((n) => `- "${n.phrase}"  (${n.kind}: ${n.message})`);
  return [
    `CASE ${c.testCaseId}: ${m.title}`,
    `Game: ${c.gameId}   Folder: ${m.folder}`,
    m.precondition ? `Precondition: ${m.precondition}` : '',
    `Steps:\n${m.steps.map((s) => `- ${s}`).join('\n') || '- (none: use the title)'}`,
    `Expected:\n${m.expected.map((s) => `- ${s}`).join('\n') || '- (none)'}`,
    `Rows our rules already made:\n${JSON.stringify(c.rows.map(({ Action, Target, Text, Assert, Value }) => ({ Action, Target, Text, Assert, Value })))}`,
    `Phrases our rules could NOT convert (map each one):\n${[...new Set(open)].join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n');
}

export function readCandidates(): CandidateRule[] {
  return fs.existsSync(CANDIDATES) ? ((YAML.parse(fs.readFileSync(CANDIDATES, 'utf8')) ?? {}).rules ?? []) : [];
}

function writeCandidates(rules: CandidateRule[]) {
  fs.writeFileSync(
    CANDIDATES,
    `# Rules the AI proposed that fully converted a case (checked against GameTest's vocabulary, no invented values).\n# The converter already uses them (no AI needed next time). They move to learned.yaml once their steps PASS in a run\n# (npm run learn / npm run heal) or when QA approves: npm run learn -- approve <id>.  Remove one: npm run learn -- reject <id>\n${YAML.stringify({ rules })}`,
  );
}

// ------------------------------------------------------------------ main

/** Share of fully converted cases, in %. */
export const autoPercent = (cases: ConvertedCase[]) => (cases.length ? Math.round((cases.filter((c) => c.status === 'AUTO').length / cases.length) * 100) : 100);

// words that mean the phrase states something to CHECK: such a phrase is never "ignore"
const CHECK_WORDS = /\b(disabled?|enabled?|greyed|grayed|inactive|active|blocked|shown|shows?|showing|visible|hidden|displayed?|displays|appears?|disappears?|opens?|closes?|closed|reach(es|ed)?|equals?|correct(ly)?|updated?|changes?|increases?|decreases?|message|error|popup|balance|win|bet)\b/i;

/** Validates the AI's mappings and turns them into rules; returns what was refused and why. */
function checkMappings(mappings: AiMapping[], m: ManualCase, vocab: Vocab): { rules: Rule[]; refused: string[] } {
  const rules: Rule[] = [];
  const refused: string[] = [];
  for (const mp of mappings) {
    if (!mp?.phrase?.trim()) continue;
    const id = ruleId(mp.phrase);
    // the AI rule matches the WHOLE phrase the local rules could not finish: it must win over a local rule that
    // matched only part of it (e.g. tap-info on "tap the info icon to see the payout table")
    const base = { id, match: [escapeRe(normalize(mp.phrase))], priority: 20 };
    if (mp.kind === 'manual') {
      rules.push({ ...base, kind: 'manual', reason: mp.reason || 'AI: cannot be automated', gap: 'AI: manual' } as Rule);
      continue;
    }
    if (mp.kind === 'ignore') {
      // an "ignore" must never swallow a check (e.g. "plus button disabled"); and it loses to every other rule
      if (CHECK_WORDS.test(mp.phrase)) {
        refused.push(`"${mp.phrase}": marked ignore, but it states something to check - map it to check rows (Assert) or "manual"`);
        continue;
      }
      rules.push({ ...base, priority: -1, kind: 'ignore' } as Rule);
      continue;
    }
    const rows = (mp.rows ?? []).filter((r) => r && typeof r === 'object');
    // (?i) is not JavaScript regex syntax, and GameTest's text checks ignore case anyway
    for (const r of rows) if (typeof r.Value === 'string' && /^(text|notext)$/i.test(String(r.Assert ?? ''))) r.Value = r.Value.replace(/^\(\?i\)/, '');
    const problems = [...invalidRuleRows(rows, vocab), ...inventedNumbers(rows, caseText(m)).map((v) => `invented expected value ${v}`)];
    if (!rows.length) problems.push('no rows');
    if (problems.length) {
      refused.push(`"${mp.phrase}": ${problems.slice(0, 2).join('; ')}`);
      continue;
    }
    rules.push({ ...base, kind: mp.kind === 'check' ? 'check' : 'action', rows } as Rule);
  }
  return { rules, refused };
}

/** Second try: the first answer plus why it did not finish the case. */
function retryPrompt(m: ManualCase, c: ConvertedCase, previous: string, refused: string[], again: ConvertedCase): string {
  const left = again.notes.filter((n) => n.kind !== 'info').map((n) => `- ${n.phrase ? `"${n.phrase}": ` : ''}${n.message}`);
  return [
    userPrompt(m, c),
    '',
    `YOUR PREVIOUS ANSWER:\n${previous}`,
    'It did NOT fully convert the case. Problems:',
    ...refused.map((r) => `- refused ${r}`),
    ...left,
    'Fix these and answer again with the COMPLETE mappings (JSON only). Use only names from the lists; a number in Value must be written',
    'in the case or come from a {game.x} placeholder; use "manual" with a reason only if GameTest really cannot do or check it.',
  ].join('\n');
}

/**
 * Runs the AI step when the folder is below the threshold (or `force`). Returns the cases (AI-converted ones replaced)
 * and what happened. Never throws because of the AI: a failed call leaves that case as the rules made it.
 */
export async function aiConvert(
  manual: ManualCase[],
  cases: ConvertedCase[],
  opts: ConvertOptions & { force?: boolean; skip?: boolean; folderPercent?: number; onlyIds?: Set<string>; reason?: AiRunResult['reason'] } = {},
): Promise<{ cases: ConvertedCase[]; ai: AiRunResult }> {
  const s = settings();
  const threshold = Number(s.ai?.convertBelowPercent ?? 60);
  const max = Number(s.ai?.maxCasesPerRun ?? 40);
  const pct = opts.folderPercent ?? autoPercent(cases);
  const open = cases.filter((c) => c.status !== 'AUTO' && (!opts.onlyIds || opts.onlyIds.has(c.manualId)));
  const ai: AiRunResult = { autoPercent: pct, afterPercent: pct, threshold, wanted: false, ran: false, why: '', queue: [], converted: [], stillOpen: [], candidates: [], overLimit: [], answered: [], reason: opts.reason ?? (opts.force ? 'forced' : 'coverage') };
  if (opts.skip) return { cases, ai: { ...ai, why: 'AI step skipped (--no-ai)' } };
  ai.wanted = !!opts.force || pct < threshold;
  if (!ai.wanted) return { cases, ai: { ...ai, why: `${pct}% converted by the local rules (AI step only below ${threshold}%)` } };
  if (!open.length) return { cases, ai: { ...ai, why: 'nothing left for the AI' } };
  ai.queue = open.slice(0, max).map((c) => c.testCaseId);
  ai.overLimit = open.slice(max).map((c) => c.testCaseId);
  if (!aiAvailable()) return { cases, ai: { ...ai, why: `${pct}% converted by the local rules (< ${threshold}%): ${ai.queue.length} case(s) would go to the AI - needs ANTHROPIC_API_KEY` } };

  ai.ran = true;
  const { vocab } = loadVocab();
  const system = systemPrompt(vocab);
  const byId = new Map(manual.map((m) => [m.id, m]));
  const saved = readCandidates();
  const out = [...cases];
  let stopped = '';
  for (const c of open.slice(0, max)) {
    if (stopped) {
      ai.stillOpen.push({ testCaseId: c.testCaseId, why: 'not sent: the AI key did not work (see above)' });
      continue;
    }
    const m = byId.get(c.manualId);
    if (!m) continue;
    // first answer; if the case is still not fully converted, ask ONCE more with the reasons (what was refused / left over)
    let rules: Rule[] = [];
    let refused: string[] = [];
    let again: ConvertedCase = c;
    let ok = false;
    let previous = '';
    let failed = false;
    for (let attempt = 1; attempt <= 2 && !ok; attempt++) {
      let raw = '';
      try {
        const user = attempt === 1 ? userPrompt(m, c) : retryPrompt(m, c, previous, refused, again);
        raw = await callClaude({ system, user });
        if (attempt === 1) ai.answered.push(c.manualId);
      } catch (e) {
        const msg = (e as Error).message;
        if (attempt === 1) ai.stillOpen.push({ testCaseId: c.testCaseId, why: `AI call failed: ${msg}` });
        // a wrong / invalid key fails every case the same way: stop after the first one
        if (isAuthError(msg)) stopped = msg;
        failed = attempt === 1;
        break;
      }
      let mappings: AiMapping[] = [];
      try {
        mappings = parseJson<{ mappings?: AiMapping[] }>(raw).mappings ?? [];
      } catch (e) {
        refused = [`answer was not valid JSON: ${(e as Error).message.slice(0, 120)}`];
        previous = raw.slice(0, 4000);
        continue;
      }
      previous = JSON.stringify({ mappings });
      ({ rules, refused } = checkMappings(mappings, m, vocab));
      // convert the case again with the proposals; keep them only if the case is now fully converted
      [again] = convertCases([m], { ...opts, ids: undefined, excludeIds: undefined, extraRules: rules }).cases;
      ok = again.status === 'AUTO' && !again.notes.some((n) => n.kind === 'invalid');
      // a deliberate "manual" answer is final: retry only when something was refused or is still unconverted / invalid
      if (!refused.length && !again.notes.some((n) => n.kind !== 'info' && n.kind !== 'manual')) break;
    }
    if (failed) continue; // the call failed (already reported)
    const usedAi = again.rulesUsed.filter((id) => id.startsWith('ai-'));
    if (ok) {
      again.tags = [again.tags, 'ai'].filter(Boolean).join(', ');
      again.notes.push({ kind: 'info', phrase: '', message: `Converted with AI rules (${usedAi.join(', ') || 'none new'}) - checked against GameTest's vocabulary; unproven until a run passes` });
      out[out.indexOf(c)] = again;
      ai.converted.push(c.testCaseId);
      for (const r of rules.filter((x) => usedAi.includes(x.id) && !saved.some((sv) => sv.id === x.id))) {
        saved.push({ ...r, status: 'candidate', fromCase: c.testCaseId, addedAt: new Date().toISOString(), model: aiModel() } as CandidateRule);
        ai.candidates.push(r.id);
      }
    } else {
      // a better reason (e.g. AI says "manual: needs a real device") still helps the report
      const why = [...refused, ...again.notes.filter((n) => n.kind !== 'info').map((n) => n.message)].slice(0, 2).join('; ');
      ai.stillOpen.push({ testCaseId: c.testCaseId, why: why || 'still not fully converted' });
      if (again.status === 'MANUAL' && c.status !== 'MANUAL') out[out.indexOf(c)] = again;
    }
  }
  if (ai.candidates.length) writeCandidates(saved);
  ai.stopped = stopped || undefined;
  ai.afterPercent = autoPercent(out);
  ai.why = stopped
    ? `${pct}% converted by the local rules (< ${threshold}%): AI (${aiLabel()}) STOPPED - the key did not work: ${stopped.slice(0, 220)}`
    : `${pct}% converted by the local rules (< ${threshold}%): AI (${aiLabel()}) converted ${ai.converted.length} of ${ai.queue.length} case(s)`;
  return { cases: out, ai };
}

// ------------------------------------------------------------------ learning: candidates -> learned rules

/**
 * Moves candidates whose steps passed (every action of the rule proven in a run) to learned.yaml.
 * `provenKeys` are "ruleId|action" from rules/proven.json. Returns the promoted ids.
 */
export function promoteProven(provenKeys: Set<string>): string[] {
  const cands = readCandidates();
  if (!cands.length) return [];
  const promoted: CandidateRule[] = [];
  const keep: CandidateRule[] = [];
  for (const c of cands) {
    const actions = [...new Set((c.rows ?? []).map((r) => String(r.Action || 'Assert').toLowerCase()))];
    const proven = c.kind === 'action' || c.kind === 'check' ? actions.length > 0 && actions.every((a) => provenKeys.has(`${c.id}|${a}`)) : false;
    (proven ? promoted : keep).push(c);
  }
  if (promoted.length) {
    moveToLearned(promoted, 'proven in a GameTest run');
    writeCandidates(keep);
  }
  return promoted.map((p) => p.id);
}

/** QA approves (or rejects) a candidate by id. */
export function decideCandidate(id: string, approve: boolean): string {
  const cands = readCandidates();
  const c = cands.find((x) => x.id === id);
  if (!c) throw new Error(`No AI candidate "${id}" (list them: npm run learn -- list)`);
  if (approve) moveToLearned([c], 'approved by QA');
  writeCandidates(cands.filter((x) => x.id !== id));
  return approve ? `${id} moved to rules/learned.yaml` : `${id} removed`;
}

function moveToLearned(list: CandidateRule[], why: string) {
  const doc = fs.existsSync(LEARNED) ? ((YAML.parse(fs.readFileSync(LEARNED, 'utf8')) ?? {}) as { rules?: Rule[] }) : {};
  const rules = doc.rules ?? [];
  for (const c of list) {
    if (rules.some((r) => r.id === c.id)) continue;
    const { status: _s, ...rule } = c;
    rules.push({ ...rule, promoted: `${new Date().toISOString().slice(0, 10)}: ${why}` } as Rule);
  }
  fs.writeFileSync(LEARNED, `# QA-approved phrase rules (save_rule / the CLI) and AI rules proven in runs. Same format as phrases.yaml.\n${YAML.stringify({ rules })}`);
}
