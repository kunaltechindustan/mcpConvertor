import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { findGame, newestWorkbook, runOptions, suiteArgs } from '../src/gametest.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gametest-'));
const touch = (name: string, ageSec: number) => {
  const f = path.join(tmp, name);
  fs.writeFileSync(f, '');
  const t = new Date(Date.now() - ageSec * 1000);
  fs.utimesSync(f, t, t);
  return f;
};

test('newest workbook: skips the coverage report and Excel lock files', () => {
  touch('los-2026-12-01-10-00-00.xlsx', 300);
  const want = touch('los-2026-12-03-10-00-00.xlsx', 200);
  touch('los-2026-12-03-10-00-00-coverage.xlsx', 10);
  touch('~$los-2026-12-03-10-00-00.xlsx', 5);
  assert.equal(newestWorkbook(tmp), want);
});

test('game name: exact, loose words, unknown and ambiguous', () => {
  const games = ['last-one-standing', 'last-one-standing-bonus', 'sol-reactor'];
  assert.equal(findGame('Last One Standing', games), 'last-one-standing');
  assert.equal(findGame('sol', games), 'sol-reactor');
  assert.equal(findGame('reactor sol', games), 'sol-reactor');
  assert.equal(findGame('solreactor', games), 'sol-reactor');
  assert.equal(findGame('sol creator', ['testiny-testcase-solcreator']), 'testiny-testcase-solcreator');
  assert.throws(() => findGame('golden boot', games), /No converted game matches/);
  assert.throws(() => findGame('last one', games), /matches several games/);
});

test('run.yaml: made empty on the first run (workbook sheets decide), options become GameTest settings, command line wins', () => {
  const first = runOptions(tmp);
  assert.equal(first.created, true);
  assert.deepEqual(suiteArgs('W.xlsx', first.opts, []).env, {});

  fs.writeFileSync(first.file, 'browsers: [Edge, Chrome]\nparallel: true\nheaded: true\ncases: [TC-280]\n');
  const { opts } = runOptions(tmp);
  const a = suiteArgs('W.xlsx', opts, []);
  assert.deepEqual(a.env, { BROWSER_TYPES: 'msedge,chrome', PARALLEL_BROWSERS: '1' });
  assert.deepEqual(a.args, ['run', 'suite', '--', 'W.xlsx', '--headed', '--cases', 'TC-280']);

  const b = suiteArgs('W.xlsx', opts, ['--no-parallel', '--cases', 'TC-285']);
  assert.equal(b.env.PARALLEL_BROWSERS, undefined);
  assert.deepEqual(b.args, ['run', 'suite', '--', 'W.xlsx', '--no-parallel', '--cases', 'TC-285', '--headed']);

  assert.equal(suiteArgs('W.xlsx', { browsers: 'all' }, []).env.BROWSER_TYPES, 'msedge,chrome,firefox,webkit');
  fs.writeFileSync(first.file, 'browsers: [Opera]\n');
  assert.throws(() => runOptions(tmp), /unknown browser/);
});
