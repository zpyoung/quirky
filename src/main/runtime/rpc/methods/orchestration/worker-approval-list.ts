import { createHash } from 'node:crypto'
import type { WorkerApprovalList } from '../../../../../shared/orchestration-worker-approval'
import { isQuirkySessionId } from '../../../../../shared/quirky-session-address'
import { WorkerApprovalListParams } from '../../../../../shared/rpc-contract/orchestration-approval-params'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/structured-agent-session-registry'
import type { CurrentStructuredApproval } from '../../../../native-chat/agent-session-wire/structured-agent-session-client-delivery'
import { chatAssigneeSessionId, observeChatAssignee } from '../../../orchestration/chat-assignee'
import { chatWorkerApprovalWasRaisedFor } from '../../../orchestration/chat-worker-turn-stops'
import type { OrchestrationDb } from '../../../orchestration/db'
import { addressableSessionParty } from '../../../orchestration/structured-session-mail-address'
import { activeCreatorDispatch } from '../../../orchestration/dispatch-report-mailbox'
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

export type RoutedWorkerApproval = {
  preview: WorkerApprovalList['approvals'][number]
  native?: { sessionId: string; itemId: string; prompt: CurrentStructuredApproval }
}

export function exactWorkerApprovalSession(db: OrchestrationDb, dispatch: DispatchContextRow) {
  const { assignee_handle: handle, assignee_pane_key: paneKey } = dispatch
  if (
    !handle ||
    db.getActiveDispatchForTerminal(handle, paneKey ?? undefined)?.id !== dispatch.id
  ) {
    return null
  }
  const worker = resolveStructuredWorkerAuthority(handle, db)
  if (worker) {
    return worker.identity.paneKey === paneKey &&
      worker.identity.processIncarnation === dispatch.process_incarnation &&
      worker.identity.sessionId === dispatch.assignee_quirky_session_id &&
      db.getWorkerDispatch(dispatch.id)?.state === 'ready'
      ? worker.running.sessionId
      : null
  }
  const chat = chatAssigneeSessionId(handle)
  if (!chat || paneKey !== null || dispatch.process_incarnation !== null) {
    return null
  }
  const observed = observeChatAssignee(chat, db)
  return observed.status === 'live' ? observed.session.sessionId : null
}

function* dispatchApprovals(
  { runtime }: RpcContext,
  db: OrchestrationDb,
  dispatch: DispatchContextRow
): Generator<RoutedWorkerApproval> {
  const paneKey = dispatch.assignee_pane_key
  const terminal = paneKey
    ? runtime.terminalWorkerApprovals.readPreview(paneKey, dispatch.id)
    : null
  if (terminal) {
    yield { preview: terminal }
    return
  }
  const host = getStructuredAgentSessionHost()
  const sessionId = host && exactWorkerApprovalSession(db, dispatch)
  if (!host || !sessionId) {
    return
  }
  for (const { itemId } of host.currentWork(sessionId)?.actionablePrompts() ?? []) {
    const prompt = host.readCurrentApproval(sessionId, itemId)
    if (
      !prompt ||
      !chatWorkerApprovalWasRaisedFor(prompt, dispatch) ||
      prompt.body.subject !== undefined ||
      !host.deps.adapter.holdsCoordinatorApproval?.(sessionId, prompt.fence, itemId)
    ) {
      continue
    }
    const { title, detail, options, blockedPath } = prompt.body
    const safeTitle = replaceDispatchCapabilities(title).value
    const safeDetail = detail == null ? undefined : replaceDispatchCapabilities(detail).value
    const complete =
      blockedPath === undefined &&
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
      // The UI echoes an opaque ID; a new journal or provider generation cannot reuse it.
      const promptId = createHash('sha256')
        .update(JSON.stringify([sessionId, prompt.epoch, prompt.fence, itemId]))
        .digest('hex')
      yield {
        preview: {
          dispatchId: dispatch.id,
          consumerGeneration: dispatch.consumer_generation,
          promptId,
          revision: prompt.revision,
          title: safeTitle.slice(0, MAX_PREVIEW_CHARS),
          detail: safeDetail?.slice(0, MAX_PREVIEW_CHARS),
          canAllow,
          canDeny
        },
        native: { sessionId, itemId, prompt }
      }
    }
  }
}

