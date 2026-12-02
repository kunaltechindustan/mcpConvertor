import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { projectRoot } from '../src/config.ts';

const text = (r: unknown) => ((r as { content: { text: string }[] }).content[0].text);

test('MCP server: tools listed and callable over stdio', async () => {
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(projectRoot, 'src', 'mcp', 'server.ts')], cwd: projectRoot }));
  try {
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(tools, ['convert_test_cases', 'convert_text', 'get_vocabulary', 'heal_failures', 'learn_from_run', 'read_test_cases', 'save_rule', 'testiny_convert_folder', 'testiny_folders', 'testiny_status', 'testiny_update_folder', 'validate_rows', 'write_to_workbook']);

    const vocab = JSON.parse(text(await client.callTool({ name: 'get_vocabulary', arguments: {} })));
    assert.ok(vocab.gameButtons.includes('spin'));

    const one = JSON.parse(
      text(await client.callTool({ name: 'convert_text', arguments: { title: 'Tap + button once', expected: 'Bet amount increases by one increment', gameId: 'SOL_REACTOR_BETA' } })),
    );
    assert.equal(one.status, 'AUTO');
    assert.equal(one.rows[1].Value, '>1');

    const v = JSON.parse(
      text(await client.callTool({ name: 'validate_rows', arguments: { rows: [{ TestCaseID: 'X', Action: 'opengame' }, { TestCaseID: 'X', Action: 'Assert', Assert: 'turbo', Value: '7' }] } })),
    );
    assert.equal(v.ok, false);
    assert.equal(v.rows[0].Action, 'OpenGame');

    const conv = JSON.parse(text(await client.callTool({ name: 'convert_test_cases', arguments: { file: 'samples/testiny-sol-reactor-control-panel.xlsx', status: 'MANUAL' } })));
    assert.ok(conv.counts.AUTO >= 26);
    assert.ok(conv.cases.every((c: { status: string }) => c.status === 'MANUAL'));
  } finally {
    await client.close();
  }
});
