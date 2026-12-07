/**
 * One small Claude Messages API call used by the AI healer and the AI converter (raw HTTPS, no extra package).
 * Key: ANTHROPIC_API_KEY (Windows user variable; read from the saved user variables when the terminal started
 * before it was set). Model: config/settings.yaml ai.model.
 * TEMPORARY demo: without ANTHROPIC_API_KEY, the user variable demo_key is used with the Anthropic-compatible relay in
 * ai.demoBaseUrl (llmsrelay.com: same /v1/messages request). Remove demo_key / ai.demoBaseUrl when the real key is back.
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

function envKey(name: string): string | undefined {
  if (savedKeys.has(name)) return savedKeys.get(name);
  let key: string | undefined;
  // Windows: the SAVED user variable wins. A terminal opened inside an app (VS Code, Claude, Windows Terminal) keeps the
  // value from when that app started, so after replacing a key it would still send the old (revoked) one.
  if (process.platform === 'win32' && !process.env.GAMETEST_KEY_FROM_PROCESS) {
    try {
      key = execFileSync('powershell', ['-NoProfile', '-Command', `[Environment]::GetEnvironmentVariable('${name}','User')`], { encoding: 'utf8', windowsHide: true }).trim();
    } catch {
      /* fall back to the process copy */
    }
  }
  key = key || process.env[name]?.trim() || undefined;
  if (key) process.env[name] = key; // child processes get the same (current) key
  savedKeys.set(name, key);
  return key;
}
/** Read once per run: the saved value does not change while a conversion runs. */
const savedKeys = new Map<string, string | undefined>();

export const anthropicKey = () => envKey('ANTHROPIC_API_KEY');

/** Where calls go: Anthropic with ANTHROPIC_API_KEY, otherwise the demo relay with demo_key (temporary). */
export function aiEndpoint(): { key: string; base: string; demo: boolean } | undefined {
  const real = anthropicKey();
  if (real) return { key: real, base: 'https://api.anthropic.com', demo: false };
  const base = settings().ai?.demoBaseUrl?.trim();
  const demo = base ? envKey('demo_key') : undefined;
  return demo && base ? { key: demo, base: base.replace(/\/+$/, '').replace(/\/v1$/, ''), demo: true } : undefined;
}

export function aiModel(): string {
  return settings().ai?.model ?? 'claude-sonnet-5-5';
}

/** Short label for reports, e.g. "claude-sonnet-5-5" or "claude-sonnet-5-5 via demo relay". */
export const aiLabel = () => `${aiModel()}${aiEndpoint()?.demo ? ' via demo relay' : ''}`;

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
  return !!aiEndpoint();
}

/** Sends one request; returns the answer text. Throws with a short reason on refusal / HTTP errors. */
export async function callClaude(req: ClaudeRequest): Promise<string> {
  if (transport) return transport(req);
  const ep = aiEndpoint();
  if (!ep) throw new Error('no ANTHROPIC_API_KEY');
  const wrong = ep.demo ? undefined : keyMismatch();
  if (wrong) throw new Error(wrong);
  const res = await fetch(`${ep.base}/v1/messages`, {
    method: 'POST',
    headers: { 'x-api-key': ep.key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    signal: AbortSignal.timeout(180_000),
    body: JSON.stringify({
      model: aiModel(),
      // thinking tokens count towards max_tokens: leave room for them
      max_tokens: req.maxTokens ?? 8000,
      system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: req.user }],
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${ep.demo ? 'Demo relay' : 'Claude API'} ${res.status}: ${text.replace(/\s+/g, ' ').slice(0, 300)}`);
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
