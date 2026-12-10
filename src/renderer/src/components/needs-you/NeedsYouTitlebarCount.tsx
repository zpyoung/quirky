import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import { attentionToneClassName } from '../sidebar/workspace-attention/attention-tone'
import { useNeedsYouAvailable } from './needs-you-activity-item'
import { toggleNeedsYouTab } from './open-needs-you-tab'
import { useNeedsYouCount, useNeedsYouSync } from './use-needs-you-view'

/** "3 need you", or "Nothing needs you" at zero. */
export function needsYouCountLabel(count: number): string {
  if (count === 0) {
    return translate('components.needsYou.count.none', 'Nothing needs you')
  }
  return count === 1
    ? translate('components.needsYou.count.one', '{{count}} needs you', { count })
    : translate('components.needsYou.count.other', '{{count}} need you', { count })
}

/**
 * The titlebar's one count of what is blocking work, across every host with contact. Amber while
 * anything waits, quiet at zero; it opens the Needs you panel, and a second click closes it. It
 * also keeps every host's list streaming for the life of the window.
 */
export function NeedsYouTitlebarCount({
  railOpen,
  onToggle
}: { railOpen?: boolean; onToggle?: () => void } = {}): React.JSX.Element | null {
  useNeedsYouSync()
  const available = useNeedsYouAvailable()
  const count = useNeedsYouCount()
  const sidebarOpen = useAppStore(
    (state) =>
      railOpen === undefined && state.rightSidebarOpen && state.rightSidebarTab === 'needs-you'
  )
  const open = railOpen ?? sidebarOpen
  if (!available) {
    return null
  }
  const label = needsYouCountLabel(count)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="sidebar-toggle mr-2"
          aria-label={label}
          aria-pressed={open}
          data-needs-you-titlebar-count=""
          data-count={count}
          onClick={onToggle ?? toggleNeedsYouTab}
        >
          <span
            className={cn(
              'inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-2xs font-semibold whitespace-nowrap',
              count > 0
                ? attentionToneClassName('amber')
                : 'border-border font-medium text-muted-foreground',
              open && 'ring-1 ring-agent-question'
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                'size-1.75 rounded-full',
                count > 0 ? 'bg-agent-question' : 'bg-muted-foreground opacity-50'
              )}
            />
            {label}
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {translate('components.needsYou.count.tooltip', 'Open Needs you')}
      </TooltipContent>
    </Tooltip>
  )
}
