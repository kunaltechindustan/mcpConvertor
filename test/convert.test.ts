import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { projectRoot } from '../src/config.ts';
import { convertCases } from '../src/convert/index.ts';
import { readTestiny } from '../src/input/testinyReader.ts';
import { normalize, splitPhrases } from '../src/input/normalize.ts';
import type { ConvertedCase, StepRow } from '../src/types.ts';
import { loadVocab } from '../src/vocab/loadVocab.ts';
import { validateRows } from '../src/validate/validateRows.ts';

const SAMPLE = path.join(projectRoot, 'samples', 'testiny-sol-reactor-control-panel.xlsx');
const manual = await readTestiny(SAMPLE);
const { cases } = convertCases(manual);
const byId = (id: string) => cases.find((c) => c.manualId === id) as ConvertedCase;
const compact = (rows: StepRow[]) => rows.map((r) => [r.Action, r.Target ?? '', r.Text ?? '', r.Assert ?? '', r.Value ?? ''].join('|'));

test('reads all 57 Testiny cases', () => {
  assert.equal(manual.length, 57);
  assert.deepEqual(byId('4391') && manual.find((m) => m.id === '4391')!.steps, ['Click on hamburger option', 'check the cross icon on it.']);
});

test('normalize: dashes, typos, e.g. examples', () => {
  assert.equal(normalize('Tap – button once'), 'tap - button once');
  assert.equal(normalize('Select autoplay count (e.g. 10, 25) from popup'), 'select autoplay count from popup');
  assert.equal(normalize('need to refersh the page', { refersh: 'refresh' }), 'need to refresh the page');
  assert.deepEqual(splitPhrases('Spin completes — button returns to normal'), ['Spin completes', 'button returns to normal']);
});

test('hamburger changes to cross', () => {
  assert.equal(byId('4391').status, 'AUTO');
  assert.deepEqual(compact(byId('4391').rows), ['OpenGame||||', 'MouseClick|menu||state|not:menu']);
});

test('turbo 2 -> fastest sets turbo first and checks level 3', () => {
  assert.deepEqual(compact(byId('2836').rows), ['OpenGame||||', 'SetTurbo||2||', 'MouseClick|turbo||turbo|3']);
});

test('bet + / - use relative checks, never invented amounts', () => {
  assert.deepEqual(compact(byId('2828').rows), ['OpenGame||||', 'MouseClick|plus||BET|>1']);
  assert.deepEqual(compact(byId('2829').rows), ['OpenGame||||', 'SelectBet||2||', 'MouseClick|minus||BET|<2']);
});

test('min bet uses games.yaml minBet; a game without it stays PARTIAL with a clear note', () => {
  const c = byId('2830');
  assert.equal(c.status, 'AUTO'); // Sol Reactor minBet 0.01 (TC-325)
  assert.ok(c.rows.some((r) => r.Action === 'SelectBet' && r.Text === '0.01'));
  const [g] = convertCases(manual.filter((m) => m.id === '2830'), { gameId: 'GOLDEN_BOOT_ALPHA' }).cases; // minBet: null
  assert.equal(g.status, 'PARTIAL');
  assert.ok(g.notes.some((n) => n.kind === 'missing-value' && /minBet/.test(n.message)));
});

test('autoplay-disabled cases stay PARTIAL with the GameTest gap (pilot run finding)', () => {
  for (const id of ['2852', '2855', '2856']) {
    const c = byId(id);
    assert.equal(c.status, 'PARTIAL', id);
    assert.ok(c.notes.some((n) => n.gap && /autoplay/i.test(n.gap)), id);
    assert.equal(c.rows[1].Action, 'StartAutoplay', id);
  }
  assert.equal(byId('2848').status, 'PARTIAL'); // plain "Tap autoplay button" is unaffected
  assert.equal(byId('2848').rows[1].Target, 'autoplay');
});

test('sound cases are MANUAL with a GameTest gap', () => {
  const c = byId('2810');
  assert.equal(c.status, 'MANUAL');
  assert.equal(c.rows.length, 0);
  assert.ok(c.notes.some((n) => n.gap));
});

test('every AUTO case passes vocab validation and starts with OpenGame', () => {
  const { vocab } = loadVocab();
  const auto = cases.filter((c) => c.status === 'AUTO');
  assert.ok(auto.length >= 26, `only ${auto.length} AUTO`);
  for (const c of auto) {
    assert.equal(c.rows[0].Action, 'OpenGame');
    assert.deepEqual(validateRows(c.rows, vocab), [], c.testCaseId);
  }
});

test('validator catches bad rows', () => {
  const { vocab } = loadVocab();
  const problems = validateRows(
    [
      { TestCaseID: 'X', StepID: 1, Action: 'OpenGame' },
      { TestCaseID: 'X', StepID: 2, Action: 'Clickity', Target: 'spin' },
      { TestCaseID: 'X', StepID: 3, Action: 'Assert', Assert: 'popup', Value: 'SHOP' },
      { TestCaseID: 'X', StepID: 4, Action: 'PlayWindow', Target: 'Huge' },
      { TestCaseID: 'X', StepID: 5, Action: 'MouseClick', Target: 'nowhere' },
      { TestCaseID: 'X', StepID: 6, Action: 'Assert', Assert: 'playWindow', Value: 'Fullscreen + Sidebar' },
    ],
    vocab,
  );
  const msgs = problems.map((p) => `${p.stepId}: ${p.message}`).join('\n');
  assert.match(msgs, /2: unknown Action "Clickity"/);
  assert.match(msgs, /3: Assert popup/);
  assert.match(msgs, /4: PlayWindow/);
  assert.match(msgs, /5: Target "nowhere"/);
  assert.doesNotMatch(msgs, /^6:/m);
});

test('convert_text style input: play window phrases', () => {
  const { cases: [c] } = convertCases(
    [{ id: '1', title: 'x', folder: 'SOL_REACTOR_BETA', precondition: '', steps: ['Open game in fullscreen', 'Show bets sidebar', 'Exit fullscreen'], expected: [] }],
    { gameId: 'SOL_REACTOR_BETA' },
  );
  assert.deepEqual(compact(c.rows), ['OpenGame||||', 'PlayWindow|Fullscreen||playWindow|Fullscreen', 'PlayWindow|Sidebar||playWindow|Sidebar', 'PlayWindow|Normal||playWindow|Normal']);
});
