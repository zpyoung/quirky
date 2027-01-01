// Whether a task the lead asks for can run, and with what. Refused here, it never starts.

import {
  delegatedPeerKey,
  delegatedTaskId,
  delegatedTools,
  readDelegatedTaskGrant,
  type DelegatedTaskGrant,
  type DelegatedProposal,
  type DelegatedTaskRequest
} from '../../../shared/delegation/delegated-task'
import { peerColorForKey, type ResolvedPeer } from '../../../shared/consult/consult-saved-peer'
import { delegatedTaskName } from './delegation-results'
import { workspaceTree } from './delegated-copies'
import { isRunByLead, type DelegationLedger, type LedgerRoot } from './delegation-ledger'
import {
  remainingAfterReservations,
  type DelegationRoutingContext,
  reservationMicrosFor,
  routeDelegationModel,
  routingRecordOf,
  type DelegationModelRef,
  type DelegationRoutingTask
} from '../../../shared/delegation/delegation-model-routing'
import { gitWorkspaceRoot } from '../../fork-loops/loop-checkpoint-tree'
import type { ConsultEngine } from '../consult/consult-runs'
import { pathOutside } from './delegated-task-guard'
import {
  budgetMicros,
  type DelegatedTaskContext,
  type DelegatedTaskPlan,
  type DelegationHostPorts
} from './delegated-task-run'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session-record'

/** What a task will run with, or why it can't. */
export async function planDelegatedTask(
  { engine }: Pick<DelegationHostPorts, 'engine'>,
  leadSessionId: string,
  workspace: string,
  request: DelegatedTaskRequest,
  leadTools: readonly string[]
): Promise<DelegatedTaskPlan | string> {
  const { kind, paths, reviews } = request
  const tools = delegatedTools(request, leadTools)
  if (tools.length === 0) {
    return 'none of its tools is one you may use now.'
  }
  if (kind === 'edit' && !tools.some((tool) => tool === 'edit' || tool === 'write')) {
    return 'an edit needs the edit or write tool, which you don’t have now.'
  }
  const outside = await pathOutside(workspace, paths)
  if (outside !== undefined) {
    return `${outside} is not in the workspace.`
  }
  if (kind === 'edit' && (await gitWorkspaceRoot(workspace).catch(() => null)) === null) {
    return 'an edit works on a copy, and this workspace is not the top folder of a Git checkout. Edit it yourself.'
  }
  if (reviews !== undefined && kind !== 'review') {
    return 'only a review takes "reviews".'
  }
  const subject = reviews === undefined ? null : reviewedEdit(engine, leadSessionId, reviews)
  return typeof subject === 'string'
    ? subject
    : { id: delegatedTaskId(kind, engine.ports.randomId()), request, tools, subject }
}

/** The finished edit a review may assess. Its own session can't be the reviewer: every task gets
 *  a new one. */
function reviewedEdit(
  engine: ConsultEngine,
  leadSessionId: string,
  taskId: string
): DelegatedTaskPlan['subject'] | string {
  const sessions = delegatedSessions(engine, leadSessionId)
  const grant = new Map(sessions.map(({ grant }) => [grant.taskId, grant])).get(taskId)
  if (grant?.kind !== 'edit') {
    return `no edit task ${taskId} belongs to this chat.`
  }
  if (!grant.proposal?.patch) {
    return `${taskId} has no changes to review.`
  }
  const sessionId = sessions.find(({ grant: each }) => each.taskId === taskId)?.sessionId
  const record = sessionId ? engine.ports.store.getRecord(sessionId) : null
  const modelRef =
    grant.routing !== undefined
      ? { agent: grant.routing.agent, model: grant.routing.model }
      : record?.options?.model && typeof record.provider === 'string'
        ? { agent: record.provider, model: record.options.model }
        : null
  return { id: taskId, title: grant.title, proposal: grant.proposal, modelRef }
}

/** What every task of a lead was given, and what its edits left. */
export function delegatedGrants(
  engine: ConsultEngine,
  leadSessionId: string
): Map<string, DelegatedTaskGrant> {
  return new Map(delegatedSessions(engine, leadSessionId).map(({ grant }) => [grant.taskId, grant]))
}

/** What the finished edit tasks of a lead left. */
export const delegatedProposals = (
  engine: ConsultEngine,
  leadSessionId: string
): DelegatedProposal[] =>
  delegatedSessions(engine, leadSessionId).flatMap(({ grant }) => grant.proposal ?? [])

