import { z } from 'zod'
import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import { canonicalDigest } from '../evidence/canonical-digest'
import { evaluationVerdictSchema, type EvaluationVerdict } from '../evidence/evaluation-verdict'
import {
  actorSchema,
  configurationDigest,
  decisionReason,
  epochMsSchema,
  sha256Schema,
  tokenSchema,
  type DecisionReason
} from '../evidence/evidence-records'
import {
  objectiveProblems,
  shortlistFreezeDigest,
  shortlistFreezeSchema,
  type ShortlistFreeze
} from '../evidence/search-objective'
import { spendProblem, spendUsageSchema, type SpendUsage } from './authorized-spend'
import { isProposer, parentDigestOf, type Proposal, type ProposalStatus } from './proposal-record'
import { returnToWaiting, unqueued } from './refused-start'
import { toRecordedVerdict } from './rollout-offer'
import { isRetry, planRetry, plannedTrialSchema } from './trial-retry'

const envelope = { eventId: tokenSchema, actor: actorSchema, at: epochMsSchema }
/** What the host sees at that moment. Null means that it couldn't tell. */
const currentParent = sha256Schema.nullable()
const usage = spendUsageSchema.nullable()
/** What all its work used so far. A cost that nobody knows counts at the limit of that work. */
const spentMicros = z.number().int().nonnegative()

export const proposalEventSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...envelope, type: z.literal('submit'), searchAvailable: z.boolean() }),
  z.strictObject({
    ...envelope,
    type: z.literal('authorize'),
    budgetMicros: z.number().int().positive(),
    spentMicros
  }),
  z.strictObject({
    ...envelope,
    type: z.literal('queue'),
    operationId: tokenSchema,
    currentParent,
    searchAvailable: z.boolean(),
    /** The frozen plan of a direct change or of a retry. Null before a search. */
    planDigest: sha256Schema.nullable()
  }),
  z.strictObject({
    ...envelope,
    type: z.literal('launch'),
    currentParent,
    searchAvailable: z.boolean(),
    usage,
    /** The operation that already holds this trial identity, if any. */
    trialHolder: tokenSchema.nullable()
  }),
  z.strictObject({
    ...envelope,
    type: z.literal('shortlist-frozen'),
    shortlist: shortlistFreezeSchema,
    planDigest: sha256Schema,
    currentParent,
    usage
  }),
  /** The work was refused for good, so nothing began. Its proposal goes back to where it waited. */
  z.strictObject({
    ...envelope,
    type: z.literal('not-started'),
    /** The plan that was refused. Null for a search. */
    planDigest: sha256Schema.nullable()
  }),
  z.strictObject({ ...envelope, type: z.literal('verdict'), verdict: evaluationVerdictSchema }),
  /** A search winner is checked once more, on the holdout, under its own plan. */
  z.strictObject({
    ...envelope,
    type: z.literal('confirm'),
    verdictId: tokenSchema,
    planDigest: sha256Schema,
    currentParent,
    usage
  }),
  /** An undecided trial may be followed by a larger one, which is authorized and launched anew. */
  z.strictObject({
    ...envelope,
    type: z.literal('retry'),
    /** The active plan, as read back from the store. */
    trial: plannedTrialSchema,
    plan: plannedTrialSchema,
    /** All that the larger plan may spend. */
    limitMicros: z.number().int().positive(),
    currentParent,
    spentMicros
  }),
  z.strictObject({
    ...envelope,
    type: z.literal('offer'),
    verdictId: tokenSchema,
    currentParent
  }),
  z.strictObject({
    ...envelope,
    type: z.literal('dismiss'),
    reason: z.string().trim().min(1).max(4096)
  }),
  z.strictObject({ ...envelope, type: z.literal('parent-changed'), currentParent: sha256Schema }),
  /** Its deadline can't move, so the idea has to be free for a new proposal. */
  z.strictObject({ ...envelope, type: z.literal('search-expired') }),
  /** The development cases that it was drafted for were replaced. */
  z.strictObject({ ...envelope, type: z.literal('cases-changed') })
])

export type ProposalEvent = z.infer<typeof proposalEventSchema>
type EventOf<T extends ProposalEvent['type']> = Extract<ProposalEvent, { type: T }>

export type ProposalOutcome =
  | { ok: true; replayed: boolean }
  | { ok: false; reasons: DecisionReason[] }

type Transition = {
  to: ProposalStatus
  reasons: DecisionReason[]
  changes?: Partial<
    Pick<Proposal, 'authorization' | 'dismissal' | 'links' | 'trialIdentity' | 'earlierTrials'>
  >
}

