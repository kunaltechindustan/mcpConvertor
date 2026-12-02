import { spawnSync } from 'node:child_process';
import { settings } from '../config.ts';

/**
 * Runs GameTest's own validation (`npm run excel:list`) on a workbook: GameTest reads it with
 * WORKBOOK=<file> and lists the tests, or prints every problem in the sheets ("Workbook has N problem(s)").
 * When cases are written OFF (--disable, Enabled = 0), Playwright says "No tests found",
 * but the workbook was still read and checked, so that counts as OK with 0 enabled tests.
 */
export function runExcelList(workbook: string): { ok: boolean; output: string; tests: number } {
  const s = settings();
  // one fixed command string (no user input in it); the workbook path goes in through the env
  const r = spawnSync('npm run excel:list', {
    cwd: s.gametestPath,
    env: { ...process.env, WORKBOOK: workbook },
    encoding: 'utf8',
    shell: true,
    timeout: 180_000,
  });
  const output = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
  const m = output.match(/Total:\s*(\d+)\s*tests?/i);
  const tests = m ? Number(m[1]) : 0;
  const workbookProblems = /Workbook has \d+ problem|Workbook not found|Error: (?!No tests found)/i.test(output);
  const onlyDisabled = /No tests found/i.test(output) && !workbookProblems;
  return { ok: (r.status === 0 && !workbookProblems) || onlyDisabled, output, tests };
}
