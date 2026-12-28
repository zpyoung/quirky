import { createHash, randomUUID } from 'node:crypto'
import { canonicalEffectInput } from '@quirky/plugin-sdk/effect-receipts'
import { z } from 'zod'
import {
  scopeStartWorkerResult,
  type ScopeStartWorkerRequest,
  type ScopeStartWorkerResult
} from '../contracts/scope-v1'
import type { ScopeLeaseRecord, WorkstreamRecord } from '../domain/workstream-types'
import type { WorkstreamsDb } from '../store/workstreams-db'
import { renewHostLease } from './scope-lease-ops'
import type { ScopeProviderPorts } from './scope-provider'
import {
  liveWorkers,
  markWorkersStopped,
  noteWorkerStopAsked,
  oweWorkerStop,
  requestWorkerStop,
  settleOwedWorkerStop,
  stopWorkerSession
} from './scope-worker-stop'

type RefusalCode = Extract<ScopeStartWorkerResult, { status: 'refused' }>['code']
type LeaseCheck =
  | { ok: true; lease: ScopeLeaseRecord; ws: WorkstreamRecord }
  | { ok: false; code: RefusalCode; reason: string }

type Deps = {
  db: WorkstreamsDb
  ports: ScopeProviderPorts
  nowMs: () => number
  validate: () => LeaseCheck
}

type Launched = {
  sessionId: string
  surface: 'chat' | 'terminal'
  model: string | null
  startedAt: string
}

const savedIntent = z.object({ digest: z.string() })

// a retry may carry a new lease, so only what decides the agent's work has to match.
function inputDigest(params: ScopeStartWorkerRequest): string {
  const input = {
    ...params,
    operationId: undefined,
    leaseId: undefined,
    token: undefined,
    expectedMembershipRevision: undefined
  }
  return createHash('sha256').update(canonicalEffectInput(input)).digest('hex')
}

/**
 * Starts one worker per operation. The request is noted before the launch, and the session and its
 * receipt are saved together, so a retry after any exit finds the same session or starts it once.
 */
