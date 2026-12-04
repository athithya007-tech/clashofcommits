/**
 * npx tsx scripts/reset.ts
 * Deletes data/engine.db*, data/mock.db*, and data/frames/*;
 * recreates data/engine.db and dynamically seeds shared/templates/*.json.
 * Stop `npm run dev` / `npm run demo` first: open SQLite files cannot be deleted on Windows.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openEngineDb } from '../server/src/db';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SUFFIXES = ['', '-wal', '-shm', '-journal'];

function resolveDataDir(): string {
  return process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : resolve(REPO_ROOT, 'data');
}

function deleteDbFiles(path: string): string[] {
  const removed: string[] = [];
  for (const s of SUFFIXES) {
    const f = path + s;
    if (!existsSync(f)) continue;
    try {
      rmSync(f);
      removed.push(basename(f));
    } catch (err) {
      console.error(`reset: could not delete ${f} (${(err as Error).message}). Is the API, worker or mock still running?`);
      process.exit(1);
    }
  }
  return removed;
}

function clearFramesDir(framesDir: string): number {
  if (!existsSync(framesDir)) {
    mkdirSync(framesDir, { recursive: true });
    return 0;
  }
  let count = 0;
  for (const entry of readdirSync(framesDir)) {
    rmSync(resolve(framesDir, entry), { recursive: true, force: true });
    count += 1;
  }
  return count;
}

function listDbFiles(path: string): string[] {
  const name = basename(path);
  return readdirSync(dirname(path)).filter((f) => f.startsWith(name)).sort();
}

interface TemplateFile {
  id?: unknown;
  name?: unknown;
  version?: unknown;
  definition?: unknown;
}

function seedTemplates(db: ReturnType<typeof openEngineDb>, templatesDir: string): string[] {
  if (!existsSync(templatesDir)) return [];
  const files = readdirSync(templatesDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  if (files.length === 0) return [];

  const now = Date.now();
  const stmt = db.prepare(
    `INSERT OR REPLACE INTO workflows (id, name, version, definition_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );

  const seeded: string[] = [];
  for (const file of files) {
    const raw = readFileSync(resolve(templatesDir, file), 'utf8');
    const parsed = JSON.parse(raw) as TemplateFile;
    const fallbackId = basename(file, '.json');
    const id = typeof parsed.id === 'string' && parsed.id.length > 0 ? parsed.id : fallbackId;
    const name = typeof parsed.name === 'string' && parsed.name.length > 0 ? parsed.name : id;
    const version = typeof parsed.version === 'number' && Number.isInteger(parsed.version) ? parsed.version : 1;
    const definitionJson = parsed.definition !== undefined ? JSON.stringify(parsed.definition) : raw;
    stmt.run(id, name, version, definitionJson, now, now);
    seeded.push(`${id} (${file})`);
  }
  return seeded;
}

const dataDir = resolveDataDir();
const framesDir = resolve(dataDir, 'frames');
mkdirSync(dataDir, { recursive: true });

const enginePath = resolve(dataDir, 'engine.db');
const mockPath = resolve(dataDir, 'mock.db');

const removedEngine = deleteDbFiles(enginePath);
const removedMock = deleteDbFiles(mockPath);
const removedFrames = clearFramesDir(framesDir);

console.log(`data dir: ${dataDir}`);
console.log(`deleted db files: ${[...removedEngine, ...removedMock].join(', ') || '(nothing)'}`);
console.log(`deleted frames: ${removedFrames}`);

const db = openEngineDb(enginePath);
const templatesDir = resolve(REPO_ROOT, 'shared', 'templates');
const seededTemplates = seedTemplates(db, templatesDir);

const journalMode = db.pragma('journal_mode', { simple: true });
const tables = (
  db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[]
).map((r) => r.name);

console.log(`engine.db: ${enginePath}`);
console.log(`files while open: ${listDbFiles(enginePath).join(', ')}`);
console.log(`PRAGMA journal_mode = ${String(journalMode)}`);
console.log(`tables: ${tables.join(', ')}`);
console.log(`templates: ${seededTemplates.join(', ') || '(none)'}`);

db.close();
console.log(`files after close: ${listDbFiles(enginePath).join(', ')}`);
console.log('reset: ok');
