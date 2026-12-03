import path from 'node:path';
import { settings } from './config.ts';
import { convertCases, writable, type ConvertOptions } from './convert/index.ts';
import { readTestiny } from './input/testinyReader.ts';
import { writeCoverageReport } from './output/coverageReport.ts';
import { outputPath, writeNewWorkbook } from './output/workbookWriter.ts';
import type { ConvertedCase, ManualCase } from './types.ts';
import { runExcelList } from './validate/runExcelList.ts';
import { aiConvert, type AiRunResult } from './ai/convertAi.ts';

export interface PipelineOptions extends ConvertOptions {
  /** scope / scenario name: output\<scope>\<scope>-<date-time>.xlsx (default: the source file name) */
  name?: string;
  includePartial?: boolean;
  /** TestCases.Enabled: true = on, false = off (QA review first), undefined = settings newCasesEnabled (on) */
  enable?: boolean;
  write?: boolean;
  check?: boolean;
  /** AI step for what the rules cannot convert: true = always (--ai), false = never (--no-ai), undefined = below ai.convertBelowPercent */
  ai?: boolean;
}

export interface PipelineResult {
  scope: string;
  cases: ConvertedCase[];
  counts: Record<string, number>;
  warnings: string[];
  workbook?: string;
  written: string[];
  skipped: { testCaseId: string; reason: string }[];
  missingGames: string[];
  report?: string;
  excelList?: { ok: boolean; tests: number; output: string };
  /** GameTest command to run the new workbook */
  runCommand?: string;
  /** what the AI step did (or would do without a key) */
  ai?: AiRunResult;
}

/** Testiny export file -> rules conversion -> ONE new workbook (from GameTest's template) + coverage report -> excel:list. */
export async function runPipeline(file: string, opts: PipelineOptions = {}): Promise<PipelineResult> {
  const manual = await readTestiny(file);
  return runCasesPipeline(manual, file, { ...opts, name: opts.name?.trim() || path.basename(file).replace(/\.xlsx$/i, '') });
}

/** Same pipeline for cases from anywhere (Testiny export file or the Testiny API); `file` is the source shown in the report. */
export async function runCasesPipeline(manual: ManualCase[], file: string, opts: PipelineOptions = {}): Promise<PipelineResult> {
  const first = convertCases(manual, opts);
  const { warnings, vocabHash } = first;
  // AI step: only below the threshold (or --ai); never for a preview (--no-write) unless --ai was given
  const { cases, ai } = await aiConvert(manual, first.cases, { ...opts, force: opts.ai === true, skip: opts.ai === false || (opts.write === false && opts.ai !== true) });
  const counts = { AUTO: 0, PARTIAL: 0, MANUAL: 0 } as Record<string, number>;
  for (const c of cases) counts[c.status]++;
  const scope = opts.name?.trim() || 'scope';
  const result: PipelineResult = { scope, cases, counts, warnings, written: [], skipped: [], missingGames: [], ai };
  if (opts.write === false) return result;

  const when = new Date();
  const toWrite = cases.filter((c) => writable(c, opts.includePartial));
  if (toWrite.length) {
    const w = await writeNewWorkbook(toWrite, { scope, enabled: opts.enable, when });
    Object.assign(result, { workbook: w.file || undefined, written: w.written, skipped: w.skipped, missingGames: w.missingGames });
    if (w.missingGames.length) warnings.push(`Games not in GameTest's template Games sheet: ${w.missingGames.join(', ')} - add them in GameTest (Games sheet + npm run workbook:template); their cases were not written.`);
    if (w.file && opts.check !== false) result.excelList = runExcelList(w.file);
    const on = opts.enable ?? settings().newCasesEnabled === 1;
    if (w.file) result.runCommand = `npm run gametest -- "${path.basename(path.dirname(w.file))}" --headed${on ? '' : '   (cases are OFF: set TestCases > Enabled = 1 for the ones to run)'}`;
  }
  const listLine = result.excelList ? `${result.excelList.ok ? 'OK' : 'FAILED'} (${result.excelList.tests} enabled tests listed)` : undefined;
  const reportFile = result.workbook ? result.workbook.replace(/\.xlsx$/i, '-coverage.xlsx') : outputPath(scope, '-coverage', when).file;
  result.report = await writeCoverageReport(cases, {
    source: file,
    scope,
    file: reportFile,
    workbook: result.workbook,
    written: result.written,
    skipped: result.skipped,
    missingGames: result.missingGames,
    excelList: listLine,
    vocabHash,
    ai,
  });
  return result;
}
