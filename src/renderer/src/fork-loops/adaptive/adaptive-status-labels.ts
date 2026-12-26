import { translate } from '@/i18n/i18n'
import type { ProgressVerdict } from '../../../../shared/fork-loops/adaptive-observation'
import type { AdaptiveIterationResult } from '../../../../shared/fork-loops/adaptive-iteration-result'
import type { AdaptiveLoopStatus } from '../../../../shared/fork-loops/adaptive-loop-status'
import type {
  AdaptiveBestEffort,
  AdaptiveCheckResult,
  AdaptiveLoopView,
  AdaptiveNextStepCode
} from '../../../../shared/fork-loops/adaptive-loop-view'
import type { AllocationDecision } from '../../../../shared/fork-loops/loop-budget-gate'
import type { LoopUnavailableReason } from '../../../../shared/fork-loops/loop-action-availability'

function statusLabel(status: Exclude<AdaptiveLoopStatus, 'best-effort'>): string {
  switch (status) {
    case 'working':
      return translate('fork.loops.adaptive.status.working', 'Working')
    case 'checking':
      return translate('fork.loops.adaptive.status.checking', 'Checking the result')
    case 'waiting':
      return translate('fork.loops.adaptive.status.waiting', 'Waiting')
    case 'healthy':
      return translate('fork.loops.adaptive.status.healthy', 'Healthy, waiting')
    case 'decision':
      return translate('fork.loops.adaptive.status.decision', 'Decision needed')
    case 'blocked':
      return translate('fork.loops.adaptive.status.blocked', 'Blocked')
    case 'paused':
      return translate('fork.loops.adaptive.status.paused', 'Paused')
    case 'result-unknown':
      return translate('fork.loops.adaptive.status.resultUnknown', 'Result unknown')
    case 'verified':
      return translate('fork.loops.adaptive.status.verified', 'Verified complete')
    case 'stopped':
      return translate('fork.loops.adaptive.status.stopped', 'Stopped')
  }
}

function bestEffortLabel(reason: AdaptiveBestEffort): string {
  switch (reason) {
    case 'target-not-met':
      return translate('fork.loops.adaptive.bestEffort.targetNotMet', 'Best effort, target not met')
    case 'result-unknown':
      return translate(
        'fork.loops.adaptive.bestEffort.resultUnknown',
        'Best effort, result unknown'
      )
    case 'no-target':
      return translate('fork.loops.adaptive.bestEffort.noTarget', 'Best effort')
  }
}

export function adaptiveStatusLabel({
  status,
  bestEffort
}: Pick<AdaptiveLoopView, 'status' | 'bestEffort'>): string {
  return status === 'best-effort'
    ? bestEffortLabel(bestEffort ?? 'result-unknown')
    : statusLabel(status)
}

export function progressLabel(progress: ProgressVerdict): string {
  switch (progress) {
    case 'progress':
      return translate('fork.loops.adaptive.progress.progress', 'Better')
    case 'no-material-change':
      return translate('fork.loops.adaptive.progress.noMaterialChange', 'No real change')
    case 'regression':
      return translate('fork.loops.adaptive.progress.regression', 'Worse')
    case 'unknown':
      return translate('fork.loops.adaptive.progress.unknown', 'Unknown')
  }
}

export function checkResultLabel(result: AdaptiveCheckResult): string {
  switch (result) {
    case 'pass':
      return translate('fork.loops.adaptive.check.pass', 'Pass')
    case 'fail':
      return translate('fork.loops.adaptive.check.fail', 'Fail')
    case 'unknown':
      return translate('fork.loops.adaptive.check.unknown', 'Not measured')
    case 'unclaimed':
      return translate(
        'fork.loops.adaptive.check.unclaimed',
        'Waiting for the agent to say it is done'
      )
  }
}

/** An iteration's result in a word or two, or the number it measured. */
export function iterationResultLabel(result: AdaptiveIterationResult): string {
  switch (result.kind) {
    case 'met':
      return translate('fork.loops.adaptive.result.met', 'Goal met')
    case 'not-yet':
      return translate('fork.loops.adaptive.result.notYet', 'Not yet')
    case 'reading':
      return `${result.value} ${result.unit}`
    case 'unknown':
      return translate('fork.loops.adaptive.result.unknown', 'Result unknown')
  }
}

