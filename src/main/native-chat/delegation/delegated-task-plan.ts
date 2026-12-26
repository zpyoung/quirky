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
import {
  remainingAfterReservations,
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
  type DelegatedTaskPlan,
  type DelegationHostPorts
} from './delegated-task-run'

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
    subjectModelRef: plan.subject?.modelRef ?? null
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
  const rawContext = await ports.modelRouting(leadSessionId, leadAgent, leadModel).catch(() => null)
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

/**
 * Routes a delegation's peers and holds its shared-budget reservation in the host's map until the
 * returned release runs. A refusal sentence when routing defers a task (nothing is held then).
 */
export async function routePeersOrRefusal(
  ports: Pick<DelegationHostPorts, 'modelRouting'>,
  plans: readonly DelegatedTaskPlan[],
  leadSessionId: string,
  leadAgent: string,
  leadModel: string | null,
  reservations: Map<string, number>
): Promise<{ peers: ResolvedPeer[]; release: () => void } | string> {
  const resolved = await resolveDelegationPeers(
    ports,
    plans,
    leadSessionId,
    leadAgent,
    leadModel,
    reservations.get(leadSessionId) ?? 0
  )
  if (typeof resolved === 'string') {
    return resolved
  }
  const { peers, reservedMicros } = resolved
  if (reservedMicros > 0) {
    reservations.set(leadSessionId, (reservations.get(leadSessionId) ?? 0) + reservedMicros)
  }
  return {
    peers,
    release: () => {
      const left = (reservations.get(leadSessionId) ?? 0) - reservedMicros
      if (left > 0) {
        reservations.set(leadSessionId, left)
      } else {
        reservations.delete(leadSessionId)
      }
    }
  }
}