export async function startScopeWorker(
  deps: Deps,
  projectKey: string,
  params: ScopeStartWorkerRequest
): Promise<ScopeStartWorkerResult> {
  const { db, nowMs } = deps
  const receiptId = `scope.startWorker:${params.operationId}`
  const intentId = `scope.startWorker.intent:${params.operationId}`
  const refused = (code: RefusalCode, reason: string): ScopeStartWorkerResult =>
    scopeStartWorkerResult.parse({
      status: 'refused',
      operationId: params.operationId,
      code,
      reason
    })
  const digest = inputDigest(params)
  const intent = db.getReceipt(projectKey, intentId)
  if (intent && savedIntent.parse(intent.result).digest !== digest) {
    return refused('scope_denied', 'This operation was already used with different input.')
  }
  const prior = db.getReceipt(projectKey, receiptId)
  if (prior) {
    return scopeStartWorkerResult.parse(prior.result)
  }
  const check = deps.validate()
  if (!check.ok) {
    return refused(check.code, check.reason)
  }
  const { ws, lease } = check
  const member = ws.members.find((m) => m.memberKey === params.memberKey)
  if (!member) {
    return refused(
      ws.restricted ? 'restricted_scope_violation' : 'not_found',
      `Member ${params.memberKey} is not in scope ${ws.id}.`
    )
  }
  if (!intent) {
    db.saveReceipt(projectKey, intentId, 'scope.startWorker.intent', { v: 1, digest }, nowMs())
  }
  // nothing started for this operation, so a corrected request may use its id again.
  const nothingStarted = (code: RefusalCode, reason: string): ScopeStartWorkerResult => {
    if (!intent) {
      db.deleteReceipt(projectKey, intentId)
    }
    return refused(code, reason)
  }
  if (params.continueSessionId) {
    const previous = liveWorkers(ws).find((entry) => entry.sessionId === params.continueSessionId)
    if (
      !previous ||
      previous.leaseId !== lease.leaseId ||
      previous.memberKey !== member.memberKey ||
      previous.agent !== params.agent ||
      previous.model !== (params.model ?? null) ||
      previous.surface !== 'chat' ||
      params.role === 'check' ||
      !deps.ports.sessions
    ) {
      return nothingStarted('scope_denied', 'The previous session is not available to this stage.')
    }
    const sent = await deps.ports.sessions.send({
      projectKey,
      operationId: `scope-continue:${params.operationId}`,
      sessionId: previous.sessionId,
      prompt: params.prompt
    })
    if (sent.status !== 'sent') {
      return nothingStarted('scope_denied', sent.reason)
    }
    const result = scopeStartWorkerResult.parse({
      status: 'started',
      operationId: params.operationId,
      sessionId: previous.sessionId,
      surface: previous.surface,
      agent: previous.agent,
      model: previous.model,
      startedAt: new Date(nowMs()).toISOString()
    })
    db.saveReceipt(projectKey, receiptId, 'scope.startWorker', result, nowMs())
    return result
  }
  if (ws.restricted) {
    await endEarlierOneOffWorkers(deps, projectKey, ws, params.operationId)
  }
  const current = db.getWorkstream(projectKey, ws.id) ?? ws
  if (liveWorkers(current).length >= ws.workerCap) {
    return nothingStarted(
      'worker_limit_reached',
      `Worker limit (${ws.workerCap}) reached for scope ${ws.id}.`
    )
  }

  let launched: Launched = {
    sessionId: `wsess_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    surface: params.interactive ? 'terminal' : 'chat',
    startedAt: new Date(nowMs()).toISOString(),
    model: params.model ?? null
  }
  const { sessions, executionLeases } = deps.ports
  // a release that finished while the agent started missed the host lease taken for it.
  const dropReleasedHostLease = async () => {
    if (executionLeases && db.getLease(lease.leaseId)?.releasedAt != null) {
      await executionLeases.release({ projectKey, leaseId: lease.leaseId })
    }
  }
  if (sessions) {
    if (executionLeases) {
      const held = await renewHostLease(db, executionLeases, current, lease)
      if (!held.ok) {
        return nothingStarted('scope_denied', held.reason)
      }
    }
    const started = await sessions.launch({
      operationId: `scope-worker:${params.operationId}`,
      projectKey,
      workspaceId: member.workspaceId,
      hostId: params.hostId,
      agent: params.agent,
      model: params.model,
      effort: params.effort,
      prompt: params.prompt,
      interactive: params.interactive,
      leaseId: params.leaseId
    })
    if (started.status !== 'started') {
      const code =
        started.code === 'worker_cap_reached'
          ? 'worker_limit_reached'
          : started.code === 'peer_offline'
            ? 'peer_unreachable'
            : 'scope_denied'
      await dropReleasedHostLease()
      return nothingStarted(code, started.reason)
    }
    launched = started
  }

  const result = scopeStartWorkerResult.parse({
    status: 'started',
    operationId: params.operationId,
    sessionId: launched.sessionId,
    surface: launched.surface,
    agent: params.agent,
    model: launched.model,
    startedAt: launched.startedAt
  })
  const recorded = db.transaction(
    (): ScopeStartWorkerResult | { code: RefusalCode; reason: string } => {
      const saved = db.getReceipt(projectKey, receiptId)
      if (saved) {
        return scopeStartWorkerResult.parse(saved.result)
      }
      const latest = db.getWorkstream(projectKey, ws.id)
      const unwanted =
        db.getLease(lease.leaseId)?.releasedAt != null
          ? {
              code: 'scope_inactive' as const,
              reason: 'The execution lease ended while the agent started.'
            }
          : movedOn(latest, ws.lifecycleEpoch, member.memberKey)
      if (unwanted) {
        // saved before the stop is asked, so a failed stop or an exit doesn't lose it.
        if (sessions) {
          oweWorkerStop(db, projectKey, launched.sessionId, nowMs())
        }
        return unwanted
      }
      if (latest && !latest.sessions.some((s) => s.sessionId === launched.sessionId)) {
        const prevRev = latest.revision
        latest.sessions.push({
          sessionId: launched.sessionId,
          role: 'worker',
          leaseId: lease.leaseId,
          surface: launched.surface,
          memberKey: member.memberKey,
          hostId: params.hostId,
          agent: params.agent,
          model: launched.model,
          startedAt: launched.startedAt,
          stoppedAt: null
        })
        latest.revision += 1
        latest.updatedAt = nowMs()
        if (!db.updateWorkstreamCas(latest, prevRev)) {
          throw new Error('workstream_revision_conflict')
        }
      }
      db.saveReceipt(projectKey, receiptId, 'scope.startWorker', result, nowMs())
      return result
    }
  )
  if ('status' in recorded) {
    return recorded
  }
  const operationId = `scope-worker-closed:${params.operationId}`
  const stopped =
    !sessions || (await stopWorkerSession(sessions, projectKey, launched.sessionId, operationId))
  await dropReleasedHostLease()
  if (!stopped) {
    throw new Error('worker_stop_unconfirmed')
  }
  settleOwedWorkerStop(db, projectKey, launched.sessionId)
  return refused(recorded.code, recorded.reason)
}

/** Why an agent that just started no longer belongs to this scope. */
function movedOn(
  latest: WorkstreamRecord | null,
  lifecycleEpoch: number,
  memberKey: string
): { code: RefusalCode; reason: string } | null {
  if (latest?.status !== 'active') {
    return { code: 'scope_inactive', reason: 'The workstream closed while the agent started.' }
  }
  if (latest.lifecycleEpoch !== lifecycleEpoch) {
    return { code: 'epoch_mismatch', reason: 'The workstream changed while the agent started.' }
  }
  if (!latest.members.some((m) => m.memberKey === memberKey)) {
    return { code: 'not_found', reason: 'The workspace left while the agent started.' }
  }
  return null
}

/**
 * A one-off run asks for one agent per stage, in turn, and only once the stage before it was
 * handed over, so its earlier agents are closed to give their slot to the next one.
 */
async function endEarlierOneOffWorkers(
  { db, ports, nowMs }: Deps,
  projectKey: string,
  ws: WorkstreamRecord,
  operationId: string
): Promise<void> {
  const live = liveWorkers(ws)
  const toEnd = live.slice(0, Math.max(0, live.length - ws.workerCap + 1))
  if (toEnd.length === 0) {
    return
  }
  for (const session of toEnd) {
    if (ports.sessions) {
      noteWorkerStopAsked(db, projectKey, session.sessionId, nowMs())
      await requestWorkerStop(ports.sessions, {
        operationId: `scope-worker-handover:${operationId}:${session.sessionId}`,
        projectKey,
        sessionId: session.sessionId
      })
    }
  }
  const ended = new Set(toEnd.map((session) => session.sessionId))
  markWorkersStopped(db, projectKey, ws.id, ended, nowMs())
}
