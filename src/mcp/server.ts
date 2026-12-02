#!/usr/bin/env node
/* MCP server (stdio) for Claude Code / Claude Desktop. Same functions as the CLI.
 * The host Claude is the "AI fallback": it gets unconverted phrases + GameTest's vocabulary, proposes rows,
 * checks them with validate_rows, and QA approves before write_to_workbook / save_rule. */
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { convertCases } from '../convert/index.ts';
import { cleanLines } from '../input/normalize.ts';
import { readTestiny } from '../input/testinyReader.ts';
import { saveRule } from '../learn/ruleStore.ts';
import { runPipeline } from '../pipeline.ts';
import { projectRoot } from '../config.ts';
import type { ConvertedCase, StepRow } from '../types.ts';
import { loadVocab } from '../vocab/loadVocab.ts';
import { validateRows } from '../validate/validateRows.ts';
import { allFolders, convertFolder, folderStatus, readSync, updateFolder } from '../testiny/sync.ts';
import { heal, learnFromRun } from '../heal/healer.ts';
import { decideCandidate, readCandidates } from '../ai/convertAi.ts';
import { aiStatus } from '../ai/provider.ts';

const INSTRUCTIONS = `Converts plain-English manual test cases (Testiny xlsx exports) into GameTest MainSheet rows.
Workflow: convert_test_cases -> look at PARTIAL/MANUAL notes -> for an unconverted phrase you may propose rows using ONLY
names from get_vocabulary, check them with validate_rows, show them to the user (QA) -> with QA's OK call write_to_workbook
(with overrides, and a scope "name") and save_rule so the phrase converts by rules next time.
Each write_to_workbook call makes ONE new workbook for that scope (only its cases); QA works scope by scope.
Never invent expected values (balance, bet, win amounts): take them from the case text, config/games.yaml or earlier steps,
otherwise leave the case PARTIAL/MANUAL. Output is always a NEW workbook in the output folder; GameTest's own workbook is never touched.
Testiny: testiny_folders -> testiny_convert_folder (first time) -> testiny_update_folder (later: only changes, same workbook) -> testiny_status.
After a GameTest run with failures: heal_failures. A failed check or a failed step of a proven rule is a possible GAME BUG for a
manual tester - never propose to heal it, and never change Assert / Value / Text.`;

const json = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v, null, 2) }] });
const fail = (e: unknown) => ({ content: [{ type: 'text' as const, text: `Error: ${e instanceof Error ? e.message : String(e)}` }], isError: true });
const resolveFile = (f: string) => path.resolve(projectRoot, f);
const Row = z.record(z.string(), z.union([z.string(), z.number()]));

const brief = (c: ConvertedCase) => ({
  testCaseId: c.testCaseId,
  title: c.title,
  gameId: c.gameId,
  status: c.status,
  notes: c.notes.map((n) => `${n.kind}: ${n.message}${n.phrase ? ` ["${n.phrase}"]` : ''}`),
  rows: c.rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k, v]) => v !== '' && v !== undefined && !['TestCaseID', 'Enabled', 'ScreenshotName'].includes(k)))),
});

const server = new McpServer({ name: 'mcp-test-convertor', version: '0.1.0' }, { instructions: INSTRUCTIONS });

