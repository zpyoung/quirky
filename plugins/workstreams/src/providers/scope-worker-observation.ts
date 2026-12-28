import { createHash } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import { canonicalEffectInput } from '@quirky/plugin-sdk/effect-receipts'
import { z } from 'zod'
import {
  scopeAnswerWorkerParams,
  scopeAnswerWorkerResult,
  scopeInterruptWorkerParams,
  scopeInterruptWorkerResult,
  scopeObserveWorkerParams,
  scopeObserveWorkerResult,
  type ScopeAnswerWorkerResult,
  type ScopeInterruptWorkerResult,
  type ScopeObserveWorkerResult,
  type ScopeWorkerObservationRefusalCode
} from '../contracts/scope-worker-observation-v1'
import { workspaceIdentity } from '../domain/member-project'
import type {
  ScopeLeaseRecord,
  WorkstreamMember,
  WorkstreamRecord,
  WorkstreamSessionRecord
} from '../domain/workstream-types'
import type { WorkstreamsDb } from '../store/workstreams-db'
import { renewScopeLease } from './scope-lease-ops'
import { markWorkersStopped, noteWorkerStopAsked, stopWorkerSession } from './scope-worker-stop'

type LeaseCheck =
  | { ok: true; lease: ScopeLeaseRecord; ws: WorkstreamRecord }
  | { ok: false; code: ScopeWorkerObservationRefusalCode; reason: string }

type BoundCheck =
  | { ok: true; member: WorkstreamMember; session: WorkstreamSessionRecord }
  | { ok: false; code: ScopeWorkerObservationRefusalCode; reason: string }

const savedIntent = z.object({ digest: z.string() })

// a retry may carry a fresh lease, so only what decides the worker's fate has to match.
function inputDigest(params: object): string {
  const input = {
    ...params,
    operationId: undefined,
    leaseId: undefined,
    token: undefined
  }
  return createHash('sha256').update(canonicalEffectInput(input)).digest('hex')
}

/**
 * The `scope.observeWorker` and `scope.interruptWorker` v1 handlers. Every call is bound to
 * the caller's lease, epoch, project, member and session: a worker outside that bound is
 * refused before any host session call is made, and an interrupt is asked for once per
 * operation and never repeated for a session already stopped.
 */
export class ScopeWorkerObservationProvider {
  constructor(
    private readonly db: WorkstreamsDb,
    private readonly ports: { sessions?: Context['sessions']; contracts?: Context['contracts'] },
    private readonly nowMs: () => number = () => Date.now()
  ) {}

  private validateLease(
    projectKey: string,
    leaseId: string,
    token: string,
    scopeId: string,
    expectedEpoch: number
  ): LeaseCheck {
    const lease = this.db.getLease(leaseId)
    if (
      !lease ||
      lease.token !== token ||
      lease.scopeId !== scopeId ||
      lease.projectKey !== projectKey
    ) {
      return { ok: false, code: 'scope_denied', reason: 'Invalid or mismatched scope lease token.' }
    }
    const ws = this.db.getWorkstream(projectKey, scopeId)
    if (!ws) {
      return { ok: false, code: 'not_found', reason: 'Scope not found.' }
    }
    if (ws.status !== 'active') {
      return { ok: false, code: 'scope_inactive', reason: `Scope is ${ws.status}.` }
    }
    if (ws.lifecycleEpoch !== expectedEpoch || lease.lifecycleEpoch !== ws.lifecycleEpoch) {
      return { ok: false, code: 'epoch_mismatch', reason: 'Stale lifecycle epoch.' }
    }
    const renewed = renewScopeLease(this.db, leaseId, this.nowMs())
    if (!renewed) {
      return {
        ok: false,
        code: 'scope_inactive',
        reason: 'Scope lease has been released or replaced.'
      }
    }
    return { ok: true, lease: renewed, ws }
  }

