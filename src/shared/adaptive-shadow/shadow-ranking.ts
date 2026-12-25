import { isTrajectoryUnknown } from '../../packages/plugin-sdk/trajectory'
import { structuredAgentSessionDomainFingerprint } from '../structured-agent-session-mutation'
import { SHADOW_ACTIONS, type ShadowAction } from './shadow-actions'
import {
  entryEvidence,
  gatherFacts,
  inputEvidence,
  supportingCards,
  valueOf,
  type SetAsideFinding,
  type ShadowCoverage,
  type ShadowEvidence,
  type ShadowFacts
} from './shadow-evidence'
import {
  readShadowSnapshot,
  type ShadowAsOf,
  type ShadowConfidence,
  type ShadowInputs,
  type ShadowSnapshotRead,
  type ShadowSubject
} from './shadow-snapshot'
import { estimateCost, vetoAction, type ShadowActionCost, type ShadowVeto } from './shadow-vetoes'

const SHADOW_PROPOSAL_VERSION = 1
/** Changes with any rule below, so proposals from two policies are never mixed. */
const SHADOW_POLICY = 'recovery-ladder-1'

type ShadowOption = {
  action: ShadowAction
  eligible: boolean
  /** Why it has this rank. `not_indicated` when nothing in the situation calls for it. */
  reason: string
  vetoes: ShadowVeto[]
  cost: ShadowActionCost
}

export type ShadowProposal = {
  version: typeof SHADOW_PROPOSAL_VERSION
  /** The same for the same policy and snapshot, so a replay adds nothing. */
  id: string
  policy: typeof SHADOW_POLICY
  /** SHA-256 of the validated snapshot. */
  snapshot: string
  asOf: ShadowAsOf
  subject: ShadowSubject
  proposed: ShadowAction
  reason: string
  confidence: ShadowConfidence
  evidence: ShadowEvidence[]
  /** All actions, best first. Ineligible ones come last. */
  ranking: ShadowOption[]
  /** Used if the proposal can't be followed. `owning_engine` keeps its own fixed limits. */
  fallback: ShadowAction | 'owning_engine'
  /** Findings that didn't count, and why. */
  setAside: SetAsideFinding[]
  coverage: ShadowCoverage
}

export type ShadowResult =
  | { status: 'proposed'; proposal: ShadowProposal }
  | Extract<ShadowSnapshotRead, { status: 'refused' }>

type Situation = {
  reason: string
  /** Best first. Actions left out are `not_indicated`. */
  order: readonly ShadowAction[]
  confidence: ShadowConfidence
  evidence: ShadowEvidence[]
}

function readSituation(facts: ShadowFacts): Situation {
  const { coverage, findings, ladder, snapshot } = facts
  const { inputs } = snapshot
  const fromHost = (evidence: readonly ShadowEvidence[]): ShadowConfidence =>
    evidence.some(({ kind }) => kind !== 'event') ? 'high' : 'medium'
  if (facts.stops.length > 0) {
    return {
      reason: 'user_stopped',
      order: ['abstain'],
      confidence: fromHost(facts.stops),
      evidence: facts.stops
    }
  }
  if (facts.prefix.settledBy) {
    return {
      reason: 'attempt_settled',
      order: ['abstain'],
      confidence: 'high',
      evidence: [{ kind: 'event', id: facts.prefix.settledBy }]
    }
  }
  if (facts.steers.length > 0) {
    return {
      reason: 'user_steering',
      order: ['continue', 'wait', 'abstain'],
      confidence: fromHost(facts.steers),
      evidence: facts.steers
    }
  }
  if (facts.waits.length > 0) {
    return {
      reason: 'active_wait',
      order: ['wait', 'continue', 'abstain'],
      confidence: fromHost(facts.waits),
      evidence: facts.waits
    }
  }
  if (facts.exhausted) {
    return {
      reason: 'budget_exhausted',
      order: ['escalate', 'abstain'],
      confidence: 'high',
      evidence: inputEvidence(inputs, 'budget')
    }
  }
  const [primary] = findings
  if (primary && primary.confidence !== 'low') {
    const { confidence } = primary
    const evidence = findings.flatMap((finding) => finding.evidence)
    return primary.signal === 'diminishing-returns'
      ? {
          reason: primary.signal,
          order: ['continue', ...ladder, 'abstain'],
          confidence,
          evidence
        }
      : {
          reason: primary.signal,
          order: [...ladder, 'escalate', 'abstain', 'continue'],
          confidence,
          evidence
        }
  }
  const isJudged =
    !primary &&
    !isTrajectoryUnknown(inputs.findings) &&
    !isTrajectoryUnknown(inputs.objective) &&
    coverage.gaps.length === 0
  return isJudged
    ? {
        reason: 'no_stall_finding',
        order: ['continue', 'abstain'],
        confidence: 'medium',
        evidence: inputEvidence(inputs, 'findings')
      }
    : {
        reason: 'inadequate_evidence',
        order: ['abstain', 'continue'],
        confidence: 'low',
        evidence: findings.flatMap((finding) => finding.evidence)
      }
}

