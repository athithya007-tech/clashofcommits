/**
 * npx tsx scripts/reset.ts
 * Deletes engine.db* and mock.db*, recreates engine.db (WAL + §4.1 schema) and seeds the default workflow.
 * mock.db is recreated by the mock process on its next boot (the engine never writes it).
 * Stop `npm run dev` first: open SQLite files cannot be deleted on Windows.
 */
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { defaultEngineDbPath, defaultMockDbPath, openEngineDb, seedDefaultWorkflow } from '../server/src/db';

const SUFFIXES = ['', '-wal', '-shm', '-journal'];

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

function listDbFiles(path: string): string[] {
  const name = basename(path);
  return readdirSync(dirname(path)).filter((f) => f.startsWith(name)).sort();
}

const enginePath = defaultEngineDbPath();
const mockPath = defaultMockDbPath();

const removedEngine = deleteDbFiles(enginePath);
const removedMock = deleteDbFiles(mockPath);
console.log(`deleted: ${[...removedEngine, ...removedMock].join(', ') || '(nothing)'}`);

const db = openEngineDb(enginePath);
const seeded = seedDefaultWorkflow(db);

const journalMode = db.pragma('journal_mode', { simple: true });
const tables = (
  db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[]
).map((r) => r.name);
const wf = db.prepare(`SELECT id, name, version, definition_json FROM workflows`).all() as {
  id: string;
  name: string;
  version: number;
  definition_json: string;
}[];

console.log(`engine.db: ${enginePath}`);
console.log(`files while open: ${listDbFiles(enginePath).join(', ')}`);
console.log(`PRAGMA journal_mode = ${String(journalMode)}`);
console.log(`tables: ${tables.join(', ')}`);
for (const w of wf) {
  const def = JSON.parse(w.definition_json) as { nodes: { id: string }[] };
  console.log(`workflow: ${w.id} "${w.name}" v${w.version} [${def.nodes.map((n) => n.id).join(' -> ')}]${seeded ? ' (seeded)' : ''}`);
}

db.close();
console.log(`files after close: ${listDbFiles(enginePath).join(', ')}`);
console.log('reset: ok');