  private boundWorker(
    ws: WorkstreamRecord,
    memberKey: string,
    sessionId: string,
    leaseId: string
  ): BoundCheck {
    const member = ws.members.find((m) => m.memberKey === memberKey)
    if (!member) {
      return {
        ok: false,
        code: 'not_found',
        reason: `Member ${memberKey} is not in scope ${ws.id}.`
      }
    }
    const session = ws.sessions.find((s) => s.sessionId === sessionId)
    if (!session) {
      return {
        ok: false,
        code: 'not_found',
        reason: `Worker ${sessionId} is not recorded in scope ${ws.id}.`
      }
    }
    if (session.leaseId && session.leaseId !== leaseId) {
      return {
        ok: false,
        code: 'scope_denied',
        reason: `Worker ${sessionId} was not started under this lease.`
      }
    }
    if (session.role !== 'worker' || session.memberKey !== memberKey) {
      return {
        ok: false,
        code: 'scope_denied',
        reason: `Worker ${sessionId} does not belong to member ${memberKey} in this scope.`
      }
    }
    return { ok: true, member, session }
  }

  async observe(projectKey: string, rawInput: unknown): Promise<ScopeObserveWorkerResult> {
    const params = scopeObserveWorkerParams.parse(rawInput)
    const refused = (
      code: ScopeWorkerObservationRefusalCode,
      reason: string
    ): ScopeObserveWorkerResult =>
      scopeObserveWorkerResult.parse({ status: 'refused', code, reason })
    const unavailable = (reason: string): ScopeObserveWorkerResult =>
      scopeObserveWorkerResult.parse({ status: 'unavailable', sessionId: params.sessionId, reason })

    const check = this.validateLease(
      projectKey,
      params.leaseId,
      params.token,
      params.scopeId,
      params.expectedEpoch
    )
    if (!check.ok) {
      return refused(check.code, check.reason)
    }
    const bound = this.boundWorker(check.ws, params.memberKey, params.sessionId, params.leaseId)
    if (!bound.ok) {
      return refused(bound.code, bound.reason)
    }
    const { member, session } = bound
    const base = {
      sessionId: params.sessionId,
      memberKey: params.memberKey,
      hostId: session.hostId
    }
    if (session.stoppedAt) {
      return scopeObserveWorkerResult.parse({
        status: 'observed',
        ...base,
        state: 'ended',
        alive: false,
        lastActivityAt: null,
        waitingReason: null,
        pendingPrompt: null,
        hasCompletedTurn: null,
        turnId: null,
        observedAt: this.nowMs()
      })
    }
    const sessions = this.ports.sessions
    if (!sessions?.inspect) {
      return unavailable('This host cannot inspect agent sessions.')
    }
    // the host reads an agent on another host as ended because it cannot see it.
    if (session.hostId !== 'local') {
      return unavailable('Worker is on another host and cannot be observed reliably from here.')
    }
    let live: Awaited<ReturnType<Context['sessions']['inspect']>>
    try {
      live = await sessions.inspect({ projectKey, sessionId: params.sessionId })
    } catch (error) {
      return unavailable(
        `Could not inspect the worker session: ${error instanceof Error ? error.message : String(error)}`.slice(
          0,
          512
        )
      )
    }
    if (!live.found) {
      return unavailable('The host has no record of this worker launch.')
    }
    if (
      live.workspaceId &&
      workspaceIdentity(live.workspaceId) !== workspaceIdentity(member.workspaceId)
    ) {
      return unavailable('Worker is recorded in a different workspace.')
    }
    const asleep = live.state === 'ended' && live.asleep === true
    const state =
      live.state === 'active'
        ? 'working'
        : live.state === 'waiting'
          ? 'attention'
          : live.state === 'ended' && !asleep
            ? 'ended'
            : 'idle'
    // turnControl hosts name journal activity on inspect; older hosts omit it and
    // the chat read below remains the fallback evidence.
    let lastActivityAt: number | null =
      typeof live.lastActivityAt === 'string' && Number.isFinite(Date.parse(live.lastActivityAt))
        ? Date.parse(live.lastActivityAt)
        : null
    let hasCompletedTurn: boolean | null = live.hasCompletedTurn ?? null
    const turnId: string | null = live.turnId ?? null
    const toolCalls = (live.toolCalls ?? []).map((call, index) => ({
      callId: call.callId ?? `${turnId ?? 'turn'}:${index}`,
      tool: call.name,
      state: call.state,
      exitCode: call.exitCode ?? null,
      ...(call.signature ? { signature: call.signature.slice(0, 256) } : {})
    }))
    if (
      lastActivityAt === null &&
      hasCompletedTurn === null &&
      typeof sessions.readChat === 'function'
    ) {
      try {
        const chat = await sessions.readChat({ projectKey, sessionId: params.sessionId })
        if (chat.found && chat.newestTurn) {
          hasCompletedTurn = chat.newestTurn.finishedAt !== null
          if (chat.newestTurn.finishedAt) {
            const parsed = Date.parse(chat.newestTurn.finishedAt)
            lastActivityAt = Number.isFinite(parsed) ? parsed : null
          }
        }
      } catch {
        // a chat read is best-effort activity evidence; the inspect above already answered.
      }
    }
    const waitingReason = live.waitingReason ? live.waitingReason.slice(0, 2048) : null
    return scopeObserveWorkerResult.parse({
      status: 'observed',
      ...base,
      state,
      alive: state !== 'ended',
      ...(asleep ? { asleep: true as const } : {}),
      lastActivityAt,
      waitingReason,
      pendingPrompt:
        state === 'attention'
          ? { question: (waitingReason ?? 'Waiting for an answer').slice(0, 2048), options: [] }
          : null,
      hasCompletedTurn,
      turnId,
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      observedAt: this.nowMs()
    })
  }

