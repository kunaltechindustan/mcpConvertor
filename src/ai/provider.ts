/**
 * The AI ("agentic") side of the MCP: switched OFF until an API key exists.
 *
 *   ANTHROPIC_API_KEY set (Windows user variable)  -> the healer asks Claude FIRST for a fix of a failed step of a
 *                                                     NEW rule; the converter asks Claude for the phrases the local
 *                                                     rules cannot convert when a folder converts below
 *                                                     ai.convertBelowPercent (see src/ai/convertAi.ts)
 *   only groq_demo_key set                           -> the same, with the free Groq demo key (ai.groqModel)
 *   no key                                          -> local healer / local rules only; the report lists what the
 *                                                     AI would have done (AI queue)
 *
 * Settings: config/settings.yaml  ai.model, ai.enabled (auto = on when the key exists, off = never).
 * Every AI answer passes the same checks as a person's: GameTest vocabulary, no invented expected values,
 * heals never change Assert / Value / Text.
 */
import { settings } from '../config.ts';
import type { StepRow } from '../types.ts';
import type { Heal, StepFailure } from '../heal/healer.ts';
import { aiAvailable, aiLabel, aiModel, aiProvider, callClaude, parseJson } from './claude.ts';

export interface AiHealer {
  model: string;
  proposeHeal(f: StepFailure, row: StepRow): Promise<Heal | undefined>;
}

export function aiStatus(): { on: boolean; why: string } {
  if ((settings().ai?.enabled ?? 'auto') === 'off') return { on: false, why: 'switched off in config/settings.yaml (ai.enabled: off)' };
  if (!aiAvailable() && !aiProvider()) return { on: false, why: 'no ANTHROPIC_API_KEY (or groq_demo_key) yet - local rules / local healer only' };
  return { on: true, why: `on (${aiLabel()})` };
}

const HEAL_SYSTEM = [
  'You fix failing steps of GameTest, a Playwright test framework for Stake Engine canvas games driven by Excel rows.',
  'The failing step comes from a NEW converter rule, so the automation itself may be wrong.',
  'Propose ONE fix that changes only HOW the step acts. Allowed: Target, X, Y, Key, DurationMs of the step, or one step inserted',
  'before it whose Action is Wait, WaitIdle or Hover. Never change Assert, Value or Text. If no safe fix exists, answer {"none": true}.',
  'Answer with JSON only: {"what": "...", "set": {...}} or {"what": "...", "before": {"Action": "WaitIdle", "DurationMs": 60000}}',
].join('\n');

/** The AI healer, or undefined when it is off (no key / switched off). */
export function aiHealer(): AiHealer | undefined {
  if (!aiStatus().on) return undefined;
  return {
    model: aiModel(),
    async proposeHeal(f, row) {
      const answer = await callClaude({ system: HEAL_SYSTEM, user: `Step: ${JSON.stringify(row)}\nError: ${f.error}`, maxTokens: 4000 });
      const json = parseJson<{ none?: boolean; what?: string; set?: Heal['set']; before?: StepRow }>(answer);
      if (json.none) return undefined;
      return { by: 'ai', what: json.what ?? 'AI fix', set: json.set, before: json.before };
    },
  };
}
