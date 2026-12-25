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
import {
  authorizationIdOf,
  authorizedSpend,
  limitProblems,
  spentMicros,
  usageForWork
} from './proposal-spend'
import { proposalKey, relatedProposals } from './proposal-store'
import type { WorkRequest } from './proposal-work-ports'
import {
  planFitProblems,
  plannedUnits,
  storedPlan,
  usedPlanProblems,
  type ExpectedTrial
} from './trial-plan-fit'
import { isRetry, undecidedCandidates } from './trial-retry'

/** The same as `trial-settlement` uses: an old request is refused, not started. */
const SEND_LIFETIME_MS = 300_000

/** A plan or shortlist is checked and frozen here, so nobody can pass a digest of their own. */
export type ProposalCommand =
  | { type: 'submit' }
  /** Null for a search, and for a retry, whose plan came with it. */
  | { type: 'queue'; plan: unknown }
  | { type: 'launch' }
  | { type: 'freeze-shortlist'; shortlist: unknown; plan: unknown }
  | { type: 'confirm'; verdictId: string; plan: unknown }
  | { type: 'retry'; plan: unknown }
  | { type: 'offer'; verdictId: string }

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
  const held = others.flatMap(({ id, trialIdentity, links, earlierTrials }) => {
    const wasSent = records
      .sends(proposalKey(projectKey, id))
      .some(({ operationId }) => operationId === links.operationId)
    const current = wasSent ? [{ trialIdentity, operationId: links.operationId }] : []
    return [...earlierTrials, ...current]
  })
  return held.find((trial) => trial.trialIdentity === proposal.trialIdentity)?.operationId ?? null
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
  return plan?.plan.limits.experiment.costMicros ?? null
}

