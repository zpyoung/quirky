import type { StableErrorCode } from '../../shared/public-rpc/error-contract'
import {
  WORKSTREAM_ERROR_CODES,
  type WorkstreamErrorCode
} from '../../shared/fork-workstreams/workstream-rpc-contract'
import type {
  WorkstreamEscalateParams,
  WorkstreamEscalateResult,
  WorkstreamEscalationAnswerParams
} from '../../shared/fork-workstreams/workstream-types'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'

/** Who is calling, as the verified orchestration session; null when the caller is not a session. */
export type WorkstreamCaller = { agentSessionId: string | null }

/**
 * Escalation lives outside the record store: a supervisor registers the implementation at startup
 * and the RPC methods delegate here, so this feature compiles and runs without one.
 */
export type WorkstreamEscalationHandler = {
  escalate(
    params: WorkstreamEscalateParams,
    caller: WorkstreamCaller
  ): Promise<WorkstreamEscalateResult>
  answer(params: WorkstreamEscalationAnswerParams): Promise<void>
}

const STABLE_CODE_FOR_WORKSTREAM_ERROR = {
  workstream_not_found: 'not_found',
  not_owner: 'unauthorized',
  workstream_archived: 'conflict',
  todo_not_found: 'not_found',
  todo_ids_mismatch: 'conflict',
  workstream_not_archived: 'conflict',
  worker_not_member: 'invalid_argument',
  invalid_worker_cap: 'invalid_argument',
  workstream_name_required: 'invalid_argument',
  tracker_already_linked: 'conflict',
  tracker_not_found: 'not_found',
  workspace_in_other_workstream: 'conflict',
  cannot_remove_attached: 'conflict',
  workstream_worker_cap: 'conflict',
  attachment_outside_workstream: 'invalid_argument',
  attachment_too_large: 'invalid_argument',
  attachment_source_missing: 'not_found',
  decision_not_found: 'not_found',
  decision_state: 'conflict',
  decision_on_floor: 'conflict',
  precedent_not_allowed: 'invalid_argument',
  rule_not_found: 'not_found',
  caller_not_allowed: 'unauthorized',
  liaison_not_enabled: 'conflict',
  liaison_cannot_start_workers: 'conflict',
  summary_invalid: 'invalid_argument',
  pipeline_not_found: 'not_found',
  pipeline_invalid: 'invalid_argument',
  pipeline_already_exists: 'conflict',
  pipeline_not_active: 'conflict',
  stage_not_found: 'not_found',
  stage_not_open: 'conflict',
  stage_gate_in_progress: 'conflict',
  round_cap_reached: 'conflict',
  round_check_required: 'conflict',
  relaunches_exhausted: 'conflict',
  verdict_from_author: 'unauthorized',
  member_commit_first: 'conflict',
  member_busy: 'conflict',
  member_gate_running: 'conflict',
  stage_outputs_missing: 'conflict',
  stage_required_skip: 'conflict',
  stage_required_skip: 'conflict',
  checkpoint_ambiguous: 'invalid_argument',
  checkpoint_member_unavailable: 'invalid_argument',
  checkpoint_not_found: 'not_found',
  checkpoint_not_open: 'conflict',
  edge_not_found: 'not_found',
  finding_id_prefix: 'invalid_argument',
  finding_not_found: 'not_found',
  finding_not_ruled: 'conflict',
  fix_cast_unavailable: 'conflict',
  fix_packet_id_duplicate: 'invalid_argument',
  fix_packet_member_unknown: 'invalid_argument',
  fix_packets_incomplete: 'conflict',
  fix_packets_overlap: 'conflict',
  graph_already_submitted: 'conflict',
  graph_not_submitted: 'conflict',
  invalid_task_graph: 'invalid_argument',
  lens_already_reported: 'conflict',
  lens_launch_context_missing: 'conflict',
  lens_launch_failed: 'conflict',
  lens_mismatch: 'invalid_argument',
  lens_not_found: 'not_found',
  lens_not_running: 'conflict',
  lens_round_changed: 'conflict',
  lens_round_invalid: 'invalid_argument',
  lens_round_not_found: 'conflict',
  lens_round_not_ready: 'conflict',
  lens_still_running: 'conflict',
  member_dirty_at_open: 'conflict',
  pipeline_run_changed: 'conflict',
  review_fix_batch_pending: 'conflict',
  review_gate_not_green: 'conflict',
  review_member_unavailable: 'conflict',
  review_not_clean: 'conflict',
  review_round_changed: 'conflict',
  review_round_not_ready: 'conflict',
  review_stage_invalid: 'conflict',
  review_state_missing: 'conflict',
  ruling_unknown_finding: 'invalid_argument',
  rulings_already_submitted: 'conflict',
  rulings_incomplete: 'conflict',
  scoped_worker_unavailable: 'conflict',
  stage_kind_unsupported: 'conflict',
  stage_not_active: 'conflict',
  task_graph_changed: 'conflict',
  task_graph_incomplete: 'conflict',
  task_not_found: 'not_found',
  task_not_pending: 'conflict',
  task_not_remote_serial: 'conflict',
  widen_changed_on_green: 'conflict',
  widen_locked: 'conflict',
  widen_scope_required: 'invalid_argument',
  wrong_stage_kind: 'conflict'
} as const satisfies Record<WorkstreamErrorCode, StableErrorCode>

/** A refusal on the public error contract: the stable code carries the class, `reason` the exact cause. */
export function workstreamError(
  code: WorkstreamErrorCode,
  message: string,
  data?: Record<string, unknown>
): PublicRpcError {
  return new PublicRpcError(STABLE_CODE_FOR_WORKSTREAM_ERROR[code], code, [], data, message)
}

export function isWorkstreamErrorCode(value: string): value is WorkstreamErrorCode {
  return WORKSTREAM_ERROR_CODES.some((code) => code === value)
}

const unsupportedEscalationHandler: WorkstreamEscalationHandler = {
  escalate: () => Promise.reject(unsupportedEscalation()),
  answer: () => Promise.reject(unsupportedEscalation())
}

function unsupportedEscalation(): PublicRpcError {
  return new PublicRpcError(
    'unavailable',
    'unsupported',
    [],
    undefined,
    'Escalations are not available on this host.'
  )
}

let installedHandler: WorkstreamEscalationHandler = unsupportedEscalationHandler

export function setWorkstreamEscalationHandler(handler: WorkstreamEscalationHandler): void {
  installedHandler = handler
}

export function getWorkstreamEscalationHandler(): WorkstreamEscalationHandler {
  return installedHandler
}
