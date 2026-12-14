import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type {
  BotAssignmentBlocker,
  BotAssignmentView
} from '../../../../shared/bots/bot-assignment-types'
import { cn } from '@/lib/utils'
import { actOnBotAssignment, useBotAssignments } from './use-bot-assignments'

/** Indent per depth; assignments nest at most three deep. */
const DEPTH_INDENT = ['pl-0', 'pl-3', 'pl-6', 'pl-9'] as const

function blockerText(blocker: BotAssignmentBlocker): string {
  switch (blocker) {
    case 'awaiting-result':
      return translate('components.avatar.bots.assignmentAwaitingResult', 'waiting for a result')
    case 'awaiting-review':
      return translate(
        'components.avatar.bots.assignmentAwaitingReview',
        'needs an independent review'
      )
    case 'review-failed':
      return translate('components.avatar.bots.assignmentReviewFailed', 'review failed')
    case 'awaiting-checks':
      return translate('components.avatar.bots.assignmentAwaitingChecks', 'checks not passed yet')
    case 'checks-failed':
      return translate('components.avatar.bots.assignmentChecksFailed', 'checks failed')
    case 'awaiting-monitor':
      return translate(
        'components.avatar.bots.assignmentAwaitingMonitor',
        'Shepherd has not confirmed the PR'
      )
    case 'evidence-stale':
      return translate(
        'components.avatar.bots.assignmentEvidenceStale',
        'evidence is for an older commit'
      )
    case 'children-open':
      return translate('components.avatar.bots.assignmentChildrenOpen', 'children still open')
    case 'deadline-passed':
      return translate('components.avatar.bots.assignmentDeadlinePassed', 'past its deadline')
    case 'worker-disconnected':
      return translate(
        'components.avatar.bots.assignmentWorkerDisconnected',
        'worker disconnected; retry to relaunch'
      )
    case 'worker-unverifiable':
      return translate(
        'components.avatar.bots.assignmentWorkerUnverifiable',
        'can’t confirm the worker is still running'
      )
    case 'worker-stop-needed':
      return translate(
        'components.avatar.bots.assignmentWorkerStopNeeded',
        'Quirky couldn’t stop a worker; stop it yourself'
      )
    case 'delegation-unconfirmed':
      return translate(
        'components.avatar.bots.assignmentDelegationUnconfirmed',
        'Quirky couldn’t confirm its research stopped; it may still have run'
      )
    case 'wake-waiting':
      return translate(
        'components.avatar.bots.assignmentWakeWaiting',
        'wake waiting to be delivered'
      )
  }
}

function stateText(assignment: BotAssignmentView): string {
  switch (assignment.state) {
    case 'done':
      return assignment.parentAssignmentId === null
        ? translate('components.avatar.bots.assignmentReady', 'Ready for you')
        : translate('components.avatar.bots.assignmentDone', 'Done')
    case 'canceled':
      return [
        translate('components.avatar.bots.assignmentCanceled', 'Canceled: {{reason}}', {
          reason: assignment.cancelReason ?? ''
        }),
        ...assignment.blockers.map(blockerText)
      ].join(' · ')
    case 'open':
      return assignment.blockers.length === 0
        ? translate('components.avatar.bots.assignmentOpen', 'Open')
        : assignment.blockers.map(blockerText).join(' · ')
  }
}

function carrierText(assignment: BotAssignmentView): string {
  switch (assignment.executor.kind) {
    case 'bot':
      return translate('components.avatar.bots.assignmentByBot', 'bot')
    case 'worker':
      return assignment.executor.agent
    case 'native':
      return translate('components.avatar.bots.assignmentNative', 'research')
  }
}

