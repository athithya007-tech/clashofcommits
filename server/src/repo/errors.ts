/** Repository error types thrown by the data layer and mapped to HTTP codes by the API. Part of the repo layer (see ../repo.ts). */
import { type GraphError } from '../../../shared/types';

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** A lease-holder write lost its fence (stale epoch / not owner) or tried an illegal transition. */
export class InvalidTransitionOrFenced extends Error {
  override readonly name = 'InvalidTransitionOrFenced';
}

export class WorkflowNotFound extends Error {
  override readonly name = 'WorkflowNotFound';
}

/** 409 NOT_PUBLISHED (§8.2). */
export class NotPublished extends Error {
  override readonly name = 'NotPublished';
  readonly code = 'NOT_PUBLISHED';
}

/** 400 INVALID_GRAPH (§8.1). */
export class InvalidGraph extends Error {
  override readonly name = 'InvalidGraph';
  readonly code = 'INVALID_GRAPH';
  constructor(readonly details: GraphError[]) {
    super(`invalid graph: ${details.map((d) => d.code).join(', ')}`);
  }
}
