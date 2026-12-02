import fs from 'node:fs';
import ExcelJS from 'exceljs';
import type { ManualCase } from '../types.ts';
import { cleanLines } from './normalize.ts';

const text = (v: ExcelJS.CellValue): string => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') {
    const o = v as { richText?: { text: string }[]; result?: unknown; text?: unknown };
    if (o.richText) return o.richText.map((t) => t.text).join('');
    if (o.result !== undefined) return String(o.result);
    if (o.text !== undefined) return String(o.text);
    if (v instanceof Date) return v.toISOString();
  }
  return String(v);
};

/** Header names we understand (lowercase, no spaces) -> field. Other tools' exports can be added here. */
const HEADERS: Record<string, keyof ManualCase> = {
  testcaseid: 'id',
  id: 'id',
  title: 'title',
  name: 'title',
  folder: 'folder',
  parentfoldername: 'folder', // newer Testiny export: snake_case headers (testcase_id, expected_results, parent_folder_name ...)
  precondition: 'precondition',
  preconditions: 'precondition',
  steps: 'steps',
  expectedresult: 'expected',
  expectedresults: 'expected',
  expected: 'expected',
  priority: 'priority',
  type: 'type',
  testcasetype: 'type',
};

/** Reads a Testiny "Export test cases" xlsx (first sheet, header row 1). */
export async function readTestiny(file: string): Promise<ManualCase[]> {
  if (!fs.existsSync(file)) throw new Error(`File not found: ${file}`);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.worksheets[0];
  const cols: Partial<Record<keyof ManualCase, number>> = {};
  ws.getRow(1).eachCell((c, n) => {
    const key = HEADERS[text(c.value).replace(/[\s_]+/g, '').toLowerCase()];
    if (key && !cols[key]) cols[key] = n;
  });
  if (!cols.id || !cols.title) throw new Error(`${file}: needs "Test case ID" and "Title" columns (found: ${ws.getRow(1).values})`);
  const cases: ManualCase[] = [];
  ws.eachRow((row, i) => {
    if (i === 1) return;
    const get = (k: keyof ManualCase) => (cols[k] ? text(row.getCell(cols[k]!).value).trim() : '');
    const id = get('id');
    if (!id) return;
    cases.push({
      id,
      title: get('title'),
      folder: get('folder'),
      precondition: get('precondition'),
      steps: cleanLines(get('steps')),
      expected: cleanLines(get('expected')),
      priority: get('priority'),
      type: get('type'),
    });
  });
  return cases;
}
