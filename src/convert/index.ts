import type { ConvertedCase, ManualCase, Rule, StepRow } from '../types.ts';
import { settings } from '../config.ts';
import { loadVocab } from '../vocab/loadVocab.ts';
import { validateRows } from '../validate/validateRows.ts';
import { assembleCase } from './assembler.ts';
import { loadRules } from './rules.ts';
import { savedHeals, type SavedHeal } from '../heal/healer.ts';

/** Heals that worked earlier (rules/heals.yaml) applied to the rows of their rule: the local MCP learned them. */
function applyHeals(c: ConvertedCase, heals: SavedHeal[]) {
  if (!heals.length || !c.rows.length) return;
  const out: StepRow[] = [];
  for (const r of c.rows) {
    const rules = String(r.Rule ?? '').split(',');
    const h = heals.find((x) => rules.includes(x.rule) && String(x.action).toLowerCase() === String(r.Action ?? '').toLowerCase());
    if (h?.before) out.push({ ...h.before, TestCaseID: r.TestCaseID, Enabled: 1, OnFail: 'Stop', Screenshot: 0, Rule: 'heal' });
    out.push(h?.set ? { ...r, ...h.set } : r);
    if (h) c.notes.push({ kind: 'info', phrase: String(r.Description ?? ''), message: `Learned heal applied (${h.rule}): ${h.what}` });
  }
  out.forEach((r, i) => (r.StepID = i + 1));
  c.rows = out;
}

export interface ConvertOptions {
  /** only these Testiny IDs (or T-prefixed TestCaseIDs) */
  ids?: string[];
  /** leave these out (same ID forms as ids) */
  excludeIds?: string[];
  /** force a GameID instead of using the folder */
  gameId?: string;
  /** rows reviewed/written by a person or the host Claude, keyed by TestCaseID or Testiny ID; replace the rule output */
  overrides?: Record<string, StepRow[]>;
  /** extra phrase rules used for this conversion only (AI proposals being tried) */
  extraRules?: Rule[];
}

export interface ConvertResult {
  cases: ConvertedCase[];
  warnings: string[];
  vocabHash: string;
}

/** Rules-only conversion of manual cases, then validation of every case's rows against vocab.json. */
export function convertCases(manual: ManualCase[], opts: ConvertOptions = {}): ConvertResult {
  const { vocab, warnings } = loadVocab();
  const set = loadRules(opts.extraRules);
  const heals = savedHeals();
  const prefix = settings().caseIdPrefix.toUpperCase();
  const norm = (list?: string[]) => (list ?? []).map((i) => i.trim().toUpperCase()).filter(Boolean);
  // "2808", "T2808" and "TC-292" all name the same case
  const isIn = (list: string[], id: string) => list.some((w) => w === id.toUpperCase() || w === `${prefix}${id.toUpperCase()}` || w === `TC-${id.toUpperCase()}`);
  const want = norm(opts.ids);
  const drop = norm(opts.excludeIds);
  const picked = manual.filter((m) => (!want.length || isIn(want, m.id)) && !isIn(drop, m.id));

  const cases = picked.map((mc) => {
    const c = assembleCase(mc, set, vocab, opts.gameId);
    applyHeals(c, heals);
    const override = opts.overrides?.[c.testCaseId] ?? opts.overrides?.[c.manualId];
    if (override) {
      c.rows = override.map((r, i) => ({ Enabled: 1, Screenshot: 0, OnFail: r.Action === 'Assert' ? 'Continue' : 'Stop', ...r, TestCaseID: c.testCaseId, StepID: i + 1 }));
      c.notes = c.notes.filter((n) => n.kind === 'info');
      c.notes.push({ kind: 'info', phrase: '', message: 'Rows supplied by reviewer (override)' });
      c.status = 'AUTO';
    }
    if (c.rows.length) {
      for (const p of validateRows(c.rows, vocab, c.gameId)) c.notes.push({ kind: 'invalid', phrase: `step ${p.stepId}`, message: p.message });
      if (c.notes.some((n) => n.kind === 'invalid') && c.status === 'AUTO') c.status = 'PARTIAL';
    }
    estimate(c);
    return c;
  });
  return { cases, warnings, vocabHash: vocab.contentHash };
}

/**
 * Run-time estimate: game open (~1 min) + spins x secondsPerSpin. SpinMany = its count; SpinUntil = its max for rare targets, ~30 otherwise
 * (worst case: that is how long it may take); StartAutoplay = its count; BuyBonus ~ 2 min.
 */
function estimate(c: ConvertedCase) {
  const s = settings();
  let spins = 0;
  let extraMin = 1;
  for (const r of c.rows) {
    const a = String(r.Action ?? '').toLowerCase();
    const n = Number(String(r.Text ?? '').split('@')[0]);
    if (a === 'spin') spins += 1;
    else if (a === 'spinmany' || a === 'startautoplay') spins += Number.isFinite(n) ? n : 10;
    else if (a === 'spinuntil') {
      // rare targets (the feature, every symbol, a given line ...) may need the whole budget; common ones come within ~30 spins
      const max = Number.isFinite(n) && n > 0 ? n : 200;
      const rare = /^(cover:|trigger|line:|multiplier|x\s*[<>=])|scatters?\s*(>=?\s*[3-9]|=\s*[3-9])/i.test(String(r.Target ?? '').trim());
      spins += rare ? max : Math.min(max, 30);
    }
    else if (a === 'buybonus' || a === 'replay') extraMin += 2;
  }
  c.estimatedMin = Math.ceil(extraMin + (spins * s.secondsPerSpin) / 60);
  c.long = c.estimatedMin > s.longCaseMinutes;
  if (c.long) {
    c.tags = [c.tags, 'long'].filter(Boolean).join(', ');
    c.notes.push({ kind: 'info', phrase: '', message: `Long case: up to ~${c.estimatedMin} min. Written switched OFF - set TestCases > Enabled = 1 to run it (its time limit is raised automatically)` });
  }
}

/** Cases that can go into the workbook: AUTO (or PARTIAL when asked), with rows and no invalid row. */
export const writable = (c: ConvertedCase, includePartial = false) =>
  (c.status === 'AUTO' || (includePartial && c.status === 'PARTIAL')) && c.rows.length > 0 && !c.notes.some((n) => n.kind === 'invalid');
