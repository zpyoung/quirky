// Turns a supervisor's typed request into an immutable proposal, holds it for you on the chat that
// asked, and applies it only after your answer, through the operation's own write boundary. The
// approval is bound to the proposal's digest: any change is a new proposal and a new hold.

import { randomUUID } from 'node:crypto'
import { AVATAR_FLOOR_HOLD_TIMEOUT_MS } from '../../shared/avatar/avatar-types'
import type {
  AvatarFloorAnswer,
  AvatarFloorHoldInput,
  AvatarFloorOutcome
} from '../avatar/avatar-floor-hold'
import { canonicalMercuryJson, mercuryDigest } from '../mercury/mercury-execution-policy'
import {
  MercuryToolRefusal,
  proposalActor,
  type MercuryApplyResult,
  type MercuryProposalActor,
  type MercuryProposalOperation,
  type MercuryProposalPlan,
  type MercuryToolCaller
} from './mercury-tool-contract'
import type {
  MercuryProposalRecord,
  MercuryProposalStatus,
  MercuryProposalStore
} from './mercury-proposal-store'

export const MERCURY_PROPOSAL_VERSION = 1

/** A hold as the proposal service opens it: deterministic per proposal, so a restart re-opens the
 *  same card instead of a second one. */
export type MercuryProposalHold = (
  input: AvatarFloorHoldInput,
  signal: AbortSignal
) => Promise<AvatarFloorOutcome>

/** The answer a card already has under this request key, even if it was given with no one waiting. */
export type MercuryStoredAnswer = (requestKey: string) => AvatarFloorAnswer | null

export type MercuryProposalServiceDeps = {
  store: MercuryProposalStore
  operations: readonly MercuryProposalOperation[]
  hold: MercuryProposalHold
  storedAnswer?: MercuryStoredAnswer
  /** Closes the card a hold of an earlier run left open under this request key. */
  closeCard?: (requestKey: string) => void
  /** Whether the proposer may still make this change when the answer comes. */
  actorPermitted: (actor: MercuryProposalActor) => boolean
  botName?: (botId: string) => string
  now?: () => number
  ttlMs?: number
}

/** What a model sees of a proposal: never the rollback snapshot. */
export type MercuryProposalView = {
  proposalId: string
  digest: string
  status: MercuryProposalStatus
  operation: string
  target: { kind: string; id: string }
  baseRevision: string
  expiresAt: number
  display: string[]
  outcome: Record<string, unknown> | null
  retryOf: string | null
  restoreOf: string | null
}

export type MercuryDecision = 'approve' | 'reject' | 'expire'

export type MercuryDecisionResult =
  | { state: 'decided'; status: MercuryProposalStatus }
  | { state: 'already-decided'; status: MercuryProposalStatus }
  | { state: 'changed' }
  | { state: 'unknown' }

export class MercuryProposalService {
  private readonly operations: Map<string, MercuryProposalOperation>
  private readonly waits = new Map<string, AbortController>()
  private closed = false

  constructor(private readonly deps: MercuryProposalServiceDeps) {
    this.operations = new Map(deps.operations.map((operation) => [operation.name, operation]))
  }

  /** Validates `args` with the operation's schema and plans it from fresh state, then writes the
   *  proposal and opens its hold. A request already open under the same digest is refused. */
  async propose(
    caller: MercuryToolCaller,
    operationName: string,
    rawArgs: unknown
  ): Promise<MercuryProposalView> {
    const operation = this.operation(caller, operationName)
    const args = parseOperationArgs(operation, rawArgs)
    return this.write(caller, operation, await operation.plan(caller, args), {})
  }

