import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useNow } from '@/hooks/use-now'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { WorkstreamMemberSession } from '@/fork-workstreams/workstream-selectors'
import { parseExecutionHostId } from '../../../../../shared/execution-host'
import {
  formatWorkerAutoCloseCountdown,
  pollWorkerAutoClose,
  readWorkerAutoCloseReply,
  type WorkerAutoCloseState
} from '../../../../../shared/worker-auto-close'

export function WorkerAutoCloseAction({
  worker
}: {
  worker: WorkstreamMemberSession
}): React.JSX.Element | null {
  const [state, setState] = useState<WorkerAutoCloseState | null>(null)
  const [saving, setSaving] = useState(false)
  const target = useMemo(() => {
    const host = parseExecutionHostId(worker.hostId)
    return host?.kind === 'runtime'
      ? { kind: 'environment' as const, environmentId: host.environmentId }
      : { kind: 'local' as const }
  }, [worker.hostId])
  const subject = useMemo(
    () =>
      worker.sessionId === worker.paneKey
        ? { paneKey: worker.paneKey }
        : { sessionId: worker.sessionId },
    [worker.sessionId, worker.paneKey]
  )

  useEffect(() => {
    if (saving) {
      return
    }
    return pollWorkerAutoClose(
      () =>
        callRuntimeRpc(target, 'orchestration.workerAutoClose', subject, {
          suppressFeatureInteraction: true,
          reuseRecentCompatibilityFailure: true
        }).then(readWorkerAutoCloseReply, () => null),
      setState
    )
  }, [target, subject, saving])

  const closesAt = state?.kept === false ? state.closesAt : null
  const now = useNow(1_000, closesAt !== null)

  if (!state) {
    return null
  }
  const keep = !state.kept
  const label = keep
    ? translate('components.fork-workstreams.dashboard.teamKeepOpen', 'Keep open')
    : translate('components.fork-workstreams.dashboard.teamAllowClose', 'Allow auto-close')
  return (
    <div className="flex shrink-0 items-center gap-1">
      {closesAt ? (
        <span className="text-xs text-muted-foreground tabular-nums">
          {translate('components.fork-workstreams.dashboard.teamClosesIn', 'Closes in {{time}}', {
            time: formatWorkerAutoCloseCountdown(closesAt, now)
          })}
        </span>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="xs"
        disabled={saving}
        onClick={async () => {
          setSaving(true)
          try {
            setState(
              readWorkerAutoCloseReply(
                await callRuntimeRpc(target, 'orchestration.workerKeepOpen', { ...subject, keep })
              )
            )
          } catch {
            toast.error(
              translate(
                'components.fork-workstreams.dashboard.teamKeepOpenFailed',
                'Could not change whether this worker stays open.'
              )
            )
          } finally {
            setSaving(false)
          }
        }}
      >
        {label}
      </Button>
    </div>
  )
}
