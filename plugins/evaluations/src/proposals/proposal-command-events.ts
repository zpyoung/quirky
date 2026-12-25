import { canonicalDigest } from '../evidence/canonical-digest'
import {
  configurationDigest,
  decisionReason,
  type Actor,
  type DecisionReason
} from '../evidence/evidence-records'
import {
  shortlistFreezeDigest,
  shortlistFreezeSchema,
  type ShortlistFreeze
} from '../evidence/search-objective'
import { freezeExperimentPlan, type FrozenPlan } from '../experiments/experiment-plan'
import type { EvaluationRecords, Send, StateKey } from '../records/evaluation-records'
import { needsSearch, UNSTARTED, type ProposalEvent } from './proposal-lifecycle'
import type { Proposal } from './proposal-record'
import { authorizationIdOf, authorizedSpend, limitProblems, usageForWork } from './proposal-spend'
import { proposalKey, relatedProposals } from './proposal-store'
import type { WorkRequest } from './proposal-work-ports'
import { costLimitOf, planFitProblems, storedPlan, usedPlanProblems } from './trial-plan-fit'

/** The same as `trial-settlement` uses: an old request is refused, not started. */
const SEND_LIFETIME_MS = 300_000

/** A plan or shortlist is checked and frozen here, so nobody can pass a digest of their own. */
export type ProposalCommand =
  | { type: 'submit' }
  /** Null for a search. */
  | { type: 'queue'; plan: unknown }
  | { type: 'launch' }
  | { type: 'freeze-shortlist'; shortlist: unknown; plan: unknown }

/** What the host sees right now. It never comes from a request. */
export type HostFacts = {
  /** Configuration digest of the approved parent. Null when nobody could tell. */
  currentParent: string | null
  searchAvailable: boolean
}

export type CommandContext = {
  records: EvaluationRecords
  key: StateKey
  proposal: Proposal
  sends: readonly Send[]
  envelope: { eventId: string; actor: Actor; at: number }
  facts: HostFacts
}

/** An event and everything that has to be saved with it. The reasons add to the lifecycle's own. */
export type PreparedEvent = {
  event: ProposalEvent
  reasons: DecisionReason[]
  plan: FrozenPlan | null
  work: WorkRequest | null
}

type Preparation = PreparedEvent | { reasons: DecisionReason[] }

const NOTHING_ELSE = { reasons: [], plan: null, work: null }

function workOperationId({ key, envelope }: CommandContext): string {
  const content = [key.projectKey, key.stateId, envelope.eventId]
  return `evaluations:proposal:${canonicalDigest('proposal-work', content).slice(0, 40)}`
}

function toWork(
  { proposal, envelope }: CommandContext,
  operationId: string,
  planDigest: string | null,
  limitMicros: number
): WorkRequest {
  return {
    operationId,
    kind: planDigest === null ? 'search' : 'experiment',
    proposalId: proposal.id,
    authorizationId: authorizationIdOf(proposal) ?? '',
    planDigest,
    objectiveDigest: planDigest === null ? proposal.links.objectiveDigest : null,
    limitMicros,
    expiresAt: envelope.at + SEND_LIFETIME_MS
  }
}

/** Another proposal that already ran this same trial, such as one that has gone stale since. */
function trialHolder({ records, key, proposal }: CommandContext): string | null {
  const { projectKey } = key
  const others = relatedProposals(records, projectKey, proposal).filter(
    ({ id }) => id !== proposal.id
  )
  const holder = others.find(
    ({ id, trialIdentity, links }) =>
      trialIdentity === proposal.trialIdentity &&
      records
        .sends(proposalKey(projectKey, id))
        .some(({ operationId }) => operationId === links.operationId)
  )
  return holder?.links.operationId ?? null
}

/** The search, or the plan it already has. Null while the plan is still open. */
function limitOfFixedWork(
  records: EvaluationRecords,
  projectKey: string,
  proposal: Proposal
): number | null {
  const { change, links } = proposal
  if (change.kind === 'objective' && needsSearch(proposal)) {
    return change.objective.limits.costMicros
  }
  const plan = storedPlan(records, projectKey, links.planDigests.at(-1) ?? '')
  return plan && costLimitOf(plan.plan)
}

/** Why a person can't put this much money on it now. */
export function authorizationProblems(
  { records, key, proposal, sends }: Pick<CommandContext, 'records' | 'key' | 'proposal' | 'sends'>,
  budgetMicros: number
): DecisionReason[] {
  const isFixed = UNSTARTED.includes(proposal.status) && needsSearch(proposal)
  const needed = isFixed ? (limitOfFixedWork(records, key.projectKey, proposal) ?? 0) : 0
  return [
    ...(budgetMicros < needed ? [decisionReason('budget_below_limit', String(needed))] : []),
    ...outstandingWork(sends)
  ]
}

