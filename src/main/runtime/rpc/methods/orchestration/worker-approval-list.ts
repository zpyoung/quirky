import type { WorkerApprovalList } from '../../../../../shared/orchestration-worker-approval'
import { isQuirkySessionId } from '../../../../../shared/quirky-session-address'
import { WorkerApprovalListParams } from '../../../../../shared/rpc-contract/orchestration-approval-params'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/structured-agent-session-registry'
import { chatAssigneeSessionId, observeChatAssignee } from '../../../orchestration/chat-assignee'
import type { OrchestrationDb } from '../../../orchestration/db'
import { resolveQuirkySessionParty } from '../../../orchestration/orchestration-party'
import type { DispatchContextRow } from '../../../orchestration/types'
import { replaceDispatchCapabilities } from '../../../orchestration/worker-terminal-redaction'
import { resolveStructuredWorkerAuthority } from '../../../structured-worker-authority'
import { defineMethod, type RpcContext } from '../../core'
import { hasUserTransportProvenance } from '../../user-transport-provenance'

const MAX_APPROVALS = 8
const MAX_PREVIEW_CHARS = 4000

export function currentWorkerApprovalSession(db: OrchestrationDb, handle: string): string | null {
  const worker = resolveStructuredWorkerAuthority(handle, db)
  if (worker) {
    return worker.running.sessionId
  }
  const address = chatAssigneeSessionId(handle)
  const chat = address ? observeChatAssignee(address, db) : null
  return chat?.status === 'live' ? chat.session.sessionId : null
}

function structuredApprovals(
  db: OrchestrationDb,
  dispatch: DispatchContextRow
): WorkerApprovalList['approvals'] {
  const handle = dispatch.assignee_handle
  const host = getStructuredAgentSessionHost()
  const sessionId = handle && host ? currentWorkerApprovalSession(db, handle) : null
  if (!sessionId || !host) {
    return []
  }
  const approvals: WorkerApprovalList['approvals'] = []
  for (const item of host.currentWork(sessionId)?.actionablePrompts() ?? []) {
    const live = host.readCurrentApproval(sessionId, item.itemId)
    if (!live) {
      continue
    }
    const { title, detail, options, subject } = live.body
    const safeTitle = replaceDispatchCapabilities(title).value
    const safeDetail = detail == null ? undefined : replaceDispatchCapabilities(detail).value
    const complete =
      subject === undefined &&
      title.trim() !== '' &&
      safeTitle === title &&
      title.length <= MAX_PREVIEW_CHARS &&
      safeDetail !== undefined &&
      safeDetail === detail &&
      safeDetail.trim() !== '' &&
      safeDetail.length <= MAX_PREVIEW_CHARS
    const canAllow =
      complete && options.filter(({ intent }) => intent === 'allow_once').length === 1
    const canDeny = options.filter(({ intent }) => intent === 'reject_once').length === 1
    if (canAllow || canDeny) {
      approvals.push({
        dispatchId: dispatch.id,
        consumerGeneration: dispatch.consumer_generation,
        promptId: item.itemId,
        revision: live.revision,
        title: safeTitle.slice(0, MAX_PREVIEW_CHARS),
        detail: safeDetail?.slice(0, MAX_PREVIEW_CHARS),
        canAllow,
        canDeny
      })
    }
    if (approvals.length >= MAX_APPROVALS) {
      break
    }
  }
  return approvals
}

function readCoordinatorScope(
  sessionId: string,
  { runtime, caller, clientKind, orchestrationCaller }: RpcContext
) {
  if (
    orchestrationCaller ||
    !hasUserTransportProvenance(caller, clientKind) ||
    !isQuirkySessionId(sessionId)
  ) {
    return null
  }
  const db = runtime.getExistingOrchestrationDb()
  if (!db) {
    return null
  }
  const coordinator = resolveQuirkySessionParty(sessionId, db)
  const run = db.getCurrentRunForCoordinator(coordinator)
  const creator = db.getActiveDispatchForIdentity(
    coordinator.address,
    coordinator.paneKey ?? undefined
  )
  return run || creator ? { db, runId: run?.id ?? null, creatorId: creator?.id ?? null } : null
}

export function coordinatorStillOwnsWorkerApproval(
  sessionId: string,
  dispatchId: string,
  context: RpcContext
): boolean {
  const scope = readCoordinatorScope(sessionId, context)
  const dispatch = scope?.db.getDispatchContextById(dispatchId)
  return Boolean(
    scope &&
    dispatch?.status === 'dispatched' &&
    (dispatch.creator_dispatch_id === null
      ? dispatch.run_id === scope.runId
      : dispatch.creator_dispatch_id === scope.creatorId)
  )
}

export function readWorkerApprovals(sessionId: string, context: RpcContext): WorkerApprovalList {
  const scope = readCoordinatorScope(sessionId, context)
  if (!scope) {
    return { coordinating: false, approvals: [] }
  }
  const { db, runId, creatorId } = scope
  const { runtime } = context
  const approvals: WorkerApprovalList['approvals'] = []
  for (const { id } of db.db
    .prepare(
      `SELECT id FROM dispatch_contexts WHERE status = 'dispatched'
         AND ((run_id = ? AND creator_dispatch_id IS NULL) OR creator_dispatch_id = ?)
       ORDER BY created_at DESC LIMIT 64`
    )
    .iterate(runId, creatorId)) {
    const dispatch = typeof id === 'string' ? db.getDispatchContextById(id) : undefined
    if (!dispatch || db.getFederatedDispatch(dispatch.id)) {
      continue
    }
    const paneKey = dispatch.assignee_pane_key
    const terminal = paneKey
      ? runtime.terminalWorkerApprovals.readPreview(paneKey, dispatch.id)
      : null
    if (terminal) {
      approvals.push(terminal)
    } else {
      approvals.push(...structuredApprovals(db, dispatch))
    }
    if (approvals.length >= MAX_APPROVALS) {
      break
    }
  }
  return { coordinating: true, approvals: approvals.slice(0, MAX_APPROVALS) }
}

export const ORCHESTRATION_WORKER_APPROVAL_LIST = defineMethod({
  name: 'orchestration.approvalList',
  permission: 'workspace',
  params: WorkerApprovalListParams,
  handler: ({ sessionId }, context) => readWorkerApprovals(sessionId, context)
})