type CoordinatorApprovalScope = {
  db: OrchestrationDb
  runId: string | null
  creatorId: string | null
}

function readCoordinatorScope(
  sessionId: string,
  { runtime, caller, clientKind, orchestrationCaller }: RpcContext
): CoordinatorApprovalScope | null {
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
  const session = observeChatAssignee(sessionId, db)
  if (session.status !== 'live' || session.session.sessionId !== sessionId) {
    return null
  }
  const coordinator = addressableSessionParty(sessionId, db)
  if (!coordinator) {
    return null
  }
  const run = db.getCurrentRunForCoordinator(coordinator)
  const creator = db.getActiveDispatchForIdentity(
    coordinator.address,
    coordinator.paneKey ?? undefined
  )
  const creatorId =
    creator?.status === 'dispatched' && exactWorkerApprovalSession(db, creator) === sessionId
      ? creator.id
      : null
  return run || creatorId ? { db, runId: run?.id ?? null, creatorId } : null
}

function coordinatorOwnsDispatch(
  scope: CoordinatorApprovalScope,
  dispatch: DispatchContextRow | undefined
): dispatch is DispatchContextRow {
  if (dispatch?.status !== 'dispatched' || scope.db.getFederatedDispatch(dispatch.id)) {
    return false
  }
  return dispatch.creator_dispatch_id === null
    ? dispatch.run_id === scope.runId
    : scope.creatorId !== null && activeCreatorDispatch(scope.db, dispatch)?.id === scope.creatorId
}

export function coordinatorApprovalDispatch(
  sessionId: string,
  dispatchId: string,
  context: RpcContext
) {
  const scope = readCoordinatorScope(sessionId, context)
  const dispatch = scope?.db.getDispatchContextById(dispatchId)
  return scope && coordinatorOwnsDispatch(scope, dispatch) ? { db: scope.db, dispatch } : null
}

export function readCoordinatorWorkerApproval(
  sessionId: string,
  answer: { dispatch: string; prompt: string; consumerGeneration: number; revision?: number },
  context: RpcContext
): RoutedWorkerApproval | null {
  const scoped = coordinatorApprovalDispatch(sessionId, answer.dispatch, context)
  if (!scoped || scoped.dispatch.consumer_generation !== answer.consumerGeneration) {
    return null
  }
  for (const entry of dispatchApprovals(context, scoped.db, scoped.dispatch)) {
    if (entry.preview.promptId === answer.prompt && entry.preview.revision === answer.revision) {
      return entry
    }
  }
  return null
}

export function readWorkerApprovals(sessionId: string, context: RpcContext): WorkerApprovalList {
  const scope = readCoordinatorScope(sessionId, context)
  if (!scope) {
    return { coordinating: false, approvals: [] }
  }
  const { db, runId, creatorId } = scope
  const approvals: WorkerApprovalList['approvals'] = []
  for (const { id } of db.db
    .prepare(
      `SELECT id FROM dispatch_contexts WHERE status = 'dispatched'
         AND ((run_id = ? AND creator_dispatch_id IS NULL) OR creator_dispatch_id = ?)
       ORDER BY created_at DESC LIMIT 64`
    )
    .iterate(runId, creatorId)) {
    const dispatch = typeof id === 'string' ? db.getDispatchContextById(id) : undefined
    if (!coordinatorOwnsDispatch(scope, dispatch)) {
      continue
    }
    for (const { preview } of dispatchApprovals(context, db, dispatch)) {
      approvals.push(preview)
      if (approvals.length === MAX_APPROVALS) {
        return { coordinating: true, approvals }
      }
    }
  }
  return { coordinating: true, approvals }
}

export const ORCHESTRATION_WORKER_APPROVAL_LIST = defineMethod({
  name: 'orchestration.approvalList',
  permission: 'workspace',
  params: WorkerApprovalListParams,
  handler: ({ sessionId }, context) => readWorkerApprovals(sessionId, context)
})