/** The sessions that ran a lead's tasks, of one delegation or of all. */
export function delegatedSessions(
  engine: ConsultEngine,
  leadSessionId: string,
  delegationId?: string
): { sessionId: string; grant: DelegatedTaskGrant }[] {
  return engine.ports.store.listRecords().flatMap(({ sessionId, peerOf }) => {
    const grant =
      peerOf?.leadSessionId === leadSessionId ? readDelegatedTaskGrant(peerOf.task) : null
    return grant && (delegationId === undefined || grant.delegationId === delegationId)
      ? [{ sessionId, grant }]
      : []
  })
}

export function legacyModelRef(
  pin: string | undefined,
  leadAgent: string,
  leadModel: string | null
): DelegationModelRef | null {
  const model = pin ?? leadModel
  return model ? { agent: leadAgent, model } : null
}

export function routingTaskOf(plan: DelegatedTaskPlan, leadAgent: string): DelegationRoutingTask {
  const { request } = plan
  return {
    kind: request.kind,
    leadAgent,
    ...(request.role ? { role: request.role } : {}),
    ...(request.risk ? { risk: request.risk } : {}),
    pinModel: request.model ?? null,
    ...(request.localOnly ? { localOnly: true } : {}),
    estimatedInputTokens: 2048 + Math.ceil(request.question.length / 4),
    estimatedOutputTokens: 4096,
    taskBudgetMicros: budgetMicros(request),
    subjectModelRef: plan.subject?.modelRef ?? null,
    subjectPresent: plan.subject !== null
  }
}

export type DelegationResolution = {
  refs: Map<string, DelegationModelRef>
  /** Shared-budget micros this delegation holds back until it settles; 0 when uncapped. */
  reservedMicros: number
}

function legacyRefs(
  plans: readonly DelegatedTaskPlan[],
  leadAgent: string,
  leadModel: string | null
): Map<string, DelegationModelRef> | string {
  const refs = new Map<string, DelegationModelRef>()
  for (const plan of plans) {
    if (plan.request.localOnly === true) {
      // Privacy is unproven on the legacy path and nothing may be probed while routing is
      // off, so an explicit local-only task fails closed here instead of running remotely.
      return `\u201c${plan.request.title}\u201d can\u2019t be delegated: this task must not run remotely, and routing is off, so no local model can be proven.`
    }
    const legacy = legacyModelRef(plan.request.model, leadAgent, leadModel)
    if (legacy === null) {
      return unknownModelText(plan.request.title)
    }
    refs.set(plan.id, legacy)
  }
  return refs
}

/**
 * The model ref each plan runs, by routing; a refusal sentence when routing defers a task.
 * Reservations already held by this lead's unsettled delegations are subtracted first, and each
 * task routed here holds back its own expected cost (or task budget, when unpriced) from the
 * next task of this delegation, so two delegates cannot spend the same shared budget twice.
 */
export async function resolveDelegationRefs(
  ports: Pick<DelegationHostPorts, 'modelRouting'>,
  plans: readonly DelegatedTaskPlan[],
  leadSessionId: string,
  leadAgent: string,
  leadModel: string | null,
  alreadyReservedMicros = 0
): Promise<DelegationResolution | string> {
  if (!ports.modelRouting) {
    const refs = legacyRefs(plans, leadAgent, leadModel)
    return typeof refs === 'string' ? refs : { refs, reservedMicros: 0 }
  }
  let rawContext: DelegationRoutingContext | null
  try {
    rawContext = await ports.modelRouting(leadSessionId, leadAgent, leadModel)
  } catch (error) {
    // Enabled routing whose check failed defers: falling through to the legacy pick would
    // bypass the budget, privacy and independence gates the check exists to apply.
    const title = plans[0]?.request.title ?? 'this delegation'
    const detail = error instanceof Error ? error.message : String(error)
    return `\u201c${title}\u201d can\u2019t be delegated: Quirky couldn\u2019t check the approved models: ${detail}`
  }
  if (rawContext === null) {
    const refs = legacyRefs(plans, leadAgent, leadModel)
    return typeof refs === 'string' ? refs : { refs, reservedMicros: 0 }
  }
  const budgetCapped = rawContext.budgetRemainingMicros !== null
  const context = {
    ...rawContext,
    budgetRemainingMicros: remainingAfterReservations(
      rawContext.budgetRemainingMicros,
      alreadyReservedMicros
    )
  }
  const refs = new Map<string, DelegationModelRef>()
  let reservedMicros = 0
  for (const plan of plans) {
    const task = routingTaskOf(plan, leadAgent)
    const decision = routeDelegationModel(task, context)
    if (decision.outcome === 'deferred') {
      return `\u201c${plan.request.title}\u201d can\u2019t be delegated: ${decision.detail}`
    }
    const record = routingRecordOf(task, decision)
    // Off or catalog-less routing keeps prior behaviour exactly: no record, no routing text.
    plan.routing =
      record !== null && record.source !== 'disabled' && record.source !== 'legacy'
        ? record
        : undefined
    const held = budgetCapped
      ? reservationMicrosFor(decision.expectedCostMicros, task.taskBudgetMicros)
      : 0
    reservedMicros += held
    context.budgetRemainingMicros = remainingAfterReservations(context.budgetRemainingMicros, held)
    refs.set(plan.id, decision.ref)
  }
  return { refs, reservedMicros }
}

