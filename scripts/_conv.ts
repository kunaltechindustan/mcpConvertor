import { findFolder, casesOfFolder, toManualCase } from '../src/testiny/client.ts';
import { convertCases } from '../src/convert/index.ts';
const all = await casesOfFolder(await findFolder(process.argv[2]));
const ids = process.argv.slice(3);
const manual = all.filter(({ tc }) => ids.includes(String((tc as any).id))).map(({ tc, folderPath }) => toManualCase(tc, folderPath));
for (const m of manual) console.log(`\nTESTINY ${m.id}:`, JSON.stringify({ title: m.title, steps: m.steps, expected: m.expected }));
const { cases } = convertCases(manual, {});
for (const c of cases) {
  console.log(`\n${c.testCaseId} ${c.status}  ${c.title}`);
  for (const r of c.rows) console.log(`  ${r.StepID} ${[r.Action, r.Target, r.Text && `Text ${r.Text}`, r.Assert && `Assert ${r.Assert}`, r.Value !== undefined && r.Value !== '' ? `Value ${r.Value}` : ''].filter(Boolean).join(' | ')}   [${r.Rule ?? ''}]`);
  for (const n of c.notes) console.log(`  - ${n.kind}: ${n.message}  ["${n.phrase.slice(0, 70)}"]`);
}
