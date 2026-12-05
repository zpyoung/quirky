import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'

/** The avatar's greeting before its first turn, with a line on what is running now. */
export function AvatarEmptyState({ needsYou }: { needsYou: number }): React.JSX.Element {
  const projects = useAppStore((s) => s.repos.length)
  const workstreams = useAppStore(
    (s) => Object.values(s.workstreamsById).filter((ws) => ws.archivedAt === null).length
  )
  const waiting =
    needsYou === 0
      ? translate('components.avatar.empty.nothingWaiting', 'nothing waiting on you')
      : translate('components.avatar.empty.waiting', '{{count}} waiting on you', {
          count: needsYou
        })
  return (
    <div
      data-testid="avatar-empty-state"
      className="flex flex-col gap-2 text-sm text-chat-foreground"
    >
      <p>
        {translate(
          'components.avatar.empty.greeting',
          "Hi. I'm your way into everything running in Quirky. Tell me what you want done and I'll start it, and I'll bring you anything that needs a decision."
        )}
      </p>
      <p className="text-chat-foreground-faint" data-testid="avatar-empty-status">
        {translate(
          'components.avatar.empty.status',
          'Right now: {{projects}} projects, {{workstreams}} workstreams running, {{waiting}}.',
          { projects, workstreams, waiting }
        )}
      </p>
    </div>
  )
}
