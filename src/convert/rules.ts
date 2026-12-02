import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { projectRoot } from '../config.ts';
import { escapeRe } from '../input/normalize.ts';
import type { Rule } from '../types.ts';

export interface Synonyms {
  buttons: Record<string, string[]>;
  popups: Record<string, string[]>;
  speeds: Record<string, string[]>;
  screens?: Record<string, string[]>;
  typos: Record<string, string>;
  filler: string[];
}

export interface CompiledRule extends Rule {
  regexes: RegExp[];
}

export interface RuleSet {
  rules: CompiledRule[];
  synonyms: Synonyms;
  /** placeholder type -> lowercase synonym -> canonical name */
  lookup: Record<string, Map<string, string>>;
}

// ai-candidates.yaml: rules the AI proposed that converted a case; they move to learned.yaml once their steps pass in a run
export const RULE_FILES = ['rules/phrases.yaml', 'rules/learned.yaml', 'rules/ai-candidates.yaml'];
const PLACEHOLDER = /\{([a-z]+)(\d?)\}/g;

function alternation(words: string[]): string {
  const sorted = [...new Set(words.map((w) => w.toLowerCase()))].sort((a, b) => b.length - a.length);
  return sorted.map(escapeRe).join('|');
}

/** Loads synonyms + phrase rules (+ QA-approved learned rules) and compiles the placeholders. Read on every call. */
export function loadRules(extra: Rule[] = []): RuleSet {
  const synonyms = YAML.parse(fs.readFileSync(path.join(projectRoot, 'rules/synonyms.yaml'), 'utf8')) as Synonyms;
  const types: Record<string, Record<string, string[]>> = { button: synonyms.buttons, popup: synonyms.popups, speed: synonyms.speeds, screen: synonyms.screens ?? {} };
  const lookup: Record<string, Map<string, string>> = {};
  const alt: Record<string, string> = { n: '\\d+(?:\\.\\d+)?' };
  for (const [type, table] of Object.entries(types)) {
    lookup[type] = new Map();
    for (const [canonical, words] of Object.entries(table)) for (const w of [canonical, ...words]) lookup[type].set(w.toLowerCase(), canonical);
    alt[type] = alternation([...lookup[type].keys()]);
  }

  const rules: CompiledRule[] = [];
  const sources: [string, Rule[]][] = RULE_FILES.filter((f) => fs.existsSync(path.join(projectRoot, f))).map((f) => [
    f,
    ((YAML.parse(fs.readFileSync(path.join(projectRoot, f), 'utf8')) ?? {}) as { rules?: Rule[] }).rules ?? [],
  ]);
  if (extra.length) sources.push(['(proposed, not saved)', extra]);
  for (const [file, list] of sources) {
    for (const r of list) {
      const regexes = (r.match ?? []).map((m) => {
        const src = m.replace(PLACEHOLDER, (whole, type: string, n: string) => {
          if (!alt[type]) return whole;
          return `(?<![\\w-])(?<${type}${n || ''}>${alt[type]})(?![\\w-])`;
        });
        try {
          return new RegExp(src, 'i');
        } catch (e) {
          throw new Error(`${file} rule "${r.id}": bad pattern "${m}": ${(e as Error).message}`);
        }
      });
      rules.push({ ...r, regexes, source: file });
    }
  }
  return { rules, synonyms, lookup };
}
