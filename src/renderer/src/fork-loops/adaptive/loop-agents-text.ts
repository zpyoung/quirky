import { translate } from '@/i18n/i18n'
import {
  ineligibleReasonsFrom,
  type AgentIneligibleReason
} from '../../../../shared/fork-loops/loop-agent-eligibility'
import {
  LOOP_CHANGE_DETAIL_TEXT,
  type LoopChangeDetail
} from '../../../../shared/fork-loops/loop-agent-change-detail'
import type { LoopAgentStep } from '../../../../shared/fork-loops/loop-agent-plan'
import type {
  LoopAgentChangeView,
  LoopAgentMemberView,
  LoopAgentsSummary,
  LoopCriticReviewView,
  LoopNextStep
} from '../../../../shared/fork-loops/loop-agent-report'
import { redactLoopAttemptText } from '../../../../shared/fork-loops/loop-attempt'
import { withReasonText } from '../../../../shared/fork-loops/loop-reason-text'
import type { LoopStrategySkip } from '../../../../shared/fork-loops/loop-strategy-decision'
import { agentLabel } from './loop-agent-names'
import { loopReasonLabel } from './loop-reason-label'

type AgentAndModel = { agent: string; model: string | null }
type PauseDetail = Extract<LoopNextStep, { kind: 'pause' }>['detail']

/** The model is the one asked for; a terminal agent doesn't say which one it runs. */
export function agentAndModelText({ agent, model }: AgentAndModel): string {
  return `${agentLabel(agent)} · ${
    model === null
      ? translate('fork.loops.adaptive.agents.model.default', 'default model')
      : translate('fork.loops.adaptive.agents.model.requested', '{{model}} requested', { model })
  }`
}

/** What a step does, as a clause that follows its reason or its moment. */
export function stepText(step: LoopAgentStep, agent: string): string {
  switch (step) {
    case 'reset':
      return translate('fork.loops.adaptive.agents.step.reset', '{{agent}} starts a new session', {
        agent
      })
    case 'new-approach':
      return translate(
        'fork.loops.adaptive.agents.step.newApproach',
        '{{agent}} is asked for a new approach',
        { agent }
      )
    case 'rotate':
      return translate('fork.loops.adaptive.agents.step.rotate', '{{agent}} takes over', { agent })
  }
}

export function pastStepText(step: LoopAgentStep, names: { from: string; to: string }): string {
  return step === 'rotate'
    ? translate('fork.loops.adaptive.agents.step.handover', '{{from}} hands over to {{to}}', names)
    : stepText(step, names.to)
}

function pauseText(detail: PauseDetail): string {
  switch (detail) {
    case 'changes-used-up':
      return translate(
        'fork.loops.adaptive.agents.next.pauseChangesUsed',
        'the loop pauses, because every allowed change is used'
      )
    case 'approaches-tried':
      return translate(
        'fork.loops.adaptive.agents.next.pauseTried',
        'the loop pauses, because nothing is left to try'
      )
    case 'no-eligible-agent':
      return translate(
        'fork.loops.adaptive.agents.next.pauseNoAgent',
        'the loop pauses, because no other agent can take over'
      )
  }
}

function momentText(cause: 'scheduled' | 'if-stalled', count: number, step: string): string {
  if (cause === 'scheduled') {
    return count === 0
      ? translate('fork.loops.adaptive.agents.next.now', 'Before the next iteration: {{step}}', {
          step
        })
      : count === 1
        ? translate(
            'fork.loops.adaptive.agents.next.after_one',
            'After 1 more iteration: {{step}}',
            {
              step
            }
          )
        : translate(
            'fork.loops.adaptive.agents.next.after_other',
            'After {{count}} more iterations: {{step}}',
            { count, step }
          )
  }
  return count === 0
    ? translate('fork.loops.adaptive.agents.next.stalledNow', 'Progress has stalled: {{step}}', {
        step
      })
    : count === 1
      ? translate(
          'fork.loops.adaptive.agents.next.stalled_one',
          'If the next iteration brings no improvement: {{step}}',
          { step }
        )
      : translate(
          'fork.loops.adaptive.agents.next.stalled_other',
          'If the next {{count}} iterations bring no improvement: {{step}}',
          { count, step }
        )
}

export function nextAgentStepText(next: LoopNextStep, nameOf: (member: string) => string): string {
  switch (next.kind) {
    case 'scheduled':
    case 'if-stalled':
      return momentText(next.kind, next.afterIterations, stepText(next.step, nameOf(next.to)))
    case 'pause':
      return momentText(next.cause, next.afterIterations, pauseText(next.detail))
    case 'rotation-ended':
      return next.reason === 'changes-used-up'
        ? translate(
            'fork.loops.adaptive.agents.next.rotationChangesUsed',
            'This agent goes on. Agents no longer take turns, because every allowed change is used.'
          )
        : translate(
            'fork.loops.adaptive.agents.next.rotationNoResets',
            'This agent goes on. Agents no longer take turns, because no fresh starts are left.'
          )
    case 'review':
      return translate(
        'fork.loops.adaptive.agents.next.review',
        'The critic reviews the work once the checks pass.'
      )
  }
}

