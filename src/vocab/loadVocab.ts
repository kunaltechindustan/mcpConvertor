import fs from 'node:fs';
import path from 'node:path';
import { settings } from '../config.ts';

/** Shape of GameTest's vocab.json (made by `npm run vocab:export` in GameTest). */
export interface Vocab {
  schemaVersion: string;
  generatedAt: string;
  contentHash: string;
  actions: { name: string; description: string; needs: string; example: string }[];
  targets: { game: { name: string; description: string }[]; html: { name: string; description: string }[]; playWindow: string[]; prefixes: string[] };
  checks: { name: string; description: string; valueKind: string; examples: string[] }[];
  enums: Record<string, string[]>;
  screens: Record<string, { width: number; height: number }>;
  numberCompare: string[];
  rules: VocabRule[];
  columns: string[];
  testCaseColumns: string[];
  games: Record<string, string>[];
  cases: { testCaseId: string; title: string; gameId: string; tags: string; steps: Record<string, string>[] }[];
  /** vocab 1.1+: SpinUntil conditions (Target) and their regexes */
  spinUntil?: { name: string; description: string }[];
  spinUntilPatterns?: Record<string, string>;
  /** vocab 1.1+: rule names of the GameRules sheet */
  gameRules?: { name: string; example: string; description: string }[];
  /** vocab 1.1+: games that have win rules (Paytable + GameRules sheets) and can use SpinMany / SpinUntil / winRules */
  winRules?: { gameId: string; paytable: Record<string, string>[]; rules: Record<string, string> }[];
}
export interface VocabRule {
  id?: string;
  action?: string[];
  assert?: string[];
  require?: string[];
  requireOneOf?: string[][];
  targetIn?: string;
  /** Target must match this regex (vocab 1.1+: SpinUntil conditions) */
  targetPattern?: string;
  /** Text must match this regex (e.g. Replay = event ID, SpinMany = a number) */
  textPattern?: string;
  /** the case's game needs win rules (Paytable / GameRules); GameTest's own check enforces it */
  gameHasRules?: boolean;
  textIn?: string;
  valueIn?: string;
  multi?: string;
  when?: Record<string, string>;
  after?: string | string[];
  message: string;
}

/** The vocab.json major version this converter understands. */
export const SUPPORTED_MAJOR = 1;

let cache: { file: string; mtime: number; vocab: Vocab; warnings: string[] } | undefined;

/** Loads vocab.json from GameTest; reloaded whenever the file changes. */
export function loadVocab(): { vocab: Vocab; warnings: string[]; file: string } {
  const s = settings();
  const file = path.join(s.gametestPath, s.vocabFile);
  if (!fs.existsSync(file)) {
    throw new Error(`vocab.json not found at ${file}. Run "npm run vocab:export" in GameTest (${s.gametestPath}), or set GAMETEST_PATH.`);
  }
  const mtime = fs.statSync(file).mtimeMs;
  if (cache && cache.file === file && cache.mtime === mtime) return cache;
  const vocab = JSON.parse(fs.readFileSync(file, 'utf8')) as Vocab;
  const warnings: string[] = [];
  const major = Number(String(vocab.schemaVersion ?? '0').split('.')[0]);
  if (major !== SUPPORTED_MAJOR) {
    warnings.push(`vocab.json schemaVersion ${vocab.schemaVersion} (this converter expects ${SUPPORTED_MAJOR}.x). Output may be wrong; update MCPTestConvertor.`);
  }
  const ageDays = (Date.now() - Date.parse(vocab.generatedAt)) / 86_400_000;
  if (ageDays > 14) warnings.push(`vocab.json is ${Math.round(ageDays)} days old; run "npm run vocab:export" in GameTest.`);
  cache = { file, mtime, vocab, warnings };
  return cache;
}

export const actionNames = (v: Vocab) => v.actions.map((a) => a.name);
export const checkNames = (v: Vocab) => v.checks.map((c) => c.name);