server.registerTool(
  'get_vocabulary',
  {
    description: "GameTest's vocabulary (from its vocab.json): actions, targets, checks and allowed values, rules, example cases.",
    inputSchema: { section: z.enum(['summary', 'actions', 'targets', 'checks', 'rules', 'examples', 'full']).optional().describe('default summary') },
  },
  async ({ section }) => {
    try {
      const { vocab, warnings } = loadVocab();
      const pick: Record<string, unknown> = {
        actions: vocab.actions,
        targets: { ...vocab.targets, gameButtons: vocab.enums.gameButtons },
        checks: { checks: vocab.checks, enums: vocab.enums, numberCompare: vocab.numberCompare },
        rules: vocab.rules,
        examples: vocab.cases,
        full: vocab,
      };
      const summary = {
        schemaVersion: vocab.schemaVersion,
        contentHash: vocab.contentHash,
        columns: vocab.columns,
        actions: vocab.actions.map((a) => `${a.name}: ${a.description} (needs ${a.needs || '-'}; e.g. ${a.example})`),
        gameButtons: vocab.enums.gameButtons,
        checks: vocab.checks.map((c) => `${c.name} [${c.valueKind}]: ${c.description}; e.g. ${c.examples.join(', ')}`),
        enums: vocab.enums,
      };
      return json({ warnings, ...(section && section !== 'summary' ? { [section]: pick[section] } : summary) });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'read_test_cases',
  {
    description: 'Lists the manual test cases in a Testiny export (.xlsx).',
    inputSchema: { file: z.string().describe('path to the Testiny export, absolute or relative to MCPTestConvertor') },
  },
  async ({ file }) => {
    try {
      const cases = await readTestiny(resolveFile(file));
      return json(cases.map((c) => ({ id: c.id, title: c.title, folder: c.folder, steps: c.steps, expected: c.expected })));
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'convert_test_cases',
  {
    description: 'Rules-only conversion of a Testiny export. Returns per case: status AUTO/PARTIAL/MANUAL, rows, and notes on what was not converted. Writes nothing.',
    inputSchema: {
      file: z.string(),
      ids: z.array(z.string()).optional().describe('Testiny IDs (2808) or TestCaseIDs (T2808); default all'),
      excludeIds: z.array(z.string()).optional().describe('IDs to leave out'),
      gameId: z.string().optional().describe('force this GameID instead of matching the folder'),
      status: z.enum(['AUTO', 'PARTIAL', 'MANUAL']).optional().describe('only return cases with this status'),
    },
  },
  async ({ file, ids, excludeIds, gameId, status }) => {
    try {
      const { cases, warnings } = convertCases(await readTestiny(resolveFile(file)), { ids, excludeIds, gameId });
      const counts = { AUTO: 0, PARTIAL: 0, MANUAL: 0 } as Record<string, number>;
      cases.forEach((c) => counts[c.status]++);
      return json({ warnings, counts, cases: cases.filter((c) => !status || c.status === status).map(brief) });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'convert_text',
  {
    description: 'Converts one test case typed in chat (title + optional steps/expected lines). Writes nothing.',
    inputSchema: {
      title: z.string(),
      steps: z.string().optional().describe('one step per line'),
      expected: z.string().optional().describe('one expected result per line'),
      gameId: z.string().describe('GameID from the Games sheet, e.g. SOL_REACTOR_BETA'),
      id: z.string().optional().describe('test case number, default 0'),
    },
  },
  async ({ title, steps, expected, gameId, id }) => {
    try {
      const mc = { id: id ?? '0', title, folder: gameId, precondition: '', steps: cleanLines(steps ?? ''), expected: cleanLines(expected ?? '') };
      const { cases, warnings } = convertCases([mc], { gameId });
      return json({ warnings, ...brief(cases[0]) });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'validate_rows',
  {
    description: 'Checks MainSheet rows against GameTest vocab.json rules (unknown actions/targets/check values, missing cells). Rows of one case in order; step 1 must be OpenGame.',
    inputSchema: { rows: z.array(Row).describe('objects with MainSheet columns: TestCaseID, StepID, Action, Target, X, Y, Key, Text, DurationMs, Assert, Value, Description ...') },
  },
  async ({ rows }) => {
    try {
      const { vocab } = loadVocab();
      const copy = rows.map((r) => ({ ...r })) as StepRow[];
      const problems = validateRows(copy, vocab);
      return json({ ok: problems.length === 0, problems, rows: copy });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'save_rule',
  {
    description: 'Saves a QA-approved phrase mapping to rules/learned.yaml so it converts without AI next time. Only call after the user approved it.',
    inputSchema: {
      phrase: z.string().optional().describe('the exact phrase as QA wrote it'),
      pattern: z.string().optional().describe('or a regex with placeholders {button} {popup} {speed} {n}'),
      kind: z.enum(['action', 'check', 'context', 'manual', 'ignore']),
      rows: z.array(Row).optional().describe('row templates; may use {button}, {n}, {game.pickBet}, {state.bet}, {prev.bet} ...'),
      note: z.string().optional(),
      reason: z.string().optional().describe('for kind manual: why it cannot be automated'),
      gap: z.string().optional().describe('for kind manual: what GameTest would need'),
      approvedBy: z.string().optional(),
    },
  },
  async (input) => {
    try {
      return json(saveRule(input as Parameters<typeof saveRule>[0]));
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'write_to_workbook',
  {
    description:
      "Converts a Testiny export into ONE NEW workbook for this scope (from GameTest's empty template: only these cases, only the games they use) at output/<scope>/<scope>-<date-time>.xlsx, plus a coverage report next to it; then runs GameTest's excel:list on it. Never merges or overwrites. Only call after the user (QA) agreed.",
    inputSchema: {
      file: z.string(),
      name: z.string().optional().describe('scope / scenario name, e.g. "Sol Reactor control panel" (default: source file name)'),
      ids: z.array(z.string()).optional(),
      excludeIds: z.array(z.string()).optional().describe('Testiny IDs or TestCaseIDs to leave out (e.g. already run)'),
      gameId: z.string().optional(),
      includePartial: z.boolean().optional().describe('also write PARTIAL cases (default: AUTO only)'),
      enable: z.boolean().optional().describe('TestCases.Enabled: true = on, false = off for a QA review first; default from settings (on)'),
      overrides: z.record(z.string(), z.array(Row)).optional().describe('QA-approved rows per TestCaseID (T2808) that replace the rule output'),
      check: z.boolean().optional().describe('run GameTest excel:list (default true)'),
    },
  },
  async ({ file, name, ids, excludeIds, gameId, includePartial, enable, overrides, check }) => {
    try {
      const r = await runPipeline(resolveFile(file), { name, ids, excludeIds, gameId, includePartial, enable, overrides: overrides as Record<string, StepRow[]> | undefined, check });
      return json({
        scope: r.scope,
        warnings: r.warnings,
        counts: r.counts,
        workbook: r.workbook,
        written: r.written,
        notWritten: r.skipped,
        missingGames: r.missingGames,
        report: r.report,
        runInGameTest: r.runCommand,
        excelList: r.excelList && { ok: r.excelList.ok, tests: r.excelList.tests, output: r.excelList.ok ? undefined : r.excelList.output.slice(-3000) },
      });
    } catch (e) {
      return fail(e);
    }
  },
);

// ---------------------------------------------------------------- Testiny (API key: TESTINY_API_KEY)

server.registerTool(
  'testiny_folders',
  { description: 'Lists the Testiny projects and test case folders the API key can see, with their number of cases (subfolders included).', inputSchema: {} },
  async () => {
    try {
      return json(await allFolders());
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'testiny_convert_folder',
  {
    description:
      'Pulls a Testiny game folder (and its subfolders) through the API, converts it with the local rules first and writes ONE NEW workbook (cases named TC-<id> like in Testiny; long cases written switched off). Remembers the folder for testiny_update_folder. Only call after the user asked for it.',
    inputSchema: {
      folder: z.string().describe('folder name, e.g. "Last One Standing" (emoji / case ignored; "Parent > Child" for nested)'),
      name: z.string().optional().describe('scope name (default: the folder name)'),
      includePartial: z.boolean().optional(),
      project: z.string().optional(),
      ai: z.boolean().optional().describe('AI step for what the rules cannot convert: true = always, false = never, default = below ai.convertBelowPercent (needs ANTHROPIC_API_KEY or groq_demo_key)'),
    },
  },
  async ({ folder, name, includePartial, project, ai }) => {
    try {
      const r = await convertFolder(folder, { name, includePartial, project, ai });
      return json({
        scope: r.scope,
        counts: r.counts,
        workbook: r.workbook,
        written: r.written,
        longCasesSwitchedOff: r.cases.filter((c) => c.long).map((c) => `${c.testCaseId} ~${c.estimatedMin} min`),
        notConverted: r.cases.filter((c) => c.status !== 'AUTO').map(brief),
        report: r.report,
        excelList: r.excelList && { ok: r.excelList.ok, tests: r.excelList.tests },
        runInGameTest: r.runCommand,
        aiStep: r.ai,
      });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'testiny_update_folder',
  {
    description:
      'Pulls the Testiny folder again: only new / changed cases are converted; the SAME workbook is updated (backup first, Changes sheet), removed cases are switched off. Only call after the user asked for it.',
    inputSchema: { folder: z.string(), name: z.string().optional(), includePartial: z.boolean().optional(), project: z.string().optional(), ai: z.boolean().optional() },
  },
  async ({ folder, name, includePartial, project, ai }) => {
    try {
      const r = await updateFolder(folder, { name, includePartial, project, ai });
      return json({ scope: r.scope, aiStep: r.ai, changes: r.changes.filter((c) => c.change !== 'unchanged'), workbook: r.file, backup: r.backup, skipped: r.skipped, excelList: r.excelList && { ok: r.excelList.ok, tests: r.excelList.tests } });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'testiny_status',
  { description: 'For a Testiny folder: cases in Testiny now, converted counts, what changed in Testiny since the last pull, and the last GameTest run.', inputSchema: { folder: z.string(), name: z.string().optional(), project: z.string().optional() } },
  async ({ folder, name, project }) => {
    try {
      return json(await folderStatus(folder, { name, project }));
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'heal_failures',
  {
    description:
      'After a GameTest run: learns proven rules from passed steps, sorts every failed step (failed CHECK or failed PROVEN step = possible game bug, never healed; only steps of NEW rules are heal candidates) and proposes safe heals (only Target/X/Y/Key/DurationMs or a wait before; never Assert/Value/Text). rerun=true runs the healed cases again and applies heals that pass. Only rerun after the user asked.',
    inputSchema: {
      scopeOrWorkbook: z.string().describe('scope (e.g. "Last One Standing") or a workbook path'),
      rerun: z.boolean().optional(),
      results: z.string().optional().describe('GameTest results folder (default: the newest one of this workbook)'),
    },
  },
  async ({ scopeOrWorkbook, rerun, results }) => {
    try {
      const wb = /\.xlsx$/i.test(scopeOrWorkbook) ? resolveFile(scopeOrWorkbook) : readSync(scopeOrWorkbook)?.workbook;
      if (!wb) throw new Error(`No converted workbook for "${scopeOrWorkbook}"`);
      const r = await heal(wb, { rerun, results });
      return json({
        aiHealer: aiStatus().why,
        ...r,
        failures: r.failures.map(({ testCaseId, stepId, action, assert, verdict, why, heal: h, error }) => ({ testCaseId, stepId, action, assert, verdict, why, heal: h?.what, error })),
      });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'learn_from_run',
  {
    description:
      'The local MCP learns from the latest GameTest run of a workbook: rules whose steps passed become proven, and AI candidate rules whose steps all passed move to rules/learned.yaml. Also lists / approves / rejects AI candidates (approve or reject only after the user said so).',
    inputSchema: {
      scopeOrWorkbook: z.string().optional().describe('scope (e.g. "Last One Standing") or workbook path; omit with action list/approve/reject'),
      action: z.enum(['learn', 'list', 'approve', 'reject']).optional(),
      id: z.string().optional().describe('candidate rule id for approve / reject'),
    },
  },
  async ({ scopeOrWorkbook, action, id }) => {
    try {
      if (action === 'list') return json(readCandidates());
      if (action === 'approve' || action === 'reject') return json({ result: decideCandidate(id ?? '', action === 'approve') });
      const wb = scopeOrWorkbook && (/\.xlsx$/i.test(scopeOrWorkbook) ? resolveFile(scopeOrWorkbook) : readSync(scopeOrWorkbook)?.workbook);
      if (!wb) throw new Error(`No converted workbook for "${scopeOrWorkbook}"`);
      const l = await learnFromRun(wb);
      return json({ results: l.results, provenNow: l.learned, provenTotal: Object.keys(l.proven).length, promoted: l.promoted, candidatesLeft: readCandidates().length });
    } catch (e) {
      return fail(e);
    }
  },
);

await server.connect(new StdioServerTransport());