  /** Proposes the same request again against the record as it is now. */
  async retry(caller: MercuryToolCaller, proposalId: string): Promise<MercuryProposalView> {
    const prior = this.owned(caller, proposalId)
    if (!RETRYABLE.includes(prior.status)) {
      throw new MercuryToolRefusal('proposal_closed', `Proposal ${prior.id} is ${prior.status}.`)
    }
    const operation = this.operation(caller, prior.operation)
    const plan = await operation.replan(caller, prior.target, prior.payload)
    return this.write(caller, operation, plan, {
      retryOf: prior.id,
      ...(prior.restoreOf === null ? {} : { restoreOf: prior.restoreOf })
    })
  }

  /** Proposes returning an applied change's target to the protected snapshot taken before it. */
  async restore(caller: MercuryToolCaller, proposalId: string): Promise<MercuryProposalView> {
    const applied = this.owned(caller, proposalId)
    const version = this.deps.store.version(applied.id)
    if (applied.status !== 'applied' || version === null) {
      throw new MercuryToolRefusal('proposal_closed', `Proposal ${applied.id} was not applied.`)
    }
    const operation = this.operation(caller, applied.operation)
    const plan = await operation.replan(caller, applied.target, version.rollback)
    return this.write(caller, operation, plan, { restoreOf: applied.id })
  }

  get(caller: MercuryToolCaller, proposalId: string): MercuryProposalView {
    return view(this.owned(caller, proposalId))
  }

  /**
   * One answer to one proposal, bound to its digest. Only the answer that moves it out of pending
   * acts; any other gets the state it found. An approval counts if it was given in time, however
   * late it is read, and applies through the write boundary, which rechecks the proposer's
   * permission and the base revision.
   */
  async decide(
    proposalId: string,
    digest: string,
    decision: MercuryDecision,
    source: string,
    answeredAt: number = this.now()
  ): Promise<MercuryDecisionResult> {
    const proposal = this.deps.store.get(proposalId)
    if (proposal === null) {
      return { state: 'unknown' }
    }
    if (proposal.digest !== digest) {
      this.audit(proposal, 'decision-refused', 'changed', { source })
      return { state: 'changed' }
    }
    const at = this.now()
    if (decision !== 'approve' || answeredAt >= proposal.expiresAt) {
      const to = decision === 'reject' ? 'rejected' : 'expired'
      if (!this.deps.store.transition(proposal.id, digest, 'pending', to, at, { source })) {
        return this.settled(proposal.id, source)
      }
      this.audit(proposal, to, to, { source })
      this.stopWaiting(proposal.id)
      return { state: 'decided', status: to }
    }
    if (!this.deps.store.transition(proposal.id, digest, 'pending', 'approving', at)) {
      return this.settled(proposal.id, source)
    }
    this.stopWaiting(proposal.id)
    this.audit(proposal, 'approved', 'approved', { source })
    return { state: 'decided', status: await this.applyApproved(proposal) }
  }

  /** Acts on every answer given while no one waited, re-opens the hold of every other pending
   *  proposal and expires those past their time. One that was being applied when Quirky stopped is
   *  failed, so its outcome is checked and retried by hand. */
  resume(): void {
    for (const proposal of this.deps.store.withStatus('approving')) {
      const outcome = { reason: 'Quirky stopped while applying this; read the record and retry.' }
      if (
        this.deps.store.transition(
          proposal.id,
          proposal.digest,
          'approving',
          'failed',
          this.now(),
          outcome
        )
      ) {
        this.audit(proposal, 'failed', 'failed', outcome)
      }
    }
    for (const proposal of this.deps.store.pending()) {
      const answer = this.storedAnswer(proposal.id)
      if (answer !== null) {
        void this.settleAnswer(proposal, answer).catch((error: unknown) => {
          console.warn('[mercury-tools] a stored proposal answer failed:', error)
        })
      } else if (this.now() >= proposal.expiresAt) {
        void this.decide(proposal.id, proposal.digest, 'expire', 'resume')
        this.closeCard(proposal.id)
      } else {
        this.openHold(proposal)
      }
    }
  }

