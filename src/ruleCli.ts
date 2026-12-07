/**
 * Add and try phrase rules without editing YAML by hand.
 *
 *   npm run rule -- test "Spin/autoplay disabled"                       what this phrase becomes now (rows + notes)
 *   npm run rule -- test "low balance message shown" --game "Sol Reactor"
 *
 *   npm run rule -- add "set balance to $100" --row "Action=OpenGame, Text={n}"
 *   npm run rule -- add "bet blocked" --row "Assert=state, Target=plus, Value=disabled" --row "Assert=state, Target=minus, Value=disabled"
 *   npm run rule -- add "music is off" --manual "Sound cannot be checked by GameTest"
 *   npm run rule -- add --pattern "(click|tap) (the )?{button} twice" --row "Action=DoubleClick, Target={button}"
 *
 *   npm run rule -- list [word]          rules whose phrases contain the word (all files)
 *   npm run rule -- remove learned-003   remove a rule you added (rules/learned.yaml only)
 *
 * Phrase: written as in Testiny; numbers in it become {n} (so "$100" also matches "$250") unless --exact.
 * Rows:   "Column=value, Column=value" with the MainSheet column names (Action, Target, Text, Assert, Value, DurationMs ...).
 *         {n} = the number in the phrase, {button} = the game button in the phrase, {game.x} = config/games.yaml.
 *         Only Assert/Value (no Action) = a check: it is added to the previous action row.
 * Saved in rules/learned.yaml (checked against GameTest's vocab first). The next `npm run testiny -- update "<folder>"`
 * converts the cases that were PARTIAL / MANUAL again with it.
 */
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { projectRoot } from './config.ts';
import { convertCases } from './convert/index.ts';
import { loadRules } from './convert/rules.ts';
import { escapeRe, normalize } from './input/normalize.ts';
import { saveRule } from './learn/ruleStore.ts';
import type { Rule, RuleRow } from './types.ts';

const argv = process.argv.slice(2);
const [cmd, ...rest] = argv;
const VALUE_FLAGS = ['--row', '--manual', '--pattern', '--game', '--note', '--gap', '--kind'];
const opts = (name: string) => argv.flatMap((a, i) => (a === `--${name}` && argv[i + 1] !== undefined ? [argv[i + 1]] : []));
const opt = (name: string) => opts(name)[0];
const flag = (name: string) => argv.includes(`--${name}`);
const positional = rest.filter((a, i) => !a.startsWith('--') && !VALUE_FLAGS.includes(rest[i - 1]));

/** "Action=SelectBet, Text={n}, Assert=BET, Value={n}" -> row */
function parseRow(s: string): RuleRow {
  const row: Record<string, string> = {};
  for (const part of s.split(/,(?![^{]*\})/)) {
    const m = part.match(/^\s*([A-Za-z]+)\s*=\s*(.*?)\s*$/);
    if (!m) throw new Error(`Row part "${part.trim()}" is not Column=value (e.g. "Action=SelectBet, Text={n}")`);
    const col = ['Action', 'Target', 'X', 'Y', 'Key', 'Text', 'DeltaX', 'DeltaY', 'DurationMs', 'Assert', 'Value', 'Description'].find((c) => c.toLowerCase() === m[1].toLowerCase());
    if (!col) throw new Error(`Unknown column "${m[1]}" - use Action, Target, Text, Assert, Value, DurationMs, X, Y, Key, DeltaX, DeltaY`);
    row[col] = m[2];
  }
  return row as RuleRow;
}

/** Testiny wording -> pattern: literal text, numbers -> {n}, {n2}, {n3} ... (in order), "$" optional. */
export function phrasePattern(phrase: string, exact = false): string {
  let p = escapeRe(normalize(phrase));
  if (exact) return p;
  let i = 0;
  return p.replace(/\\\$/g, '\\$?').replace(/\d+(?:,\d{3})*(?:\\\.\d+)?/g, () => (++i === 1 ? '{n}' : `{n${i}}`));
}

