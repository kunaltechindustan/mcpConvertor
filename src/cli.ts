#!/usr/bin/env node
/* CLI (no AI needed):
 *   npm run convert -- <testiny.xlsx> [--name "<scope>"] [--ids 2808,4391] [--exclude-ids 2830] [--game SOL_REACTOR_BETA]
 *                      [--include-partial] [--disable] [--no-write] [--no-check] [--show]
 *   Each conversion writes a NEW workbook: output\<scope>\<scope>-<date-time>.xlsx (+ -coverage.xlsx). See COMMANDS.md.
 *   npm run cases   -- <testiny.xlsx>      list the manual cases
 *   npm run vocab                          GameTest vocabulary summary (from vocab.json)
 *
 * Testiny (API key in the TESTINY_API_KEY environment variable):
 *   npm run testiny -- folders                               game folders and their number of cases
 *   npm run testiny -- convert "<folder>" [--run] [--headed] [--name "<scope>"] [--include-partial] [--show]
 *   npm run testiny -- update  "<folder>" [--run] [--headed]  only new / changed cases, same workbook (backup + Changes sheet)
 *   npm run testiny -- status  "<folder>"                     converted vs Testiny now, last GameTest run
 *
 * Learning (local MCP): npm run learn -- "<folder>"  |  npm run learn -- list | approve <id> | reject <id>
 * AI step (needs ANTHROPIC_API_KEY): automatic below ai.convertBelowPercent; force --ai, block --no-ai
 *
 * After a run with failures:
 *   npm run heal -- "<folder or workbook>" [--rerun] [--headed]   sort failures (game bug vs automation), heal only NEW-rule steps  */
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { settings } from './config.ts';
import { allFolders, convertFolder, folderStatus, readSync, updateFolder } from './testiny/sync.ts';
import { heal } from './heal/healer.ts';
import { aiStatus } from './ai/provider.ts';
import { decideCandidate, readCandidates, type AiRunResult } from './ai/convertAi.ts';
import { learnFromRun } from './heal/healer.ts';
import { readTestiny } from './input/testinyReader.ts';
import { runPipeline } from './pipeline.ts';
import { COLUMNS, type ConvertedCase } from './types.ts';
import { loadVocab } from './vocab/loadVocab.ts';

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name: string) => rest.includes(`--${name}`);
const opt = (name: string) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};
const VALUE_FLAGS = ['--results', '--ids', '--exclude-ids', '--game', '--name', '--project', '--repeat', '--browsers', '--cases'];
const fileArg = rest.find((a, i) => !a.startsWith('--') && !(i > 0 && VALUE_FLAGS.includes(rest[i - 1])));

function printCase(c: ConvertedCase, rows: boolean) {
  console.log(`\n${c.status.padEnd(7)} ${c.testCaseId}  ${c.title}`);
  for (const n of c.notes.filter((x) => x.kind !== 'info')) console.log(`         - ${n.kind}: ${n.message}${n.phrase ? `  ["${n.phrase}"]` : ''}`);
  if (rows)
    for (const r of c.rows)
      console.log(`         ${COLUMNS.filter((k) => !['TestCaseID', 'Enabled', 'ScreenshotName', 'Description', 'Screenshot'].includes(k) && r[k] !== undefined && r[k] !== '').map((k) => (k === 'StepID' ? r[k] : `${k}=${r[k]}`)).join(' | ')}`);
}