  /** The answer the card of a proposal or plan already has, or null while it is open. */
  storedAnswer(id: string): AvatarFloorAnswer | null {
    return this.deps.storedAnswer?.(mercuryHoldRequestKey(id)) ?? null
  }

  /** The answer a finished hold leaves, timed by when you gave it. */
  heldAnswer(id: string, outcome: AvatarFloorOutcome): AvatarFloorAnswer {
    // a wait that runs out cancels its own card, and that stored cancel isn't your rejection
    const stored = outcome === 'timed-out' ? null : this.storedAnswer(id)
    return stored ?? { outcome, at: this.now() }
  }

  private settleAnswer(
    proposal: MercuryProposalRecord,
    answer: AvatarFloorAnswer
  ): Promise<MercuryDecisionResult> {
    const decision = answerDecision(answer, proposal.expiresAt)
    return this.decide(proposal.id, proposal.digest, decision, 'hold', answer.at)
  }

  /** Closes the card an earlier run left open for a proposal or plan that is no longer waiting. */
  closeCard(id: string): void {
    this.deps.closeCard?.(mercuryHoldRequestKey(id))
  }

  /** Stops waiting on holds and leaves their cards open; the proposals stay pending, and the next
   *  `resume` waits on the same cards, so an answer given meanwhile still counts once. */
  close(): void {
    this.closed = true
    // aborting would cancel each card, and resume would then read that cancel as your rejection
    this.waits.clear()
  }

  /**
   * Applies an approved proposal already moved to `approving`, through its operation's write
   * boundary. A plan member passes the revision its dependency left the target at.
   */
  async applyApproved(
    proposal: MercuryProposalRecord,
    baseRevision: string = proposal.baseRevision
  ): Promise<MercuryProposalStatus> {
    const operation = this.operations.get(proposal.operation)
    const finish = (status: MercuryProposalStatus, outcome: Record<string, unknown>) => {
      this.deps.store.transition(
        proposal.id,
        proposal.digest,
        'approving',
        status,
        this.now(),
        outcome
      )
      this.audit(proposal, status, status, outcome)
      return status
    }
    if (operation === undefined || !this.deps.actorPermitted(proposal.actor)) {
      return finish('refused', { reason: 'The proposer may no longer make this change.' })
    }
    try {
      const result = await operation.apply(
        proposal.actor,
        proposal.target,
        baseRevision,
        proposal.payload
      )
      if (result.state === 'stale') {
        return finish('stale', { revision: result.revision, freshDiff: result.freshDiff })
      }
      if (result.state === 'refused') {
        return finish('refused', { reason: result.reason })
      }
      return this.recordApplied(proposal, result)
    } catch (error) {
      return finish('failed', { reason: error instanceof Error ? error.message : String(error) })
    }
  }

  /** Settles an applied write: journals its revision and rollback snapshot, then marks it. */
  recordApplied(
    proposal: MercuryProposalRecord,
    result: Extract<MercuryApplyResult, { state: 'applied' }>
  ): MercuryProposalStatus {
    this.deps.store.recordVersion({
      proposalId: proposal.id,
      appliedRevision: result.revision,
      rollback: result.rollback,
      appliedAt: this.now()
    })
    const outcome = { revision: result.revision, rollbackRef: proposal.id }
    this.deps.store.transition(
      proposal.id,
      proposal.digest,
      'approving',
      'applied',
      this.now(),
      outcome
    )
    this.audit(proposal, 'applied', 'applied', outcome)
    return 'applied'
  }

