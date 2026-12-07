import { aiEndpoint, aiLabel, callClaude } from '../src/ai/claude.ts';
const ep = aiEndpoint();
console.log('endpoint:', ep ? (ep.demo ? 'demo relay' : 'Anthropic') : 'none', '|', aiLabel());
try { const r = await callClaude({ system: 'Reply with OK only.', user: 'ping', maxTokens: 20 }); console.log('KEY WORKS, answer:', r.slice(0, 20)); }
catch (e) { console.log('FAILED:', (e as Error).message.slice(0, 200)); }