function unknownModelText(title: string): string {
  return `Quirky doesn\u2019t know your model yet. Name one for \u201c${title}\u201d.`
}

/** The peers a delegation starts, or why it cannot: routing first, the plain legacy pick behind it. */
export async function resolveDelegationPeers(
  ports: Pick<DelegationHostPorts, 'modelRouting'>,
  plans: readonly DelegatedTaskPlan[],
  leadSessionId: string,
  leadAgent: string,
  leadModel: string | null,
  alreadyReservedMicros = 0
): Promise<{ peers: ResolvedPeer[]; reservedMicros: number } | string> {
  const resolution = await resolveDelegationRefs(
    ports,
    plans,
    leadSessionId,
    leadAgent,
    leadModel,
    alreadyReservedMicros
  )
  if (typeof resolution === 'string') {
    return resolution
  }
  const peers: ResolvedPeer[] = []
  for (const plan of plans) {
    const ref = resolution.refs.get(plan.id)
    if (ref === undefined) {
      return unknownModelText(plan.request.title)
    }
    const key = delegatedPeerKey(plan.id)
    peers.push({
      key,
      name: delegatedTaskName(plan.request.kind, plan.request.title),
      agent: ref.agent,
      model: ref.model,
      effort: null,
      color: peerColorForKey(key),
      saved: false
    })
  }
  return { peers, reservedMicros: resolution.reservedMicros }
}

export type ReservationHold = { leadSessionId: string; micros: number }

/**
 * Shared-budget holds for one host: micros admitted before routing resolves, adjusted to what
 * routing reserved, and rebuilt from the ledger's owed trees after a restart. Admission writes
 * the map synchronously, so a parallel dispatch cannot be promised the same micros.
 */
export class ReservationLedger {
  private readonly held = new Map<string, number>()
  private readonly rootHolds = new Map<string, ReservationHold>()

  reservedFor(leadSessionId: string): number {
    return this.held.get(leadSessionId) ?? 0
  }

  /** Holds `boundMicros` now and reports what was already held. `release` gives it back once. */
  admit(
    leadSessionId: string,
    boundMicros: number
  ): { alreadyReserved: number; release: () => void; adjustTo: (actualMicros: number) => void } {
    const alreadyReserved = this.reservedFor(leadSessionId)
    this.held.set(leadSessionId, alreadyReserved + boundMicros)
    let admitted = boundMicros
    const release = (): void => {
      if (admitted === 0) {
        return
      }
      const left = this.reservedFor(leadSessionId) - admitted
      admitted = 0
      if (left > 0) {
        this.held.set(leadSessionId, left)
      } else {
        this.held.delete(leadSessionId)
      }
    }
    const adjustTo = (actualMicros: number): void => {
      if (actualMicros === admitted) {
        return
      }
      const adjusted = this.reservedFor(leadSessionId) + actualMicros - admitted
      admitted = actualMicros
      if (adjusted > 0) {
        this.held.set(leadSessionId, adjusted)
      } else {
        this.held.delete(leadSessionId)
      }
    }
    return { alreadyReserved, release, adjustTo }
  }