export function changingText(
  { step, waitingFor }: NonNullable<LoopAgentsSummary['changing']>,
  agent: string
): string {
  switch (waitingFor) {
    case 'person':
      return translate(
        'fork.loops.adaptive.agents.changing.person',
        '{{agent}} needs an answer in its tab before it can start.',
        { agent }
      )
    case 'old-agent':
      return translate(
        'fork.loops.adaptive.agents.changing.oldAgent',
        'Waiting for the old session to close.'
      )
    case 'start':
      return step === 'new-approach'
        ? stepText(step, agent)
        : translate('fork.loops.adaptive.agents.changing.start', 'Starting {{agent}}', { agent })
  }
}

export function triggerText(trigger: LoopAgentChangeView['trigger']['kind']): string {
  switch (trigger) {
    case 'stalled':
      return translate('fork.loops.adaptive.agents.trigger.stalled', 'progress had stalled')
    case 'low-value':
      return translate(
        'fork.loops.adaptive.agents.trigger.lowValue',
        'recent retries gained nothing'
      )
    case 'scheduled':
      return translate('fork.loops.adaptive.agents.trigger.scheduled', 'its turn had come')
    case 'settings':
      return translate(
        'fork.loops.adaptive.agents.trigger.settings',
        "the loop's settings were edited"
      )
  }
}

function ineligibleText(
  reason: AgentIneligibleReason,
  { agent, model }: Partial<Pick<LoopAgentMemberView, 'agent' | 'model'>>
): string {
  switch (reason) {
    case 'not-installed':
      return translate(
        'fork.loops.adaptive.agents.ineligible.notInstalled',
        'Not installed on this host'
      )
    case 'install-unknown':
      return translate(
        'fork.loops.adaptive.agents.ineligible.installUnknown',
        "Quirky can't tell whether this is installed on this host"
      )
    case 'turned-off':
      return translate('fork.loops.adaptive.agents.ineligible.turnedOff', 'Turned off in Settings')
    case 'model-not-accepted':
      return agent && model
        ? translate(
            'fork.loops.adaptive.agents.ineligible.modelNamed',
            "{{agent}} doesn't accept {{model}}",
            { agent: agentLabel(agent), model }
          )
        : translate(
            'fork.loops.adaptive.agents.ineligible.model',
            "The agent doesn't accept this model"
          )
    case 'effort-not-accepted':
      return translate(
        'fork.loops.adaptive.agents.ineligible.effort',
        "The model doesn't accept this effort"
      )
    case 'more-permissions':
      return translate(
        'fork.loops.adaptive.agents.ineligible.morePermissions',
        'Has more permissions than the agent you chose'
      )
    case 'permissions-unknown':
      return translate(
        'fork.loops.adaptive.agents.ineligible.permissionsUnknown',
        "Quirky can't compare its permissions with the agent you chose"
      )
    case 'cost-unmeasured':
      return translate(
        'fork.loops.adaptive.agents.ineligible.costUnmeasured',
        "Its cost can't be measured, and this loop has a cost cap"
      )
    case 'usage-limit':
      return translate('fork.loops.adaptive.agents.ineligible.usageLimit', 'At its usage limit')
    case 'failed-to-start':
      return translate(
        'fork.loops.adaptive.agents.ineligible.failedToStart',
        "Didn't start. Resuming the loop tries it again"
      )
  }
}

/** Reasons a host wrote into a race's record; null for text that says something else. */
export function hostIneligibleText(text: string): string | null {
  return (
    ineligibleReasonsFrom(text)
      ?.map((reason) => ineligibleText(reason, {}))
      .join('. ') ?? null
  )
}

export function eligibilityText({ agent, model, eligibility }: LoopAgentMemberView): string {
  if (!eligibility.eligible) {
    return eligibility.reasons.map((reason) => ineligibleText(reason, { agent, model })).join('. ')
  }
  return eligibility.notes.includes('model-not-confirmed') && model !== null
    ? translate(
        'fork.loops.adaptive.agents.eligible.unconfirmed',
        "Can take over. {{model}} hasn't been confirmed yet; the first start will show it.",
        { model }
      )
    : translate('fork.loops.adaptive.agents.eligible.ready', 'Can take over')
}

export function skipText({ step, member, reason }: LoopStrategySkip, name: string): string {
  const option =
    member === undefined && step === 'reset'
      ? translate('fork.loops.adaptive.agents.skip.reset', 'New session')
      : member === undefined && step === 'new-approach'
        ? translate('fork.loops.adaptive.agents.skip.newApproach', 'New approach')
        : member === undefined
          ? translate('fork.loops.adaptive.agents.skip.rotate', 'Another agent')
          : name
  return `${option}: ${skipReasonText(reason)}`
}

