/**
 * One small AI call used by the AI healer and the AI converter (raw HTTPS, no extra package).
 *
 * Providers (config/settings.yaml ai.provider: auto | anthropic | groq):
 *   anthropic  key ANTHROPIC_API_KEY, model ai.model (default claude-sonnet-5-5)   - the main provider
 *   groq       key groq_demo_key (or GROQ_API_KEY), model ai.groqModel (default openai/gpt-oss-120b) - free demo key
 *   auto       Claude when ANTHROPIC_API_KEY exists, otherwise Groq when its key exists, otherwise AI off
 * Keys are Windows user variables; read from the saved user variables when the terminal started before they were set.
 * Groq's free tier allows ~8,000 tokens a minute: a "rate limit" answer (429) is waited out and retried.
 * Tests replace the transport with setClaudeTransport(fake) - no network, no key.
 */
import { execFileSync } from 'node:child_process';
import { settings } from '../config.ts';

export interface ClaudeRequest {
  /** stable part (vocabulary, rules): sent first and cached (Claude), so repeated calls cost ~10% for it */
  system: string;
  /** the case / failure at hand */
  user: string;
  maxTokens?: number;
}

export type ClaudeTransport = (req: ClaudeRequest) => Promise<string>;
export type AiProvider = 'anthropic' | 'groq';

let transport: ClaudeTransport | undefined;

/** Tests: answer every AI call with this function instead of the API. */
export function setClaudeTransport(fake: ClaudeTransport | undefined) {
  transport = fake;
}

/** A key from the process environment, or the saved Windows user variable (terminal opened before it was added). */
function envKey(...names: string[]): string | undefined {
  for (const name of names) {
    let key = process.env[name]?.trim();
    if (!key && process.platform === 'win32') {
      try {
        key = execFileSync('powershell', ['-NoProfile', '-Command', `[Environment]::GetEnvironmentVariable('${name}','User')`], { encoding: 'utf8', windowsHide: true }).trim();
        if (key) process.env[name] = key;
      } catch {
        /* no key */
      }
    }
    if (key) return key;
  }
  return undefined;
}

export const anthropicKey = () => envKey('ANTHROPIC_API_KEY');
export const groqKey = () => envKey('groq_demo_key', 'GROQ_API_KEY');

/** Which provider a call goes to (undefined = no key for the chosen provider). */
export function aiProvider(): AiProvider | undefined {
  const want = settings().ai?.provider ?? 'auto';
  if (want === 'anthropic') return anthropicKey() ? 'anthropic' : undefined;
  if (want === 'groq') return groqKey() ? 'groq' : undefined;
  if (anthropicKey()) return 'anthropic';
  if (groqKey()) return 'groq';
  return undefined;
}

export function aiModel(): string {
  const s = settings().ai;
  return aiProvider() === 'groq' ? (s?.groqModel ?? 'openai/gpt-oss-120b') : (s?.model ?? 'claude-sonnet-5-5');
}

/** Short label for reports: "claude-sonnet-5-5 (Anthropic)" / "openai/gpt-oss-120b (Groq demo key)". */
export function aiLabel(): string {
  const p = aiProvider();
  return p ? `${aiModel()} (${p === 'groq' ? 'Groq demo key' : 'Anthropic'})` : 'no AI key';
}

/** True when a call can be made (a test transport, or a key and AI not switched off). */
export function aiAvailable(): boolean {
  if (transport) return true;
  if (process.env.MCPTC_NO_AI === '1') return false; // tests: never reach the real API
  if ((settings().ai?.enabled ?? 'auto') === 'off') return false;
  return !!aiProvider();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Sends one request; returns the answer text. Throws with a short reason on refusal / HTTP errors. */
export async function callClaude(req: ClaudeRequest): Promise<string> {
  if (transport) return transport(req);
  if (aiProvider() === 'groq') return callGroq(req);
  const key = anthropicKey();
  if (!key) throw new Error('no AI key (ANTHROPIC_API_KEY or groq_demo_key)');
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: aiModel(),
      // thinking tokens count towards max_tokens: leave room for them
      max_tokens: req.maxTokens ?? 8000,
      system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: req.user }],
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Claude API ${res.status}: ${text.slice(0, 300)}`);
  const body = JSON.parse(text) as { stop_reason?: string; content?: { type: string; text?: string }[] };
  if (body.stop_reason === 'refusal') throw new Error('Claude declined this request');
  return (body.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n');
}

/** Groq (OpenAI-style chat API). Free tier: small answers, JSON mode, 429 = wait and retry. */
async function callGroq(req: ClaudeRequest): Promise<string> {
  const key = groqKey();
  if (!key) throw new Error('no groq_demo_key');
  const model = aiModel();
  const body: Record<string, unknown> = {
    model,
    // the free tier counts max_tokens against 8,000 tokens a minute: keep it small
    max_tokens: Math.min(req.maxTokens ?? 3000, Number(settings().ai?.groqMaxTokens ?? 3000)),
    temperature: 0.2,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: req.system },
      { role: 'user', content: req.user },
    ],
  };
  if (model.startsWith('openai/gpt-oss')) body.reasoning_effort = 'low';
  for (let attempt = 1; ; attempt++) {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    if (res.status === 429 && attempt <= 4) {
      // per-minute limit: wait what Groq says (retry-after, seconds), at least 5 s, at most 65 s
      const wait = Math.min(65, Math.max(5, Number(res.headers.get('retry-after')) || 20));
      console.log(`  Groq rate limit (free tier) - waiting ${wait}s, then trying again (${attempt}/4)`);
      await sleep(wait * 1000);
      continue;
    }
    if (!res.ok) throw new Error(`Groq API ${res.status}: ${text.slice(0, 300)}`);
    const json = JSON.parse(text) as { choices?: { message?: { content?: string } }[] };
    return json.choices?.[0]?.message?.content ?? '';
  }
}

/** The first {...} JSON object in an answer (models sometimes add a sentence around it). */
export function parseJson<T>(answer: string): T {
  const start = answer.indexOf('{');
  const end = answer.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('the AI answer has no JSON');
  return JSON.parse(answer.slice(start, end + 1)) as T;
}