  /** The pending record a plan would write for `plan`, refused when it is empty or a duplicate. */
  draft(
    caller: MercuryToolCaller,
    operation: MercuryProposalOperation,
    plan: MercuryProposalPlan,
    links: { retryOf?: string; restoreOf?: string }
  ): MercuryProposalRecord {
    if (plan.diff.length === 0) {
      throw new MercuryToolRefusal('no_change', 'That changes nothing on the current record.')
    }
    canonicalMercuryJson(plan.payload)
    const actor = proposalActor(caller)
    const digest = mercuryDigest({
      version: MERCURY_PROPOSAL_VERSION,
      actor,
      operation: operation.name,
      target: plan.target,
      baseRevision: plan.baseRevision,
      payload: plan.payload,
      restoreOf: links.restoreOf ?? null
    })
    const open = this.deps.store.openByDigest(digest)
    if (open !== null) {
      throw new MercuryToolRefusal(
        'duplicate_proposal',
        `Proposal ${open.id} already asks for exactly this.`,
        { proposalId: open.id }
      )
    }
    const id = `mp_${randomUUID()}`
    const createdAt = this.now()
    return {
      id,
      createdAt,
      expiresAt: createdAt + this.ttl(),
      actor,
      sessionId: caller.sessionId,
      operation: operation.name,
      target: plan.target,
      baseRevision: plan.baseRevision,
      payload: plan.payload,
      digest,
      summary: plan.summary,
      display: proposalDisplay(id, digest, plan),
      retryOf: links.retryOf ?? null,
      restoreOf: links.restoreOf ?? null,
      status: 'pending',
      outcome: null,
      decidedAt: null
    }
  }

  ttl(): number {
    return this.deps.ttlMs ?? AVATAR_FLOOR_HOLD_TIMEOUT_MS
  }

  private write(
    caller: MercuryToolCaller,
    operation: MercuryProposalOperation,
    plan: MercuryProposalPlan,
    links: { retryOf?: string; restoreOf?: string }
  ): MercuryProposalView {
    const record = this.draft(caller, operation, plan, links)
    if (!this.deps.store.insert(record)) {
      throw new MercuryToolRefusal('duplicate_proposal', 'That proposal is already open.')
    }
    this.audit(record, 'proposed', 'pending', {
      operation: operation.name,
      sessionId: caller.sessionId,
      ...(record.retryOf === null ? {} : { retryOf: record.retryOf }),
      ...(record.restoreOf === null ? {} : { restoreOf: record.restoreOf })
    })
    this.openHold(record)
    return view(record)
  }

  private openHold(proposal: MercuryProposalRecord): void {
    if (this.closed || this.waits.has(proposal.id)) {
      return
    }
    const controller = new AbortController()
    this.waits.set(proposal.id, controller)
    const botId = proposal.actor.botId
    const input: AvatarFloorHoldInput = {
      sessionId: proposal.sessionId,
      reasons: ['settings'],
      summary: proposal.summary,
      commands: [],
      prompts: [],
      originalText: null,
      worktreeId: null,
      verified: { display: proposal.display },
      requestKey: mercuryHoldRequestKey(proposal.id),
      timeoutMs: Math.max(0, proposal.expiresAt - this.now()),
      ...(botId === null ? {} : { botName: this.deps.botName?.(botId) ?? 'A bot' })
    }
    void this.deps
      .hold(input, controller.signal)
      .then(async (outcome) => {
        if (this.waits.get(proposal.id) !== controller) {
          return
        }
        this.waits.delete(proposal.id)
        await this.settleAnswer(proposal, this.heldAnswer(proposal.id, outcome))
      })
      .catch((error: unknown) => {
        if (this.waits.get(proposal.id) === controller) {
          this.waits.delete(proposal.id)
        }
        console.warn('[mercury-tools] a proposal hold failed:', error)
      })
  }

  private stopWaiting(proposalId: string): void {
    this.waits.get(proposalId)?.abort()
    this.waits.delete(proposalId)
  }

  private settled(proposalId: string, source: string): MercuryDecisionResult {
    const current = this.deps.store.get(proposalId)
    if (current === null) {
      return { state: 'unknown' }
    }
    this.audit(current, 'decision-ignored', current.status, { source })
    return { state: 'already-decided', status: current.status }
  }

  operationNamed(name: string): MercuryProposalOperation | undefined {
    return this.operations.get(name)
  }

