import React, { Suspense, useCallback, useEffect, useState } from 'react'
import { ArrowLeft, Loader2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { lazyWithRetry as lazy } from '@/lib/lazy-with-retry'
import {
  issueWorkflowsConflictReason,
  issueWorkflowsGet,
  issueWorkflowsReview
} from '@/runtime/runtime-issue-workflows-client'
import { useAppStore } from '@/store'
import type { WorkflowDetail } from '../../../../../shared/issues/workflows/workflow-run-types'
import { issueActorLabel, formatIssueAge } from '../issue-display'
import { WorkflowWarningNotice } from './workflow-editor-notice'
import { useWorkflowEditorTarget } from './workflow-editor-target'

const DiffViewer = lazy(() => import('../../editor/DiffViewer'))

type WorkflowReviewViewProps = {
  targetKey: string
  /** Slug of the workflow whose proposed revision is under review. */
  workflow: string
  onClose: () => void
}

type Decision = 'accept' | 'reject'

/** Reviews a proposed revision as an inline diff against the live file; both buttons name the proposal on screen. */
export function WorkflowReviewView({
  targetKey,
  workflow,
  onClose
}: WorkflowReviewViewProps): React.JSX.Element {
  const host = useWorkflowEditorTarget(targetKey)
  const client = host?.client
  const target = host?.target
  const refreshWorkflows = useAppStore((state) => state.refreshIssueWorkflowsTarget)
  const [detail, setDetail] = useState<WorkflowDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [deciding, setDeciding] = useState<Decision | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reloaded, setReloaded] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    if (!client || !target) {
      return
    }
    try {
      const result = await issueWorkflowsGet(client, { target, workflow })
      setDetail(result.workflow)
      setError(null)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setLoading(false)
    }
  }, [client, target, workflow])

  useEffect(() => {
    void load()
  }, [load])

  const decide = async (decision: Decision): Promise<void> => {
    const proposed = detail?.proposed
    if (!client || !target || !proposed) {
      return
    }
    setDeciding(decision)
    setError(null)
    try {
      await issueWorkflowsReview(client, {
        target,
        workflow,
        rev: proposed.rev,
        contentHash: proposed.contentHash,
        decision
      })
      await refreshWorkflows(targetKey)
      onClose()
    } catch (failure) {
      if (issueWorkflowsConflictReason(failure) === 'proposal_changed') {
        setReloaded(true)
        await load()
      } else {
        setError(failure instanceof Error ? failure.message : String(failure))
      }
    } finally {
      setDeciding(null)
    }
  }

  const proposed = detail?.proposed ?? null

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-4" data-slot="workflow-review-view">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={translate('issues.workflows.review.back', 'Back to workflows')}
          onClick={onClose}
        >
          <ArrowLeft className="size-4" />
        </Button>
        {proposed && detail ? (
          <>
            <h2 className="text-sm font-semibold">
              {translate(
                'issues.workflows.review.header',
                'Rev {{rev}} of {{name}} proposed by {{author}} · {{age}}',
                {
                  rev: proposed.rev,
                  name: detail.name,
                  author: issueActorLabel(proposed.author),
                  age: formatIssueAge(proposed.createdAt)
                }
              )}
            </h2>
            {proposed.proposesEnable ? (
              <Badge variant="outline">
                {translate('issues.workflows.review.turnsOn', 'Also turns this workflow on')}
              </Badge>
            ) : null}
          </>
        ) : (
          <h2 className="text-sm font-semibold">
            {translate('issues.workflows.review.title', 'Review a proposed change')}
          </h2>
        )}
        <span className="grow" />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!proposed || deciding !== null}
          onClick={() => void decide('reject')}
        >
          {translate('issues.workflows.review.reject', 'Reject')}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!proposed || deciding !== null}
          onClick={() => void decide('accept')}
        >
          {deciding === 'accept'
            ? translate('issues.workflows.review.accepting', 'Accepting…')
            : translate('issues.workflows.review.accept', 'Accept')}
        </Button>
      </div>

      {reloaded ? (
        <WorkflowWarningNotice slot="workflow-review-reloaded">
          {translate(
            'issues.workflows.review.changed',
            'This proposal changed while you were reviewing. Review the new one.'
          )}
        </WorkflowWarningNotice>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {translate('issues.workflows.review.loading', 'Loading the proposal…')}
        </div>
      ) : null}
      {!loading && detail && !proposed ? (
        <p className="text-sm text-muted-foreground">
          {translate('issues.workflows.review.nothing', 'There is nothing waiting for review.')}
        </p>
      ) : null}
      {detail && proposed ? (
        <div className="min-h-[420px] flex-1 overflow-hidden rounded-lg border border-border">
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                <Loader2 className="mr-2 size-4 animate-spin" />
                {translate('issues.workflows.review.loadingDiff', 'Loading the comparison…')}
              </div>
            }
          >
            <DiffViewer
              modelKey={`issue-workflow-review:${targetKey}:${workflow}:${proposed.rev}`}
              originalContent={detail.yaml}
              modifiedContent={proposed.yaml}
              language="yaml"
              filePath={`${workflow}.yaml`}
              relativePath={`${workflow}.yaml`}
              sideBySide={false}
            />
          </Suspense>
        </div>
      ) : null}
    </div>
  )
}
