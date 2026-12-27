import {
  comparableFailure,
  REFEREE_ATTEMPT_LIMIT,
  refereeInterventions,
  refereeSignals,
  type ProgressInput,
  type RefereeAttempt,
  type RefereeProgress
} from '../../packages/plugin-sdk/referee'
import type { ProgressFinding } from '../../packages/plugin-sdk/progress-matcher'
import {
  countedProgress,
  groupOutcomes,
  withClosedFinding
} from '../../shared/fork-loops/adaptive-assessment'
import {
  LOOP_EVIDENCE_SCOPE,
  collectScopeEvidence,
  constraintEvidence,
  latestIterationGroups,
  signalEvidence,
  type EvidenceGroup,
  type FilesReplacedAt,
  type ScopeEvidence
} from '../../shared/fork-loops/adaptive-evidence-groups'
import type { AdaptiveLoopConfig } from '../../shared/fork-loops/adaptive-objective'
import type {
  LoopObservation,
  ObjectiveExplanation,
  ProgressVerdict
} from '../../shared/fork-loops/adaptive-observation'
import { attemptName } from '../../shared/fork-loops/loop-checkpoint'
import {
  loopMatcherScope,
  loopProgressFindings
} from '../../shared/fork-loops/loop-progress-matcher'
import { checkpointRoles } from '../../shared/fork-loops/loop-checkpoint-judgement'
import type { DecideNextInput, LoopAction } from '../../shared/fork-loops/loop-decision-rules'
import type { IterationRecord } from '../../shared/fork-loops/loop-types'
import { loopAllowance } from './loop-allowance'
import { filesReplacedAt } from './loop-applied-restores'
import { approachHistory } from './loop-approach-history'
import { sha256Of } from './loop-artifact-store'
import type { ComparedProgress } from './loop-compared-results'
import type { StoredCheckpoint } from './loop-checkpoint-store'
import type { StoredLoop } from './loop-database'
import type { LoopDriverDeps } from './loop-driver-types'
import { isLoopFile } from './loop-iteration-evidence'
import { raceOfScope } from './loop-race-records'
import type { LoopRefereeAdvice } from './loop-referee-records'

type Decided = {
  loop: StoredLoop
  input: DecideNextInput & Required<Pick<DecideNextInput, 'adaptive'>>
  action: LoopAction
  explanation: ObjectiveExplanation
  mayChangeCourse: boolean
}

const REFEREE_PROGRESS = {
  progress: 'gain',
  'no-material-change': 'none',
  regression: 'worse',
  unknown: 'unknown'
} as const satisfies Record<ProgressVerdict, RefereeProgress>

function failureText({ signalId, value, reliability, outputTail }: LoopObservation): string {
  const detail = value.kind === 'fail' ? (value.detail ?? '') : ''
  // a judge words the same verdict differently each time
  return reliability === 'judged' ? signalId : `${signalId}\n${detail}\n${outputTail ?? ''}`
}

/** A digest of the checks this state still fails, so the same failure can be recognised later. */
function failureOf(adaptive: AdaptiveLoopConfig, group: EvidenceGroup): string | null {
  const { objective, constraints = [] } = adaptive
  const signals =
    objective.kind === 'complete' ? objective.signals.filter(({ required }) => required) : []
  const failing = [...signals, ...constraints].flatMap(({ id }) => {
    const last = group.observations.findLast(({ signalId }) => signalId === id)
    return last?.value.kind === 'fail' ? [comparableFailure(failureText(last))] : []
  })
  return failing.length > 0 ? sha256Of(JSON.stringify(failing)) : null
}

function changeOf({ treeBefore, treeAfter, diff }: IterationRecord) {
  if (treeBefore !== null && treeBefore === treeAfter) {
    return { changed: false, approach: null }
  }
  if (!diff) {
    return { changed: null, approach: null }
  }
  const files = diff.files.filter((file) => !isLoopFile(file)).sort()
  return {
    changed: files.length > 0,
    approach: files.length > 0 ? sha256Of(JSON.stringify(files)) : null
  }
}

