import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { callOneOffRun } from '@/fork-workstreams/one-off-run-client'
import { translate } from '@/i18n/i18n'
import { issueWorkflowsRunsCancel } from '@/runtime/runtime-issue-workflows-client'
import { useAppStore } from '@/store'
import { openBot } from '../../bots/open-bot'
import type {
  ContinuingWork,
  WorkflowRunSummary
} from '../../../../../shared/issues/workflows/workflow-run-types'
import { continuingWorkOfRun } from './workflow-continuing-work'
import { workflowActionErrorText } from './workflow-run-actions'
import { useWorkflowEditorTarget } from './workflow-editor-target'

type WorkflowCancelRunDialogProps = {
  targetKey: string
  run: WorkflowRunSummary
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Runs once the host has canceled the run, before any continuing work is shown. */
  onCanceled: () => void
}

function ContinuingWorkList({
  work,
  onStop
}: {
  work: readonly ContinuingWork[]
  onStop: (item: ContinuingWork) => void
}): React.JSX.Element {
  return (
    <ul className="flex flex-col gap-1.5">
      {work.map((item) => (
        <li
          key={`${item.stop.kind}:${item.stop.id}`}
          data-slot="workflow-continuing-work"
          className="flex items-center gap-2 text-sm"
        >
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
          <Button type="button" variant="link" size="xs" onClick={() => onStop(item)}>
            {item.stop.kind === 'one-off'
              ? translate('issues.workflows.cancel.stop', 'Stop it')
              : translate('issues.workflows.cancel.open', 'Open it')}
          </Button>
        </li>
      ))}
    </ul>
  )
}

/** Confirms canceling a run and says which launched work keeps running and keeps its slot. */
export function WorkflowCancelRunDialog({
  targetKey,
  run,
  open,
  onOpenChange,
  onCanceled
}: WorkflowCancelRunDialogProps): React.JSX.Element {
  const host = useWorkflowEditorTarget(targetKey)
  const client = host?.client
  const openWorkstreamDashboard = useAppStore((state) => state.openWorkstreamDashboard)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [canceled, setCanceled] = useState<ContinuingWork[] | null>(null)
  const preview = continuingWorkOfRun(run)
  const shown = canceled ?? preview

  const cancelRun = async (): Promise<void> => {
    if (!host) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await issueWorkflowsRunsCancel(host.client, { runId: run.id })
      onCanceled()
      if (result.continuing.length === 0) {
        onOpenChange(false)
      } else {
        setCanceled(result.continuing)
      }
    } catch (failure) {
      setError(workflowActionErrorText(failure))
    } finally {
      setBusy(false)
    }
  }

  const stop = (item: ContinuingWork): void => {
    switch (item.stop.kind) {
      case 'one-off':
        void callOneOffRun(
          { environmentId: client?.kind === 'environment' ? client.environmentId : null },
          'workstream.oneOffStop',
          { workstreamId: item.stop.id }
        ).catch((failure: unknown) => setError(workflowActionErrorText(failure)))
        return
      case 'bot-item':
        openBot(item.stop.id)
        return
      default:
        openWorkstreamDashboard(item.stop.id)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) {
          setCanceled(null)
          setError(null)
          onOpenChange(next)
        }
      }}
    >
      <DialogContent size="compact">
        <DialogHeader>
          <DialogTitle size="compact">
            {canceled
              ? translate('issues.workflows.cancel.doneTitle', 'Run canceled')
              : translate('issues.workflows.cancel.title', 'Cancel this run?')}
          </DialogTitle>
          <DialogDescription size="compact">
            {shown.length > 0
              ? translate(
                  'issues.workflows.cancel.continuing',
                  'This keeps running and keeps its slot until it ends:'
                )
              : translate(
                  'issues.workflows.cancel.nothingRunning',
                  'Nothing launched by this run is still running.'
                )}
          </DialogDescription>
        </DialogHeader>
        {shown.length > 0 ? <ContinuingWorkList work={shown} onStop={stop} /> : null}
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          {canceled ? (
            <Button type="button" onClick={() => onOpenChange(false)}>
              {translate('issues.workflows.cancel.close', 'Close')}
            </Button>
          ) : (
            <>
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                {translate('issues.workflows.cancel.keep', 'Keep run')}
              </Button>
              <Button type="button" disabled={busy} onClick={() => void cancelRun()}>
                {translate('issues.workflows.cancel.confirm', 'Cancel run')}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
