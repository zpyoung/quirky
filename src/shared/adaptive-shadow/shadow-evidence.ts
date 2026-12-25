import { isTrajectoryUnknown, type Known } from '../../packages/plugin-sdk/trajectory'
import { structuredAgentSessionDomainFingerprint } from '../structured-agent-session-mutation'
import type { ShadowAction } from './shadow-actions'
import { readPrefixFacts, type ShadowPrefixFacts } from './shadow-prefix-facts'
import {
  SHADOW_INPUT_NAMES,
  type ShadowConfidence,
  type ShadowInputName,
  type ShadowInputs,
  type ShadowRetrievalCard,
  type ShadowSignal,
  type ShadowSnapshot
} from './shadow-snapshot'

export type ShadowEvidence = {
  kind: ShadowInputName | 'event' | 'finding'
  /** `position-<n>` in the as-of log for an input that has no ID of its own. */
  id: string
}

export type ShadowCoverage = {
  /** `unknown` when the recorder can't say what it missed. */
  status: 'complete' | 'partial' | 'unknown'
  gaps: ('omitted_events' | 'lost_events' | 'conflicting_events')[]
  /** Events of this attempt whose producer says they lack something. */
  partialEvents: number
  unknownInputs: ShadowInputName[]
}

export type SetAsideFinding = { evidence: ShadowEvidence; reason: string }

type Finding = { signal: ShadowSignal; confidence: ShadowConfidence; evidence: ShadowEvidence[] }

export type ShadowFacts = {
  snapshot: ShadowSnapshot
  prefix: ShadowPrefixFacts
  coverage: ShadowCoverage
  findings: Finding[]
  setAside: SetAsideFinding[]
  ladder: ShadowAction[]
  steers: ShadowEvidence[]
  stops: ShadowEvidence[]
  waits: ShadowEvidence[]
  exhausted: boolean
}

const LADDERS: Record<ShadowSignal, readonly ShadowAction[]> = {
  regression: ['checkpoint_recovery', 'change_approach', 'independent_review', 'fresh_context'],
  // The approach already changed and came back, so another change is the weakest option.
  alternation: ['independent_review', 'fresh_context', 'change_approach'],
  fixation: ['change_approach', 'independent_review', 'fresh_context'],
  stagnation: ['change_approach', 'independent_review', 'fresh_context'],
  'objective-drift': ['change_approach', 'fresh_context'],
  'diminishing-returns': ['change_approach']
}
const SIGNAL_ORDER: readonly ShadowSignal[] = [
  'regression',
  'alternation',
  'fixation',
  'stagnation',
  'objective-drift',
  'diminishing-returns'
]
const CONFIDENCE_ORDER: readonly ShadowConfidence[] = ['high', 'medium', 'low']
const OPTIONAL_INPUTS: readonly ShadowInputName[] = ['retrieval', 'retention', 'guidance']
export const SPENDING_LIMITS = ['costMicros', 'tokens', 'activeMs', 'iterations'] as const

export function valueOf<K extends ShadowInputName>(
  inputs: ShadowInputs,
  name: K
): Exclude<ShadowInputs[K], { unknown: string }>['value'] | null {
  const input = inputs[name]
  return isTrajectoryUnknown(input) ? null : input.value
}

function readCoverage({ prefix, inputs, subject }: ShadowSnapshot): ShadowCoverage {
  const gaps: ShadowCoverage['gaps'] = []
  if (typeof prefix.omitted === 'number' && prefix.omitted > 0) {
    gaps.push('omitted_events')
  }
  if ((valueOf(inputs, 'losses')?.count ?? 0) > 0) {
    gaps.push('lost_events')
  }
  if (prefix.conflicts > 0) {
    gaps.push('conflicting_events')
  }
  const partialEvents = prefix.deliveries.filter(
    ({ event }) => event.scope.attempt === subject.attempt && event.coverage.status !== 'complete'
  ).length
  const unknownInputs = SHADOW_INPUT_NAMES.filter((name) => isTrajectoryUnknown(inputs[name]))
  const isUnsure =
    isTrajectoryUnknown(prefix.omitted) ||
    unknownInputs.some((name) => !OPTIONAL_INPUTS.includes(name))
  return {
    status: gaps.length > 0 || partialEvents > 0 ? 'partial' : isUnsure ? 'unknown' : 'complete',
    gaps,
    partialEvents,
    unknownInputs
  }
}

