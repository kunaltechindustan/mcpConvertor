import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convertCases } from '../src/convert/index.ts';
import { assertSafe } from '../src/heal/healer.ts';
import { contentHash, richLines, stepTable, toManualCase, type TestinyCase } from '../src/testiny/client.ts';
import type { ManualCase } from '../src/types.ts';

// Shape of a real Testiny case (STEPS template, Slate rich text) as the API returned it on 2026-12-01
const slate = (o: unknown) => JSON.stringify({ t: 'slate', v: 1, c: [o] });
const p = (text: string) => ({ t: 'p', children: [{ text }] });
const STEPS_CASE: TestinyCase = {
  id: 278,
  title: 'Verify the base game renders a 5x4 grid with 20 symbol positions',
  project_id: 1,
  template: 'STEPS',
  precondition_text: slate(p('Game is loaded in base-game mode.')),
  content_text: slate({
    t: 't',
    columns: 2,
    children: [
      { t: 'tr', children: [{ t: 'td', children: [p('Open the game.')] }, { t: 'td', children: [p('The board contains exactly 5 reels and 4 rows (20 positions); no cell is missing, duplicated, or overlapping.')] }] },
      { t: 'tr', children: [{ t: 'td', children: [p('Observe the reel grid.')] }, { t: 'td', children: [p('')] }] },
    ],
  }),
  modified_at: '2026-11-30T11:46:08.945Z',
  _etag: 'x',
};

test('Testiny STEPS case (Slate table) -> manual case', () => {
  const mc = toManualCase(STEPS_CASE, '🤠 Last One Standing > Base Game');
  assert.deepEqual(mc.steps, ['Open the game.', 'Observe the reel grid.']);
  assert.deepEqual(mc.expected, ['The board contains exactly 5 reels and 4 rows (20 positions); no cell is missing, duplicated, or overlapping.']);
  assert.equal(mc.precondition, 'Game is loaded in base-game mode.');
  assert.equal(stepTable(STEPS_CASE.content_text).length, 2);
  assert.deepEqual(richLines('<!--markdown-->\nline one\n\nline two'), ['line one', 'line two']);
});

test('content fingerprint changes only when the text changes', () => {
  const a = toManualCase(STEPS_CASE, 'F');
  const b = toManualCase({ ...STEPS_CASE, modified_at: '2027-01-01T00:00:00Z', _etag: 'y' }, 'F');
  assert.equal(contentHash(a), contentHash(b));
  const c = toManualCase({ ...STEPS_CASE, title: 'Something else' }, 'F');
  assert.notEqual(contentHash(a), contentHash(c));
});

test('Testiny cases are named like the Testiny UI (TC-278) and convert with the rules', () => {
  const mc = { ...toManualCase(STEPS_CASE, '🤠 Last One Standing > Base Game'), idPrefix: 'TC-' };
  const [c] = convertCases([mc]).cases;
  assert.equal(c.testCaseId, 'TC-278');
  assert.equal(c.gameId, 'LAST_MAN_STANDING');
  assert.equal(c.status, 'AUTO');
  assert.ok(c.rows.every((r) => r.Rule !== undefined || r.Action === 'OpenGame'), 'every converted row names its rule');
});

test('heals may change HOW a step acts, never WHAT is checked', () => {
  assert.doesNotThrow(() => assertSafe({ by: 'local', what: 'more time', set: { DurationMs: 300000 } }));
  assert.doesNotThrow(() => assertSafe({ by: 'local', what: 'wait', before: { Action: 'WaitIdle', DurationMs: 60000 } }));
  assert.throws(() => assertSafe({ by: 'ai', what: 'x', set: { Value: '0' } as never }), /Value/);
  assert.throws(() => assertSafe({ by: 'ai', what: 'x', set: { Text: '5' } as never }), /Text/);
  assert.throws(() => assertSafe({ by: 'ai', what: 'x', before: { Action: 'Assert', Assert: 'BET', Value: '1' } }), /Assert/);
  assert.throws(() => assertSafe({ by: 'ai', what: 'x', before: { Action: 'MouseClick', Target: 'spin' } }), /only Wait/);
});

const lms = (id: string, steps: string[], expected: string[] = []): ManualCase => ({ id, title: steps[0], folder: 'Last One Standing > Base Game', precondition: '', steps, expected, idPrefix: 'TC-' });

test('long cases are marked (written switched off); common SpinUntil targets are not long', () => {
  const { cases } = convertCases([
    lms('1', ['For each symbol force exactly 3 positions on one eligible line.'], ['Each pay matches p4 3OAK column, multiplied by total bet.']),
    lms('2', ['Force exactly 2 scatters and finish round.'], ['No shooting draw starts.']),
  ]);
  assert.equal(cases[0].long, true);
  assert.ok((cases[0].estimatedMin ?? 0) > 10);
  assert.match(cases[0].tags, /long/);
  assert.equal(cases[1].long, false);
});

test('random pattern check: autoplay N and observe -> autoplay + every round checked', () => {
  const [c] = convertCases([lms('3', ['Set autoplay till 70 and observe which pattern is caught'])]).cases;
  assert.equal(c.status, 'AUTO', c.notes.map((n) => n.message).join('; '));
  const rows = c.rows.map((r) => [r.Action, r.Text ?? '', r.Assert ?? '', r.Value ?? ''].join('|'));
  assert.deepEqual(rows.slice(1), ['StartAutoplay|70|autoplayCounter|>0', 'WaitIdle||winRules|all']);
});
