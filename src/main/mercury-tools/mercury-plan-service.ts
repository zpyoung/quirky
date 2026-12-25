// Plans: proposals that share one id, one approval and a dependency order. Each item is an
// ordinary proposal applied through its own write boundary; an item whose dependency did not
// apply is skipped, and a plan Quirky stopped in the middle of resumes without repeating a write.

import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { AvatarFloorAnswer } from '../avatar/avatar-floor-hold'
import { mercuryDigest } from '../mercury/mercury-execution-policy'
import {
  answerDecision,
  mercuryHoldRequestKey,
  parseOperationArgs,
  view,
  type MercuryDecision,
  type MercuryDecisionResult,
  type MercuryProposalHold,
  type MercuryProposalService,
  type MercuryProposalView
} from './mercury-proposal-service'
import type {
  MercuryPlanItem,
  MercuryPlanRecord,
  MercuryPlanStatus,
  MercuryProposalRecord,
  MercuryProposalStatus,
  MercuryProposalStore
} from './mercury-proposal-store'
import {
  MERCURY_PLANNED_REVISION_PREFIX,
  MercuryToolRefusal,
  proposalActor,
  type MercuryPlannedResource,
  type MercuryToolCaller
} from './mercury-tool-contract'

export const MERCURY_PLAN_VERSION = 1
export const MERCURY_PLAN_MAX_ITEMS = 12

const PlanKey = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,39}$/, 'A plan item key is lowercase letters, digits and dashes.')

export const mercuryPlanArgs = z
  .object({
    title: z.string().trim().min(1).max(200).describe('What the plan sets up, in one line.'),
    items: z
      .array(
        z
          .object({
            key: PlanKey.describe('Names this item; later items target what it creates as @key.'),
            operation: z
              .string()
              .min(1)
              .describe('A proposal operation, such as bot_create or automation_create.'),
            args: z.record(z.string(), z.unknown()).describe("The operation's own args."),
            after: z
              .array(PlanKey)
              .max(MERCURY_PLAN_MAX_ITEMS)
              .optional()
              .describe('Earlier items that must apply first; an @key arg adds its item.')
          })
          .strict()
      )
      .min(1)
      .max(MERCURY_PLAN_MAX_ITEMS)
  })
  .strict()

export type MercuryPlanItemView = {
  key: string
  operation: string
  after: string[]
  /** What the plan kept because it already exists, instead of proposing it again. */
  kept: { kind: string; id: string } | null
  proposal: MercuryProposalView | null
}

export type MercuryPlanView = {
  planId: string
  digest: string
  title: string
  status: MercuryPlanStatus
  expiresAt: number
  display: string[]
  items: MercuryPlanItemView[]
}

export type MercuryPlanServiceDeps = {
  store: MercuryProposalStore
  proposals: MercuryProposalService
  hold: MercuryProposalHold
  botName?: (botId: string) => string
}

/** Turns one request for several related changes into a plan you approve once. */
export class MercuryPlanService {
  private readonly waits = new Map<string, AbortController>()
  private readonly running = new Map<string, Promise<MercuryPlanStatus>>()
  private closed = false

  constructor(private readonly deps: MercuryPlanServiceDeps) {}

