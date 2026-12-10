import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { callOneOffRun, oneOffTargetForHost } from '@/fork-workstreams/one-off-run-client'
import {
  selectCurrentPipelineStage,
  selectWorkstreamHomeHostId
} from '@/fork-workstreams/workstream-selectors'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { Workstream } from '../../../../shared/fork-workstreams/workstream-types'

const K = 'components.fork-workstreams.dashboard'

/** Confirms stopping an active one-off run; the run archives as stopped and the worktree is left untouched. */
export function StopOneOffRunDialog({
  workstream,
  open,
  onOpenChange
}: {
  workstream: Workstream
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const ownerHostId = useAppStore((state) => selectWorkstreamHomeHostId(state, workstream))
  const stageName = selectCurrentPipelineStage(workstream)?.stage.name
  const workspaceLabel = workstream.oneOff?.workspaceLabel ?? workstream.name

  const stop = async (): Promise<void> => {
    setPending(true)
    setFailed(null)
    try {
      await callOneOffRun(oneOffTargetForHost(ownerHostId), 'workstream.oneOffStop', {
        workstreamId: workstream.id
      })
      onOpenChange(false)
    } catch (error) {
      setFailed(error instanceof Error ? error.message : String(error))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (pending ? undefined : onOpenChange(next))}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{translate(`${K}.oneOffStopTitle`, 'Stop this run?')}</DialogTitle>
          <DialogDescription>
            {stageName
              ? translate(
                  `${K}.oneOffStopBodyStage`,
                  'The orchestrator and the {{stage}} session stop, and its open decision is withdrawn. Every change in {{workspace}} stays as it is.',
                  { stage: stageName, workspace: workspaceLabel }
                )
              : translate(
                  `${K}.oneOffStopBody`,
                  'The orchestrator and its stage sessions stop, and any open decision is withdrawn. Every change in {{workspace}} stays as it is.',
                  { workspace: workspaceLabel }
                )}
          </DialogDescription>
        </DialogHeader>
        {failed ? (
          <p role="alert" className="text-sm text-destructive">
            {translate(`${K}.oneOffStopFailed`, 'Couldn’t stop the run: {{message}}', {
              message: failed
            })}
          </p>
        ) : null}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            {translate(`${K}.oneOffKeepRunning`, 'Keep running')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={pending}
            onClick={() => void stop()}
          >
            {pending
              ? translate(`${K}.oneOffStopping`, 'Stopping…')
              : translate(`${K}.oneOffStopRun`, 'Stop run')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
