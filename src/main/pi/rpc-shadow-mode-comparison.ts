import type { ShadowAction } from '../../shared/adaptive-shadow/shadow-actions'
import type { ShadowProposal, ShadowResult } from '../../shared/adaptive-shadow/shadow-ranking'
import type { PiProgressDecision, PiProgressMode } from './rpc-progress-recovery'

/** One boundary the live controller already decided, recorded by its caller for comparison. */
export type GuidanceBoundary = {
  /** Caller-stable identity of this boundary pass, echoed in disagreement pairs. */
  id: string
  session: string
  run: string
  attempt: string
  mode: PiProgressMode
  decision: PiProgressDecision
}

export type ShadowModeComparison = {
  /** Distinct shadow proposals, by proposal id. A replayed proposal counts once. */
  proposals: number
  refused: Partial<Record<Extract<ShadowResult, { status: 'refused' }>['reason'], number>>
  boundaries: Record<PiProgressMode, { count: number; announced: number; suppressed: number }>
  /** Boundaries whose session, run and attempt a shadow proposal also covers. */
  matched: number
  /** Proposal ids with no boundary for their subject. */
  unmatchedShadow: string[]
  /** Boundary ids with no shadow proposal for their subject. */
  unmatchedGuidance: string[]
  agreed: number
  disagreed: number
  pairs: {
    shadow: ShadowAction
    mode: PiProgressMode
    step: string
    count: number
    boundaryIds: string[]
  }[]
  /** Boundaries where shadow would reset context and guidance took no step. Neither side is proof. */
  resetsProposedOnly: string[]
  /** Boundaries where guidance offered a reset step and shadow proposed none. */
  resetsGuidanceOnly: string[]
}

/** Guidance ladder steps and shadow actions in one vocabulary; 'none' proposes no intervention. */
type Kind = 'none' | 'change' | 'consult' | 'fresh' | 'restore' | 'escalate'

function guidanceKind({ kind, step }: PiProgressDecision): Kind {
  if (kind === 'suppressed') {
    return 'none'
  }
  switch (step) {
    case 'advice':
    case 'alternative':
      return 'change'
    case 'consult':
      return 'consult'
    case 'fresh-context':
      return 'fresh'
    case 'restore':
      return 'restore'
    default:
      return 'none'
  }
}

function shadowKind(action: ShadowAction): Kind {
  switch (action) {
    case 'change_approach':
      return 'change'
    case 'independent_review':
      return 'consult'
    case 'fresh_context':
      return 'fresh'
    case 'checkpoint_recovery':
      return 'restore'
    case 'escalate':
      return 'escalate'
    default:
      return 'none'
  }
}

const subjectOf = ({ session, run, attempt }: ShadowProposal['subject']): string =>
  `${session}:${run}:${attempt}`

const isReset = (kind: Kind): boolean => kind === 'fresh' || kind === 'restore'

/**
 * Joins offline shadow proposals with the Observe and Advise decisions already recorded for the
 * same runs. Pure and read-only: it announces nothing, calls no tool and mutates no input, so a
 * comparison can never add the calls, writes or resets it exists to count.
 */
export function compareShadowWithGuidanceModes(
  shadow: readonly ShadowResult[],
  guidance: readonly GuidanceBoundary[]
): ShadowModeComparison {
  const refused: ShadowModeComparison['refused'] = {}
  const proposals = new Map<string, ShadowProposal>()
  for (const result of shadow) {
    if (result.status === 'proposed') {
      proposals.set(result.proposal.id, result.proposal)
    } else {
      refused[result.reason] = (refused[result.reason] ?? 0) + 1
    }
  }
  const bySubject = new Map<string, ShadowProposal>()
  for (const proposal of [...proposals.values()].sort((left, right) =>
    left.id < right.id ? -1 : 1
  )) {
    const key = subjectOf(proposal.subject)
    if (!bySubject.has(key)) {
      bySubject.set(key, proposal)
    }
  }
  const boundaries: ShadowModeComparison['boundaries'] = {
    off: { count: 0, announced: 0, suppressed: 0 },
    observe: { count: 0, announced: 0, suppressed: 0 },
    advise: { count: 0, announced: 0, suppressed: 0 },
    recover: { count: 0, announced: 0, suppressed: 0 }
  }
  const comparison: ShadowModeComparison = {
    proposals: proposals.size,
    refused,
    boundaries,
    matched: 0,
    unmatchedShadow: [...proposals.values()]
      .filter((proposal) => bySubject.get(subjectOf(proposal.subject)) !== proposal)
      .map((proposal) => proposal.id)
      .sort(),
    unmatchedGuidance: [],
    agreed: 0,
    disagreed: 0,
    pairs: [],
    resetsProposedOnly: [],
    resetsGuidanceOnly: []
  }
  for (const boundary of guidance) {
    const counts = boundaries[boundary.mode]
    counts.count += 1
    const announced = boundary.decision.kind !== 'suppressed'
    if (announced) {
      counts.announced += 1
    } else {
      counts.suppressed += 1
    }
    const proposal = bySubject.get(`${boundary.session}:${boundary.run}:${boundary.attempt}`)
    if (proposal === undefined) {
      comparison.unmatchedGuidance.push(boundary.id)
      continue
    }
    comparison.matched += 1
    const shadowSide = shadowKind(proposal.proposed)
    const guidanceSide = guidanceKind(boundary.decision)
    if (shadowSide === guidanceSide) {
      comparison.agreed += 1
    } else {
      comparison.disagreed += 1
      const pair = comparison.pairs.find(
        (entry) =>
          entry.shadow === proposal.proposed &&
          entry.mode === boundary.mode &&
          entry.step === boundary.decision.step
      )
      if (pair) {
        pair.count += 1
        pair.boundaryIds.push(boundary.id)
      } else {
        comparison.pairs.push({
          shadow: proposal.proposed,
          mode: boundary.mode,
          step: boundary.decision.step,
          count: 1,
          boundaryIds: [boundary.id]
        })
      }
    }
    if (isReset(shadowSide) && guidanceSide === 'none') {
      comparison.resetsProposedOnly.push(boundary.id)
    }
    if (isReset(guidanceSide) && shadowSide === 'none') {
      comparison.resetsGuidanceOnly.push(boundary.id)
    }
  }
  const matchedSubjects = new Set(
    guidance.map((boundary) => `${boundary.session}:${boundary.run}:${boundary.attempt}`)
  )
  comparison.unmatchedShadow.push(
    ...[...bySubject.entries()]
      .filter(([key]) => !matchedSubjects.has(key))
      .map(([, proposal]) => proposal.id)
  )
  comparison.unmatchedShadow.sort()
  comparison.unmatchedGuidance.sort()
  comparison.resetsProposedOnly.sort()
  comparison.resetsGuidanceOnly.sort()
  comparison.pairs.sort(
    (left, right) =>
      (left.shadow < right.shadow ? -1 : left.shadow > right.shadow ? 1 : 0) ||
      (left.mode < right.mode ? -1 : left.mode > right.mode ? 1 : 0) ||
      (left.step < right.step ? -1 : 1)
  )
  return comparison
}
