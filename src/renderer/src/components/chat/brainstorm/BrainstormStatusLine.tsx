import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useClock } from '../header/use-clock'
import { useRequiredBrainstormEnv } from './brainstorm-env'

function elapsed(startedAt: string, now: number): string | null {
  const started = Date.parse(startedAt)
  if (Number.isNaN(started)) {
    return null
  }
  const seconds = Math.max(0, Math.floor((now - started) / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** What the agent says it is doing while it works; while research runs, it offers to skip the rest. */
export function BrainstormStatusLine(): React.JSX.Element | null {
  const { state, openStep, actions } = useRequiredBrainstormEnv()
  const status = state?.status
  const now = useClock(status !== undefined, status?.startedAt)
  if (!state) {
    return null
  }
  if (!status) {
    return openStep ? (
      <p role="status" className="text-xs text-muted-foreground">
        {translate('components.chat.brainstorm.waitingForYou', 'Waiting for you')}
      </p>
    ) : null
  }
  const clock = elapsed(status.startedAt, now)
  return (
    <div
      role="status"
      data-brainstorm-status=""
      className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
    >
      <span
        aria-hidden="true"
        className="size-1.5 shrink-0 animate-pulse rounded-full bg-chat-warning motion-reduce:animate-none"
      />
      <span className="[overflow-wrap:anywhere]">
        {[status.text, status.progress, clock].filter((part) => part).join(' · ')}
      </span>
      {status.interruptible ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => void actions.continueResearch()}
        >
          {translate('components.chat.brainstorm.continueWithoutRest', 'Continue without the rest')}
        </Button>
      ) : null}
    </div>
  )
}