/** What one phrase converts to, as a step and as an expected result. */
function test(phrase: string, game: string) {
  const mc = (steps: string[], expected: string[]) => ({ id: '1', title: phrase, folder: game, precondition: '', steps, expected, idPrefix: 'TEST-' });
  for (const [label, c] of [
    ['As a step', mc([phrase], [])],
    ['As an expected result', mc(['open the game'], [phrase])],
  ] as const) {
    const out = convertCases([c]).cases[0];
    console.log(`\n${label}:  ${out.status}`);
    const rows = out.rows.slice(1); // after OpenGame
    for (const r of rows) console.log(`  ${[r.Action, r.Target, r.Text && `Text ${r.Text}`, r.Assert && `Assert ${r.Assert}`, r.Value !== undefined && r.Value !== '' && `Value ${r.Value}`].filter(Boolean).join(' | ')}   (rule ${r.Rule})`);
    for (const n of out.notes) console.log(`  - ${n.kind}: ${n.message}`);
  }
}

const LEARNED = path.join(projectRoot, 'rules', 'learned.yaml');

function main() {
  const game = opt('game') ?? 'Sol Reactor';
  if (cmd === 'test') {
    if (!positional[0]) throw new Error('npm run rule -- test "<phrase>"');
    return test(positional[0], game);
  }
  if (cmd === 'add') {
    if (positional[0] && /(\/usr\/bin\/|\/bin\/(ba|z)?sh|bash\.exe)/.test(positional[0]))
      throw new Error("Your shell replaced the \"$\" amounts (\"$0\" became the shell's name). Put the phrase in 'single quotes' and run it again.");
    const pattern = opt('pattern') ?? (positional[0] ? phrasePattern(positional[0], flag('exact')) : undefined);
    if (!pattern) throw new Error('npm run rule -- add "<phrase>" --row "Action=..., Text=..."   (or --manual "<reason>")');
    const manual = opt('manual');
    const rows = opts('row').map(parseRow);
    if (!manual && !rows.length) throw new Error('Give --row "Column=value, ..." (repeat for more rows) or --manual "<reason>"');
    const kind = (opt('kind') as Rule['kind']) ?? (manual ? 'manual' : rows.some((r) => r.Action) ? 'action' : 'check');
    const r = saveRule({ pattern, kind, rows: manual ? undefined : rows, reason: manual, gap: opt('gap'), note: opt('note'), approvedBy: 'cli' });
    console.log(`Saved ${r.id} (${kind}) in ${r.file}\n  match: ${pattern}`);
    if (positional[0]) test(positional[0], game);
    console.log(`\nUse it: npm run testiny -- update "<folder>"   (PARTIAL / MANUAL cases are converted again)`);
    return;
  }
  if (cmd === 'list') {
    const word = (positional[0] ?? '').toLowerCase();
    for (const r of loadRules().rules)
      if (!word || r.id.includes(word) || (r.match ?? []).some((m) => m.toLowerCase().includes(word)))
        console.log(`${r.id.padEnd(28)} ${r.kind.padEnd(7)} ${String(r.source).replace('rules/', '').padEnd(18)} ${(r.match ?? [])[0]?.slice(0, 90)}`);
    return;
  }
  if (cmd === 'remove') {
    const id = positional[0];
    if (!id || !fs.existsSync(LEARNED)) throw new Error('npm run rule -- remove <id>   (only rules in rules/learned.yaml)');
    const doc = YAML.parse(fs.readFileSync(LEARNED, 'utf8')) as { rules: Rule[] };
    const left = doc.rules.filter((r) => r.id !== id);
    if (left.length === doc.rules.length) throw new Error(`${id} is not in rules/learned.yaml (rules in phrases.yaml are edited in the file)`);
    fs.writeFileSync(LEARNED, `# QA-approved phrase rules (added by save_rule / the CLI). Same format as phrases.yaml.\n${YAML.stringify({ rules: left })}`);
    return console.log(`Removed ${id}`);
  }
  console.log(fs.readFileSync(import.meta.filename, 'utf8').split('*/')[0].replace(/^\/\*\*?|^ \* ?/gm, ''));
}

try {
  main();
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
}