const aiFlag = () => (flag('no-ai') ? false : flag('ai') ? true : undefined);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** One line that tells the tester what the AI did: local rules X% -> with AI Y%. Details only with --show. */
function printAi(ai: AiRunResult | undefined) {
  if (!ai) return;
  const before = ai.autoPercent;
  const after = ai.afterPercent ?? before;
  const why = ai.reason === 'update' ? 'cases the local rules could not convert' : ai.reason === 'forced' ? '--ai' : `below ${ai.threshold}%`;
  let line: string;
  if (!ai.wanted) {
    line = ai.why.startsWith('AI step skipped') ? (flag('no-ai') ? 'not used (--no-ai)' : 'skipped in a preview (--no-write) - add --ai to try it') : ai.reason === 'update' ? 'not needed - every new / changed case converted with the local rules' : `not needed - local rules converted ${before}% (AI starts below ${ai.threshold}%)`;
  } else if (!ai.queue.length) {
    line = `not needed - nothing left for the AI (${before}% converted)`;
  } else if (!ai.ran) {
    line = `local rules ${before}% (${why}) -> ${plural(ai.queue.length, 'case')} would go to the AI, but ANTHROPIC_API_KEY is not set`;
  } else if (ai.stopped) {
    line = `local rules ${before}% (${why}) -> AI STOPPED, the key did not work: ${ai.stopped.replace(/\s+/g, ' ').slice(0, 160)}`;
  } else {
    const gain = after - before;
    line = `local rules ${before}% (${why}) -> AI converted ${ai.converted.length} of ${ai.queue.length} -> now ${after}% fully automated${gain > 0 ? ` (+${gain}%)` : ''}`;
  }
  console.log(`AI step:   ${line}`);
  if (ai.ran && ai.candidates.length) console.log(`           the MCP learned ${plural(ai.candidates.length, 'new rule')} (used without AI next time)`);
  if (ai.overLimit.length) console.log(`           ${plural(ai.overLimit.length, 'case')} over the per-run limit - run it again to continue`);
  if (flag('show') && ai.ran && ai.stillOpen.length)
    for (const o of ai.stillOpen) console.log(`           still open ${o.testCaseId.padEnd(8)} ${o.why.replace(/\s+/g, ' ').trim().slice(0, 160)}`);
}

/** Short "what next" block. */
function printNext(lines: [string, string][]) {
  console.log('\nNext:');
  for (const [what, cmd] of lines) console.log(`  ${what.padEnd(24)} ${cmd}`);
}

/** --run: hands the workbook to GameTest (npm run suite) right away. */
function runInGameTest(workbook: string) {
  const args = ['run', 'suite', '--', workbook];
  if (flag('headed')) args.push('--headed');
  for (const f of ['repeat', 'browsers', 'cases']) if (opt(f)) args.push(`--${f}`, opt(f)!);
  console.log(`\nRunning it in GameTest: npm ${args.join(' ')}\n`);
  const r = spawnSync(`npm ${args.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`, { cwd: settings().gametestPath, stdio: 'inherit', shell: true });
  process.exitCode = r.status ?? 1;
}

