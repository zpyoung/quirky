import {
  configurationDigest,
  decisionReason,
  type DecisionReason
} from '../evidence/evidence-records'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import { changeDeployment, type DeploymentDraft, type EventBody } from './deployment-change'
import { isClosed, type DeploymentState } from './deployment-state'
import { NO_REPORT, readOutcomes, recordReport, type OutcomeReport } from './outcome-reading'
import type { Clock } from './outside-calls'
import { isStillInUse } from './promotion-lineage'
import { sendReviewCount } from './review-count'
import {
  answerIn,
  readOwner,
  recordAssignments,
  sendSelection,
  settleCommand,
  totalUsage
} from './selection-exchange'
import type { OutcomeSource, OwnerReading, SelectionOwner } from './selection-owner'
import { selectionOperationId } from './selection-send'
import type { ShadowReviewer } from './shadow-reviewer'
import { advanceShadowReviews } from './shadow-runner'
import { readDeployment } from './stored-deployment'

export type DeploymentPorts = {
  owner: SelectionOwner
  outcomes: OutcomeSource
  reviewer: ShadowReviewer
}

const CHECKED = ['shadow', 'starting-limited', 'limited', 'promoting', 'promoted']

/** Late outcomes are still recorded for this long, so harm that shows later is known. */
function awaitsOutcomes({ deployment, stoppedAt, exposedRunIds }: DeploymentState, now: number) {
  const { followUpMs, stopRules } = deployment
  return (
    stoppedAt !== null &&
    exposedRunIds.length > 0 &&
    now < stoppedAt + followUpMs + stopRules.evidenceGraceMs
  )
}

/** What the owner and the outcomes say about a deployment, taken in at once. */
function settleReading(
  records: EvaluationRecords,
  draft: DeploymentDraft,
  before: DeploymentState,
  reading: OwnerReading | null,
  report: OutcomeReport,
  now: number
): DecisionReason[] {
  const found: DecisionReason[] = []
  const fold = (body: EventBody): void => {
    const result = draft.fold(body)
    found.push(...(result.ok ? [] : result.reasons))
  }
  const answer = reading && answerIn(reading, before)
  if (answer && before.command) {
    found.push(...settleCommand(draft, selectionOperationId(before.command), answer))
  }
  found.push(...(reading ? recordAssignments(draft, reading) : []), ...recordReport(draft, report))
  if (reading === null) {
    return [...found, decisionReason('owner_unreachable')]
  }
  const { selection, providers } = reading
  if (draft.lifecycle.phase === 'promoted') {
    const isInUse = isStillInUse(records, draft.lifecycle, selection)
    if (isInUse === null) {
      found.push(decisionReason('deployment_unreadable', configurationDigest(selection.active)))
    } else if (!isInUse) {
      fold({ type: 'edited', selection })
    }
  }
  if (CHECKED.includes(draft.lifecycle.phase)) {
    fold({ type: 'check', selection, providers, usage: totalUsage(draft, reading) })
  }
  // closed before the reading, so the reading has every run that was drawn
  draft.isOpen =
    !isClosed(before) ||
    awaitsOutcomes(draft.lifecycle, now) ||
    records.sends(draft.key).some(({ status }) => status !== 'closed')
  return found
}

/**
 * Run on a schedule for every open deployment, and after a stop. It settles the command under way,
 * takes in new runs and outcomes, stops a trial or promotion that may not go on, and sends what is
 * due. What it takes in is saved together with what follows from it, so a crash repeats a step and
 * never half of one.
 */
export async function checkDeployment(
  records: EvaluationRecords,
  { owner, outcomes, reviewer }: DeploymentPorts,
  key: StateKey,
  clock: Clock
): Promise<{ isOpen: boolean; problems: DecisionReason[] }> {
  const { lifecycle: before, isOpen } = readDeployment(records, key)
  if (!isOpen || before.phase === 'draft') {
    return { isOpen, problems: [] }
  }
  const reading = await readOwner(owner, before)
  const readReport = () =>
    readOutcomes(outcomes, [...before.assignments, ...(reading?.assignments ?? [])])
  // no outcome can change a restore, so it doesn't wait for them
  const isRestoring = before.phase === 'rolling-back'
  const report = isRestoring ? NO_REPORT : await readReport()
  const now = clock.now()
  const problems = changeDeployment(records, key, now, (draft) =>
    settleReading(records, draft, before, reading, report, now)
  )
  // only a restore is safe to send without knowing whether it landed
  if (reading !== null || readDeployment(records, key).lifecycle.phase === 'rolling-back') {
    problems.push(...(await sendSelection(records, owner, key, clock)))
    // a restore that met a newer selection was planned again on it, and is due at once
    problems.push(...(await sendSelection(records, owner, key, clock)))
  }
  if (isRestoring) {
    const late = await readReport()
    problems.push(
      ...changeDeployment(records, key, clock.now(), (draft) => recordReport(draft, late))
    )
  }
  problems.push(...(await sendReviewCount(records, owner, key, clock)))
  // last, so that no reviewer can hold up a stop or a restore
  await advanceShadowReviews(records, reviewer, key, clock)
  return { isOpen: readDeployment(records, key).isOpen, problems }
}