  /**
   * Plans every item from fresh state, in order. An item an existing resource already satisfies is
   * kept and not proposed; later items may target what earlier ones create or keep as `@key`.
   */
  async propose(caller: MercuryToolCaller, rawArgs: unknown): Promise<MercuryPlanView> {
    const parsed = mercuryPlanArgs.safeParse(rawArgs)
    if (!parsed.success) {
      throw new MercuryToolRefusal('invalid_args', parsed.error.issues[0]?.message ?? 'Bad plan.')
    }
    const { proposals } = this.deps
    const resources = new Map<string, MercuryPlannedResource>()
    const items: MercuryPlanItem[] = []
    const members: MercuryProposalRecord[] = []
    const seen = new Set<string>()
    for (const request of parsed.data.items) {
      if (seen.has(request.key)) {
        throw new MercuryToolRefusal('invalid_args', `Two items are called ${request.key}.`)
      }
      const after = dependencies(request.after ?? [], request.args)
      const missing = after.find((key) => !seen.has(key))
      if (missing !== undefined) {
        throw new MercuryToolRefusal(
          'invalid_args',
          `${request.key} needs ${missing}, which no earlier item of this plan names.`
        )
      }
      seen.add(request.key)
      const operation = proposals.operation(caller, request.operation)
      const args = parseOperationArgs(operation, request.args)
      const context = {
        resource: (key: string) => (after.includes(key) ? (resources.get(key) ?? null) : null)
      }
      const kept = (await operation.existing?.(caller, args)) ?? null
      if (kept !== null) {
        resources.set(request.key, kept)
        items.push({
          key: request.key,
          operation: operation.name,
          proposalId: null,
          kept: kept.target,
          after
        })
        continue
      }
      const plan = await operation.plan(caller, args, context)
      const member = proposals.draft(caller, operation, plan, {})
      resources.set(request.key, {
        target: plan.target,
        revision: `${MERCURY_PLANNED_REVISION_PREFIX}${request.key}`,
        record: plan.projected ?? plan.payload
      })
      members.push(member)
      items.push({
        key: request.key,
        operation: operation.name,
        proposalId: member.id,
        kept: null,
        after
      })
    }
    if (members.length === 0) {
      throw new MercuryToolRefusal('no_change', 'Everything this plan asks for already exists.', {
        kept: items.map((item) => item.kept)
      })
    }
    const record = this.record(caller, parsed.data.title, items, members)
    if (!this.deps.store.insertPlan(record, members)) {
      throw new MercuryToolRefusal('duplicate_proposal', 'An open proposal already asks for this.')
    }
    for (const member of members) {
      proposals.audit(member, 'proposed', 'pending', {
        operation: member.operation,
        sessionId: caller.sessionId,
        planId: record.id
      })
    }
    this.openHold(record)
    return this.view(record)
  }

  get(caller: MercuryToolCaller, planId: string): MercuryPlanView {
    const plan = this.deps.store.plan(planId)
    if (plan === null || plan.actor.profileKey !== caller.profileKey) {
      throw new MercuryToolRefusal('not_found', `No plan ${planId} of yours exists.`)
    }
    return this.view(plan)
  }

  /** The owner's view of a plan, whoever proposed it. */
  read(planId: string): MercuryPlanView | null {
    const plan = this.deps.store.plan(planId)
    return plan === null ? null : this.view(plan)
  }

  /** One answer to the whole plan, bound to its digest; only the first answer acts. */
  async decide(
    planId: string,
    digest: string,
    decision: MercuryDecision,
    source: string,
    answeredAt: number = this.deps.proposals.now()
  ): Promise<MercuryDecisionResult> {
    const plan = this.deps.store.plan(planId)
    if (plan === null) {
      return { state: 'unknown' }
    }
    if (plan.digest !== digest) {
      return { state: 'changed' }
    }
    const { proposals, store } = this.deps
    const at = proposals.now()
    if (decision !== 'approve' || answeredAt >= plan.expiresAt) {
      const to = decision === 'reject' ? 'rejected' : 'expired'
      if (!store.transitionPlan(plan.id, 'pending', to, at)) {
        return this.settled(plan.id)
      }
      for (const member of this.members(plan)) {
        if (store.transition(member.id, member.digest, 'pending', to, at, { source, planId })) {
          proposals.audit(member, to, to, { source, planId })
        }
      }
      this.stopWaiting(plan.id)
      return { state: 'decided', status: to }
    }
    if (!store.transitionPlan(plan.id, 'pending', 'applying', at)) {
      return this.settled(plan.id)
    }
    this.stopWaiting(plan.id)
    for (const member of this.members(plan)) {
      proposals.audit(member, 'approved', 'approved', { source, planId })
    }
    const status = await this.run(plan)
    return { state: 'decided', status: status === 'applied' ? 'applied' : 'failed' }
  }

  /** Continues every plan Quirky stopped while applying, acts on every answer given while no one
   *  waited, and re-opens the holds still waiting. */
  async resume(): Promise<void> {
    const { store, proposals } = this.deps
    for (const plan of store.plansWithStatus('applying')) {
      await this.run(plan)
    }
    for (const plan of store.plansWithStatus('pending')) {
      const answer = proposals.storedAnswer(plan.id)
      if (answer !== null) {
        await this.settleAnswer(plan, answer)
      } else if (proposals.now() >= plan.expiresAt) {
        await this.decide(plan.id, plan.digest, 'expire', 'resume')
      } else {
        this.openHold(plan)
      }
    }
  }

  private settleAnswer(
    plan: MercuryPlanRecord,
    answer: AvatarFloorAnswer
  ): Promise<MercuryDecisionResult> {
    const decision = answerDecision(answer, plan.expiresAt)
    return this.decide(plan.id, plan.digest, decision, 'hold', answer.at)
  }

  close(): void {
    this.closed = true
    // aborting would cancel each card, and resume would then read that cancel as your rejection
    this.waits.clear()
  }

