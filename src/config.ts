import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import type { GameConfig } from './types.ts';

export const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const readYaml = <T>(file: string): T => YAML.parse(fs.readFileSync(path.join(projectRoot, file), 'utf8')) as T;

export interface Settings {
  gametestPath: string;
  vocabFile: string;
  templateFile: string;
  outputDir: string;
  caseIdPrefix: string;
  newCasesEnabled: number;
  /** cases expected to run longer than this (minutes) are written switched off and tagged "long" */
  longCaseMinutes: number;
  /** average seconds per spin, for the run-time estimate */
  secondsPerSpin: number;
  /** AI side (healer first, later PARTIAL phrases): enabled auto = on when ANTHROPIC_API_KEY exists */
  /** run defaults written into every NEW workbook (BrowserConfig Enabled, Settings ParallelBrowsers / Workers) */
  run?: { browsers?: string[] | string; parallelBrowsers?: boolean; workers?: number };
  ai?: { enabled?: 'auto' | 'off'; model?: string; demoBaseUrl?: string; convertBelowPercent?: number; maxCasesPerRun?: number };
}

/** Settings (config/settings.yaml), with env overrides. Read on every call so edits apply without a restart. */
export function settings(): Settings {
  const s = readYaml<Settings>('config/settings.yaml');
  const gametestPath = path.resolve(projectRoot, process.env.GAMETEST_PATH?.trim() || s.gametestPath);
  const outputDir = path.resolve(projectRoot, process.env.OUTPUT_DIR?.trim() || s.outputDir);
  return { ...s, gametestPath, outputDir, caseIdPrefix: s.caseIdPrefix ?? 'T', newCasesEnabled: Number(s.newCasesEnabled ?? 1), longCaseMinutes: Number(s.longCaseMinutes ?? 10), secondsPerSpin: Number(s.secondsPerSpin ?? 3) };
}

/** Games from config/games.yaml; spinDefaults (spin budgets for win-tracking cases) fill keys a game does not set. */
export function games(): GameConfig[] {
  const y = readYaml<{ games: GameConfig[]; spinDefaults?: Record<string, number> }>('config/games.yaml');
  return (y.games ?? []).map((g) => ({ ...(y.spinDefaults ?? {}), ...g }));
}

/** Game for a Testiny folder ("☀️ Sol Reactor > Control Panel"), or the one with this id. */
export function gameFor(folderOrId: string): GameConfig | undefined {
  const all = games();
  return all.find((g) => g.gameId === folderOrId) ?? all.find((g) => folderOrId.toLowerCase().includes(g.folderMatch.toLowerCase()));
}