/** A goal with every signal passing still isn't met while a constraint is broken. */
function checksOf(
  { objective, constraints = [] }: AdaptiveLoopConfig,
  group: EvidenceGroup
): RefereeAttempt['checks'] {
  if (objective.kind !== 'complete') {
    return null
  }
  const statuses = [
    ...objective.signals
      .filter(({ required }) => required)
      .map(({ id }) => signalEvidence(group, id)),
    ...constraints.map((constraint) => constraintEvidence(group, constraint))
  ]
  return {
    passed: statuses.filter(({ status }) => status === 'passed').length,
    total: statuses.length
  }
}

function progressAttempts(
  adaptive: AdaptiveLoopConfig,
  evidence: ScopeEvidence,
  outcomes: ReturnType<typeof groupOutcomes>,
  {
    checkpoints,
    compared,
    closing,
    replacedAt
  }: {
    checkpoints: readonly StoredCheckpoint[]
    compared: ComparedProgress | null
    /** Iterations whose result closed a critic's finding. */
    closing: ReadonlySet<number> | undefined
    replacedAt: FilesReplacedAt
  }
): RefereeAttempt[] {
  const groups = latestIterationGroups(evidence, REFEREE_ATTEMPT_LIMIT, replacedAt)
  return evidence.settled.slice(-REFEREE_ATTEMPT_LIMIT).map((record, index) => {
    const group = groups[index] ?? null
    const outcome = group && outcomes.get(group)
    const verdict = withClosedFinding(
      (group && (compared?.after(record) ?? (outcome && countedProgress(outcome)))) ?? 'unknown',
      closing?.has(record.n) === true
    )
    const isKnown = group !== null && verdict !== 'unknown'
    const until = replacedAt(record) ?? Infinity
    const kept = checkpoints.findLast(
      ({ iteration, at }) =>
        at <= until && iteration?.n === record.n && iteration.attempt === record.attempt
    )
    return {
      attempt: attemptName(record),
      input: group?.input ?? null,
      ...changeOf(record),
      progress:
        verdict === 'no-material-change' && outcome?.nudged
          ? 'small-gain'
          : REFEREE_PROGRESS[verdict],
      failure: isKnown ? failureOf(adaptive, group) : null,
      checks: isKnown ? checksOf(adaptive, group) : null,
      checkpoint: kept ? String(kept.seq) : null
    }
  })
}

/** What the files pass now, which a restore or a race may have changed since the last attempt. */
function remainingChecks(
  adaptive: AdaptiveLoopConfig,
  evidence: ScopeEvidence,
  outcomes: ReturnType<typeof groupOutcomes>
): RefereeAttempt['checks'] {
  const [group] = latestIterationGroups(evidence, 1)
  const outcome = group && outcomes.get(group)
  return outcome && outcome.known !== 'unknown' ? checksOf(adaptive, group) : null
}

/** Files put in place of an attempt's result change the course as advice that is acted on does. */
function replacements(
  loopId: string,
  store: NonNullable<LoopDriverDeps['checkpoints']>['store'] | undefined
): ProgressInput['interventions'] {
  return (store?.listRestores(loopId) ?? []).flatMap(({ state, iteration, checkpoint }) => {
    if (state !== 'applied' || !iteration) {
      return []
    }
    const { scope = '' } = store?.get(loopId, checkpoint) ?? {}
    const action = raceOfScope(scope) === null ? 'backtrack' : 'explore'
    return [{ attempt: attemptName(iteration), action }]
  })
}

/** The best verified checkpoint, when going back to it is possible and undoes nothing a person chose. */
async function restorableCheckpoint(
  loop: StoredLoop,
  peers: readonly StoredCheckpoint[],
  recording: LoopDriverDeps['checkpoints'],
  compared: ComparedProgress | null
): Promise<string | null> {
  const { best, latest } = checkpointRoles(peers)
  if (
    !recording ||
    !loop.config.checkpoints ||
    !best ||
    best.seq === latest?.seq ||
    recording.checkpoints.hasChoice(loop.id) ||
    (compared && latest && !compared.isBeaten(latest.seq, best.seq))
  ) {
    return null
  }
  const { state } = await recording.checkpoints.recoveryOf(loop, best)
  return state === 'none' ? null : String(best.seq)
}

