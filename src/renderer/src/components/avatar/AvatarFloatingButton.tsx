import { Bot } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { AVATAR_TONE_ICON_CLASS, avatarIndicator } from './AvatarStatusSegment'
import { openAvatarTab } from './open-avatar-tab'
import { useAvatarState } from './use-avatar-state'

/** The status-bar segment's stand-in while the status bar is hidden: same tone and count, same click. */
export function AvatarFloatingButton(): React.JSX.Element | null {
  const { available, state } = useAvatarState()
  if (!available || state === null) {
    return null
  }
  const indicator = avatarIndicator(state)
  return (
    <div className="pointer-events-none absolute right-3 bottom-14 z-20">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            data-testid="avatar-floating-button"
            data-avatar-tone={indicator.tone}
            aria-label={indicator.ariaLabel}
            onClick={openAvatarTab}
            className="pointer-events-auto relative"
          >
            <Bot className={cn('size-4', AVATAR_TONE_ICON_CLASS[indicator.tone])} aria-hidden />
            {indicator.count > 0 ? (
              <span className="absolute -top-1 -right-1 rounded-full bg-secondary px-1 text-3xs font-semibold text-secondary-foreground">
                {indicator.count}
              </span>
            ) : null}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="left" sideOffset={6}>
          {indicator.ariaLabel}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
