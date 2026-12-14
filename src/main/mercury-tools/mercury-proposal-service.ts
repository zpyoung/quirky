// Turns a supervisor's typed request into an immutable proposal, holds it for you on the chat that
// asked, and applies it only after your answer, through the operation's own write boundary. The
// approval is bound to the proposal's digest: any change is a new proposal and a new hold.

import { randomUUID } from 'node:crypto'
import { AVATAR_FLOOR_HOLD_TIMEOUT_MS } from '../../shared/avatar/avatar-types'
import type { AvatarFloorHoldInput, AvatarFloorOutcome } from '../avatar/avatar-floor-hold'
import { canonicalMercuryJson, mercuryDigest } from '../mercury/mercury-execution-policy'
import {
  MercuryToolRefusal,
  proposalActor,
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

export type MercuryProposalServiceDeps = {
  store: MercuryProposalStore
  operations: readonly MercuryProposalOperation[]
  hold: MercuryProposalHold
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
  propose(caller: MercuryToolCaller, operationName: string, rawArgs: unknown): MercuryProposalView {
    const operation = this.operation(caller, operationName)
    const sensitive = (operation.sensitiveFields ?? []).find(
      (field) => typeof rawArgs === 'object' && rawArgs !== null && field in rawArgs
    )
    if (sensitive !== undefined) {
      throw new MercuryToolRefusal(
        'sensitive_field',
        `${operationName} can't change ${sensitive}; your owner changes it in Quirky's settings or with its own tool.`
      )
    }
    const parsed = operation.args.safeParse(rawArgs)
    if (!parsed.success) {
      throw new MercuryToolRefusal('invalid_args', parsed.error.issues[0]?.message ?? 'Bad args.')
    }
    return this.write(caller, operation, operation.plan(caller, parsed.data), {})
  }

  /** Proposes the same request again against the record as it is now. */
  retry(caller: MercuryToolCaller, proposalId: string): MercuryProposalView {
    const prior = this.owned(caller, proposalId)
    if (!['rejected', 'expired', 'stale', 'refused', 'failed'].includes(prior.status)) {
      throw new MercuryToolRefusal('proposal_closed', `Proposal ${prior.id} is ${prior.status}.`)
    }
    const operation = this.operation(caller, prior.operation)
    const plan = operation.replan(caller, prior.target, prior.payload)
    return this.write(caller, operation, plan, {
      retryOf: prior.id,
      ...(prior.restoreOf === null ? {} : { restoreOf: prior.restoreOf })
    })
  }

  /** Proposes returning an applied change's target to the protected snapshot taken before it. */
  restore(caller: MercuryToolCaller, proposalId: string): MercuryProposalView {
    const applied = this.owned(caller, proposalId)
    const version = this.deps.store.version(applied.id)
    if (applied.status !== 'applied' || version === null) {
      throw new MercuryToolRefusal('proposal_closed', `Proposal ${applied.id} was not applied.`)
    }
    const operation = this.operation(caller, applied.operation)
    const plan = operation.replan(caller, applied.target, version.rollback)
    return this.write(caller, operation, plan, { restoreOf: applied.id })
  }

  get(caller: MercuryToolCaller, proposalId: string): MercuryProposalView {
    return view(this.owned(caller, proposalId))
  }

  /**
   * One answer to one proposal, bound to its digest. Only the answer that moves it out of pending
   * acts; any other gets the state it found. Approval applies through the write boundary, which
   * rechecks the proposer's permission and the base revision.
   */
  async decide(
    proposalId: string,
    digest: string,
    decision: MercuryDecision,
    source: string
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
    if (decision !== 'approve' || at >= proposal.expiresAt) {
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
    return { state: 'decided', status: await this.apply(proposal) }
  }

  /** Re-opens the hold of every pending proposal and expires those past their time. One that was
   *  being applied when Quirky stopped is failed, so its outcome is checked and retried by hand. */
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
      if (this.now() >= proposal.expiresAt) {
        void this.decide(proposal.id, proposal.digest, 'expire', 'resume')
      } else {
        this.openHold(proposal)
      }
    }
  }

  /** Stops waiting on holds and leaves their cards open; the proposals stay pending, and the next
   *  `resume` waits on the same cards, so an answer given meanwhile still counts once. */
  close(): void {
    this.closed = true
    // aborting would cancel each card, and resume would then read that cancel as your rejection
    this.waits.clear()
  }

  private async apply(proposal: MercuryProposalRecord): Promise<MercuryProposalStatus> {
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
        proposal.baseRevision,
        proposal.payload
      )
      if (result.state === 'stale') {
        return finish('stale', { revision: result.revision, freshDiff: result.freshDiff })
      }
      if (result.state === 'refused') {
        return finish('refused', { reason: result.reason })
      }
      this.deps.store.recordVersion({
        proposalId: proposal.id,
        appliedRevision: result.revision,
        rollback: result.rollback,
        appliedAt: this.now()
      })
      return finish('applied', { revision: result.revision, rollbackRef: proposal.id })
    } catch (error) {
      return finish('failed', { reason: error instanceof Error ? error.message : String(error) })
    }
  }

  private write(
    caller: MercuryToolCaller,
    operation: MercuryProposalOperation,
    plan: MercuryProposalPlan,
    links: { retryOf?: string; restoreOf?: string }
  ): MercuryProposalView {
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
    const record: MercuryProposalRecord = {
      id,
      createdAt,
      expiresAt: createdAt + (this.deps.ttlMs ?? AVATAR_FLOOR_HOLD_TIMEOUT_MS),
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
    const timer = setTimeout(() => controller.abort(), Math.max(0, proposal.expiresAt - this.now()))
    timer.unref?.()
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
      requestKey: `mercury-${proposal.id}`,
      ...(botId === null ? {} : { botName: this.deps.botName?.(botId) ?? 'A bot' })
    }
    void this.deps
      .hold(input, controller.signal)
      .then(async (outcome) => {
        clearTimeout(timer)
        if (this.waits.get(proposal.id) !== controller) {
          return
        }
        this.waits.delete(proposal.id)
        const decision: MercuryDecision =
          outcome === 'approved' ? 'approve' : outcome === 'declined' ? 'reject' : 'expire'
        const expired = this.now() >= proposal.expiresAt
        await this.decide(proposal.id, proposal.digest, expired ? 'expire' : decision, 'hold')
      })
      .catch((error: unknown) => {
        clearTimeout(timer)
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

  private operation(caller: MercuryToolCaller, name: string): MercuryProposalOperation {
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
  private owned(caller: MercuryToolCaller, proposalId: string): MercuryProposalRecord {
    const proposal = this.deps.store.get(proposalId)
    if (proposal === null || proposal.actor.profileKey !== caller.profileKey) {
      throw new MercuryToolRefusal('not_found', `No proposal ${proposalId} of yours exists.`)
    }
    return proposal
  }

  private audit(
    proposal: MercuryProposalRecord,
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

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }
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

function view(proposal: MercuryProposalRecord): MercuryProposalView {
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