function isLossUnmeasured({ inputs, prefix }: ShadowSnapshot): boolean {
  return isTrajectoryUnknown(inputs.losses) || isTrajectoryUnknown(prefix.omitted)
}

/** Known loss lowers confidence a step. Loss nobody measured caps it at medium. */
function adjusted(
  confidence: ShadowConfidence,
  snapshot: ShadowSnapshot,
  { gaps }: ShadowCoverage
): ShadowConfidence {
  if (gaps.length > 0) {
    return confidence === 'high' ? 'medium' : 'low'
  }
  return isLossUnmeasured(snapshot) && confidence === 'high' ? 'medium' : confidence
}

function eventEvidence(ids: readonly string[]): ShadowEvidence[] {
  return ids.map((id) => ({ kind: 'event', id }))
}

export function entryEvidence(
  kind: ShadowInputName,
  entries: readonly { id: string; events: readonly string[] }[]
): ShadowEvidence[] {
  return entries.flatMap(({ id, events }) => [{ kind, id }, ...eventEvidence(events)])
}

export function inputEvidence(inputs: ShadowInputs, kind: ShadowInputName): ShadowEvidence[] {
  const input = inputs[kind]
  return isTrajectoryUnknown(input) ? [] : [{ kind, id: `position-${input.position}` }]
}

function readFindings(
  snapshot: ShadowSnapshot,
  prefix: ShadowPrefixFacts,
  coverage: ShadowCoverage
): Pick<ShadowFacts, 'findings' | 'setAside'> {
  const { inputs, subject } = snapshot
  const objective = valueOf(inputs, 'objective')
  const { position = 0 } = isTrajectoryUnknown(inputs.findings) ? {} : inputs.findings
  const findings: Finding[] = []
  const setAside: SetAsideFinding[] = []
  for (const { finding, events } of valueOf(inputs, 'findings') ?? []) {
    const { host, project, run, session } = subject
    const evidence: ShadowEvidence = {
      kind: 'finding',
      id: structuredAgentSessionDomainFingerprint({
        domain: 'adaptive-shadow.finding',
        sessionId: session,
        fields: { host, project, run, finding }
      })
    }
    const { clearedBy, scope } = finding
    const isClearedBySteer =
      (prefix.steeredAt ?? -1) > position && clearedBy.includes('steer-or-edit')
    const isClearedByCheck =
      ((prefix.gainedAt ?? -1) > position && clearedBy.includes('gain')) ||
      ((prefix.improvedAt ?? -1) > position && clearedBy.includes('recovery'))
    const reason =
      objective === null
        ? 'objective_unknown'
        : scope.objectiveRevision !== objective.revision
          ? 'other_objective'
          : scope.queueItemId !== subject.queueItem
            ? 'other_queue_item'
            : isClearedBySteer
              ? 'cleared_by_steering'
              : isClearedByCheck
                ? 'cleared_by_check'
                : null
    if (reason) {
      setAside.push({ evidence, reason })
    } else {
      findings.push({
        signal: finding.signal,
        confidence: adjusted(finding.confidence, snapshot, coverage),
        evidence: [evidence, ...eventEvidence(events)]
      })
    }
  }
  // A tapering measure still gains, so it leads only when nothing better does.
  const weakness = ({ confidence, signal }: Finding) =>
    Number(confidence === 'low') * 2 + Number(signal === 'diminishing-returns')
  findings.sort(
    (left, right) =>
      weakness(left) - weakness(right) ||
      CONFIDENCE_ORDER.indexOf(left.confidence) - CONFIDENCE_ORDER.indexOf(right.confidence) ||
      SIGNAL_ORDER.indexOf(left.signal) - SIGNAL_ORDER.indexOf(right.signal)
  )
  return { findings, setAside }
}