  operation(caller: MercuryToolCaller, name: string): MercuryProposalOperation {
    const operation = this.operations.get(name)
    if (operation === undefined || !operation.roles.includes(caller.role)) {
      throw new MercuryToolRefusal('unknown_tool', `${name} is not an operation for this role.`)
    }
    if (caller.scope !== 'propose') {
      throw new MercuryToolRefusal('scope_refused', 'This chat may not propose changes.')
    }
    return operation
  }

  /** A proposal only its own profile may read, retry or restore. */
  owned(caller: MercuryToolCaller, proposalId: string): MercuryProposalRecord {
    const proposal = this.deps.store.get(proposalId)
    if (proposal === null || proposal.actor.profileKey !== caller.profileKey) {
      throw new MercuryToolRefusal('not_found', `No proposal ${proposalId} of yours exists.`)
    }
    return proposal
  }

  audit(
    proposal: Pick<MercuryProposalRecord, 'id' | 'actor'>,
    event: string,
    outcome: string,
    detail: Record<string, unknown>
  ): void {
    this.deps.store.audit({
      at: this.now(),
      proposalId: proposal.id,
      event,
      actor: proposal.actor,
      outcome,
      detail
    })
  }

  now(): number {
    return (this.deps.now ?? Date.now)()
  }
}

/** Names the one card of a proposal or plan, in every run of Quirky. */
export function mercuryHoldRequestKey(id: string): string {
  return `mercury-${id}`
}

/** What a card's answer decides; one given at or after `expiresAt` came too late to count. */
export function answerDecision(answer: AvatarFloorAnswer, expiresAt: number): MercuryDecision {
  if (answer.at >= expiresAt || answer.outcome === 'timed-out') {
    return 'expire'
  }
  return answer.outcome === 'approved' ? 'approve' : 'reject'
}

const RETRYABLE: readonly MercuryProposalStatus[] = [
  'rejected',
  'expired',
  'stale',
  'refused',
  'failed',
  'skipped'
]

/** Refuses a sensitive field before parsing, then parses with the operation's own schema. */
export function parseOperationArgs(
  operation: MercuryProposalOperation,
  rawArgs: unknown
): Record<string, unknown> {
  const sensitive = (operation.sensitiveFields ?? []).find(
    (field) => typeof rawArgs === 'object' && rawArgs !== null && field in rawArgs
  )
  if (sensitive !== undefined) {
    throw new MercuryToolRefusal(
      'sensitive_field',
      `${operation.name} can't change ${sensitive}; your owner changes it in Quirky's settings or with its own tool.`
    )
  }
  const parsed = operation.args.safeParse(rawArgs)
  if (!parsed.success) {
    throw new MercuryToolRefusal('invalid_args', parsed.error.issues[0]?.message ?? 'Bad args.')
  }
  return parsed.data
}

function proposalDisplay(id: string, digest: string, plan: MercuryProposalPlan): string[] {
  return [
    `Proposal ${id}`,
    `Digest ${digest}`,
    `Base revision ${plan.baseRevision}`,
    '',
    'Affects:',
    ...plan.affected.map((line) => `- ${line}`),
    '',
    'Permission changes:',
    ...(plan.permissionChanges.length === 0
      ? ['- none']
      : plan.permissionChanges.map((line) => `- ${line}`)),
    '',
    'Exact change:',
    ...plan.diff
  ]
}

export function view(proposal: MercuryProposalRecord): MercuryProposalView {
  return {
    proposalId: proposal.id,
    digest: proposal.digest,
    status: proposal.status,
    operation: proposal.operation,
    target: proposal.target,
    baseRevision: proposal.baseRevision,
    expiresAt: proposal.expiresAt,
    display: proposal.display,
    outcome: proposal.outcome,
    retryOf: proposal.retryOf,
    restoreOf: proposal.restoreOf
  }
}
