/** Workflows, published versions, and run creation (dedupe by trigger key). Part of the repo layer (see ../repo.ts). */
import { validateGraph } from '../../../shared/graph';
import { EMPTY_RUN_CONTEXT, type Guardrails, type TriggerKind, type WorkflowDef } from '../../../shared/types';
import { withImmediateTx, type DB } from '../db';
import { appendEvent, contentHash, newRunId, newWorkflowId } from './core';
import { InvalidGraph, NotPublished, WorkflowNotFound } from './errors';
import { type RunRow, type WorkflowRow } from './rows';

// ---------------------------------------------------------------------------
// Workflows + versions
// ---------------------------------------------------------------------------

export function createWorkflow(
  db: DB,
  wf: { id?: string; name: string; draft: WorkflowDef; guardrails: Guardrails },
  now: number = Date.now(),
): WorkflowRow {
  return withImmediateTx(db, () => {
    const id = wf.id ?? newWorkflowId();
    db.prepare(
      `INSERT INTO workflows (id, name, draft_json, guardrails_json, latest_version, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, ?, ?)`,
    ).run(id, wf.name, JSON.stringify(wf.draft), JSON.stringify(wf.guardrails), now, now);
    return getWorkflow(db, id)!;
  });
}

/** Drafts save even if the graph is invalid (§8.1); the caller zod-parses first. */
export function updateWorkflowDraft(
  db: DB,
  id: string,
  upd: { name?: string; draft: WorkflowDef; guardrails: Guardrails },
  now: number = Date.now(),
): WorkflowRow {
  return withImmediateTx(db, () => {
    const changed = db
      .prepare(`UPDATE workflows SET name = COALESCE(?, name), draft_json = ?, guardrails_json = ?, updated_at = ? WHERE id = ?`)
      .run(upd.name ?? null, JSON.stringify(upd.draft), JSON.stringify(upd.guardrails), now, id).changes;
    if (changed === 0) throw new WorkflowNotFound(`workflow "${id}" not found`);
    return getWorkflow(db, id)!;
  });
}

export function getWorkflow(db: DB, id: string): WorkflowRow | undefined {
  return db.prepare(`SELECT * FROM workflows WHERE id = ?`).get(id) as WorkflowRow | undefined;
}

export function listWorkflows(db: DB): WorkflowRow[] {
  return db.prepare(`SELECT * FROM workflows ORDER BY created_at, id`).all() as WorkflowRow[];
}

/** "Lock & Queue" (fixate): validate the draft and freeze it as the next immutable version. */
export function publishWorkflow(db: DB, id: string, now: number = Date.now()): { version: number; contentHash: string } {
  return withImmediateTx(db, () => {
    const wf = getWorkflow(db, id);
    if (!wf) throw new WorkflowNotFound(`workflow "${id}" not found`);
    const guardrails = JSON.parse(wf.guardrails_json) as Guardrails;
    const v = validateGraph(JSON.parse(wf.draft_json), guardrails);
    if (!v.ok) throw new InvalidGraph(v.errors);
    const hash = contentHash(v.def, guardrails);
    const version = wf.latest_version + 1;
    db.prepare(
      `INSERT INTO workflow_versions (workflow_id, version, definition_json, guardrails_json, content_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(id, version, JSON.stringify(v.def), JSON.stringify(guardrails), hash, now);
    db.prepare(`UPDATE workflows SET latest_version = ?, updated_at = ? WHERE id = ?`).run(version, now, id);
    return { version, contentHash: hash };
  });
}

export function listWorkflowVersions(db: DB, workflowId: string): { version: number; content_hash: string; created_at: number }[] {
  return db
    .prepare(`SELECT version, content_hash, created_at FROM workflow_versions WHERE workflow_id = ? ORDER BY version`)
    .all(workflowId) as { version: number; content_hash: string; created_at: number }[];
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

export interface CreateRunInput {
  workflowId: string;
  version?: number;
  triggerKind: TriggerKind;
  triggerKey: string;
}

/** Create a PENDING run from a published version, or dedupe by (workflow_id, trigger_key). */
export function createRun(db: DB, req: CreateRunInput, now: number = Date.now()): { runId: string; deduplicated: boolean } {
  return withImmediateTx(db, () => {
    const existing = db
      .prepare(`SELECT id FROM workflow_runs WHERE workflow_id = ? AND trigger_key = ?`)
      .pluck()
      .get(req.workflowId, req.triggerKey) as string | undefined;
    if (existing) {
      appendEvent(db, { runId: existing, type: 'RUN_DEDUPLICATED', payload: { triggerKey: req.triggerKey }, now });
      return { runId: existing, deduplicated: true };
    }
    const wf = getWorkflow(db, req.workflowId);
    if (!wf) throw new WorkflowNotFound(`workflow "${req.workflowId}" not found`);
    const version = req.version ?? wf.latest_version;
    const ver = db
      .prepare(`SELECT * FROM workflow_versions WHERE workflow_id = ? AND version = ?`)
      .get(req.workflowId, version) as
      | { version: number; definition_json: string; guardrails_json: string; content_hash: string }
      | undefined;
    if (!ver) throw new NotPublished(`workflow "${req.workflowId}" version ${version} is not published`);

    const def = JSON.parse(ver.definition_json) as WorkflowDef;
    const guardrails = JSON.parse(ver.guardrails_json) as Guardrails;
    const trigger = def.nodes.find((n) => n.config.kind === 'trigger');
    if (!trigger) throw new InvalidGraph([{ code: 'NO_TRIGGER', message: 'published version has no trigger' }]);

    const runId = newRunId();
    db.prepare(
      `INSERT INTO workflow_runs
         (id, workflow_id, workflow_version, definition_snapshot, guardrails_snapshot, content_hash,
          trigger_kind, trigger_key, status, cursor_node_id, context_json, next_wake_at, deadline_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, 0, ?, ?)`,
    ).run(
      runId, wf.id, ver.version, ver.definition_json, ver.guardrails_json, ver.content_hash,
      req.triggerKind, req.triggerKey, trigger.id, JSON.stringify(EMPTY_RUN_CONTEXT),
      now + guardrails.maxRunMinutes * 60_000, now,
    );
    appendEvent(db, {
      runId, type: 'RUN_CREATED',
      payload: { workflowId: wf.id, version: ver.version, contentHash: ver.content_hash, triggerKind: req.triggerKind, triggerKey: req.triggerKey },
      now,
    });
    return { runId, deduplicated: false };
  });
}

export function getRun(db: DB, runId: string): RunRow | undefined {
  return db.prepare(`SELECT * FROM workflow_runs WHERE id = ?`).get(runId) as RunRow | undefined;
}
