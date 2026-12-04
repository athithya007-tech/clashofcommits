/** Row types: snake_case mirrors of the engine.db columns (§5.1). Part of the repo layer (see ../repo.ts). */
import { type AlertKind, type ChaosEffect, type ChaosPoint, type DeliveryStatus, type ErrorClass, type EventType, type IntentAction, type IntentStatus, type NodeKind, type RaidStatus, type RunStatus, type StepStatus, type TapTarget, type TriggerKind, type VerdictSource, type WaitReason } from '../../../shared/types';

// ---------------------------------------------------------------------------
// Row types (snake_case = columns of §5.1)
// ---------------------------------------------------------------------------

export interface WorkflowRow {
  id: string;
  name: string;
  draft_json: string;
  guardrails_json: string;
  latest_version: number;
  created_at: number;
  updated_at: number;
}

export interface RunRow {
  id: string;
  workflow_id: string;
  workflow_version: number;
  definition_snapshot: string;
  guardrails_snapshot: string;
  content_hash: string;
  trigger_kind: TriggerKind;
  trigger_key: string;
  status: RunStatus;
  wait_reason: WaitReason | null;
  cursor_node_id: string | null;
  raid_index: number;
  search_attempt: number;
  consecutive_skips: number;
  context_json: string;
  lease_owner: string | null;
  lease_expires_at: number | null;
  lease_epoch: number;
  last_worker_id: string | null;
  next_wake_at: number;
  deadline_at: number;
  pause_requested: 0 | 1 | 2; // 2 = cancel at the next step boundary
  error_message: string | null;
  created_at: number;
  started_at: number | null;
  completed_at: number | null;
}

export interface StepRow {
  id: string;
  run_id: string;
  raid_index: number;
  search_attempt: number;
  node_id: string;
  node_kind: NodeKind;
  label: string;
  step_key: string;
  status: StepStatus;
  attempt: number;
  max_attempts: number;
  branch_taken: string | null;
  output_json: string | null;
  obs_before_json: string | null;
  obs_after_json: string | null;
  frame_before: string | null;
  frame_after: string | null;
  sandbox_json: string | null;
  guardrail_json: string;
  reconcile_json: string | null;
  last_error: string | null;
  error_class: ErrorClass | null;
  reused_count: number;
  worker_pid: number | null;
  lease_epoch: number | null;
  started_at: number;
  completed_at: number | null;
}

export interface IntentRow {
  intent_key: string;
  run_id: string;
  step_id: string;
  raid_index: number;
  action: IntentAction;
  target: TapTarget;
  points_json: string;
  status: IntentStatus;
  verdict_source: VerdictSource | null;
  replayed: 0 | 1;
  result_json: string | null;
  lease_epoch: number;
  created_at: number;
  resolved_at: number | null;
}

export interface RaidIterationRow {
  run_id: string;
  raid_index: number;
  status: RaidStatus;
  searches: number;
  skips: number;
  loot_gold: number;
  loot_elixir: number;
  loot_dark: number;
  trophies_delta: number;
  stars: number;
  walls_upgraded: number;
  gems_spent: number;
  recovered: 0 | 1;
  started_at: number;
  completed_at: number | null;
}

export interface EventRow {
  id: number;
  run_id: string | null;
  raid_index: number | null;
  node_id: string | null;
  event_type: EventType;
  worker_pid: number | null;
  server_pid: number | null;
  lease_epoch: number | null;
  payload_json: string;
  created_at: number;
}

export interface WebhookDeliveryRow {
  id: number;
  event_id: number;
  run_id: string | null;
  kind: AlertKind;
  payload_json: string;
  status: DeliveryStatus;
  attempts: number;
  http_status: number | null;
  next_retry_at: number;
  last_error: string | null;
  created_at: number;
  delivered_at: number | null;
}

export interface ChaosFlagRow {
  id: number;
  point: ChaosPoint;
  raid_index: number | null;
  node_kind: NodeKind | null;
  effect: ChaosEffect;
  created_at: number;
}
