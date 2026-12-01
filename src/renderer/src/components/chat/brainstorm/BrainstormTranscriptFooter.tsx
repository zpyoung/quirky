import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useBrainstormEnv } from './brainstorm-env'
import { BrainstormPausedBanner } from './BrainstormPausedBanner'
import { BrainstormStatusLine } from './BrainstormStatusLine'

/** What closes the transcript of a brainstorm chat: the pause, the missing step, or the live status. */
export function BrainstormTranscriptFooter(): React.JSX.Element | null {
  const env = useBrainstormEnv()
  const state = env?.state
  if (!env || !state || state.done) {
    return null
  }
  if (state.paused) {
    return <BrainstormPausedBanner paused={state.paused} />
  }
  return (
    <>
      {state.stalled ? (
        <div
          role="alert"
          data-brainstorm-stalled=""
          className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm"
        >
          <span className="flex-1">
            {translate('components.chat.brainstorm.stalled', "The agent didn't post a step")}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void env.actions.remind()}
          >
            {translate('components.chat.brainstorm.remindAgain', 'Remind again')}
          </Button>
        </div>
      ) : null}
      <BrainstormStatusLine />
    </>
  )
}