function skipReasonText(reason: LoopStrategySkip['reason']): string {
  switch (reason) {
    case 'level':
      return translate('fork.loops.adaptive.agents.skip.level', 'Not part of the exploration level')
    case 'already-tried':
      return translate('fork.loops.adaptive.agents.skip.alreadyTried', 'Already tried')
    case 'always-fresh':
      return translate(
        'fork.loops.adaptive.agents.skip.alwaysFresh',
        'The next iteration already starts a new session'
      )
    case 'reset-limit':
      return translate('fork.loops.adaptive.agents.skip.resetLimit', 'No fresh starts are left')
    case 'allowance-too-small':
      return translate(
        'fork.loops.adaptive.agents.skip.allowance',
        'Too few iterations are left to show whether it helps'
      )
    default:
      return ineligibleText(reason, {})
  }
}

function isChangeDetail(detail: string): detail is LoopChangeDetail {
  return Object.hasOwn(LOOP_CHANGE_DETAIL_TEXT, detail)
}

/** Known codes are worded here; anything else is the error the agent's start ended with. */
export function changeDetailText(detail: string): string {
  if (!isChangeDetail(detail)) {
    return withReasonText(redactLoopAttemptText(detail) ?? '', loopReasonLabel)
  }
  switch (detail) {
    case 'did-not-start':
      return translate(
        'fork.loops.adaptive.agents.detail.didNotStart',
        "The new agent didn't start."
      )
    case 'pause-or-stop':
      return translate(
        'fork.loops.adaptive.agents.detail.pauseOrStop',
        'Someone asked to pause or stop the loop.'
      )
    case 'session-changed':
      return translate(
        'fork.loops.adaptive.agents.detail.sessionChanged',
        'The old agent was restarted in the meantime.'
      )
    case 'queue-changed':
      return translate(
        'fork.loops.adaptive.agents.detail.queueChanged',
        'The queue moved to another item.'
      )
    case 'goal-changed':
      return translate(
        'fork.loops.adaptive.agents.detail.goalChanged',
        "The loop's goal was edited."
      )
    case 'settings-changed':
      return translate(
        'fork.loops.adaptive.agents.detail.settingsChanged',
        "The loop's settings were edited."
      )
    case 'files-restored':
      return translate(
        'fork.loops.adaptive.agents.detail.filesRestored',
        'Files of an earlier result were restored.'
      )
    case 'reset-limit':
      return translate('fork.loops.adaptive.agents.detail.resetLimit', 'No fresh starts were left.')
    case 'old-agent-in-use':
      return translate(
        'fork.loops.adaptive.agents.detail.oldAgentInUse',
        'Someone was using the old agent, or it was still working.'
      )
    case 'start-interrupted':
      return translate(
        'fork.loops.adaptive.agents.detail.startInterrupted',
        'Quirky stopped while the new agent was starting. One unused tab may still be open.'
      )
    case 'interrupted':
      return translate(
        'fork.loops.adaptive.agents.detail.interrupted',
        'Quirky stopped before the old agent was replaced.'
      )
    case 'agent-did-not-stop':
      return translate(
        'fork.loops.adaptive.agents.detail.agentDidNotStop',
        "Quirky couldn't confirm that the old agent stopped. Unpin or close its tab, then resume."
      )
    case 'loop-stopped':
      return translate('fork.loops.adaptive.agents.detail.loopStopped', 'The loop was stopped.')
  }
}

/** What a change led to. Nothing is called better or worse before it was measured. */
export function changeResultText({ state, outcome }: LoopAgentChangeView): string {
  switch (state) {
    case 'launching':
    case 'launched':
    case 'releasing':
      return translate('fork.loops.adaptive.agents.result.running', 'In progress')
    case 'blocked':
      return translate('fork.loops.adaptive.agents.result.blocked', 'Waiting for you')
    case 'failed':
      return translate('fork.loops.adaptive.agents.result.failed', 'Failed')
    case 'abandoned':
      return translate('fork.loops.adaptive.agents.result.abandoned', 'Called off')
    case 'skipped':
      return translate('fork.loops.adaptive.agents.result.skipped', 'Skipped')
    case 'done':
      break
  }
  switch (outcome) {
    case 'improved':
      return translate('fork.loops.adaptive.agents.result.improved', 'Improved')
    case 'none-yet':
      return translate('fork.loops.adaptive.agents.result.noneYet', 'No improvement yet')
    case 'no-improvement':
      return translate('fork.loops.adaptive.agents.result.noImprovement', 'No improvement')
    case 'not-measured':
    case null:
      return translate('fork.loops.adaptive.agents.result.notMeasured', 'Not measured')
  }
}

export function reviewResultText(result: LoopCriticReviewView['result']): string {
  switch (result) {
    case 'clear':
      return translate('fork.loops.adaptive.agents.review.clear', 'Nothing open')
    case 'objected':
      return translate('fork.loops.adaptive.agents.review.objected', 'Sent back')
    case 'unknown':
      return translate('fork.loops.adaptive.agents.review.unknown', 'No usable answer')
  }
}
