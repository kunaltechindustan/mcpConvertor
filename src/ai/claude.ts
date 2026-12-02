/**
 * One small Claude Messages API call used by the AI healer and the AI converter (raw HTTPS, no extra package).
 * Key: ANTHROPIC_API_KEY (Windows user variable; read from the saved user variables when the terminal started
 * before it was set). Model: config/settings.yaml ai.model.
 * Tests replace the transport with setClaudeTransport(fake) - no network, no key.
 */
import { execFileSync } from 'node:child_process';
import { settings } from '../config.ts';

export interface ClaudeRequest {
  /** stable part (vocabulary, rules): sent first and cached, so repeated calls cost ~10% for it */
  system: string;
  /** the case / failure at hand */
  user: string;
  maxTokens?: number;
}

export type ClaudeTransport = (req: ClaudeRequest) => Promise<string>;

let transport: ClaudeTransport | undefined;

/** Tests: answer every Claude call with this function instead of the API. */
export function setClaudeTransport(fake: ClaudeTransport | undefined) {
  transport = fake;
}

export function anthropicKey(): string | undefined {
  let key = process.env.ANTHROPIC_API_KEY?.trim();
  if (!key && process.platform === 'win32') {
    try {
      key = execFileSync('powershell', ['-NoProfile', '-Command', "[Environment]::GetEnvironmentVariable('ANTHROPIC_API_KEY','User')"], { encoding: 'utf8', windowsHide: true }).trim();
      if (key) process.env.ANTHROPIC_API_KEY = key;
    } catch {
      /* no key */
    }
  }
  return key || undefined;
}

export function aiModel(): string {
  return settings().ai?.model ?? 'claude-sonnet-5-5';
}

/** Short label for reports, e.g. "claude-sonnet-5-5". */
export const aiLabel = () => aiModel();

/** A clear reason when ANTHROPIC_API_KEY does not hold a Claude key (they start with sk-ant-); the key is never printed. */
export function keyMismatch(): string | undefined {
  const key = anthropicKey();
  if (!key || key.startsWith('sk-ant-')) return undefined;
  return 'ANTHROPIC_API_KEY does not hold an Anthropic (Claude) key - Claude keys start with sk-ant-';
}

/** True for errors where every next call would fail the same way (bad key, no access). */
export const isAuthError = (msg: string) => /\b(401|403)\b|invalid[_ ]api[_ ]key|authentication|does not hold an Anthropic/i.test(msg);

/** True when a call can be made (a test transport, or a key and AI not switched off). */
export function aiAvailable(): boolean {
  if (transport) return true;
  if (process.env.MCPTC_NO_AI === '1') return false; // tests: never reach the real API
  if ((settings().ai?.enabled ?? 'auto') === 'off') return false;
  return !!anthropicKey();
}

/** Sends one request; returns the answer text. Throws with a short reason on refusal / HTTP errors. */
export async function callClaude(req: ClaudeRequest): Promise<string> {
  if (transport) return transport(req);
  const key = anthropicKey();
  if (!key) throw new Error('no ANTHROPIC_API_KEY');
  const wrong = keyMismatch();
  if (wrong) throw new Error(wrong);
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
  if (!res.ok) throw new Error(`Claude API ${res.status}: ${text.replace(/\s+/g, ' ').slice(0, 300)}`);
  const body = JSON.parse(text) as { stop_reason?: string; content?: { type: string; text?: string }[] };
  if (body.stop_reason === 'refusal') throw new Error('Claude declined this request');
  return (body.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n');
}

/** The first {...} JSON object in an answer (models sometimes add a sentence around it). */
export function parseJson<T>(answer: string): T {
  const start = answer.indexOf('{');
  const end = answer.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('the AI answer has no JSON');
  return JSON.parse(answer.slice(start, end + 1)) as T;
}
