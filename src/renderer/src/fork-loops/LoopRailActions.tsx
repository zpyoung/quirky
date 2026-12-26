import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type {
  LoopActionAvailability,
  LoopActionId
} from '../../../shared/fork-loops/loop-action-availability'
import type { LoopSnapshot } from '../../../shared/fork-loops/loop-types'
import { unavailableActionText } from './adaptive/adaptive-status-labels'
import { LoopResumeWithMoreIterations } from './LoopIterationDetail'

type Availability = (action: LoopActionId) => LoopActionAvailability

/** Why the button above is off, in view because a tooltip on a disabled button can't be reached. */
function UnavailableReason({
  availability
}: {
  availability: LoopActionAvailability
}): React.JSX.Element | null {
  return availability.available ? null : (
    <p className="w-full text-xs text-muted-foreground">
      {unavailableActionText(availability.reason)}
    </p>
  )
}

export function LoopResumeAction({
  loop,
  busy,
  availability,
  onResume
}: {
  loop: LoopSnapshot
  busy: boolean
  availability: Availability
  onResume: (addIterations?: number) => void
}): React.JSX.Element {
  const resume = availability('resume')
  // the host notice or the goal panel's next step already says why
  const explained =
    !resume.available &&
    (resume.reason === 'host-lost' ||
      (resume.reason === 'limit-reached' && loop.config.adaptive !== undefined))
  const disabled = busy || !resume.available
  return (
    <>
      {loop.pauseReason === 'cap-iterations' ? (
        <LoopResumeWithMoreIterations busy={disabled} onResume={onResume} />
      ) : (
        <Button size="sm" disabled={disabled} onClick={() => onResume()}>
          {translate('fork.loops.rail.action.resume', 'Resume')}
        </Button>
      )}
      {explained ? null : <UnavailableReason availability={resume} />}
    </>
  )
}

export function LoopRailActions({
  loop,
  busy,
  blocked,
  availability,
  onResume,
  onPause,
  onOpen
}: {
  loop: LoopSnapshot
  busy: boolean
  blocked: boolean
  availability: Availability
  onResume: (addIterations?: number) => void
  onPause: () => void
  onOpen: (panel: 'steer' | 'edit' | 'stop') => void
}): React.JSX.Element {
  return (
    <div className="flex flex-wrap gap-2">
      {loop.state === 'paused' && !loop.pendingQuestion ? (
        <LoopResumeAction loop={loop} busy={busy} availability={availability} onResume={onResume} />
      ) : null}
      {loop.state === 'running' ? (
        <Button variant="outline" size="sm" disabled={busy} onClick={onPause}>
          {translate('fork.loops.rail.action.pause', 'Pause')}
        </Button>
      ) : null}
      <Button variant="outline" size="sm" disabled={blocked} onClick={() => onOpen('steer')}>
        {translate('fork.loops.rail.action.steer', 'Steer…')}
      </Button>
      <Button variant="outline" size="sm" disabled={blocked} onClick={() => onOpen('edit')}>
        {translate('fork.loops.rail.action.edit', 'Edit')}
      </Button>
      <Button variant="outline" size="sm" disabled={blocked} onClick={() => onOpen('stop')}>
        {translate('fork.loops.rail.action.stop', 'Stop')}
      </Button>
    </div>
  )
}