async function testiny(sub: string | undefined, folder: string | undefined) {
  const fopts = { name: opt('name'), project: opt('project'), includePartial: flag('include-partial'), enable: flag('disable') ? false : undefined, check: !flag('no-check'), gameId: opt('game'), write: !flag('no-write'), ai: aiFlag() };
  if (sub === 'folders') {
    const list = await allFolders();
    let project = '';
    for (const f of list) {
      if (f.project !== project) console.log(`\n${(project = f.project)}`);
      console.log(`  ${'  '.repeat(f.depth)}${f.path.split(' > ').pop()}  (${f.cases} cases)`);
    }
    console.log('\nConvert one:  npm run testiny -- convert "<folder name>"');
    return;
  }
  if (!folder) throw new Error(`Give the Testiny folder, e.g. npm run testiny -- ${sub ?? 'convert'} "Last One Standing"   (list them: npm run testiny -- folders)`);
  if (sub === 'convert') {
    const r = await convertFolder(folder, fopts);
    r.warnings.forEach((w) => console.warn(`WARNING ${w}`));
    if (flag('show')) for (const c of r.cases) printCase(c, true);
    console.log(`\n${r.scope}: ${r.cases.length} cases -> ${r.counts.AUTO} AUTO, ${r.counts.PARTIAL} PARTIAL, ${r.counts.MANUAL} MANUAL`);
    printAi(r.ai);
    if (!r.workbook) {
      const noGame = r.cases.filter((c) => !c.gameId).length;
      if (flag('no-write')) return console.log('Nothing written (--no-write).');
      if (noGame) return console.log(`No workbook written: this folder is not set up as a game yet (add it to config\\games.yaml and to GameTest's Games sheet). ${r.counts.AUTO} case(s) would be ready.`);
      return console.log('No workbook written (no case was fully converted).');
    }
    const long = r.cases.filter((c) => c.long && r.written.includes(c.testCaseId)).length;
    console.log(`Workbook:  ${r.workbook}`);
    console.log(`           ${r.written.length} cases written${long ? ` (${long} long ones switched off)` : ''}${r.excelList ? ` - GameTest check ${r.excelList.ok ? 'OK' : 'FAILED'}` : ''}`);
    if (r.report) console.log(`Report:    ${r.report}  (why cases are PARTIAL / MANUAL)`);
    if (flag('run') && r.excelList?.ok !== false) return runInGameTest(r.workbook);
    printNext([
      ['Run it (in GameTest)', r.runCommand ?? ''],
      ['Later, Testiny changes', `npm run testiny -- update "${folder}"${opt('name') ? ` --name "${opt('name')}"` : ''}`],
      ['Case by case details', 'add --show'],
    ]);
    return;
  }
  if (sub === 'update') {
    const r = await updateFolder(folder, fopts);
    const n = (k: string) => r.changes.filter((c) => c.change === k).length;
    const isNew = (c: { change: string; details?: string }) => c.change === 'new, not convertible' || (c.change === 'added' && c.details === 'new in Testiny');
    const newCount = r.changes.filter(isNew).length;
    const changed = n('changed') + r.changes.filter((c) => c.change === 'now partial/manual' && c.details !== 'no longer in the folder').length;
    const notConv = n('new, not convertible') + n('now partial/manual');
    const retried = r.changes.filter((c) => c.change === 'added' && c.details?.startsWith('converted now')).length;
    if (flag('show')) for (const c of r.changes) console.log(`  ${c.change.padEnd(21)} ${c.testCaseId.padEnd(8)} ${c.title}${c.details ? `  - ${c.details}` : ''}`);
    if (!r.changes.length) console.log(`\n${r.scope}: no changes in Testiny since the last pull`);
    else
      console.log(
        `\n${r.scope}: ${newCount} new, ${changed} changed, ${n('removed in Testiny')} removed in Testiny -> ${r.added.length + r.updated.length} written to the workbook${retried ? ` (${retried} converted now that could not be before)` : ''}, ${notConv} not convertible`,
      );
    for (const s2 of r.skipped) console.log(`WARNING not written: ${s2.testCaseId} - ${s2.reason}`);
    printAi(r.ai);
    console.log(`Workbook:  ${r.file}`);
    console.log(`           ${r.excelList ? `GameTest check ${r.excelList.ok ? 'OK' : 'FAILED'} (${r.excelList.tests} enabled tests) - ` : ''}what changed: Changes sheet; previous version in backups\\`);
    if (flag('run') && r.excelList?.ok !== false) return runInGameTest(r.file);
    printNext([
      ['Run it (in GameTest)', r.runCommand],
      ['Case by case details', 'add --show'],
    ]);
    return;
  }
  if (sub === 'status') {
    const s = await folderStatus(folder, fopts);
    console.log(`\n${s.scope}  (Testiny: ${s.folder})`);
    console.log(`  In Testiny now:      ${s.inTestiny} cases`);
    if (!s.workbook) return console.log(`  Not converted yet:   npm run testiny -- convert "${folder}"`);
    console.log(`  Converted:           ${s.converted.AUTO ?? 0} AUTO, ${s.converted.PARTIAL ?? 0} PARTIAL, ${s.converted.MANUAL ?? 0} MANUAL  (${s.inWorkbook} in the workbook)`);
    console.log(`  Last pull:           ${s.pulledAt}`);
    console.log(`  Changed in Testiny:  ${s.changedSinceLastPull.length ? s.changedSinceLastPull.join(', ') : 'none'}`);
    console.log(`  New in Testiny:      ${s.newSinceLastPull.length ? s.newSinceLastPull.join(', ') : 'none'}`);
    console.log(`  Removed in Testiny:  ${s.removedSinceLastPull.length ? s.removedSinceLastPull.join(', ') : 'none'}`);
    console.log(`  Workbook:            ${s.workbook}`);
    if (s.lastRun) console.log(`  Last GameTest run:   ${s.lastRun.passed} passed, ${s.lastRun.failed} failed${s.lastRun.failed ? ` (${s.lastRun.cases.join(', ')})` : ''}\n                       ${s.lastRun.folder}`);
    else console.log('  Last GameTest run:   none yet');
    if (s.changedSinceLastPull.length + s.newSinceLastPull.length + s.removedSinceLastPull.length) console.log(`\n  Bring the changes in: npm run testiny -- update "${folder}"`);
    return;
  }
  throw new Error(`Unknown testiny command "${sub}" (use folders, convert, update, status)`);
}

