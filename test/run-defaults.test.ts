import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import { settings } from '../src/config.ts';
import { applyRunDefaults } from '../src/output/workbookWriter.ts';

test('settings run: block sets BrowserConfig Enabled, ParallelBrowsers and Workers in a new workbook', async () => {
  const s = settings();
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(path.join(s.gametestPath, s.templateFile));
  const read = () => {
    const on: string[] = [];
    wb.getWorksheet('BrowserConfig')!.eachRow((r, n) => {
      if (n > 1 && Number(r.getCell(3).value) === 1) on.push(String(r.getCell(2).value));
    });
    const st: Record<string, unknown> = {};
    wb.getWorksheet('Settings')!.eachRow((r) => (st[String(r.getCell(1).value)] = r.getCell(2).value));
    return { on: on.sort(), parallel: st.ParallelBrowsers, workers: st.Workers };
  };
  applyRunDefaults(wb, { browsers: ['Edge'], parallelBrowsers: false, workers: 1 });
  assert.deepEqual(read(), { on: ['msedge'], parallel: 0, workers: 1 });
  applyRunDefaults(wb, { browsers: 'all', parallelBrowsers: true, workers: 1 });
  assert.deepEqual(read(), { on: ['chrome', 'firefox', 'msedge', 'webkit'], parallel: 1, workers: 1 });
  assert.throws(() => applyRunDefaults(wb, { browsers: ['Opera'] }), /unknown browser/);
});
