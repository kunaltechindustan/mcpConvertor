import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convertCases } from '../src/convert/index.ts';
import type { ManualCase } from '../src/types.ts';

process.env.MCPTC_NO_AI = '1';

// TC-280 (Last One Standing) as written in Testiny
const tc280: ManualCase = {
  id: '280',
  idPrefix: 'TC-',
  title: 'Verify all royal & premium paying symbols and the scatter symbol are recognized',
  folder: 'Base Game',
  precondition: '',
  steps: ['Load a board containing the available symbol codes', 'Observe each symbol on the reels'],
  expected: ['All 13 paying symbols (9, 10, J, Q, K, A, HS, BT, HT, WH, RV, BD, GD) and SC are rendered as their corresponding symbols'],
};
const compact = (c: { rows: Record<string, unknown>[] }) => c.rows.map((r) => [r.Action ?? '', r.Target ?? '', r.Text ?? '', r.Assert ?? ''].join('|'));

test('symbol coverage case: SpinUntil symbols + Assert symbolsSeen, AUTO for a game with win rules', () => {
  const c = convertCases([tc280], { gameId: 'LAST_MAN_STANDING' }).cases[0];
  assert.equal(c.status, 'AUTO', JSON.stringify(c.notes));
  assert.deepEqual(compact(c)[0], 'OpenGame|||');
  assert.ok(compact(c).slice(1).every((r) => r === 'SpinUntil|symbols|60|symbolsSeen'), compact(c).join('\n'));
});

test('symbol coverage on a game without Paytable + GameRules stays PARTIAL with "add them first"', () => {
  const c = convertCases([tc280], { gameId: 'SOL_REACTOR_BETA' }).cases[0];
  assert.equal(c.status, 'PARTIAL');
  assert.ok(c.notes.some((n) => /Paytable \+ GameRules/.test(n.message)), JSON.stringify(c.notes));
});
