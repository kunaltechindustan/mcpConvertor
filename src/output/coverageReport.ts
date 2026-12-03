import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { COLUMNS, type ConvertedCase } from '../types.ts';
import type { AiRunResult } from '../ai/convertAi.ts';

const HEAD = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF245A81' } } as const;
const STATUS_FILL: Record<string, string> = { AUTO: 'FFDFF2E1', PARTIAL: 'FFFFF4CE', MANUAL: 'FFF4DCDC' };

function sheet(wb: ExcelJS.Workbook, name: string, columns: [string, number][]) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = columns.map(([header, width]) => ({ header, width }));
  ws.getRow(1).eachCell((c) => {
    c.fill = HEAD;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  });
  return ws;
}

/** Coverage report for QA review: what converted, what did not and why, and which GameTest features are missing. */
export async function writeCoverageReport(
  cases: ConvertedCase[],
  extra: { source: string; scope: string; file: string; workbook?: string; written?: string[]; skipped?: { testCaseId: string; reason: string }[]; missingGames?: string[]; excelList?: string; vocabHash: string; ai?: AiRunResult },
): Promise<string> {
  const file = extra.file;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const wb = new ExcelJS.Workbook();
  const count = (st: string) => cases.filter((c) => c.status === st).length;
  const written = new Set(extra.written ?? []);

  const sum = sheet(wb, 'Summary', [['Item', 34], ['Value', 90]]);
  sum.addRows([
    ['Scope', extra.scope],
    ['Source file', extra.source],
    ['Cases', cases.length],
    ['AUTO (fully converted)', count('AUTO')],
    ['PARTIAL (some phrases not converted)', count('PARTIAL')],
    ['MANUAL (cannot be automated today)', count('MANUAL')],
    ['Written to new workbook', written.size],
    ['New workbook', extra.workbook || '(not written)'],
    ['Games missing in GameTest template', extra.missingGames?.length ? extra.missingGames.join(', ') : 'none'],
    ['Not written', extra.skipped?.length ? extra.skipped.map((x) => `${x.testCaseId}: ${x.reason}`).join('\n') : 'none'],
    ['GameTest excel:list', extra.excelList ?? '(not run)'],
    ['vocab.json hash', extra.vocabHash],
    ['Made', new Date().toLocaleString()],
  ]);

  const cs = sheet(wb, 'Cases', [['TestCaseID', 12], ['Testiny ID', 11], ['Title', 60], ['Game', 20], ['Status', 10], ['In workbook', 12], ['Rows', 6], ['Why / notes', 100]]);
  for (const c of cases) {
    const why = c.notes.filter((n) => n.kind !== 'info').map((n) => `${n.kind}: ${n.message}${n.phrase ? ` ["${n.phrase}"]` : ''}`);
    const r = cs.addRow([c.testCaseId, c.manualId, c.title, c.gameId, c.status, written.has(c.testCaseId) ? 'yes' : 'no', c.rows.length, why.join('\n')]);
    r.getCell(5).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STATUS_FILL[c.status] } };
    r.alignment = { wrapText: true, vertical: 'top' };
  }

  const ns = sheet(wb, 'Not converted', [['TestCaseID', 12], ['Kind', 14], ['Phrase', 60], ['Reason', 60], ['GameTest gap', 36]]);
  for (const c of cases) for (const n of c.notes) if (n.kind !== 'info') ns.addRow([c.testCaseId, n.kind, n.phrase, n.message, n.gap ?? '']);

  const gaps = new Map<string, string[]>();
  for (const c of cases) for (const n of c.notes) if (n.gap) gaps.set(n.gap, [...new Set([...(gaps.get(n.gap) ?? []), c.testCaseId])]);
  const gs = sheet(wb, 'GameTest gaps', [['Missing in GameTest', 44], ['Cases', 8], ['Which', 90]]);
  [...gaps.entries()].sort((a, b) => b[1].length - a[1].length).forEach(([g, ids]) => gs.addRow([g, ids.length, ids.join(', ')]));

  const rs = sheet(wb, 'Rows preview', COLUMNS.map((c) => [c, c === 'Description' ? 60 : 12] as [string, number]));
  for (const c of cases) for (const r of c.rows) rs.addRow(COLUMNS.map((k) => r[k] ?? ''));

  const info = sheet(wb, 'Chosen values', [['TestCaseID', 12], ['Phrase', 60], ['Note', 80]]);
  for (const c of cases) for (const n of c.notes) if (n.kind === 'info') info.addRow([c.testCaseId, n.phrase, n.message]);

  // AI step: what went (or would go) to the AI, and what came back
  if (extra.ai?.wanted) {
    const a = extra.ai;
    const ws = sheet(wb, 'AI', [['TestCaseID', 14], ['AI result', 26], ['Details', 100]]);
    ws.addRow(['', a.ran ? 'AI step ran' : 'AI step NOT run', a.why]);
    for (const id of a.converted) ws.addRow([id, 'converted by AI', 'AI rules saved as candidates (rules/ai-candidates.yaml); proven after a passing run']);
    for (const o of a.stillOpen) ws.addRow([o.testCaseId, 'still not converted', o.why]);
    if (!a.ran) for (const id of a.queue) ws.addRow([id, 'waiting for the AI', 'would be sent to the AI once ANTHROPIC_API_KEY is set']);
    for (const id of a.overLimit) ws.addRow([id, 'over the limit', `more than ai.maxCasesPerRun in one run - convert again to continue`]);
  }
  await wb.xlsx.writeFile(file);
  return file;
}