async function main() {
  if (cmd === 'testiny') {
    const [sub, ...args] = rest;
    return testiny(sub, args.find((a, i) => !a.startsWith('--') && !(i > 0 && VALUE_FLAGS.includes(args[i - 1]))));
  }
  if (cmd === 'vocab') {
    const { vocab, warnings, file } = loadVocab();
    console.log(`vocab.json ${file}\nschema ${vocab.schemaVersion}, hash ${vocab.contentHash}, made ${vocab.generatedAt}`);
    console.log(`actions: ${vocab.actions.map((a) => a.name).join(', ')}`);
    console.log(`checks:  ${vocab.checks.map((c) => c.name).join(', ')}`);
    console.log(`buttons: ${vocab.enums.gameButtons.join(', ')}`);
    warnings.forEach((w) => console.warn(`WARNING ${w}`));
    return;
  }
  if (cmd === 'learn') {
    // npm run learn -- "<scope or workbook>"   learn from the latest run (proven rules, AI candidates -> learned)
    // npm run learn -- list | approve <id> | reject <id>
    if (fileArg === 'list' || !fileArg) {
      const cands = readCandidates();
      if (!cands.length) return console.log('No AI candidate rules waiting.');
      for (const c of cands) console.log(`${c.id}  ${c.kind.padEnd(7)} from ${c.fromCase}  "${c.match[0]}"  -> ${(c.rows ?? []).map((r) => [r.Action, r.Target, r.Assert, r.Value].filter(Boolean).join(' ')).join(' | ') || c.reason}`);
      return console.log('\nApprove: npm run learn -- approve <id>    Remove: npm run learn -- reject <id>');
    }
    if (fileArg === 'approve' || fileArg === 'reject') {
      const id = rest[rest.indexOf(fileArg) + 1];
      if (!id) throw new Error(`Give the rule id: npm run learn -- ${fileArg} ai-1234abcd`);
      return console.log(decideCandidate(id, fileArg === 'approve'));
    }
    const workbook = /\.xlsx$/i.test(fileArg) ? path.resolve(fileArg) : readSync(fileArg)?.workbook;
    if (!workbook) throw new Error(`No converted workbook for "${fileArg}" - give the workbook path instead`);
    const l = await learnFromRun(workbook, opt('results'));
    console.log(`GameTest run: ${l.results}`);
    console.log(`Rules proven by this run: ${l.learned.length ? l.learned.join(', ') : 'none new'} (${Object.keys(l.proven).length} proven in total)`);
    console.log(`AI rules promoted to rules\\learned.yaml: ${l.promoted.length ? l.promoted.join(', ') : 'none'}  (still candidates: ${readCandidates().length})`);
    return;
  }
  if (cmd === 'heal') {
    // npm run heal -- "<Testiny folder / scope>" or "<workbook.xlsx>" [--rerun] [--headed] [--results <GameTest results folder>]
    if (!fileArg) throw new Error('Give the scope (e.g. "Last One Standing") or the workbook, e.g. npm run heal -- "Last One Standing" --rerun');
    const workbook = /\.xlsx$/i.test(fileArg) ? path.resolve(fileArg) : readSync(fileArg)?.workbook;
    if (!workbook) throw new Error(`No converted workbook for "${fileArg}" - give the workbook path instead`);
    console.log(`AI healer: ${aiStatus().why}`);
    const r = await heal(workbook, { results: opt('results'), rerun: flag('rerun'), headed: flag('headed') });
    console.log(`\nGameTest run: ${r.results}`);
    console.log(`Rules proven by this run: ${r.proven.learned.length ? r.proven.learned.join(', ') : 'none new'} (${r.proven.total} proven in total)`);
    if (!r.failures.length) console.log('No failed steps - nothing to heal.');
    const groups: [string, string][] = [
      ['possible game bug', 'POSSIBLE GAME BUG - check failed, never healed: verify manually'],
      ['proven step failed', 'PROVEN STEP FAILED - worked before, never healed: verify manually'],
      ['hand-written step', 'HAND-WRITTEN STEP - not made by a rule: for its author'],
      ['heal candidate', 'HEAL PROPOSED (new rule) - run with --rerun to try it'],
      ['healed', 'HEALED - passed after the fix, applied to the workbook and learned'],
      ['heal did not help', 'HEAL DID NOT HELP - verify manually'],
      ['no heal found', 'NO SAFE HEAL FOUND (new rule) - verify manually'],
    ];
    for (const [v, title] of groups) {
      const fs_ = r.failures.filter((f) => f.verdict === v);
      if (!fs_.length) continue;
      console.log(`\n${title}`);
      for (const f of fs_) console.log(`  ${f.testCaseId} step ${f.stepId} ${f.action}${f.assert ? ` / ${f.assert}` : ''}: ${f.why}\n      error: ${f.error.slice(0, 160)}`);
    }
    if (r.healedWorkbook) console.log(`\nHealed copy used for the rerun: ${r.healedWorkbook}`);
    if (r.applied.length) console.log(`Applied to ${r.workbook}: ${r.applied.join(', ')} (backup in backups\\)`);
    console.log(`\nHeal report: ${r.report}`);
    return;
  }
  if (!fileArg) throw new Error('Give the Testiny export file, e.g. npm run convert -- samples\\testiny-sol-reactor-control-panel.xlsx');
  const file = path.resolve(fileArg);
  if (cmd === 'cases') {
    for (const c of await readTestiny(file)) console.log(`${c.id}\t${c.title}\t(steps ${c.steps.length}, expected ${c.expected.length})`);
    return;
  }
  if (cmd !== 'convert') throw new Error(`Unknown command "${cmd}" (use convert, cases, vocab)`);

  const r = await runPipeline(file, {
    name: opt('name'),
    ids: opt('ids')?.split(','),
    excludeIds: opt('exclude-ids')?.split(','),
    gameId: opt('game'),
    includePartial: flag('include-partial'),
    // cases are ON by default (settings newCasesEnabled); --disable writes them OFF for a QA review first
    enable: flag('disable') ? false : flag('enable') ? true : undefined,
    write: !flag('no-write'),
    check: !flag('no-check'),
    ai: aiFlag(),
  });
  r.warnings.forEach((w) => console.warn(`WARNING ${w}`));
  if (flag('show')) for (const c of r.cases) printCase(c, true);
  console.log(`\n${r.scope}: ${r.cases.length} cases -> ${r.counts.AUTO} AUTO, ${r.counts.PARTIAL} PARTIAL, ${r.counts.MANUAL} MANUAL`);
  printAi(r.ai);
  for (const s2 of r.skipped) console.log(`WARNING not written: ${s2.testCaseId} - ${s2.reason}`);
  if (!r.workbook) {
    console.log(flag('no-write') ? 'Nothing written (--no-write).' : 'No workbook written (no case was fully converted).');
    return;
  }
  console.log(`Workbook:  ${r.workbook}`);
  console.log(`           ${r.written.length} cases written${r.excelList ? ` - GameTest check ${r.excelList.ok ? 'OK' : 'FAILED'}` : ''}`);
  if (r.excelList && !r.excelList.ok) console.log(r.excelList.output.split('\n').slice(-25).join('\n'));
  if (r.report) console.log(`Report:    ${r.report}  (why cases are PARTIAL / MANUAL)`);
  if (r.runCommand) printNext([['Run it (in GameTest)', r.runCommand], ['Case by case details', 'add --show']]);
  if (r.excelList && !r.excelList.ok) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
