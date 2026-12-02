/** Text clean-up shared by the reader and the matcher. */

/** Splits a cell into lines: drops empty lines, "- " bullets, "1." / "[1]" step numbers and "@qa"-style tags. */
export function cleanLines(cell: string): string[] {
  return cell
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*[-*•]\s+/, '').replace(/^\s*\d+[.)]\s+/, '').replace(/^\s*\[\d+\]\s*/, '').trim())
    .filter((l) => l && !/^@\w+$/.test(l));
}

/** Splits one line into phrases at ";", spaced em dashes ("Spin completes — button returns") and ">>" ("Open Game>> Wait>> Spin"). */
export function splitPhrases(line: string): string[] {
  return line
    .split(/;|\s—\s|>>/)
    .map((p) => p.trim().replace(/[.!]+$/, '').trim())
    .filter(Boolean);
}

/** Lower-case, unify dashes/spaces, fix known typos, drop "(e.g. ...)" examples. */
export function normalize(phrase: string, typos: Record<string, string> = {}): string {
  let s = phrase
    .toLowerCase()
    .replace(/[–−]/g, '-') // en dash / minus sign = the "-" button
    .replace(/\(\s*e\.g\.[^)]*\)/g, ' ')
    .replace(/\be\.g\..*$/g, ' ')
    .replace(/[“”"]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  for (const [bad, good] of Object.entries(typos)) s = s.replace(new RegExp(`(?<![\\w/])${escapeRe(bad.toLowerCase())}(?![\\w/])`, 'g'), good);
  return s.replace(/[.!]+$/, '').trim();
}

export const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