export const UNSTARTED: readonly ProposalStatus[] = ['draft', 'in-review', 'authorized', 'queued']
const RUNNING: readonly ProposalStatus[] = ['searching', 'testing', 'evaluated']

const ALLOWED_FROM: Record<ProposalEvent['type'], readonly ProposalStatus[]> = {
  submit: ['draft'],
  /** Before the start it takes back what was queued. After it, it only adds money. */
  authorize: ['in-review', 'authorized', 'queued', 'searching', 'evaluated'],
  queue: ['authorized'],
  launch: ['queued'],
  'shortlist-frozen': ['searching'],
  'not-started': ['searching', 'testing'],
  verdict: ['testing', 'evaluated'],
  confirm: ['evaluated'],
  retry: ['evaluated'],
  offer: ['evaluated'],
  dismiss: [...UNSTARTED, ...RUNNING],
  'parent-changed': [...UNSTARTED, ...RUNNING],
  'search-expired': UNSTARTED,
  'cases-changed': UNSTARTED
}

const when = (isProblem: boolean, code: string, subject: string | null = null): DecisionReason[] =>
  isProblem ? [decisionReason(code, subject)] : []

const notByProposer = (proposal: Proposal, { actor }: ProposalEvent): DecisionReason[] =>
  when(isProposer(proposal, actor), 'actor_is_proposer', actor.id)

const notByUser = ({ actor }: ProposalEvent): DecisionReason[] =>
  when(actor.kind !== 'user', 'user_required', actor.id)

/** A retry judges a shortlist that already exists. */
export const needsSearch = ({ change, links }: Proposal): boolean =>
  change.kind === 'objective' && links.shortlistDigest === null

function parentProblems(proposal: Proposal, observed: string | null): DecisionReason[] {
  return observed === null
    ? [decisionReason('parent_unknown')]
    : when(observed !== parentDigestOf(proposal), 'parent_changed', observed)
}

/** Checked when queued and again at launch, because time passes in between. */
function readinessProblems(
  proposal: Proposal,
  event: EventOf<'queue'> | EventOf<'launch'>
): DecisionReason[] {
  const { change, sources } = proposal
  return [
    ...parentProblems(proposal, event.currentParent),
    ...when(!sources.some(({ state }) => state === 'current'), 'evidence_stale'),
    ...(change.kind === 'objective' && needsSearch(proposal)
      ? [
          ...when(!event.searchAvailable, 'search_unavailable'),
          ...objectiveProblems(change.objective, event.at)
        ]
      : [])
  ]
}

function authorize(proposal: Proposal, event: EventOf<'authorize'>): Transition {
  const { actor, budgetMicros, at } = event
  const { status, links, spendLimitMicros } = proposal
  const left = spendLimitMicros - event.spentMicros
  const isWaiting = UNSTARTED.includes(status)
  return {
    to: isWaiting ? 'authorized' : status,
    reasons: [
      ...when(proposal.trialIdentity === null, 'nothing_to_try'),
      ...notByUser(event),
      ...notByProposer(proposal, event),
      ...when(budgetMicros > left, 'budget_above_spend_limit', String(left))
    ],
    changes: {
      authorization: { actor, budgetMicros, at },
      links: isWaiting ? unqueued(proposal) : links
    }
  }
}

function queue(proposal: Proposal, event: EventOf<'queue'>): Transition {
  const { operationId, planDigest } = event
  const { links, earlierTrials } = proposal
  const isSearch = needsSearch(proposal)
  const announced = isRetry(proposal) ? links.planDigests.at(-1) : planDigest
  return {
    to: 'queued',
    reasons: [
      ...notByProposer(proposal, event),
      ...readinessProblems(proposal, event),
      ...when(!isSearch && planDigest === null, 'plan_missing'),
      ...when(isSearch && planDigest !== null, 'plan_before_search'),
      ...when(planDigest !== null && planDigest !== announced, 'plan_mismatch', planDigest),
      ...when(
        earlierTrials.some((trial) => trial.operationId === operationId),
        'operation_repeated',
        operationId
      )
    ],
    changes: {
      links: {
        ...links,
        operationId,
        planDigests: isRetry(proposal) ? links.planDigests : planDigest === null ? [] : [planDigest]
      }
    }
  }
}

function spendProblems(proposal: Proposal, observed: SpendUsage | null): DecisionReason[] {
  const limit = observed?.limitMicros ?? null
  const authorized = proposal.authorization?.budgetMicros ?? 0
  const problem = spendProblem(observed)
  return [
    ...(problem === null ? [] : [problem]),
    ...when(limit !== null && limit > authorized, 'limit_above_authorization')
  ]
}

