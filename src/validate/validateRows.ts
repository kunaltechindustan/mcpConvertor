import type { Vocab, VocabRule } from '../vocab/loadVocab.ts';
import type { StepRow } from '../types.ts';

export interface Problem {
  testCaseId: string;
  stepId: string | number;
  message: string;
}

const str = (v: unknown) => (v === undefined || v === null ? '' : String(v).trim());
const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const NUMBER = /^(<=|>=|!=|=|<|>)?\s*-?\$?[\d,]*\.?\d+$/;
const GAME_POINTER = ['MouseClick', 'DoubleClick', 'Hover', 'MouseDown', 'MouseUp', 'Drag', 'Scroll'];

/**
 * Checks rows against GameTest's vocab.json (actions, checks + values, targets, and the declarative
 * rules exported from workbookReader.ts). Rows are grouped by TestCaseID in their given order.
 * Also canonicalizes Action / Assert spelling in place (e.g. "mouseclick" -> "MouseClick").
 */
export function validateRows(rows: StepRow[], vocab: Vocab, gameId?: string): Problem[] {
  const problems: Problem[] = [];
  const actions = vocab.actions.map((a) => a.name);
  const checks = vocab.checks;
  const enums = vocab.enums;
  const byCase = new Map<string, StepRow[]>();
  for (const r of rows) {
    const id = str(r.TestCaseID);
    byCase.set(id, [...(byCase.get(id) ?? []), r]);
  }

  for (const [caseId, caseRows] of byCase) {
    caseRows.forEach((r, i) => {
      const p = (message: string) => problems.push({ testCaseId: caseId, stepId: str(r.StepID) || i + 1, message });
      const cell = (k: string) => str((r as Record<string, unknown>)[k]);
      if (!caseId) p('TestCaseID is empty');
      if (cell('StepID') && Number.isNaN(Number(cell('StepID')))) p('StepID must be a number');

      const action = actions.find((a) => eq(a, cell('Action')));
      if (!cell('Action')) p('Action is empty');
      else if (!action) p(`unknown Action "${cell('Action')}" (use ${actions.join(', ')})`);
      else r.Action = action;
      if (i === 0 && action && action !== 'OpenGame') p('step 1 should be OpenGame');

      const assert = cell('Assert');
      const check = checks.find((c) => eq(c.name, assert));
      if (assert && !check) p(`unknown Assert "${assert}" (use ${checks.map((c) => c.name).join(', ')})`);
      if (check) {
        r.Assert = check.name;
        const v = cell('Value');
        const bad = (want: string) => p(`Assert ${check.name}: Value "${v}" should be ${want}`);
        switch (check.valueKind) {
          case 'number':
            if (v && !NUMBER.test(v)) bad('a number or comparison like >0, <=5.50');
            if (!v && check.name !== 'played') bad('a number');
            break;
          case 'number|none':
            if (!NUMBER.test(v) && !eq(v, 'none')) bad('a number/comparison or none');
            break;
          case 'regex':
            try {
              new RegExp(v, 'i');
            } catch {
              bad('a valid regex');
            }
            if (!v) bad('text to find');
            break;
          case 'empty':
            if (v) bad('empty');
            break;
          case 'enum': {
            const list = enums[check.name] ?? [];
            const ok = list.some((x) => eq(x, v)) || (check.name === 'state' && /^not:\S+/.test(v)) || (check.name === 'state' && /^[a-z]+$/i.test(v));
            if (!ok) bad(list.join(' | '));
            break;
          }
          case 'enum|size':
            if (!enums.screens.some((x) => eq(x, v)) && !/^\d+\s*[x×*]\s*\d+$/i.test(v)) bad(`${enums.screens.join(' | ')} or 1024x576`);
            break;
          case 'enum+':
            if (!v || !v.split(/[+,]/).every((m) => enums.playWindowModes.some((x) => eq(x, m.trim().replace(/[\s_-]/g, ''))))) bad(`${enums.playWindowModes.join(' | ')} (several with "+")`);
            break;
        }
      }

      // game pointer actions: Target must be a game button / prefix target, or X+Y
      if (action && GAME_POINTER.includes(action) && cell('Target')) {
        const t = cell('Target');
        const okTarget = enums.gameButtons.some((b) => eq(b, t)) || /^(text|autoplay|bet):.+/i.test(t);
        if (!okTarget) p(`Target "${t}" is not a game button (${enums.gameButtons.join(', ')}) or text:/autoplay:/bet:`);
      }

      for (const rule of vocab.rules) applyRule(rule, r, caseRows.slice(0, i), cell, enums, p, vocab, gameId);
    });
  }
  return problems;
}

