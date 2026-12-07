import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { projectRoot } from '../config.ts';
import { escapeRe, normalize } from '../input/normalize.ts';
import type { Rule, RuleRow } from '../types.ts';
import { loadVocab } from '../vocab/loadVocab.ts';
import { validateRows } from '../validate/validateRows.ts';
import { loadRules } from '../convert/rules.ts';

const FILE = path.join(projectRoot, 'rules', 'learned.yaml');

export interface NewRule {
  /** exact phrase as QA wrote it (turned into a literal pattern), or ... */
  phrase?: string;
  /** ... a regex pattern with placeholders ({button}, {n}, ...) */
  pattern?: string;
  kind: Rule['kind'];
  rows?: RuleRow[];
  note?: string;
  reason?: string;
  gap?: string;
  approvedBy?: string;
}

/** Saves a QA-approved mapping to rules/learned.yaml (after checking its rows against vocab.json). */
export function saveRule(input: NewRule): { id: string; file: string } {
  const pattern = input.pattern ?? (input.phrase ? escapeRe(normalize(input.phrase)) : '');
  if (!pattern) throw new Error('Give a phrase or a pattern');
  if (['action', 'check', 'context'].includes(input.kind)) {
    if (!input.rows?.length) throw new Error(`A ${input.kind} rule needs rows`);
    const { vocab } = loadVocab();
    // placeholders can't be validated literally; check with sample values
    const sample = input.rows.map((r) => {
      const o: Record<string, unknown> = { TestCaseID: 'RULE' };
      for (const [k, v] of Object.entries(r)) if (k !== 'if') o[k] = typeof v === 'string' ? v.replace(/\{[^}]*button[^}]*\}/g, 'spin').replace(/\{[^}]*\}/g, '1') : v;
      if (!o.Action) o.Action = 'Assert';
      return o;
    });
    const problems = validateRows([{ TestCaseID: 'RULE', Action: 'OpenGame' }, ...sample], vocab);
    if (problems.length) throw new Error(`Rule rows are not valid for GameTest:\n- ${problems.map((p) => p.message).join('\n- ')}`);
  }
  if (input.kind === 'manual' && !input.reason) throw new Error('A manual rule needs a reason');

  const doc = fs.existsSync(FILE) ? ((YAML.parse(fs.readFileSync(FILE, 'utf8')) ?? {}) as { rules?: Rule[] }) : {};
  const rules = doc.rules ?? [];
  const id = `learned-${String(rules.length + 1).padStart(3, '0')}`;
  const rule: Rule & { addedAt: string; approvedBy?: string } = {
    id,
    kind: input.kind,
    match: [pattern],
    ...(input.rows ? { rows: input.rows } : {}),
    ...(input.note ? { note: input.note } : {}),
    ...(input.reason ? { reason: input.reason } : {}),
    ...(input.gap ? { gap: input.gap } : {}),
    priority: 10, // QA-approved wording beats the generic rules (phrases.yaml uses 0-7)
    addedAt: new Date().toISOString(),
    ...(input.approvedBy ? { approvedBy: input.approvedBy } : {}),
  };
  // compile it BEFORE saving: a bad pattern in learned.yaml would stop every conversion
  try {
    loadRules([rule]);
  } catch (e) {
    throw new Error(`Not saved - the pattern does not work: ${(e as Error).message.replace(/^.*?: bad pattern/, 'bad pattern')}`);
  }
  rules.push(rule);
  const header = '# QA-approved phrase rules (added by save_rule / the CLI). Same format as phrases.yaml.\n';
  fs.writeFileSync(FILE, header + YAML.stringify({ rules }));
  return { id, file: FILE };
}