/** Why a person can't put this much money on it now. */
export function authorizationProblems(
  { records, key, proposal, sends }: Pick<CommandContext, 'records' | 'key' | 'proposal' | 'sends'>,
  budgetMicros: number
): DecisionReason[] {
  const isFixed =
    UNSTARTED.includes(proposal.status) && (needsSearch(proposal) || isRetry(proposal))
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
  const { change, links } = proposal
  const event = {
    ...envelope,
    ...facts,
    type: 'queue' as const,
    operationId: workOperationId(context)
  }
  if (draft === null) {
    const planDigest = isRetry(proposal) ? (links.planDigests.at(-1) ?? null) : null
    return { ...NOTHING_ELSE, event: { ...event, planDigest } }
  }
  if (change.kind !== 'direct' || isRetry(proposal)) {
    return { reasons: [decisionReason('plan_unexpected')] }
  }
  const result = freezeExperimentPlan(draft)
  if (!result.ok) {
    return result
  }
  const { frozen } = result
  const limitMicros = frozen.plan.limits.experiment.costMicros
  return {
    event: { ...event, planDigest: frozen.digest },
    reasons: [
      ...limitProblems(usageForWork(authorizedSpend(proposal, sends), limitMicros)),
      ...usedPlanProblems(records, key.projectKey, frozen),
      ...planFitProblems(proposal, frozen.plan, {
        candidates: [configurationDigest(change.candidate.configuration)],
        shortlistDigest: null,
        partition: 'validation'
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

/** The comparison after a search and the holdout check after that. */
function prepareExperiment(
  context: CommandContext,
  draft: unknown,
  expected: ExpectedTrial,
  toEvent: (plan: FrozenPlan, usage: ReturnType<typeof usageForWork>) => ProposalEvent
): Preparation {
  const { records, key, proposal, sends } = context
  const result = freezeExperimentPlan(draft)
  if (!result.ok) {
    return result
  }
  const { frozen } = result
  const limitMicros = frozen.plan.limits.experiment.costMicros
  const usage = usageForWork(authorizedSpend(proposal, sends), limitMicros)
  return {
    event: toEvent(frozen, usage),
    reasons: [
      ...limitProblems(usage),
      ...usedPlanProblems(records, key.projectKey, frozen),
      ...planFitProblems(proposal, frozen.plan, expected)
    ],
    plan: frozen,
    work: toWork(context, workOperationId(context), frozen.digest, limitMicros)
  }
}

function prepareShortlist(
  context: CommandContext,
  { shortlist: input, plan: draft }: { shortlist: unknown; plan: unknown }
): Preparation {
  const { envelope, facts } = context
  const parsed = shortlistFreezeSchema.safeParse(input)
  if (!parsed.success) {
    const path = parsed.error.issues[0].path.join('.')
    return { reasons: [decisionReason('shortlist_malformed', path)] }
  }
  const shortlist: ShortlistFreeze = parsed.data
  return prepareExperiment(
    context,
    draft,
    {
      candidates: shortlist.candidates.map(({ configuration }) =>
        configurationDigest(configuration)
      ),
      shortlistDigest: shortlistFreezeDigest(shortlist),
      partition: 'validation'
    },
    ({ digest }, usage) => ({
      ...envelope,
      type: 'shortlist-frozen',
      shortlist,
      planDigest: digest,
      currentParent: facts.currentParent,
      usage
    })
  )
}

function prepareConfirm(context: CommandContext, verdictId: string, draft: unknown): Preparation {
  const { proposal, envelope, facts } = context
  const { verdicts, shortlistDigest } = proposal.links
  return prepareExperiment(
    context,
    draft,
    {
      candidates: verdicts.flatMap(({ id, candidateDigest }) =>
        id === verdictId ? [candidateDigest] : []
      ),
      shortlistDigest,
      partition: 'holdout'
    },
    ({ digest }, usage) => ({
      ...envelope,
      type: 'confirm',
      verdictId,
      planDigest: digest,
      currentParent: facts.currentParent,
      usage
    })
  )
}

function prepareRetry(context: CommandContext, draft: unknown): Preparation {
  const { records, key, proposal, sends, envelope, facts } = context
  const active = storedPlan(records, key.projectKey, proposal.links.planDigests.at(-1) ?? '')
  const result = freezeExperimentPlan(draft)
  if (!result.ok) {
    return result
  }
  if (active === null) {
    return { reasons: [decisionReason('plan_unknown')] }
  }
  const { frozen } = result
  const { candidates } = undecidedCandidates(proposal, active.digest)
  return {
    event: {
      ...envelope,
      type: 'retry',
      trial: { planDigest: active.digest, units: plannedUnits(active.plan) },
      plan: { planDigest: frozen.digest, units: plannedUnits(frozen.plan) },
      limitMicros: frozen.plan.limits.experiment.costMicros,
      currentParent: facts.currentParent,
      spentMicros: spentMicros(sends)
    },
    reasons: [
      ...outstandingWork(sends),
      ...usedPlanProblems(records, key.projectKey, frozen),
      ...planFitProblems(proposal, frozen.plan, {
        candidates,
        shortlistDigest: proposal.links.shortlistDigest,
        partition: active.plan.basis.partition
      })
    ],
    plan: frozen,
    work: null
  }
}

export function prepareCommand(context: CommandContext, command: ProposalCommand): Preparation {
  const { envelope, facts } = context
  const { currentParent, searchAvailable } = facts
  switch (command.type) {
    case 'submit':
      return { ...NOTHING_ELSE, event: { ...envelope, type: 'submit', searchAvailable } }
    case 'queue':
      return prepareQueue(context, command.plan)
    case 'launch':
      return prepareLaunch(context)
    case 'freeze-shortlist':
      return prepareShortlist(context, command)
    case 'confirm':
      return prepareConfirm(context, command.verdictId, command.plan)
    case 'retry':
      return prepareRetry(context, command.plan)
    case 'offer': {
      const { verdictId } = command
      return { ...NOTHING_ELSE, event: { ...envelope, type: 'offer', verdictId, currentParent } }
    }
  }
}