function applyRule(rule: VocabRule, r: StepRow, before: StepRow[], cell: (k: string) => string, enums: Record<string, string[]>, p: (m: string) => void, vocab?: Vocab, gameId?: string) {
  if (rule.id) return; // id-only rules (caseId, stepId, action, firstOpenGame) are handled above
  const action = cell('Action');
  const assert = cell('Assert');
  if (rule.action && !rule.action.some((a) => eq(a, action))) return;
  if (rule.assert && !rule.assert.some((a) => eq(a, assert))) return;
  // "cover:" = any Target starting with cover:, "symbols" also matches "all symbols"
  const whenOk = (k: string, v: string) => (v.endsWith(':') ? cell(k).toLowerCase().startsWith(v.toLowerCase()) : eq(cell(k).replace(/^all\s+/i, ''), v));
  if (rule.when && !Object.entries(rule.when).every(([k, v]) => whenOk(k, v))) return;
  const label = rule.action ? action : `Assert ${assert}`;
  // the check needs the game's win rules (Paytable + GameRules sheets in GameTest): a new game gets them first
  if (rule.gameHasRules && gameId && vocab?.winRules && !vocab.winRules.some((w) => eq(w.gameId, gameId)))
    return p(`${label}: ${rule.message} - ${gameId} has none yet: add its Paytable + GameRules sheets in GameTest (npm run vocab:export), then convert again`);
  if (rule.require && !rule.require.every((k) => cell(k))) return p(`${label} ${rule.message}`);
  if (rule.requireOneOf && !rule.requireOneOf.some((set) => set.every((k) => cell(k)))) return p(`${label} ${rule.message}`);
  const inList = (list: string, v: string) => (enums[list] ?? []).some((x) => eq(x.replace(/[\s_-]/g, ''), v.replace(/[\s_-]/g, '')) || v.toLowerCase().startsWith(x.toLowerCase()));
  if (rule.targetIn && !inList(rule.targetIn, cell('Target') || (rule.action ? cell('Text') : ''))) return p(`${label}: ${rule.message} (got "${cell('Target')}")`);
  // e.g. SpinUntil conditions: one regex from vocab.json (several anchored alternatives)
  if (rule.targetPattern && !new RegExp(rule.targetPattern, 'i').test(cell('Target'))) return p(`${label}: ${rule.message} (got "${cell('Target')}")`);
  if (rule.textIn && !inList(rule.textIn, cell('Text'))) return p(`${label}: ${rule.message} (got "${cell('Text')}")`);
  if (rule.textPattern && cell('Text') && !new RegExp(rule.textPattern, 'i').test(cell('Text'))) return p(`${label}: ${rule.message} (got "${cell('Text')}")`);
  if (rule.valueIn) {
    const parts = rule.multi ? cell('Value').split(/[+,]/) : [cell('Value')];
    if (!parts.every((v) => v.trim() && inList(rule.valueIn!, v.trim()))) return p(`${label}: ${rule.message} (got "${cell('Value')}")`);
  }
  // the check runs after the row's own action, so a Spin on the same row counts
  const after = rule.after === undefined ? [] : ([] as string[]).concat(rule.after); // vocab 1.1: one action or a list
  if (after.length && ![...before, r].some((b) => after.some((a) => eq(String(b.Action ?? ''), a)))) return p(`${label}: ${rule.message}`);
}
