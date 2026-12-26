import { translate } from '@/i18n/i18n'
import {
  raceRefusalFrom,
  type RaceRefusal
} from '../../../../shared/fork-loops/loop-race-eligibility'
import { withReasonText } from '../../../../shared/fork-loops/loop-reason-text'
import { hostIneligibleText } from './loop-agents-text'
import { loopReasonLabel } from './loop-reason-label'

/** The host names the agent first, then why it can't start. */
function agentReasonText(detail: string): string {
  const [agent, ...why] = detail.split(': ')
  const reason = hostIneligibleText(why.join(': '))
  return reason === null ? detail : `${agent}: ${reason}`
}

/** Says the same as `raceRefusalText`, which the host puts in its errors and the CLI prints. */
export function raceRefusalMessage({ code, detail }: RaceRefusal): string {
  const varied = detail ?? ''
  switch (code) {
    case 'not-set-up':
      return translate(
        'fork.loops.adaptive.races.refusal.notSetUp',
        'Set up competing approaches for this loop first.'
      )
    case 'standard-loop':
      return translate(
        'fork.loops.adaptive.races.refusal.standardLoop',
        "This loop has no goal the host can check, so results can't be compared."
      )
    case 'maintain-goal':
      return translate(
        'fork.loops.adaptive.races.refusal.maintainGoal',
        'This goal watches a number and never finishes, so there is no result to compare.'
      )
    case 'goal-needs-words':
      return translate(
        'fork.loops.adaptive.races.refusal.goalNeedsWords',
        "This goal is judged from the agent's reply, so results can't be checked independently."
      )
    case 'rubric-goal':
      return translate(
        'fork.loops.adaptive.races.refusal.rubricGoal',
        "This goal is judged by a rubric, which can't compare competing approaches yet."
      )
    case 'loop-ended':
      return translate('fork.loops.adaptive.races.refusal.loopEnded', 'This loop has ended.')
    case 'too-many-signals':
      return translate(
        'fork.loops.adaptive.races.refusal.tooManySignals',
        'Results can be compared on {{limit}} required signals at most. Make some of them optional.',
        { limit: varied }
      )
    case 'folder-workspace':
      return translate(
        'fork.loops.adaptive.races.refusal.folderWorkspace',
        "Quirky can't keep the workers apart in a folder workspace."
      )
    case 'remote-host':
      return translate(
        'fork.loops.adaptive.races.refusal.remoteHost',
        'Competing approaches only run on the host that has the workspace.'
      )
    case 'no-commit':
      return translate(
        'fork.loops.adaptive.races.refusal.noCommit',
        'This repository has no commit yet, so workers have nothing to start from.'
      )
    case 'nested-folder':
      return translate(
        'fork.loops.adaptive.races.refusal.nestedFolder',
        "This workspace is a folder inside a repository, so Quirky can't keep the workers apart."
      )
    case 'submodules':
      return translate(
        'fork.loops.adaptive.races.refusal.submodules',
        "Files in submodules can't be saved, so Quirky can't copy them to the workers: {{files}}",
        { files: varied }
      )
    case 'setup-policy-ask':
      return translate(
        'fork.loops.adaptive.races.refusal.setupPolicyAsk',
        'This repository asks before each setup. Choose run or skip in its settings first.'
      )
    case 'start-not-saved':
      return translate(
        'fork.loops.adaptive.races.refusal.startNotSaved',
        "Some files can't be saved, so Quirky can't copy them to the workers: {{reason}}",
        { reason: varied }
      )
    case 'outside-effects':
      return translate(
        'fork.loops.adaptive.races.refusal.outsideEffects',
        "This loop has changed something outside its files, and copies of the workspace can't keep that apart."
      )
    case 'concurrency':
      return detail
        ? translate(
            'fork.loops.adaptive.races.refusal.concurrency',
            'The loop allows {{limit}} at a time. Raise that limit or use fewer workers.',
            { limit: detail }
          )
        : translate(
            'fork.loops.adaptive.races.refusal.concurrencyBusy',
            'Other work of this loop is still running, or it allows fewer workers at a time.'
          )
    case 'share-missing':
      return translate(
        'fork.loops.adaptive.races.refusal.shareMissing',
        'This loop has a cost cap. Set the cost per worker.'
      )
    case 'effort-needs-model':
      return translate(
        'fork.loops.adaptive.agents.problem.effortNeedsModel',
        'Choose a model for {{agent}} before its effort.',
        { agent: varied }
      )
    case 'time-too-short':
      return translate(
        'fork.loops.adaptive.races.refusal.timeTooShort',
        'The workers alone may take {{minutes}} minutes. Give the whole race more, so results can be checked.',
        { minutes: varied }
      )
    case 'no-room':
      return translate(
        'fork.loops.adaptive.races.refusal.noRoom',
        "What is left of the loop's budget doesn't cover every worker and the final check."
      )
    case 'iterations':
      return translate(
        'fork.loops.adaptive.races.refusal.iterations',
        'The loop has fewer iterations left than the race has workers.'
      )
    case 'agent-not-eligible':
      return translate(
        'fork.loops.adaptive.races.refusal.agentNotEligible',
        "An agent can't start here. {{reason}}",
        { reason: agentReasonText(varied) }
      )
    case 'race-open':
      return translate(
        'fork.loops.adaptive.races.refusal.raceOpen',
        "This loop's last race isn't finished."
      )
    case 'stale-revision':
      return translate(
        'fork.loops.adaptive.races.refusal.staleRevision',
        'The loop has changed since you looked. Check it and try again.'
      )
    case 'not-comparable':
      return translate(
        'fork.loops.adaptive.races.refusal.notComparable',
        "The goal, the machine or the loop's inputs have changed since the first race, so the two can't be compared."
      )
    case 'comparison-applies':
      return translate(
        'fork.loops.adaptive.races.refusal.comparisonApplies',
        "A race that repeats an earlier one starts from old files, so its result can't be applied."
      )
    case 'comparison-waves':
      return translate(
        'fork.loops.adaptive.races.refusal.comparisonWaves',
        'Choose a number of waves that splits the workers evenly and that the first race did not use.'
      )
    case 'copy-withdrawn':
      return translate(
        'fork.loops.adaptive.races.refusal.copyWithdrawn',
        'Every worker needs the same inputs, but exact copy {{number}} is no longer allowed.',
        { number: varied }
      )
    case 'copy-unconfirmed':
      return translate(
        'fork.loops.adaptive.races.refusal.copyUnconfirmed',
        "Every worker needs the same inputs, but Quirky couldn't confirm that exact copy {{number}} is allowed.",
        { number: varied }
      )
    case 'copy-expired':
      return translate(
        'fork.loops.adaptive.races.refusal.copyExpired',
        'Every worker needs the same inputs, but exact copy {{number}} has expired.',
        { number: varied }
      )
    case 'copy-deleted':
      return translate(
        'fork.loops.adaptive.races.refusal.copyDeleted',
        'Every worker needs the same inputs, but exact copy {{number}} was deleted.',
        { number: varied }
      )
    case 'copy-changed':
      return translate(
        'fork.loops.adaptive.races.refusal.copyChanged',
        "Every worker needs the same inputs, but exact copy {{number}} doesn't match what was approved.",
        { number: varied }
      )
    case 'copy-unavailable':
      return translate(
        'fork.loops.adaptive.races.refusal.copyUnavailable',
        "Every worker needs the same inputs, but exact copy {{number}} isn't available.",
        { number: varied }
      )
    case 'start-unmeasurable':
      return translate(
        'fork.loops.adaptive.races.refusal.startUnmeasurable',
        "Quirky couldn't measure the goal in a fresh copy: {{reason}}",
        { reason: withReasonText(varied, loopReasonLabel) }
      )
  }
}

/** Why the host refused something about a race, in the person's language where it is known. */
export function raceFailureMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  const refusal = raceRefusalFrom(message)
  return refusal
    ? raceRefusalMessage(refusal)
    : message || translate('fork.loops.rail.actionFailed', 'That did not go through. Try again.')
}