  private run(plan: MercuryPlanRecord): Promise<MercuryPlanStatus> {
    const current = this.running.get(plan.id)
    if (current !== undefined) {
      return current
    }
    const work = this.applyItems(plan).finally(() => this.running.delete(plan.id))
    this.running.set(plan.id, work)
    return work
  }

  /** Applies each item in order; a member left `approving` by a stop is first reconciled. */
  private async applyItems(plan: MercuryPlanRecord): Promise<MercuryPlanStatus> {
    const { store, proposals } = this.deps
    const revisions = new Map<string, string>()
    const done = new Set<string>()
    for (const item of plan.items) {
      if (item.kept !== null) {
        done.add(item.key)
        continue
      }
      const member = item.proposalId === null ? null : store.get(item.proposalId)
      if (member === null) {
        continue
      }
      if (member.status === 'applied') {
        done.add(item.key)
        revisions.set(item.key, String(member.outcome?.revision ?? ''))
        continue
      }
      if (member.status !== 'pending' && member.status !== 'approving') {
        continue
      }
      const blocker = item.after.find((key) => !done.has(key))
      if (blocker !== undefined) {
        const outcome = { reason: `Skipped because ${blocker} did not apply.`, planId: plan.id }
        const from = member.status
        if (store.transition(member.id, member.digest, from, 'skipped', proposals.now(), outcome)) {
          proposals.audit(member, 'skipped', 'skipped', outcome)
        }
        continue
      }
      const base = resolvedBase(member.baseRevision, revisions)
      const status = await this.applyMember(member, base)
      if (status === 'applied') {
        done.add(item.key)
        revisions.set(item.key, String(store.get(member.id)?.outcome?.revision ?? ''))
      }
    }
    const members = this.members(plan)
    const final: MercuryPlanStatus = members.every((member) => member.status === 'applied')
      ? 'applied'
      : 'partial'
    store.transitionPlan(plan.id, 'applying', final, proposals.now())
    return final
  }

  private async applyMember(member: MercuryProposalRecord, base: string) {
    const { store, proposals } = this.deps
    if (member.status === 'pending') {
      if (!store.transition(member.id, member.digest, 'pending', 'approving', proposals.now())) {
        return store.get(member.id)?.status ?? 'failed'
      }
      return proposals.applyApproved(member, base)
    }
    const operation = proposals.operationNamed(member.operation)
    const recovery = (await operation?.recover?.(member.target, base, member.payload)) ?? {
      state: 'unknown' as const,
      reason: 'Quirky stopped while applying this; read the record and retry.'
    }
    if (recovery.state === 'applied') {
      proposals.audit(member, 'recovered', 'applied', { revision: recovery.result.revision })
      return proposals.recordApplied(member, recovery.result)
    }
    if (recovery.state === 'not_applied') {
      return proposals.applyApproved(member, base)
    }
    const outcome = { reason: recovery.reason }
    store.transition(member.id, member.digest, 'approving', 'failed', proposals.now(), outcome)
    proposals.audit(member, 'failed', 'failed', outcome)
    return 'failed'
  }

  private record(
    caller: MercuryToolCaller,
    title: string,
    items: MercuryPlanItem[],
    members: MercuryProposalRecord[]
  ): MercuryPlanRecord {
    const actor = proposalActor(caller)
    const byId = new Map(members.map((member) => [member.id, member]))
    const digest = mercuryDigest({
      version: MERCURY_PLAN_VERSION,
      actor,
      title,
      items: items.map((item) => ({
        key: item.key,
        operation: item.operation,
        after: item.after,
        kept: item.kept,
        digest: item.proposalId === null ? null : (byId.get(item.proposalId)?.digest ?? null)
      }))
    })
    const id = `mpl_${randomUUID()}`
    const createdAt = this.deps.proposals.now()
    return {
      id,
      createdAt,
      expiresAt: createdAt + this.deps.proposals.ttl(),
      actor,
      sessionId: caller.sessionId,
      title,
      digest,
      items,
      display: planDisplay(id, digest, title, items, byId),
      status: 'pending',
      decidedAt: null
    }
  }