/** Each new experiment costs money, not only the first. */
const experimentProblems = (
  proposal: Proposal,
  event: EventOf<'shortlist-frozen'> | EventOf<'confirm'>
): DecisionReason[] => [
  ...notByProposer(proposal, event),
  ...parentProblems(proposal, event.currentParent),
  ...spendProblems(proposal, event.usage)
]

function launch(proposal: Proposal, event: EventOf<'launch'>): Transition {
  const { trialHolder } = event
  return {
    to: needsSearch(proposal) ? 'searching' : 'testing',
    reasons: [
      ...readinessProblems(proposal, event),
      ...spendProblems(proposal, event.usage),
      ...when(
        trialHolder !== null && trialHolder !== proposal.links.operationId,
        'trial_already_launched',
        trialHolder
      )
    ]
  }
}

function shortlistProblems(proposal: Proposal, shortlist: ShortlistFreeze): DecisionReason[] {
  const parent = parentDigestOf(proposal)
  const { change } = proposal
  const limit = change.kind === 'objective' ? change.objective.shortlistLimit : 0
  const { length } = shortlist.candidates
  return [
    ...when(length > limit, 'shortlist_above_limit', `${length}/${limit}`),
    ...when(shortlist.objectiveDigest !== proposal.links.objectiveDigest, 'objective_mismatch'),
    ...when(canonicalJson(shortlist.cohort) !== canonicalJson(proposal.cohort), 'cohort_mismatch'),
    ...shortlist.candidates.flatMap((candidate) => [
      ...when(candidate.parentDigest !== parent, 'parent_mismatch', candidate.id),
      ...candidate.capabilities
        .filter((capability) => !proposal.parent.capabilities.includes(capability))
        .map((capability) => decisionReason('capability_requested', capability))
    ])
  ]
}

function freeze(proposal: Proposal, event: EventOf<'shortlist-frozen'>): Transition {
  const { shortlist, planDigest } = event
  return {
    to: 'testing',
    reasons: [...experimentProblems(proposal, event), ...shortlistProblems(proposal, shortlist)],
    changes: {
      links: {
        ...proposal.links,
        searchId: shortlist.searchId,
        shortlistDigest: shortlistFreezeDigest(shortlist),
        shortlisted: shortlist.candidates.map(({ configuration }) =>
          configurationDigest(configuration)
        ),
        planDigests: [planDigest]
      }
    }
  }
}

function verdictProblems(proposal: Proposal, verdict: EvaluationVerdict): DecisionReason[] {
  const { links, change, cohort } = proposal
  const candidate = verdict.candidate.configurationDigest
  const candidates =
    change.kind === 'direct'
      ? [configurationDigest(change.candidate.configuration)]
      : links.shortlisted
  return [
    ...when(isProposer(proposal, verdict.evaluator), 'evaluator_is_proposer'),
    ...when(verdict.planDigest !== links.planDigests.at(-1), 'plan_mismatch', verdict.planDigest),
    ...when(verdict.shortlistDigest !== links.shortlistDigest, 'shortlist_mismatch'),
    ...when(!candidates.includes(candidate), 'candidate_mismatch', candidate),
    ...when(
      verdict.baseline.configurationDigest !== parentDigestOf(proposal),
      'parent_mismatch',
      verdict.baseline.configurationDigest
    ),
    ...when(canonicalJson(verdict.basis.cohort) !== canonicalJson(cohort), 'cohort_mismatch'),
    // One result per plan and candidate, so nobody can repeat a trial until it wins.
    ...when(
      links.verdicts.some(
        ({ id, planDigest, candidateDigest }) =>
          id === verdict.id || (planDigest === verdict.planDigest && candidateDigest === candidate)
      ),
      'verdict_repeated',
      verdict.id
    )
  ]
}

function evaluate(proposal: Proposal, event: EventOf<'verdict'>): Transition {
  const { links } = proposal
  return {
    to: 'evaluated',
    reasons: [...notByProposer(proposal, event), ...verdictProblems(proposal, event.verdict)],
    changes: {
      links: { ...links, verdicts: [...links.verdicts, toRecordedVerdict(proposal, event.verdict)] }
    }
  }
}

