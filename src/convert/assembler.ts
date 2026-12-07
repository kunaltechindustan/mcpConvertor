import { gameFor, settings } from '../config.ts';
import { normalize, splitPhrases } from '../input/normalize.ts';
import type { Vocab } from '../vocab/loadVocab.ts';
import type { ConvertedCase, GameConfig, ManualCase, Note, RuleRow, StepRow } from '../types.ts';
import { matchPhrase, type Hit } from './matcher.ts';
import type { RuleSet } from './rules.ts';

const CELL_KEYS = ['Action', 'Target', 'X', 'Y', 'Key', 'Text', 'DeltaX', 'DeltaY', 'DurationMs', 'Assert', 'Value', 'Description'] as const;

class MissingValue extends Error {
  names: string[];
  constructor(names: string[]) {
    super(`needs ${names.join(' or ')}`);
    this.names = names;
  }
}

interface SimState {
  bet: number | null;
  turbo: number;
  autoplay: number | null;
  button: string | null;
  prevBet: number | null;
}

interface Built {
  row: StepRow;
  phrase: string;
}

/** Game settings visible to templates as {game.x}: config/games.yaml + the Games sheet (StartBalance). */
function gameValues(game: GameConfig | undefined, vocab: Vocab): Record<string, unknown> {
  const sheet = vocab.games?.find((g) => g.GameID === game?.gameId);
  return { ...(sheet ? { startBalance: Number(sheet.StartBalance) || sheet.StartBalance } : {}), ...(game ?? {}) };
}

function fill(template: string, hit: Hit, game: Record<string, unknown>, st: SimState): string {
  return template.replace(/\{([^{}]+)\}/g, (whole, inner: string) => {
    if (/^\d+(,\d*)?$/.test(inner)) return whole; // regex quantifier like \d{2}
    const names = inner.split('|').map((s) => s.trim());
    for (const n of names) {
      let v: unknown;
      if (n.startsWith('game.')) v = game[n.slice(5)];
      else if (n === 'prev.bet') v = st.prevBet;
      else if (n.startsWith('state.')) v = (st as unknown as Record<string, unknown>)[n.slice(6)];
      else v = hit.values[n];
      if (v !== undefined && v !== null && v !== '') return String(v);
    }
    throw new MissingValue(names);
  });
}

function condition(expr: string): boolean {
  const m = expr.match(/^(.*?)\s*(==|!=)\s*(.*)$/);
  if (!m) return true;
  const norm = (s: string) => (s.trim() !== '' && !Number.isNaN(Number(s)) ? String(Number(s)) : s.trim().toLowerCase());
  return m[2] === '==' ? norm(m[1]) === norm(m[3]) : norm(m[1]) !== norm(m[3]);
}

/** Keeps the simulated game state in step with the rows, so later checks can refer to it. */
function track(row: StepRow, st: SimState, buttons: string[]) {
  const action = String(row.Action ?? '').toLowerCase();
  const target = String(row.Target ?? '');
  const btn = buttons.find((b) => b.toLowerCase() === target.toLowerCase());
  if (action === 'selectbet') st.bet = Number(row.Text);
  if (action === 'setturbo') st.turbo = Number(row.Text);
  if (action === 'startautoplay') {
    st.autoplay = Number(row.Text);
    st.button = 'autoplay';
  }
  if (action === 'spin') st.button = 'spin';
  if (btn && ['mouseclick', 'hover', 'doubleclick', 'mousedown'].includes(action)) st.button = btn;
  if (btn && /^state$/i.test(String(row.Assert ?? ''))) st.button = btn; // "View spin button ..." then "Button shows ..."
  if (action === 'mouseclick' && btn === 'turbo') st.turbo = (st.turbo % 3) + 1;
  if (action === 'mouseclick' && (btn === 'plus' || btn === 'minus')) {
    st.prevBet = st.bet;
    st.bet = null;
  }
  if (/^bet$/i.test(String(row.Assert ?? '')) && /^\d+(\.\d+)?$/.test(String(row.Value ?? ''))) st.bet = Number(row.Value);
  if (/^turbo$/i.test(String(row.Assert ?? '')) && /^[123]$/.test(String(row.Value ?? ''))) st.turbo = Number(row.Value);
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30);