  private openHold(plan: MercuryPlanRecord): void {
    if (this.closed || this.waits.has(plan.id)) {
      return
    }
    const { proposals } = this.deps
    const controller = new AbortController()
    this.waits.set(plan.id, controller)
    const timer = setTimeout(
      () => controller.abort(),
      Math.max(0, plan.expiresAt - proposals.now())
    )
    timer.unref?.()
    const botId = plan.actor.botId
    const changes = plan.items.filter((item) => item.proposalId !== null).length
    void this.deps
      .hold(
        {
          sessionId: plan.sessionId,
          reasons: ['settings'],
          summary: `apply the plan "${plan.title}" (${changes} ${changes === 1 ? 'change' : 'changes'})`,
          commands: [],
          prompts: [],
          originalText: null,
          worktreeId: null,
          verified: { display: plan.display },
          requestKey: mercuryHoldRequestKey(plan.id),
          ...(botId === null ? {} : { botName: this.deps.botName?.(botId) ?? 'A bot' })
        },
        controller.signal
      )
      .then(async (outcome) => {
        clearTimeout(timer)
        if (this.waits.get(plan.id) !== controller) {
          return
        }
        this.waits.delete(plan.id)
        await this.settleAnswer(
          plan,
          proposals.storedAnswer(plan.id) ?? { outcome, at: proposals.now() }
        )
      })
      .catch((error: unknown) => {
        clearTimeout(timer)
        if (this.waits.get(plan.id) === controller) {
          this.waits.delete(plan.id)
        }
        console.warn('[mercury-tools] a plan hold failed:', error)
      })
  }

  private settled(planId: string): MercuryDecisionResult {
    const status = this.deps.store.plan(planId)?.status
    return status === undefined
      ? { state: 'unknown' }
      : { state: 'already-decided', status: PLAN_OUTCOME[status] }
  }

  private stopWaiting(planId: string): void {
    this.waits.get(planId)?.abort()
    this.waits.delete(planId)
  }

  private members(plan: MercuryPlanRecord): MercuryProposalRecord[] {
    return plan.items.flatMap((item) => {
      const member = item.proposalId === null ? null : this.deps.store.get(item.proposalId)
      return member === null ? [] : [member]
    })
  }

  private view(plan: MercuryPlanRecord): MercuryPlanView {
    return {
      planId: plan.id,
      digest: plan.digest,
      title: plan.title,
      status: plan.status,
      expiresAt: plan.expiresAt,
      display: plan.display,
      items: plan.items.map((item) => {
        const member = item.proposalId === null ? null : this.deps.store.get(item.proposalId)
        return {
          key: item.key,
          operation: item.operation,
          after: item.after,
          kept: item.kept,
          proposal: member === null ? null : view(member)
        }
      })
    }
  }
}

/** A plan's state in the terms one proposal's decision reports. */
const PLAN_OUTCOME: Record<MercuryPlanStatus, MercuryProposalStatus> = {
  pending: 'pending',
  applying: 'approving',
  applied: 'applied',
  partial: 'failed',
  rejected: 'rejected',
  expired: 'expired'
}

/** The keys an item depends on: the ones it names, and every `@key` its args target. */
function dependencies(after: readonly string[], args: Record<string, unknown>): string[] {
  const keys = new Set(after)
  const visit = (value: unknown): void => {
    if (typeof value === 'string' && value.startsWith('@')) {
      keys.add(value.slice(1))
    } else if (Array.isArray(value)) {
      value.forEach(visit)
    } else if (typeof value === 'object' && value !== null) {
      Object.values(value).forEach(visit)
    }
  }
  visit(args)
  return [...keys]
}

/** A base revision planned against an earlier item is the revision that item applied at. */
function resolvedBase(baseRevision: string, revisions: ReadonlyMap<string, string>): string {
  if (!baseRevision.startsWith(MERCURY_PLANNED_REVISION_PREFIX)) {
    return baseRevision
  }
  return revisions.get(baseRevision.slice(MERCURY_PLANNED_REVISION_PREFIX.length)) ?? baseRevision
}

function planDisplay(
  id: string,
  digest: string,
  title: string,
  items: readonly MercuryPlanItem[],
  members: ReadonlyMap<string, MercuryProposalRecord>
): string[] {
  const lines = [`Plan ${id}: ${title}`, `Digest ${digest}`, '']
  items.forEach((item, index) => {
    const after = item.after.length === 0 ? '' : ` (after ${item.after.join(', ')})`
    if (item.kept !== null) {
      lines.push(`${index + 1}. ${item.key}: keeps the existing ${item.kept.kind} ${item.kept.id}`)
      return
    }
    const member = item.proposalId === null ? undefined : members.get(item.proposalId)
    lines.push(`${index + 1}. ${item.key}: ${member?.summary ?? item.operation}${after}`)
    for (const line of member?.display.slice(3) ?? []) {
      lines.push(line === '' ? '' : `   ${line}`)
    }
  })
  return lines
}
