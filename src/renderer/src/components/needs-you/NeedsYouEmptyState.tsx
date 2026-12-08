import { Inbox } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { formatElapsedAgo } from './needs-you-time'
import { endedAt, useNeedsYouRecent } from './use-needs-you-recent'

function agentsWorkingText(count: number): string {
  return count === 1
    ? translate('components.needsYou.empty.agents_one', '{{count}} agent working', { count })
    : translate('components.needsYou.empty.agents_other', '{{count}} agents working', { count })
}

function projectsText(count: number): string {
  return count === 1
    ? translate('components.needsYou.empty.projects_one', 'across {{count}} project', { count })
    : translate('components.needsYou.empty.projects_other', 'across {{count}} projects', { count })
}

function useWorkingAgentCount(): number {
  return useAppStore((state) => {
    let working = 0
    for (const entry of Object.values(state.agentStatusByPaneKey)) {
      if (entry.state === 'working') {
        working += 1
      }
    }
    return working
  })
}

/** Nothing waiting: how much is running, when you last answered, and the way to Recent. */
export function NeedsYouEmptyState({
  now,
  onOpenRecent
}: {
  now: number
  onOpenRecent?: () => void
}): React.JSX.Element {
  const agents = useWorkingAgentCount()
  const projects = useAppStore((state) => state.repos.length)
  const { entries } = useNeedsYouRecent()
  const lastAnswered = entries
    .filter((entry) => entry.item.resolution?.by === 'you')
    .reduce<number | null>((latest, entry) => {
      const at = endedAt(entry.item)
      return latest === null || at > latest ? at : latest
    }, null)
  return (
    <div
      data-needs-you-empty=""
      className="flex flex-col items-center gap-1.5 px-6 py-14 text-center text-xs text-muted-foreground"
    >
      <Inbox aria-hidden="true" className="mb-1.5 size-7 opacity-60" strokeWidth={1.6} />
      <b className="text-sm font-semibold text-foreground">
        {translate('components.needsYou.empty.title', 'Nothing needs you')}
      </b>
      <span>
        {translate('components.needsYou.empty.status', '{{agents}} {{projects}}.', {
          agents: agentsWorkingText(agents),
          projects: projectsText(projects)
        })}
      </span>
      {lastAnswered === null ? null : (
        <span>
          {translate('components.needsYou.empty.lastAnswered', 'You last answered {{ago}}.', {
            ago: formatElapsedAgo(now - lastAnswered)
          })}
        </span>
      )}
      {onOpenRecent === undefined ? null : (
        <Button type="button" variant="link" size="xs" onClick={onOpenRecent}>
          {translate('components.needsYou.empty.openRecent', 'Open Recent')}
        </Button>
      )}
    </div>
  )
}