/** Converts one manual case to MainSheet rows using the phrase rules. */
export function assembleCase(mc: ManualCase, set: RuleSet, vocab: Vocab, gameOverride?: string): ConvertedCase {
  const s = settings();
  const game = gameFor(gameOverride || mc.folder);
  const gv = gameValues(game, vocab);
  const buttons = vocab.enums.gameButtons ?? [];
  const st: SimState = { bet: Number(game?.defaultBet ?? NaN) || null, turbo: 1, autoplay: null, button: null, prevBet: null };
  const notes: Note[] = [];
  const rulesUsed = new Set<string>();
  const built: Built[] = [];
  let manualAction = false;

  const emit = (hit: Hit, phrase: string) => {
    rulesUsed.add(hit.rule.id);
    if (hit.rule.kind === 'manual') {
      notes.push({ kind: 'manual', phrase, message: hit.rule.reason ?? 'Not automatable', gap: hit.rule.gap });
      return;
    }
    if (hit.rule.partial) notes.push({ kind: 'manual', phrase, message: hit.rule.partial, gap: hit.rule.gap });
    if (hit.rule.note) {
      try {
        notes.push({ kind: 'info', phrase, message: fill(hit.rule.note, hit, gv, st) });
      } catch {
        /* note only */
      }
    }
    for (const tpl of hit.rule.rows ?? []) {
      try {
        if (tpl.if && !condition(fill(tpl.if, hit, gv, st))) continue;
      } catch {
        /* unknown condition -> keep the row */
      }
      let row: StepRow;
      try {
        row = {};
        for (const k of CELL_KEYS) {
          const v = (tpl as RuleRow)[k];
          if (v !== undefined && v !== null && v !== '') row[k] = typeof v === 'string' ? fill(v, hit, gv, st) : v;
        }
      } catch (e) {
        const names = e instanceof MissingValue ? e.names : [];
        const cfg = names.find((n) => n.startsWith('game.'));
        notes.push({
          kind: 'missing-value',
          phrase,
          message: cfg ? `Needs "${cfg.slice(5)}" for ${game?.gameId ?? 'this game'} in config/games.yaml` : `Value not known at this point (${names.join(' / ')})`,
        });
        continue;
      }
      row.Rule = hit.rule.id;
      addRow(row, phrase);
      track(row, st, buttons);
    }
  };

  const addRow = (row: StepRow, phrase: string) => {
    const isCheckOnly = !row.Action && row.Assert;
    const last = built[built.length - 1];
    // a check without its own Target (turbo, BET, popup...) equals the same check on an action row with a Target
    const sameCheck = (r: StepRow) =>
      String(r.Assert ?? '').toLowerCase() === String(row.Assert ?? '').toLowerCase() &&
      (!row.Target || String(r.Target ?? '') === String(row.Target)) &&
      String(r.Value ?? '') === String(row.Value ?? '');
    if (isCheckOnly) {
      if (last && last.row.Assert && sameCheck(last.row)) return; // already checked right before
      if (last && last.row.Action && !/^(assert|opengame)$/i.test(String(last.row.Action)) && !last.row.Assert) {
        // a check about the action's own button/target merges into that row; Assert state on a target keeps its Target
        // (Target is shared by the action and its check, so only merge when they agree)
        if (!row.Target || row.Target === last.row.Target) {
          last.row.Assert = row.Assert;
          last.row.Value = row.Value ?? '';
          if (phrase !== last.phrase) last.row.Description = `${last.row.Description} → ${phrase}`;
          if (row.Rule && !String(last.row.Rule ?? '').split(',').includes(String(row.Rule))) last.row.Rule = [last.row.Rule, row.Rule].filter(Boolean).join(',');
          return;
        }
      }
      built.push({ row: { Action: 'Assert', ...row, Description: row.Description ?? phrase }, phrase });
      return;
    }
    built.push({ row: { ...row, Description: row.Description ?? phrase }, phrase });
  };

  const run = (lines: string[], kinds: Hit['rule']['kind'][], isAction: boolean) => {
    for (const line of lines) {
      for (const original of splitPhrases(line)) {
        const phrase = normalize(original, set.synonyms.typos);
        if (!phrase) continue;
        const { hits, leftover } = matchPhrase(phrase, set, kinds);
        if (isAction && hits.some((h) => h.rule.kind === 'manual')) manualAction = true;
        // context words in an expected result ("disabled during autoplay") only restate the setup
        const ordered = isAction
          ? [...hits.filter((h) => h.rule.kind === 'context'), ...hits.filter((h) => h.rule.kind !== 'context')]
          : hits.filter((h) => h.rule.kind !== 'context');
        for (const h of ordered) emit(h, original);
        if (leftover) notes.push({ kind: 'unconverted', phrase: original, message: hits.length ? `Not converted: "${leftover}"` : 'No rule matches this phrase' });
      }
    }
  };

  const actionLines = mc.steps.length ? mc.steps : [mc.title];
  run(actionLines, ['context', 'action', 'check', 'manual', 'ignore'], true);
  run(mc.expected, ['check', 'manual', 'ignore', 'context'], false);

  // Assemble final rows
  const testCaseId = `${mc.idPrefix ?? s.caseIdPrefix}${mc.id}`;
  // an OpenGame row from a rule ("set balance to $100") is not a second open: its Text (demo balance) goes into step 1
  const isOpen = (r: StepRow) => /^opengame$/i.test(String(r.Action ?? ''));
  const balance = built.map((b) => b.row).find((r) => isOpen(r) && r.Text)?.Text;
  const open: StepRow = balance
    ? { Action: 'OpenGame', Text: balance, Description: `Open the game with demo balance ${balance}`, Rule: built.find((b) => isOpen(b.row) && b.row.Text)?.row.Rule }
    : { Action: 'OpenGame', Description: 'Open the game' };
  const rows: StepRow[] = [open, ...built.filter((b) => !isOpen(b.row)).map((b) => b.row)];
  rows.forEach((r, i) => {
    const stepId = i + 1;
    const isLast = i === rows.length - 1;
    const shot = isLast || /^(popup|state)$/i.test(String(r.Assert ?? '')) ? 1 : 0;
    Object.assign(r, {
      TestCaseID: testCaseId,
      StepID: stepId,
      Screenshot: shot,
      ScreenshotName: shot ? `${String(stepId).padStart(2, '0')}-${slug(String(r.Action === 'Assert' ? r.Assert : r.Action))}.png` : '',
      Enabled: 1,
      OnFail: r.Action === 'Assert' ? 'Continue' : 'Stop',
    });
    r.Description = String(r.Description ?? '').slice(0, 200);
  });

  const realRows = rows.length - 1;
  const hasCheck = rows.some((r) => r.Assert);
  if (!mc.steps.length && !mc.expected.length && !built.length) notes.push({ kind: 'manual', phrase: mc.title, message: 'Case has no steps and no expected result' });
  if (realRows > 0 && !hasCheck) notes.push({ kind: 'unconverted', phrase: mc.title, message: 'No check (Assert) could be made for this case' });
  let status: ConvertedCase['status'];
  if (manualAction || realRows === 0) status = 'MANUAL';
  else if (notes.some((n) => n.kind !== 'info')) status = 'PARTIAL';
  else status = 'AUTO';
  if (!game) notes.push({ kind: 'missing-value', phrase: mc.folder, message: `No game in config/games.yaml matches folder "${mc.folder}"` });

  const area = mc.folder.split('>').pop()?.trim() ?? '';
  return {
    manualId: mc.id,
    testCaseId,
    title: mc.title,
    gameId: game?.gameId ?? '',
    tags: [slug(area), 'testiny'].filter(Boolean).join(', '),
    status,
    rows: status === 'MANUAL' ? [] : rows,
    notes,
    rulesUsed: [...rulesUsed],
  };
}