/** Work whose cost isn't final would be charged at its full limit for good. */
function outstandingWork(sends: readonly Send[]): DecisionReason[] {
  return sends.some(({ status }) => status !== 'closed') ? [decisionReason('work_outstanding')] : []
}

function prepareQueue(context: CommandContext, draft: unknown): Preparation {
  const { records, key, proposal, sends, envelope, facts } = context
  const { change } = proposal
  const event = {
    ...envelope,
    ...facts,
    type: 'queue' as const,
    operationId: workOperationId(context)
  }
  if (draft === null) {
    return { ...NOTHING_ELSE, event: { ...event, planDigest: null } }
  }
  if (change.kind !== 'direct') {
    return { reasons: [decisionReason('plan_unexpected')] }
  }
  const result = freezeExperimentPlan(draft)
  if (!result.ok) {
    return result
  }
  const { frozen } = result
  const limitMicros = costLimitOf(frozen.plan)
  return {
    event: { ...event, planDigest: frozen.digest },
    reasons: [
      ...limitProblems(usageForWork(authorizedSpend(proposal, sends), limitMicros)),
      ...usedPlanProblems(records, key.projectKey, frozen),
      ...planFitProblems(proposal, frozen.plan, {
        candidates: [configurationDigest(change.candidate.configuration)],
        shortlistDigest: null
      })
    ],
    plan: frozen,
    work: null
  }
}

function prepareLaunch(context: CommandContext): Preparation {
  const { records, key, proposal, sends, envelope, facts } = context
  const { links } = proposal
  const planDigest = needsSearch(proposal) ? null : (links.planDigests.at(-1) ?? null)
  const plan = planDigest === null ? null : storedPlan(records, key.projectKey, planDigest)
  const limitMicros = limitOfFixedWork(records, key.projectKey, proposal)
  if (limitMicros === null || links.operationId === null) {
    return { reasons: [decisionReason('plan_unknown', planDigest)] }
  }
  const usage = usageForWork(authorizedSpend(proposal, sends), limitMicros)
  return {
    event: {
      ...envelope,
      ...facts,
      type: 'launch',
      usage,
      trialHolder: trialHolder(context)
    },
    reasons: [
      ...limitProblems(usage),
      // asked again, because somebody may have run it since it was queued
      ...(plan === null ? [] : usedPlanProblems(records, key.projectKey, plan))
    ],
    plan: null,
    work: toWork(context, links.operationId, planDigest, limitMicros)
  }
}

function prepareShortlist(
  context: CommandContext,
  { shortlist: input, plan: draft }: { shortlist: unknown; plan: unknown }
): Preparation {
  const { records, key, proposal, sends, envelope, facts } = context
  const parsed = shortlistFreezeSchema.safeParse(input)
  if (!parsed.success) {
    const path = parsed.error.issues[0].path.join('.')
    return { reasons: [decisionReason('shortlist_malformed', path)] }
  }
  const shortlist: ShortlistFreeze = parsed.data
  const result = freezeExperimentPlan(draft)
  if (!result.ok) {
    return result
  }
  const { frozen } = result
  const limitMicros = costLimitOf(frozen.plan)
  const usage = usageForWork(authorizedSpend(proposal, sends), limitMicros)
  return {
    event: {
      ...envelope,
      type: 'shortlist-frozen',
      shortlist,
      planDigest: frozen.digest,
      currentParent: facts.currentParent,
      usage
    },
    reasons: [
      ...limitProblems(usage),
      ...usedPlanProblems(records, key.projectKey, frozen),
      ...planFitProblems(proposal, frozen.plan, {
        candidates: shortlist.candidates.map(({ configuration }) =>
          configurationDigest(configuration)
        ),
        shortlistDigest: shortlistFreezeDigest(shortlist)
      })
    ],
    plan: frozen,
    work: toWork(context, workOperationId(context), frozen.digest, limitMicros)
  }
}

export function prepareCommand(context: CommandContext, command: ProposalCommand): Preparation {
  const { envelope, facts } = context
  const { searchAvailable } = facts
  switch (command.type) {
    case 'submit':
      return { ...NOTHING_ELSE, event: { ...envelope, type: 'submit', searchAvailable } }
    case 'queue':
      return prepareQueue(context, command.plan)
    case 'launch':
      return prepareLaunch(context)
    case 'freeze-shortlist':
      return prepareShortlist(context, command)
  }
}
