/** Shared types. */

/** One manual test case as QA wrote it (normalized from a Testiny export or typed in). */
export interface ManualCase {
  id: string;
  title: string;
  folder: string;
  precondition: string;
  steps: string[];
  expected: string[];
  priority?: string;
  type?: string;
  /** TestCaseID prefix: Testiny API cases use "TC-" (as in the Testiny UI); Excel exports use settings caseIdPrefix */
  idPrefix?: string;
  /** where it came from (Testiny API: project / folder ids, modified time) */
  source?: { kind: 'testiny-api' | 'excel'; projectId?: number; modifiedAt?: string; etag?: string };
}

export const COLUMNS = [
  'TestCaseID', 'StepID', 'Action', 'Target', 'X', 'Y', 'Key', 'Text', 'DeltaX', 'DeltaY', 'DurationMs',
  'Assert', 'Value', 'Screenshot', 'ScreenshotName', 'Description', 'Enabled', 'OnFail',
  // which converter rule(s) made the row ("spin-until-win,win-visible"): the healer only heals steps of rules not yet proven
  'Rule',
] as const;
export type Column = (typeof COLUMNS)[number];

/** One MainSheet row (cells as strings/numbers; empty = ''). */
export type StepRow = Partial<Record<Column, string | number>>;

export type Status = 'AUTO' | 'PARTIAL' | 'MANUAL';

export interface Note {
  kind: 'unconverted' | 'manual' | 'missing-value' | 'invalid' | 'info';
  phrase: string;
  message: string;
  gap?: string;
}

export interface ConvertedCase {
  manualId: string;
  testCaseId: string;
  title: string;
  gameId: string;
  tags: string;
  status: Status;
  rows: StepRow[];
  notes: Note[];
  rulesUsed: string[];
  /** expected run time in minutes (spins x seconds per spin + game open) */
  estimatedMin?: number;
  /** longer than settings longCaseMinutes: written switched off, tagged "long" */
  long?: boolean;
}

/** Rule as written in rules/*.yaml. */
export interface RuleRow extends StepRow {
  if?: string;
}
export interface Rule {
  id: string;
  kind: 'action' | 'check' | 'context' | 'manual' | 'ignore';
  match: string[];
  rows?: RuleRow[];
  priority?: number;
  note?: string;
  reason?: string;
  gap?: string;
  /** action/check rule that converts only part of the phrase: rows are kept, the case becomes PARTIAL with this reason */
  partial?: string;
  source?: string;
}

export interface GameConfig {
  folderMatch: string;
  gameId: string;
  defaultBet?: number | null;
  pickBet?: number | null;
  minBet?: number | null;
  maxBet?: number | null;
  autoplayCount?: number | null;
  [key: string]: unknown;
}