  /** Routes one delegation's peers against this ledger's holds. See routePeersOrRefusal. */
  route(
    ports: Pick<DelegationHostPorts, 'modelRouting'>,
    plans: readonly DelegatedTaskPlan[],
    leadSessionId: string,
    leadAgent: string,
    leadModel: string | null
  ): Promise<{ peers: ResolvedPeer[]; release: () => void } | string> {
    return routePeersOrRefusal(ports, plans, leadSessionId, leadAgent, leadModel, this)
  }

  /** Rebuilds holds for trees a previous start left open, at their held bounds. Once per root. */
  rehydrate(
    owed: readonly (LedgerRoot & { leadSessionId: string })[],
    heldMicrosOf: (root: LedgerRoot) => number
  ): void {
    for (const root of owed) {
      if (this.rootHolds.has(root.id) || isRunByLead(root)) {
        continue
      }
      const micros = heldMicrosOf(root)
      if (micros <= 0) {
        continue
      }
      this.rootHolds.set(root.id, { leadSessionId: root.leadSessionId, micros })
      this.held.set(root.leadSessionId, this.reservedFor(root.leadSessionId) + micros)
    }
  }

  /** Gives back the hold rebuilt for one delivered tree, if it has one. */
  releaseRoot(rootId: string): void {
    const hold = this.rootHolds.get(rootId)
    if (!hold) {
      return
    }
    this.rootHolds.delete(rootId)
    const left = this.reservedFor(hold.leadSessionId) - hold.micros
    if (left > 0) {
      this.held.set(hold.leadSessionId, left)
    } else {
      this.held.delete(hold.leadSessionId)
    }
  }
}

/**
 * Routes a delegation's peers and holds its shared-budget reservation in the host's map until the
 * returned release runs. A refusal sentence when routing defers a task (nothing is held then).
 * Admission is atomic: the bound is read and written with no await between, so a parallel
 * dispatch for this lead cannot be promised the same micros while resolution is in flight.
 */
export async function routePeersOrRefusal(
  ports: Pick<DelegationHostPorts, 'modelRouting'>,
  plans: readonly DelegatedTaskPlan[],
  leadSessionId: string,
  leadAgent: string,
  leadModel: string | null,
  ledger: ReservationLedger
): Promise<{ peers: ResolvedPeer[]; release: () => void } | string> {
  const boundMicros = plans.reduce((sum, plan) => sum + budgetMicros(plan.request), 0)
  const { alreadyReserved, release, adjustTo } = ledger.admit(leadSessionId, boundMicros)
  let resolved: Awaited<ReturnType<typeof resolveDelegationPeers>>
  try {
    resolved = await resolveDelegationPeers(
      ports,
      plans,
      leadSessionId,
      leadAgent,
      leadModel,
      alreadyReserved
    )
  } catch (error) {
    release()
    throw error
  }
  if (typeof resolved === 'string') {
    release()
    return resolved
  }
  // Adjust the admission bound down to what routing actually reserved.
  adjustTo(resolved.reservedMicros)
  return { peers: resolved.peers, release }
}

/** What a task run starts from: the delegation root and the lead's workspace tree, read once. */
export function delegationStartContext(
  ports: DelegationHostPorts,
  ledger: DelegationLedger,
  randomId: () => string,
  location: AgentSessionExecutionLocation,
  workspace: string,
  background: boolean
): { root: LedgerRoot; context: DelegatedTaskContext } {
  const root: LedgerRoot = {
    id: randomId(),
    projectKey: `${location.workspaceKind === 'folder' ? 'folder' : 'project'}:${location.workspaceId}`
  }
  let start: ReturnType<typeof workspaceTree> | null = null
  return {
    root,
    context: {
      ports,
      ledger,
      root,
      workspace,
      background,
      start: () => (start ??= workspaceTree(workspace))
    }
  }
}

/** Runs `run`, giving the hold back when it fails before anything was sent. */
export async function releasingOnFailure<T>(
  release: () => void,
  run: () => Promise<T>
): Promise<T> {
  try {
    return await run()
  } catch (error) {
    release()
    throw error
  }
}

/** The lead turn scope and payer verdict a start needs, either failure giving the hold back. */
export async function turnScopeAndPayer(
  release: () => void,
  engine: ConsultEngine,
  leadSessionId: string
) {
  const turnScope = await releasingOnFailure(release, () =>
    engine.writer.leadTurnScope(leadSessionId)
  )
  const unpaid = await releasingOnFailure(release, async () =>
    engine.ports.payer?.startRefusal(leadSessionId)
  )
  return { turnScope, unpaid }
}
