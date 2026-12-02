/**
 * Testiny REST client (read only): projects, test case folders and test cases.
 * API key: environment variable TESTINY_API_KEY (Windows user variable), sent as the X-Api-Key header.
 * Docs: https://www.testiny.io/docs/api-quickstart/  (base https://app.testiny.io/api/v1)
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import type { ManualCase } from '../types.ts';

export interface TestinyProject {
  id: number;
  name: string;
  project_key?: string;
}

export interface TestinyFolder {
  id: number;
  title: string;
  project_id: number;
  testcase_folder_parent_id: number;
}

/** A test case as the API returns it (fields we use). Rich text fields are Slate JSON strings. */
export interface TestinyCase {
  id: number;
  title: string;
  project_id: number;
  template: 'STEPS' | 'TEXT' | 'BDD' | string;
  precondition_text?: string | null;
  content_text?: string | null;
  steps_text?: string | null;
  expected_result_text?: string | null;
  bdd_scenarios_text?: string | null;
  priority?: number | string | null;
  testcase_type?: string | null;
  modified_at: string;
  _etag: string;
  is_deleted?: boolean;
}

const BASE = (process.env.TESTINY_URL?.trim() || 'https://app.testiny.io').replace(/\/$/, '') + '/api/v1';

/** Reads the key from the process, or (Windows) from the user variables when the terminal started before it was set. */
export function testinyKey(): string {
  let key = process.env.TESTINY_API_KEY?.trim();
  if (!key && process.platform === 'win32') {
    // the terminal (or VS Code) was opened before the variable was added: read the saved user variable directly
    try {
      key = execFileSync('powershell', ['-NoProfile', '-Command', "[Environment]::GetEnvironmentVariable('TESTINY_API_KEY','User')"], { encoding: 'utf8', windowsHide: true }).trim();
      if (key) process.env.TESTINY_API_KEY = key;
    } catch {
      /* fall through to the message below */
    }
  }
  if (key) return key;
  throw new Error(
    'TESTINY_API_KEY is not set. Add it as a Windows user variable (System > Environment Variables > User variables > New), then open a new terminal.',
  );
}

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown, attempt = 0): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: { 'X-Api-Key': testinyKey(), 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (e) {
    // connection dropped / timed out (seen as "fetch failed"): try again a few times before giving up
    if (attempt < 3) {
      if (attempt === 0) console.log('  Testiny did not answer - trying again ...');
      await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
      return call<T>(method, path, body, attempt + 1);
    }
    const cause = (e as { cause?: { code?: string } }).cause?.code;
    throw new Error(`Cannot reach Testiny (${cause ?? (e as Error).message}) after 4 tries - check the internet / VPN and run the command again`);
  }
  if (res.status === 429 && attempt < 5) {
    // rate limit: back off and retry (Testiny: 1100 reads / minute)
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    return call<T>(method, path, body, attempt + 1);
  }
  const text = await res.text();
  if (res.status === 401 || res.status === 403) throw new Error(`Testiny refused the API key (${res.status}). Check TESTINY_API_KEY and its project access.`);
  if (!res.ok) throw new Error(`Testiny ${method} ${path} failed: ${res.status} ${text.slice(0, 300)}`);
  return JSON.parse(text) as T;
}

/** POST /<entity>/find with paging until every row is read. */
async function findAll<T>(entity: string, params: Record<string, unknown>): Promise<T[]> {
  const out: T[] = [];
  for (let offset = 0; ; offset += 1000) {
    const page = await call<{ data: T[]; meta: { count: number } }>('POST', `/${entity}/find`, { ...params, pagination: { offset, limit: 1000 } });
    out.push(...page.data);
    if (page.data.length < 1000) return out;
  }
}

export const listProjects = () => findAll<TestinyProject>('project', {});

export const listFolders = (projectId: number) => findAll<TestinyFolder>('testcase-folder', { filter: { project_id: projectId } });

/** Test cases directly in one folder (not its subfolders). */
export const casesInFolder = (folderId: number) =>
  findAll<TestinyCase>('testcase', { map: { entities: ['testcase', 'testcase_folder'], ids: { testcase_folder_id: folderId } }, omitLargeValues: false });

export interface FolderRef {
  project: TestinyProject;
  folder: TestinyFolder;
  /** "🤠 Last One Standing > Base Game" */
  path: (id: number) => string;
  /** the folder and all folders under it */
  tree: TestinyFolder[];
}

const plain = (s: string) => s.replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();