/** Parents before their children, each tree in the order it was opened. */
function treeOrder(assignments: readonly BotAssignmentView[]): BotAssignmentView[] {
  const byParent = new Map<string | null, BotAssignmentView[]>()
  for (const assignment of assignments) {
    const siblings = byParent.get(assignment.parentAssignmentId) ?? []
    siblings.push(assignment)
    byParent.set(assignment.parentAssignmentId, siblings)
  }
  const known = new Set(assignments.map(({ assignmentId }) => assignmentId))
  const ordered: BotAssignmentView[] = []
  const visit = (assignment: BotAssignmentView): void => {
    ordered.push(assignment)
    for (const child of (byParent.get(assignment.assignmentId) ?? []).sort(
      (a, b) => a.createdAt - b.createdAt
    )) {
      visit(child)
    }
  }
  const roots = assignments
    .filter(
      ({ parentAssignmentId }) => parentAssignmentId === null || !known.has(parentAssignmentId)
    )
    .sort((a, b) => b.createdAt - a.createdAt)
  roots.forEach(visit)
  return ordered
}

/**
 * Assignment trees with each one's state, blockers, attempt, budget and usage, and your Retry and
 * Cancel. Hidden when the host keeps no assignments. Nothing here merges, releases or deploys.
 */
export function BotAssignmentTree({
  scope,
  testId,
  className
}: {
  scope: { botId?: string; workstreamId?: string }
  testId: string
  className?: string
}): React.JSX.Element | null {
  const [version, setVersion] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const assignments = useBotAssignments(scope, version)
  if (assignments === null || (scope.workstreamId !== undefined && assignments.length === 0)) {
    return null
  }
  async function act(assignment: BotAssignmentView, action: 'cancel' | 'retry'): Promise<void> {
    setBusy(assignment.assignmentId)
    setError(null)
    try {
      await actOnBotAssignment(assignment.assignmentId, action)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(null)
      setVersion((value) => value + 1)
    }
  }
  return (
    <section className={cn('flex flex-col gap-1.5', className)} data-testid={testId}>
      <h3 className="text-xs font-medium text-muted-foreground">
        {translate('components.avatar.bots.assignments', 'Assignments')}
      </h3>
      {assignments.length === 0 ? (
        <p className="text-muted-foreground">
          {translate('components.avatar.bots.noAssignments', 'No assignments yet.')}
        </p>
      ) : (
        treeOrder(assignments).map((assignment) => (
          <div
            key={assignment.assignmentId}
            className={cn(
              'flex items-center gap-2',
              DEPTH_INDENT[Math.min(assignment.depth, DEPTH_INDENT.length - 1)]
            )}
            data-testid="bot-assignment"
            data-state={assignment.state}
            data-depth={assignment.depth}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate">
                {assignment.title}
                <span className="text-muted-foreground">
                  {` · ${assignment.kind} · ${carrierText(assignment)}`}
                  {assignment.attempt > 1
                    ? ` · ${translate('components.avatar.bots.assignmentAttempt', 'attempt {{attempt}}', { attempt: assignment.attempt })}`
                    : ''}
                </span>
              </span>
              <span
                className="block truncate text-muted-foreground"
                data-testid="bot-assignment-status"
              >
                {stateText(assignment)}
              </span>
              <span className="block truncate text-muted-foreground">
                {translate(
                  'components.avatar.bots.assignmentUsage',
                  '{{turns}} turns, {{rewakes}} rewakes',
                  {
                    turns: assignment.usage.turns,
                    rewakes: assignment.usage.rewakes
                  }
                )}
                {assignment.budgetRef === null
                  ? ''
                  : ` · ${translate('components.avatar.bots.assignmentBudget', 'budget {{budget}}', { budget: assignment.budgetRef })}`}
                {assignment.headSha === null ? '' : ` · ${assignment.headSha.slice(0, 7)}`}
              </span>
            </span>
            {assignment.state === 'open' && assignment.parentAssignmentId !== null ? (
              <Button
                size="xs"
                variant="outline"
                disabled={busy === assignment.assignmentId}
                onClick={() => void act(assignment, 'retry')}
              >
                {translate('components.avatar.bots.assignmentRetry', 'Retry')}
              </Button>
            ) : null}
            {assignment.state === 'open' ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={busy === assignment.assignmentId}
                onClick={() => void act(assignment, 'cancel')}
              >
                {translate('components.avatar.bots.assignmentCancel', 'Cancel')}
              </Button>
            ) : null}
          </div>
        ))
      )}
      {error === null ? null : (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </section>
  )
}
