import { escapeRe } from '../input/normalize.ts';
import type { CompiledRule, RuleSet } from './rules.ts';

export interface Hit {
  rule: CompiledRule;
  start: number;
  end: number;
  /** placeholder values, canonical (e.g. button: "menu", speed: "3") */
  values: Record<string, string>;
}

export interface MatchResult {
  hits: Hit[];
  /** words not covered by any rule (after removing filler), '' when everything was understood */
  leftover: string;
}

const MASK = '\n'; // "." in patterns never crosses a newline, so masked text can't be matched twice

/**
 * Finds rule hits in one normalized phrase: repeatedly takes the best hit (priority, then longest),
 * masks it, and continues, so "turbo visible and the speed should be at 1" gives two hits.
 */
export function matchPhrase(phrase: string, set: RuleSet, kinds: CompiledRule['kind'][]): MatchResult {
  let text = phrase;
  const hits: Hit[] = [];
  const rules = set.rules.filter((r) => kinds.includes(r.kind));
  for (;;) {
    let best: Hit | undefined;
    for (const rule of rules) {
      for (const re of rule.regexes) {
        const m = re.exec(text);
        if (!m || !m[0].trim()) continue;
        const hit: Hit = { rule, start: m.index, end: m.index + m[0].length, values: {} };
        for (const [k, v] of Object.entries(m.groups ?? {})) {
          if (v === undefined) continue;
          const type = k.replace(/\d$/, '');
          hit.values[k] = set.lookup[type]?.get(v.toLowerCase()) ?? v;
        }
        const better =
          !best ||
          (rule.priority ?? 0) > (best.rule.priority ?? 0) ||
          ((rule.priority ?? 0) === (best.rule.priority ?? 0) && hit.end - hit.start > best.end - best.start);
        if (better) best = hit;
      }
    }
    if (!best) break;
    hits.push(best);
    text = text.slice(0, best.start) + MASK.repeat(best.end - best.start) + text.slice(best.end);
  }
  hits.sort((a, b) => a.start - b.start);
  return { hits, leftover: leftoverWords(text, set.synonyms.filler) };
}

function leftoverWords(masked: string, filler: string[]): string {
  const parts = masked.split(MASK).map((p) => p.trim()).filter(Boolean);
  const fill = [...filler].sort((a, b) => b.length - a.length).map((f) => new RegExp(`(?<![\\w])${escapeRe(f)}(?![\\w])`, 'gi'));
  const meaningful = parts
    .map((p) => {
      let s = p;
      for (const re of fill) s = s.replace(re, ' ');
      return s.replace(/[^\p{L}\p{N}$+\-≡]+/gu, ' ').trim();
    })
    .filter((s) => s.split(/\s+/).some((w) => w.length >= 3 || /^\d/.test(w)));
  return meaningful.join(' … ');
}
