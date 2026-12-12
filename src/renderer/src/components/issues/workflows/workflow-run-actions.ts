import { useCallback, useState } from 'react'
import { translate } from '@/i18n/i18n'
import {
  issueWorkflowsConflictReason,
  issueWorkflowsRunsApprove,
  issueWorkflowsRunsContinue,
  issueWorkflowsRunsDismiss,
  issueWorkflowsRunsRelease,
  issueWorkflowsRunsRetry
} from '@/runtime/runtime-issue-workflows-client'
import { useAppStore } from '@/store'
import type { IssueWorkflowsRoute } from '@/store/slices/issue-workflows'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { useWorkflowEditorTarget } from './workflow-editor-target'

/** The sentence for a failed workflow action; a conflict names what changed instead of the wire text. */
export function workflowActionErrorText(error: unknown): string {
  switch (issueWorkflowsConflictReason(error)) {
    case 'already_approved':
      return translate('issues.workflows.errors.alreadyApproved', 'Already approved')
    case 'offer_superseded':
      return translate(
        'issues.workflows.errors.offerSuperseded',
        'This changed since you opened it. Review the new one.'
      )
    case 'offer_ended':
      return translate('issues.workflows.errors.offerEnded', 'This approval is no longer open.')
    case 'already_ended':
      return translate('issues.workflows.errors.alreadyEnded', 'This run has already ended.')
    case 'issue_claimed':
      return translate(
        'issues.workflows.errors.issueClaimed',
        'Another workflow or a manual start now holds this issue.'
      )
    case 'not_failed':
      return translate('issues.workflows.errors.notFailed', 'This run has not failed.')
    default:
      return error instanceof Error
        ? error.message
        : translate('issues.workflows.errors.actionFailed', 'That did not work.')
  }
}

export type WorkflowRunActions = {
  /** The run or offer id an action is in flight for, so only that button disables. */
  pendingId: string | null
  error: string | null
  clearError: () => void
  approve: (offerId: string) => Promise<void>
  dismiss: (runId: string, offerId?: string) => Promise<void>
  release: (runId: string, mode: 'now' | 'against-base') => Promise<void>
  retry: (runId: string, stepId?: string) => Promise<void>
  continueWait: (runId: string, stepId: string) => Promise<void>
}

/** Run actions for one issues target; each refetches the workflow data once the host answers. */
export function useWorkflowRunActions(targetKey: string): WorkflowRunActions {
  const host = useWorkflowEditorTarget(targetKey)
  const client = host?.client
  const refresh = useAppStore((state) => state.refreshIssueWorkflowsTarget)
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const perform = useCallback(
    async (id: string, work: (client: RuntimeClientTarget) => Promise<unknown>): Promise<void> => {
      if (!client) {
        return
      }
      setPendingId(id)
      setError(null)
      try {
        await work(client)
      } catch (failure) {
        setError(workflowActionErrorText(failure))
      } finally {
        setPendingId(null)
        void refresh(targetKey)
      }
    },
    [client, refresh, targetKey]
  )

  return {
    pendingId,
    error,
    clearError: useCallback(() => setError(null), []),
    approve: (offerId) =>
      perform(offerId, (target) => issueWorkflowsRunsApprove(target, { offerId })),
    dismiss: (runId, offerId) =>
      perform(runId, (target) =>
        issueWorkflowsRunsDismiss(target, { runId, ...(offerId ? { offerId } : {}) })
      ),
    release: (runId, mode) =>
      perform(runId, (target) => issueWorkflowsRunsRelease(target, { runId, mode })),
    retry: (runId, stepId) =>
      perform(runId, (target) =>
        issueWorkflowsRunsRetry(target, { runId, ...(stepId ? { stepId } : {}) })
      ),
    continueWait: (runId, stepId) =>
      perform(runId, (target) => issueWorkflowsRunsContinue(target, { runId, stepId }))
  }
}

/** Opens the Automation area of an issues target on the given route. */
export function useOpenAutomationRoute(targetKey: string): (route: IssueWorkflowsRoute) => void {
  const setRoute = useAppStore((state) => state.setIssueWorkflowsRoute)
  const setIssuesViewPreferences = useAppStore((state) => state.setIssuesViewPreferences)
  return useCallback(
    (route) => {
      setIssuesViewPreferences(targetKey, { mainView: 'automation' })
      setRoute(targetKey, route)
    },
    [setIssuesViewPreferences, setRoute, targetKey]
  )
}