function confirm(proposal: Proposal, event: EventOf<'confirm'>): Transition {
  const { links, change, earlierTrials } = proposal
  const verdict = links.verdicts.find(({ id }) => id === event.verdictId)
  const blockers = verdict?.offerBlockers.filter(({ code }) => code !== 'holdout_required') ?? []
  return {
    to: 'testing',
    reasons: [
      ...experimentProblems(proposal, event),
      ...when(change.kind !== 'objective', 'holdout_not_needed'),
      ...when(links.planDigests.length !== 1, 'already_confirmed'),
      ...when(
        [...links.planDigests, ...earlierTrials.map(({ planDigest }) => planDigest)].includes(
          event.planDigest
        ),
        'plan_repeated',
        event.planDigest
      ),
      ...when(verdict === undefined, 'verdict_unknown', event.verdictId),
      ...blockers
    ],
    changes: {
      links: {
        ...links,
        planDigests: [...links.planDigests, event.planDigest],
        shortlisted: verdict ? [verdict.candidateDigest] : links.shortlisted
      }
    }
  }
}

function retry(proposal: Proposal, event: EventOf<'retry'>): Transition {
  const { reasons, changes } = planRetry(proposal, event)
  return {
    to: 'in-review',
    reasons: [
      ...notByProposer(proposal, event),
      ...parentProblems(proposal, event.currentParent),
      ...reasons
    ],
    changes
  }
}

function offer(proposal: Proposal, event: EventOf<'offer'>): Transition {
  const verdict = proposal.links.verdicts.find(({ id }) => id === event.verdictId)
  return {
    to: 'offered',
    reasons: [
      ...notByProposer(proposal, event),
      ...parentProblems(proposal, event.currentParent),
      ...when(verdict === undefined, 'verdict_unknown', event.verdictId),
      ...(verdict?.offerBlockers ?? [])
    ]
  }
}

function transition(proposal: Proposal, event: ProposalEvent): Transition {
  const { status, change } = proposal
  switch (event.type) {
    case 'submit':
      return {
        to: 'in-review',
        reasons: when(change.kind === 'objective' && !event.searchAvailable, 'search_unavailable')
      }
    case 'authorize':
      return authorize(proposal, event)
    case 'queue':
      return queue(proposal, event)
    case 'launch':
      return launch(proposal, event)
    case 'shortlist-frozen':
      return freeze(proposal, event)
    case 'not-started':
      return returnToWaiting(proposal, event.planDigest)
    case 'verdict':
      return evaluate(proposal, event)
    case 'confirm':
      return confirm(proposal, event)
    case 'retry':
      return retry(proposal, event)
    case 'offer':
      return offer(proposal, event)
    case 'dismiss': {
      const { reason, actor, at } = event
      return {
        to: 'dismissed',
        reasons: notByUser(event),
        changes: { dismissal: { reason, actor, at } }
      }
    }
    case 'parent-changed':
      // Work that already runs may finish. The offer checks the parent again.
      return {
        to: UNSTARTED.includes(status) ? 'stale' : status,
        reasons: when(event.currentParent === parentDigestOf(proposal), 'parent_unchanged')
      }
    case 'search-expired': {
      const isExpired =
        change.kind === 'objective' &&
        needsSearch(proposal) &&
        change.objective.limits.deadlineAt <= event.at
      return { to: 'stale', reasons: when(!isExpired, 'search_not_expired') }
    }
    case 'cases-changed':
      return { to: 'stale', reasons: when(!needsSearch(proposal), 'search_not_needed') }
  }
}

/** `offered` only lets an owner create a deployment. No status here changes what runs. */
export function foldProposal(
  proposal: Proposal,
  event: ProposalEvent
): { proposal: Proposal; outcome: ProposalOutcome } {
  const refuse = (reasons: DecisionReason[]): { proposal: Proposal; outcome: ProposalOutcome } => ({
    proposal,
    outcome: { ok: false, reasons }
  })
  const eventDigest = canonicalDigest('proposal-event', event)
  const earlier = proposal.history.find(({ eventId }) => eventId === event.eventId)
  if (earlier !== undefined) {
    return earlier.eventDigest === eventDigest
      ? { proposal, outcome: { ok: true, replayed: true } }
      : refuse([decisionReason('event_conflict', event.eventId)])
  }
  if (!ALLOWED_FROM[event.type].includes(proposal.status)) {
    return refuse([decisionReason('wrong_status', proposal.status)])
  }
  const { to, reasons, changes } = transition(proposal, event)
  if (reasons.length > 0) {
    return refuse(reasons)
  }
  const { eventId, type, actor, at } = event
  return {
    proposal: {
      ...proposal,
      ...changes,
      status: to,
      history: [
        ...proposal.history,
        { eventId, eventDigest, type, actor, at, from: proposal.status, to }
      ]
    },
    outcome: { ok: true, replayed: false }
  }
}