export function nextStepText(code: AdaptiveNextStepCode): string {
  switch (code) {
    case 'reconnect-agent':
      return translate(
        'fork.loops.adaptive.next.reconnectAgent',
        "The loop continues when its agent's host answers."
      )
    case 'answer-decision':
      return translate('fork.loops.adaptive.next.answerDecision', 'Answer the pending decision.')
    case 'answer-race':
      return translate('fork.loops.adaptive.next.answerRace', 'Answer the race, then resume.')
    case 'applying-decision':
      return translate(
        'fork.loops.adaptive.next.applyingDecision',
        'Quirky is applying the change you approved.'
      )
    case 'check-files':
      return translate(
        'fork.loops.adaptive.next.checkChange',
        "Quirky can't confirm whether the approved change finished. Check the files before you resume."
      )
    case 'raise-limit':
      return translate(
        'fork.loops.adaptive.next.raiseLimit',
        'Raise the limit to continue, or stop the loop.'
      )
    case 'accept-usage':
      return translate(
        'fork.loops.adaptive.next.acceptUsage',
        "Say what to count for the usage that wasn't measured, then resume."
      )
    case 'answer-agent':
      return translate('fork.loops.adaptive.next.answerAgent', "Answer the agent's question.")
    case 'review-paths':
      return translate(
        'fork.loops.adaptive.next.reviewPaths',
        'Review the protected files, then resume.'
      )
    case 'fix-agent':
      return translate(
        'fork.loops.adaptive.next.fixAgent',
        "Check why the agent can't run, then resume."
      )
    case 'fix-measurement':
      return translate(
        'fork.loops.adaptive.next.fixMeasurement',
        "Fix the check Quirky couldn't run, then resume."
      )
    case 'keep-files':
      return translate('fork.loops.adaptive.next.keepFiles', 'Resume to keep the current files.')
    case 'choose-result':
      return translate('fork.loops.adaptive.next.chooseResult', 'Choose the result you prefer.')
    case 'resume':
      return translate('fork.loops.adaptive.next.resume', 'Resume when you are ready.')
    case 'measure':
      return translate('fork.loops.adaptive.next.measure', 'Quirky is measuring the result.')
    case 'finish-iteration':
      return translate(
        'fork.loops.adaptive.next.finishIteration',
        'Quirky measures the result when the agent finishes.'
      )
    case 'sample':
      return translate('fork.loops.adaptive.next.sample', 'Quirky takes the next sample.')
    case 'next-iteration':
      return translate('fork.loops.adaptive.next.nextIteration', 'The next iteration starts.')
    case 'none':
      return translate('fork.loops.adaptive.next.none', 'Nothing. This loop has ended.')
  }
}

function allocationRuleText(rule: AllocationDecision['rule']): string {
  switch (rule) {
    case 'B1':
      return translate(
        'fork.loops.adaptive.recommendation.noRoom',
        'The allowance has no room for another attempt.'
      )
    case 'B2':
      return translate(
        'fork.loops.adaptive.recommendation.finalChecksOnly',
        'Only the amount kept for final checks is left.'
      )
    case 'B3':
      return translate(
        'fork.loops.adaptive.recommendation.tooFew',
        'There are too few attempts to judge yet.'
      )
    case 'B4':
      return translate(
        'fork.loops.adaptive.recommendation.progress',
        'The last measured attempt made verified progress.'
      )
    case 'B5':
      return translate(
        'fork.loops.adaptive.recommendation.unmeasured',
        "The last attempt wasn't measured, so nothing says it was low value."
      )
    case 'B6':
      return translate(
        'fork.loops.adaptive.recommendation.lowValue',
        'The last measured attempts used one approach and gained nothing.'
      )
    case 'B7':
      return translate(
        'fork.loops.adaptive.recommendation.notLowValue',
        'Nothing shows this work is low value yet.'
      )
  }
}

/** What the budget rules advised, which the loop may not have followed. */
export function recommendationLabel({ granted, rule }: AllocationDecision): string {
  const advice = granted
    ? translate('fork.loops.adaptive.recommendation.start', 'Start another attempt.')
    : translate('fork.loops.adaptive.recommendation.hold', "Don't start another attempt.")
  return `${advice} ${allocationRuleText(rule)}`
}

export function unavailableActionText(reason: LoopUnavailableReason): string {
  switch (reason) {
    case 'host-lost':
      return translate(
        'fork.loops.adaptive.unavailable.hostLost',
        "Quirky can't reach this host. Actions return when it reconnects."
      )
    case 'host-checking':
      return translate(
        'fork.loops.adaptive.unavailable.hostChecking',
        'Checking what this host supports.'
      )
    case 'loop-ended':
      return translate('fork.loops.adaptive.unavailable.loopEnded', 'This loop has ended.')
    case 'not-paused':
      return translate('fork.loops.adaptive.unavailable.notPaused', 'The loop is already running.')
    case 'already-paused':
      return translate(
        'fork.loops.adaptive.unavailable.alreadyPaused',
        'The loop is already paused.'
      )
    case 'decision-running':
      return translate(
        'fork.loops.adaptive.unavailable.decisionRunning',
        'An approved change is being applied.'
      )
    case 'decision-required':
      return translate(
        'fork.loops.adaptive.unavailable.decisionRequired',
        'Answer the pending decision first.'
      )
    case 'limit-reached':
      return translate(
        'fork.loops.adaptive.unavailable.limitReached',
        'Raise the limit to continue, or stop the loop.'
      )
    case 'race-waiting':
      return translate('fork.loops.adaptive.races.answerFirst', 'Answer the race first.')
    case 'host-too-old':
      return translate(
        'fork.loops.adaptive.unavailable.hostTooOld',
        "This host's Quirky version doesn't support this action. Update Quirky on the host."
      )
    case 'snapshot-missing':
      return translate(
        'fork.loops.adaptive.unavailable.snapshotMissing',
        'The saved files for this checkpoint are no longer available.'
      )
    case 'folder-no-recovery':
      return translate(
        'fork.loops.adaptive.unavailable.folderNoRecovery',
        'This folder workspace has no file history to restore from.'
      )
    case 'recovery-unsupported':
      return translate(
        'fork.loops.adaptive.unavailable.recoveryUnsupported',
        "This host can't make this change for loops."
      )
  }
}

export function unknownGoalText(): string {
  return translate(
    'fork.loops.adaptive.unknownGoal',
    "This loop uses settings this version of Quirky can't show. Update Quirky."
  )
}