/**
 * What a loop has observed, in the form every referee reads. Null when there is no attempt to
 * judge. It names files, output and checks by digest only.
 */
export async function loopProgressInput(
  decided: Decided,
  earlier: readonly LoopRefereeAdvice[],
  {
    checkpoints: recording,
    attempts: recorder,
    agentServices,
    trajectoryFindings
  }: Pick<LoopDriverDeps, 'checkpoints' | 'attempts' | 'agentServices' | 'trajectoryFindings'>
): Promise<ProgressInput | null> {
  const { loop, input, action, explanation } = decided
  const { adaptive } = loop.config
  const { scope } = explanation
  if (!adaptive || !loop.objective || scope === null) {
    return null
  }
  const peers = recording ? recording.checkpoints.peers(loop, scope) : []
  const compared = recording?.checkpoints.comparedProgress(loop) ?? null
  const replacedAt = filesReplacedAt(recording?.store, loop.id)
  const evidence = collectScopeEvidence(input.adaptive, input.history, scope)
  const outcomes = groupOutcomes(adaptive, evidence)
  const attempts = progressAttempts(adaptive, evidence, outcomes, {
    checkpoints: peers,
    compared,
    closing: agentServices?.standings.closingIterations(loop, replacedAt),
    replacedAt
  })
  if (attempts.length === 0) {
    return null
  }
  // Matcher findings name attempts `n:attempt`; this input names them `n.attempt`.
  const subject = `loop:${loop.id}`
  const objective = `objective:${loop.objective.revision}`
  const recorded = recorder?.recentWithOmitted(loop.id)
  const recordedFindings = (
    recorded ? loopProgressFindings(recorded.attempts, recorded.omitted) : []
  ).map((finding) => ({
    ...finding,
    attempts: finding.attempts.map((token) => token.replace(':', '.'))
  }))
  // Opt-in trajectory evidence joins the same referee validation; a source that fails to
  // answer leaves recorded signals exactly as they were. A finding whose scope or attempts do
  // not match this input is dropped there, never repaired.
  let trajectory: readonly ProgressFinding[] = []
  if (trajectoryFindings) {
    try {
      trajectory =
        (await trajectoryFindings({
          loopId: loop.id,
          objectiveRevision: String(loop.objective.revision),
          queueItemId: scope === LOOP_EVIDENCE_SCOPE ? null : scope
        })) ?? []
    } catch {
      trajectory = []
    }
  }
  const signals = refereeSignals(
    [...recordedFindings, ...trajectory],
    attempts.map(({ attempt }) => attempt),
    loopMatcherScope(
      loop.id,
      String(loop.objective.revision),
      scope === LOOP_EVIDENCE_SCOPE ? null : scope
    ),
    { subject, objective }
  )
  return {
    version: 1,
    at: input.now,
    subject,
    objective,
    attempts,
    // with approaches on record the rules name courses, which a loop that acts must be able to take
    approaches:
      (loop.config.referee?.mode === 'advise' || decided.mayChangeCourse) && recorder
        ? approachHistory(attempts, recorder.recent(loop.id))
        : null,
    ...(signals.length > 0 ? { signals } : {}),
    interventions: [
      ...replacements(loop.id, recording?.store),
      ...refereeInterventions(earlier.map(({ record }) => record))
    ].slice(-REFEREE_ATTEMPT_LIMIT),
    restorable: await restorableCheckpoint(loop, peers, recording, compared),
    waiting:
      action.kind === 'wait' && action.reason === 'limit-reset'
        ? { on: 'usage-limit', until: typeof action.until === 'number' ? action.until : null }
        : null,
    remaining: remainingChecks(adaptive, evidence, outcomes),
    elapsedMs: loop.activeMs,
    allowance: loopAllowance(loop)
  }
}