/** Finds a folder by name (emoji and case ignored; "Parent > Child" also works), in every project the key can see. */
export async function findFolder(name: string, projectName?: string): Promise<FolderRef> {
  const projects = (await listProjects()).filter((p) => !projectName || plain(p.name) === plain(projectName) || p.project_key === projectName);
  if (!projects.length) throw new Error(`No Testiny project${projectName ? ` "${projectName}"` : ''} visible to this API key`);
  const want = name.split('>').map(plain).filter(Boolean);
  const hits: FolderRef[] = [];
  for (const project of projects) {
    const folders = await listFolders(project.id);
    const byId = new Map(folders.map((f) => [f.id, f]));
    const pathOf = (id: number): string[] => {
      const f = byId.get(id);
      return f ? [...pathOf(f.testcase_folder_parent_id), f.title.trim()] : [];
    };
    for (const f of folders) {
      const p = pathOf(f.id).map(plain);
      if (p.slice(-want.length).join('>') === want.join('>')) {
        const tree = [f];
        for (let i = 0; i < tree.length; i++) tree.push(...folders.filter((c) => c.testcase_folder_parent_id === tree[i].id));
        hits.push({ project, folder: f, tree, path: (id) => pathOf(id).join(' > ') });
      }
    }
  }
  if (!hits.length) throw new Error(`No Testiny folder "${name}". Run: npm run testiny -- folders`);
  if (hits.length > 1) throw new Error(`"${name}" matches ${hits.length} folders: ${hits.map((h) => `${h.project.name} / ${h.path(h.folder.id)}`).join('; ')}. Use "Parent > Child".`);
  return hits[0];
}

/** Every case of the folder and its subfolders, with the folder path it sits in. */
export async function casesOfFolder(ref: FolderRef): Promise<{ tc: TestinyCase; folderPath: string }[]> {
  const out: { tc: TestinyCase; folderPath: string }[] = [];
  const seen = new Set<number>();
  for (const f of ref.tree)
    for (const tc of await casesInFolder(f.id))
      if (!seen.has(tc.id) && !tc.is_deleted) {
        seen.add(tc.id);
        out.push({ tc, folderPath: ref.path(f.id) });
      }
  return out;
}

// ---------------------------------------------------------------- rich text (Slate JSON) -> lines

interface SlateNode {
  t?: string;
  text?: string;
  children?: SlateNode[];
  c?: SlateNode[];
}

const nodeText = (n: SlateNode): string => (typeof n.text === 'string' ? n.text : (n.children ?? n.c ?? []).map(nodeText).join(n.t === 'p' ? '' : ''));

/** Paragraph-ish blocks of a Slate tree as separate lines. */
function blocks(n: SlateNode, out: string[] = []): string[] {
  const kids = n.children ?? n.c ?? [];
  const isBlock = n.t === 'p' || n.t === 'li' || /^h\d$/.test(n.t ?? '');
  if (isBlock) {
    const t = nodeText(n).trim();
    if (t) out.push(t);
    return out;
  }
  for (const k of kids) blocks(k, out);
  return out;
}

/** Rich text field -> plain lines (accepts Slate JSON, "<!--markdown-->" text or plain text). */
export function richLines(value: string | null | undefined): string[] {
  if (!value) return [];
  const v = value.trim();
  if (v.startsWith('{')) {
    try {
      return blocks(JSON.parse(v) as SlateNode);
    } catch {
      /* not JSON after all */
    }
  }
  return v
    .replace(/^<!--markdown-->/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

/** STEPS template: a table, one row per step: [step, expected result]. */
export function stepTable(value: string | null | undefined): { step: string; expected: string }[] {
  if (!value?.trim().startsWith('{')) return [];
  try {
    const root = JSON.parse(value) as SlateNode;
    const rows: { step: string; expected: string }[] = [];
    const walk = (n: SlateNode) => {
      if (n.t === 'tr') {
        const cells = (n.children ?? []).filter((c) => c.t === 'td').map((c) => blocks(c).join('\n'));
        rows.push({ step: cells[0] ?? '', expected: cells[1] ?? '' });
        return;
      }
      for (const k of n.children ?? n.c ?? []) walk(k);
    };
    walk(root);
    return rows;
  } catch {
    return [];
  }
}

/** Testiny case -> the converter's ManualCase (same shape as a row of the Excel export). */
export function toManualCase(tc: TestinyCase, folderPath: string): ManualCase {
  let steps: string[] = [];
  let expected: string[] = [];
  if (tc.template === 'STEPS') {
    const rows = stepTable(tc.content_text);
    steps = rows.flatMap((r) => r.step.split('\n')).map((s) => s.trim()).filter(Boolean);
    expected = rows.flatMap((r) => r.expected.split('\n')).map((s) => s.trim()).filter(Boolean);
  } else if (tc.template === 'TEXT') {
    steps = richLines(tc.steps_text);
    expected = richLines(tc.expected_result_text);
  } else {
    steps = richLines(tc.bdd_scenarios_text);
  }
  return {
    id: String(tc.id),
    title: tc.title.trim(),
    folder: folderPath,
    precondition: richLines(tc.precondition_text).join('\n'),
    steps,
    expected,
    priority: tc.priority === null || tc.priority === undefined ? '' : String(tc.priority),
    type: tc.testcase_type ?? '',
  };
}

/** Fingerprint of what the converter reads: changes only when the case's text changes. */
export function contentHash(mc: ManualCase): string {
  return createHash('sha256')
    .update(JSON.stringify([mc.title, mc.folder, mc.precondition, mc.steps, mc.expected]))
    .digest('hex')
    .slice(0, 16);
}