  async interrupt(projectKey: string, rawInput: unknown): Promise<ScopeInterruptWorkerResult> {
    const params = scopeInterruptWorkerParams.parse(rawInput)
    const receiptId = `scope.interruptWorker:${params.operationId}`
    const intentId = `scope.interruptWorker.intent:${params.operationId}`
    const refused = (
      code: ScopeWorkerObservationRefusalCode,
      reason: string
    ): ScopeInterruptWorkerResult =>
      scopeInterruptWorkerResult.parse({
        status: 'refused',
        operationId: params.operationId,
        code,
        reason
      })
    const digest = inputDigest(params)
    const intent = this.db.getReceipt(projectKey, intentId)
    if (intent && savedIntent.parse(intent.result).digest !== digest) {
      return refused('scope_denied', 'This operation was already used with different input.')
    }
    const prior = this.db.getReceipt(projectKey, receiptId)
    if (prior) {
      return scopeInterruptWorkerResult.parse(prior.result)
    }
    const check = this.validateLease(
      projectKey,
      params.leaseId,
      params.token,
      params.scopeId,
      params.expectedEpoch
    )
    if (!check.ok) {
      return refused(check.code, check.reason)
    }
    const bound = this.boundWorker(check.ws, params.memberKey, params.sessionId, params.leaseId)
    if (!bound.ok) {
      return refused(bound.code, bound.reason)
    }
    if (!intent) {
      this.db.saveReceipt(
        projectKey,
        intentId,
        'scope.interruptWorker.intent',
        { v: 1, digest },
        this.nowMs()
      )
    }
    // nothing was acted on, so the operation id may be retried with a corrected ask.
    const nothingActedOn = (code: ScopeWorkerObservationRefusalCode, reason: string) => {
      if (!intent) {
        this.db.deleteReceipt(projectKey, intentId)
      }
      return refused(code, reason)
    }
    const finish = (result: ScopeInterruptWorkerResult): ScopeInterruptWorkerResult => {
      const parsed = scopeInterruptWorkerResult.parse(result)
      this.db.saveReceipt(projectKey, receiptId, 'scope.interruptWorker', parsed, this.nowMs())
      return parsed
    }
    if (bound.session.stoppedAt) {
      return finish({
        status: 'already-ended',
        operationId: params.operationId,
        sessionId: params.sessionId
      })
    }
    const hostOperationId = `scope-interrupt:${params.operationId}`.slice(0, 128)
    if (params.mode === 'cancel-turn') {
      const sessions = this.ports.sessions
      if (
        !sessions ||
        typeof sessions.cancelTurn !== 'function' ||
        (this.ports.contracts && this.ports.contracts['sessions.turnControl'] !== 1)
      ) {
        return nothingActedOn(
          'unsupported',
          'This host cannot cancel a current turn without stopping the session.'
        )
      }
      try {
        const cancelled = await sessions.cancelTurn({
          operationId: hostOperationId,
          projectKey,
          sessionId: params.sessionId,
          ...(params.turnId ? { turnId: params.turnId } : {})
        })
        if (cancelled.status === 'refused') {
          return nothingActedOn(
            cancelled.code === 'not_found' || cancelled.code === 'scope_denied'
              ? cancelled.code
              : 'unconfirmed',
            cancelled.reason.slice(0, 512)
          )
        }
      } catch (error) {
        return nothingActedOn(
          'unconfirmed',
          `Could not cancel the worker turn: ${error instanceof Error ? error.message : String(error)}`.slice(
            0,
            512
          )
        )
      }
      return finish({
        status: 'interrupted',
        operationId: params.operationId,
        sessionId: params.sessionId,
        effect: 'turn-cancelled'
      })
    }
    const sessions = this.ports.sessions
    if (!sessions) {
      return nothingActedOn('unsupported', 'This host cannot stop agent sessions.')
    }
    // saved before the ask, so the endings checker never reports this worker as lost.
    noteWorkerStopAsked(this.db, projectKey, params.sessionId, this.nowMs())
    const stopped = await stopWorkerSession(sessions, projectKey, params.sessionId, hostOperationId)
    if (!stopped) {
      return nothingActedOn('unconfirmed', 'The host did not confirm the worker stopped.')
    }
    markWorkersStopped(
      this.db,
      projectKey,
      params.scopeId,
      new Set([params.sessionId]),
      this.nowMs()
    )
    return finish({
      status: 'interrupted',
      operationId: params.operationId,
      sessionId: params.sessionId,
      effect: 'session-stopped'
    })
  }
  /** Forwards the owner's answer to one leased worker's question, once per operation. */
  async answer(projectKey: string, rawInput: unknown): Promise<ScopeAnswerWorkerResult> {
    const params = scopeAnswerWorkerParams.parse(rawInput)
    const receiptId = `scope.answerWorker:${params.operationId}`
    const intentId = `scope.answerWorker.intent:${params.operationId}`
    const refused = (
      code: ScopeWorkerObservationRefusalCode,
      reason: string
    ): ScopeAnswerWorkerResult =>
      scopeAnswerWorkerResult.parse({
        status: 'refused',
        operationId: params.operationId,
        code,
        reason
      })
    const digest = inputDigest({ ...params, mode: 'answer' })
    const intent = this.db.getReceipt(projectKey, intentId)
    if (intent && savedIntent.parse(intent.result).digest !== digest) {
      return refused('scope_denied', 'This operation was already used with different input.')
    }
    const prior = this.db.getReceipt(projectKey, receiptId)
    if (prior) {
      const recorded = scopeAnswerWorkerResult.parse(prior.result)
      return recorded.status === 'sent'
        ? scopeAnswerWorkerResult.parse({ ...recorded, status: 'already-sent' })
        : recorded
    }
    const check = this.validateLease(
      projectKey,
      params.leaseId,
      params.token,
      params.scopeId,
      params.expectedEpoch
    )
    if (!check.ok) {
      return refused(check.code, check.reason)
    }
    const bound = this.boundWorker(check.ws, params.memberKey, params.sessionId, params.leaseId)
    if (!bound.ok) {
      return refused(bound.code, bound.reason)
    }
    if (bound.session.stoppedAt) {
      return refused('not_found', 'The worker session has ended.')
    }
    if (!intent) {
      this.db.saveReceipt(
        projectKey,
        intentId,
        'scope.answerWorker.intent',
        { v: 1, digest },
        this.nowMs()
      )
    }
    const nothingSent = (code: ScopeWorkerObservationRefusalCode, reason: string) => {
      if (!intent) {
        this.db.deleteReceipt(projectKey, intentId)
      }
      return refused(code, reason)
    }
    const sessions = this.ports.sessions
    if (!sessions?.send) {
      return nothingSent('unsupported', 'This host cannot send prompt text to worker sessions.')
    }
    const sent = await sessions
      .send({
        operationId: `scope-answer:${params.operationId}`.slice(0, 128),
        projectKey,
        sessionId: params.sessionId,
        prompt: params.prompt
      })
      .catch((error: unknown) => {
        console.error('Could not answer worker session', params.sessionId, error)
        return null
      })
    if (!sent || sent.status !== 'sent') {
      return nothingSent(
        'unsupported',
        sent && sent.status === 'refused'
          ? sent.reason.slice(0, 512)
          : 'The host did not confirm the answer was sent.'
      )
    }
    const result: ScopeAnswerWorkerResult = scopeAnswerWorkerResult.parse({
      status: 'sent',
      operationId: params.operationId,
      sessionId: params.sessionId
    })
    this.db.saveReceipt(projectKey, receiptId, 'scope.answerWorker', result, this.nowMs())
    return result
  }
}