function rankActions(situation: Situation, facts: ShadowFacts): ShadowOption[] {
  const actions = [...new Set([...situation.order, ...SHADOW_ACTIONS])]
  const options = actions.map((action): ShadowOption => {
    const cost = estimateCost(action, facts)
    const vetoes = vetoAction(action, cost, facts)
    return {
      action,
      eligible: vetoes.length === 0,
      reason: situation.order.includes(action) ? situation.reason : 'not_indicated',
      vetoes,
      cost
    }
  })
  return [
    ...options.filter(({ eligible }) => eligible),
    ...options.filter(({ eligible }) => !eligible)
  ]
}

function supportingEvidence(action: ShadowAction, inputs: ShadowInputs): ShadowEvidence[] {
  const cards = supportingCards(inputs)
    .filter((card) => card.action === action)
    .map(({ id }): ShadowEvidence => ({ kind: 'retrieval', id }))
  const retention = valueOf(inputs, 'retention')
  const checkpoint = valueOf(inputs, 'checkpoint')
  return [
    ...cards,
    ...(action === 'fresh_context' && retention?.suggestion === 'fresh_handoff'
      ? entryEvidence('retention', [retention])
      : []),
    ...(action === 'checkpoint_recovery' && checkpoint
      ? entryEvidence('checkpoint', [checkpoint])
      : [])
  ]
}

function distinctEvidence(evidence: readonly ShadowEvidence[]): ShadowEvidence[] {
  return [...new Map(evidence.map((entry) => [`${entry.kind} ${entry.id}`, entry])).values()]
}

/**
 * Says what this policy would do at one point of a run. It acts on nothing, and only the validated
 * snapshot reaches it, so what happened later can't change the answer.
 */
export function proposeShadowAction(
  value: unknown,
  options: Parameters<typeof readShadowSnapshot>[1]
): ShadowResult {
  const read = readShadowSnapshot(value, options)
  if (read.status === 'refused') {
    return read
  }
  const { snapshot } = read
  const { asOf, inputs, subject } = snapshot
  const facts = gatherFacts(snapshot)
  const situation = readSituation(facts)
  const ranking = rankActions(situation, facts)
  const proposed = ranking[0]?.action ?? 'abstain'
  const next = ranking.find(({ action, eligible }) => eligible && action !== proposed)?.action
  const digest = structuredAgentSessionDomainFingerprint({
    domain: 'adaptive-shadow.snapshot',
    sessionId: subject.session,
    fields: snapshot
  })
  return {
    status: 'proposed',
    proposal: {
      version: SHADOW_PROPOSAL_VERSION,
      id: structuredAgentSessionDomainFingerprint({
        domain: 'adaptive-shadow.proposal',
        sessionId: subject.session,
        fields: { policy: SHADOW_POLICY, snapshot: digest }
      }),
      policy: SHADOW_POLICY,
      snapshot: digest,
      asOf,
      subject,
      proposed,
      reason: situation.reason,
      confidence: situation.confidence,
      evidence: distinctEvidence([...situation.evidence, ...supportingEvidence(proposed, inputs)]),
      ranking,
      fallback:
        proposed === 'abstain' || next === undefined || next === 'abstain' ? 'owning_engine' : next,
      setAside: facts.setAside,
      coverage: facts.coverage
    }
  }
}
