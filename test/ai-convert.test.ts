import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { projectRoot } from '../src/config.ts';
import { aiConvert, inventedNumbers, promoteProven, readCandidates } from '../src/ai/convertAi.ts';
import { setClaudeTransport, type ClaudeRequest } from '../src/ai/claude.ts';
import { convertCases } from '../src/convert/index.ts';
import type { ManualCase } from '../src/types.ts';

process.env.MCPTC_NO_AI = '1'; // never the real API, even when a key is set on this PC

// the tests write the real rule files: keep and restore them
const FILES = ['ai-candidates.yaml', 'learned.yaml'].map((f) => path.join(projectRoot, 'rules', f));
const saved = new Map<string, string | undefined>();
before(() => {
  for (const f of FILES) {
    saved.set(f, fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : undefined);
    if (fs.existsSync(f)) fs.rmSync(f);
  }
});
after(() => {
  setClaudeTransport(undefined);
  for (const f of FILES) {
    const v = saved.get(f);
    if (v === undefined) fs.rmSync(f, { force: true });
    else fs.writeFileSync(f, v);
  }
});

const LMS = 'Last One Standing > Base Game';
const launchCase: ManualCase = {
  id: '9001',
  idPrefix: 'TC-',
  title: 'Verify the launch lever starts a round',
  folder: LMS,
  precondition: '',
  steps: ['Pull the launch lever'],
  expected: ['Lever glows 3 times'],
};

/** A fake Claude that answers with fixed mappings and records what it was asked. */
function fakeClaude(mappings: unknown[]) {
  const asked: ClaudeRequest[] = [];
  setClaudeTransport(async (req) => {
    asked.push(req);
    return `Here you go:\n${JSON.stringify({ mappings })}`;
  });
  return asked;
}

test('rules first: nothing goes to the AI when the folder is above the threshold', async () => {
  const asked = fakeClaude([]);
  const cases = convertCases([launchCase]).cases.map((c) => ({ ...c, status: 'AUTO' as const }));
  const r = await aiConvert([launchCase], cases);
  assert.equal(r.ai.wanted, false);
  assert.equal(asked.length, 0);
});

test('below the threshold the AI converts the case, and its rules become local candidate rules', async () => {
  const asked = fakeClaude([
    { phrase: 'Pull the launch lever', kind: 'action', rows: [{ Action: 'MouseClick', Target: 'spin' }] },
    { phrase: 'Lever glows 3 times', kind: 'check', rows: [{ Assert: 'played', Value: '>=1' }] },
  ]);
  const first = convertCases([launchCase]).cases;
  assert.notEqual(first[0].status, 'AUTO', 'the local rules do not know this wording');
  const r = await aiConvert([launchCase], first);
  assert.equal(r.ai.ran, true);
  assert.deepEqual(r.ai.converted, ['TC-9001']);
  const c = r.cases[0];
  assert.equal(c.status, 'AUTO');
  assert.match(c.tags, /\bai\b/);
  assert.ok(c.rows.some((x) => String(x.Rule).startsWith('ai-')), 'rows name the AI rule that made them');
  assert.match(asked[0].system, /NEVER invent expected values/);
  assert.match(asked[0].user, /Pull the launch lever/);
  // learned: the next conversion needs no AI
  assert.equal(readCandidates().length, 2);
  const again = convertCases([launchCase]).cases[0];
  assert.equal(again.status, 'AUTO', 'converted by the local candidate rules alone');
});

test('an invented expected value is refused (the case stays unconverted)', async () => {
  const other: ManualCase = { ...launchCase, id: '9002', steps: ['Open the hangar door'], expected: ['Door opens fully'] };
  fakeClaude([
    { phrase: 'Open the hangar door', kind: 'action', rows: [{ Action: 'MouseClick', Target: 'menu' }] },
    { phrase: 'Door opens fully', kind: 'check', rows: [{ Assert: 'BALANCE', Value: '995' }] },
  ]);
  const r = await aiConvert([other], convertCases([other]).cases);
  assert.deepEqual(r.ai.converted, []);
  assert.match(r.ai.stillOpen[0].why, /invented expected value/);
  assert.deepEqual(inventedNumbers([{ Assert: 'BET', Value: '{game.defaultBet}' }, { Assert: 'WIN', Value: '>0' }], 'no numbers here'), []);
});

test('without a key nothing is called: the cases are listed as the AI queue', async () => {
  setClaudeTransport(undefined);
  const other: ManualCase = { ...launchCase, id: '9003', steps: ['Wave at the astronaut'], expected: ['Astronaut waves back'] };
  const r = await aiConvert([other], convertCases([other]).cases);
  assert.equal(r.ai.wanted, true);
  assert.equal(r.ai.ran, false);
  assert.deepEqual(r.ai.queue, ['TC-9003']);
  assert.match(r.ai.why, /needs ANTHROPIC_API_KEY/);
});

test('a candidate whose steps all passed in a run moves to learned.yaml', () => {
  const [a, b] = readCandidates();
  const keys = new Set([`${a.id}|mouseclick`, `${a.id}|assert`, `${b.id}|mouseclick`, `${b.id}|assert`]);
  const promoted = promoteProven(keys);
  assert.equal(promoted.length, 2);
  assert.equal(readCandidates().length, 0);
  assert.match(fs.readFileSync(FILES[1], 'utf8'), /proven in a GameTest run/);
});

test('AI effort: before / after %, only the chosen cases are sent, answered cases are recorded', async () => {
  const spin5: ManualCase = { id: '9003', idPrefix: 'TC-', title: 'Spin 5 times', folder: LMS, precondition: '', steps: ['spin 5 times'], expected: [] };
  const knob: ManualCase = { id: '9004', idPrefix: 'TC-', title: 'Twist the golden knob', folder: LMS, precondition: '', steps: ['Twist the golden knob'], expected: ['Knob sparkles'] };
  const manual = [knob, spin5];
  const first = convertCases(manual).cases;
  const asked = fakeClaude([{ phrase: 'Twist the golden knob', kind: 'action', rows: [{ Action: 'MouseClick', Target: 'spin', Assert: 'played', Value: '1' }] }, { phrase: 'Knob sparkles', kind: 'manual', reason: 'animation' }]);
  const { ai } = await aiConvert(manual, first, {});
  assert.equal(ai.autoPercent, 50); // spin5 converts locally, the knob case does not
  assert.equal(ai.afterPercent, 50); // the AI says part of it is manual: still 50%
  assert.deepEqual(ai.queue, ['TC-9004']);
  assert.deepEqual(ai.answered, ['9004']);
  assert.equal(asked.length, 2); // first answer had a refused row -> asked once more with the reason
  assert.match(asked[1].user, /YOUR PREVIOUS ANSWER[\s\S]*refused/);
  // update mode: only the ids given are sent, whatever the %
  const none = await aiConvert(manual, first, { force: true, onlyIds: new Set<string>(), reason: 'update' });
  assert.deepEqual(none.ai.queue, []);
  assert.equal(asked.length, 2);
  assert.equal(none.ai.reason, 'update');
});