/** Whether most trials ended in a verified recovery. `null` when the card can't say. */
function didMostlyWork({ applicability, successes, trials }: ShadowRetrievalCard): boolean | null {
  return applicability !== 'applicable' ||
    isTrajectoryUnknown(successes) ||
    isTrajectoryUnknown(trials) ||
    successes > trials ||
    trials === 0
    ? null
    : successes * 2 > trials
}

/** Cards for steps that mostly worked, unless another applicable card says they mostly didn't. */
export function supportingCards(inputs: ShadowInputs): ShadowRetrievalCard[] {
  const retrieval = valueOf(inputs, 'retrieval')
  const cards = retrieval?.status === 'cards' ? retrieval.cards : []
  const contradicted = new Set(
    cards.filter((card) => didMostlyWork(card) === false).map(({ action }) => action)
  )
  return cards.filter(
    (card) =>
      card.coverage === 'complete' && didMostlyWork(card) === true && !contradicted.has(card.action)
  )
}

export function isSupportedWithHighConfidence(
  action: ShadowAction,
  { findings }: Pick<ShadowFacts, 'findings'>
): boolean {
  return findings.some(
    ({ confidence, signal }) => confidence === 'high' && LADDERS[signal].includes(action)
  )
}

/** Each usable finding's ladder in turn, with the steps other evidence supports first. */
function buildLadder(findings: readonly Finding[], inputs: ShadowInputs): ShadowAction[] {
  const steps = [...new Set(findings.flatMap(({ signal }) => LADDERS[signal]))]
  const supported = new Set(supportingCards(inputs).map(({ action }) => action))
  if (valueOf(inputs, 'retention')?.suggestion === 'fresh_handoff') {
    supported.add('fresh_context')
  }
  return [
    ...steps.filter((action) => supported.has(action)),
    ...steps.filter((action) => !supported.has(action))
  ]
}

export function gatherFacts(snapshot: ShadowSnapshot): ShadowFacts {
  const { asOf, inputs } = snapshot
  const coverage = readCoverage(snapshot)
  const prefix = readPrefixFacts(snapshot, coverage.gaps.length > 0 || isLossUnmeasured(snapshot))
  const { findings, setAside } = readFindings(snapshot, prefix, coverage)
  const steering = valueOf(inputs, 'steering') ?? []
  const activeWaits = (valueOf(inputs, 'waits') ?? []).filter(
    ({ until }) => typeof until !== 'string' || Date.parse(until) > Date.parse(asOf.at)
  )
  // The host's list settles what was open by then, not what was parked later.
  const listedAt = isTrajectoryUnknown(inputs.waits) ? -1 : inputs.waits.position
  const unlisted = prefix.openWaits.flatMap(({ id, first }) => (first > listedAt ? [id] : []))
  const remaining = valueOf(inputs, 'budget')?.remaining
  return {
    snapshot,
    prefix,
    coverage,
    findings,
    setAside,
    ladder: buildLadder(
      findings.filter(({ confidence }) => confidence !== 'low'),
      inputs
    ),
    steers: [
      ...entryEvidence(
        'steering',
        steering.filter(({ kind }) => kind === 'steer')
      ),
      ...eventEvidence(prefix.steers)
    ],
    stops: [
      ...entryEvidence(
        'steering',
        steering.filter(({ kind }) => kind !== 'steer')
      ),
      ...eventEvidence(prefix.stops)
    ],
    waits: [...entryEvidence('waits', activeWaits), ...eventEvidence(unlisted)],
    exhausted: SPENDING_LIMITS.some((name) => isUsedUp(remaining?.[name]))
  }
}

export function isUsedUp(remaining: Known<number | null> | undefined): boolean {
  return typeof remaining === 'number' && remaining <= 0
}
