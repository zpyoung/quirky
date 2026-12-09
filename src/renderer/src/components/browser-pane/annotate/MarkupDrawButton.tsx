import React from 'react'
import { PenTool } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { MarkupDrawHintPopover, useMarkupDrawHintState } from './markup-draw-hint-popover'

export type MarkupDrawButtonProps = {
  onClick: () => void
  disabled?: boolean
  active?: boolean
  /**
   * The browser pane's isActive. Required (no default) so every caller must
   * decide explicitly — inactive/hidden tabs cannot force-open a portaled
   * layer against a zero-size trigger (which lands at the viewport origin).
   */
  surfaceActive: boolean
  className?: string
}

/** Standalone Draw for surfaces without the element picker (remote and client-hosted pages). */
export function MarkupDrawButton({
  onClick,
  disabled,
  active,
  surfaceActive,
  className
}: MarkupDrawButtonProps): React.JSX.Element {
  const label = translate('auto.components.browser-pane.markup.drawButton', 'Draw on screenshot')
  const { showHint, dismissHint } = useMarkupDrawHintState(surfaceActive, !disabled && !active)

  const startMarkup = (): void => {
    dismissHint()
    onClick()
  }

  return (
    <MarkupDrawHintPopover open={showHint} onDismiss={dismissHint} onStart={startMarkup}>
      <span className="inline-flex">
        <Tooltip>
          <TooltipTrigger asChild>
            {/* Why: wrap in a span so the tooltip still fires when disabled. */}
            <span className="inline-flex">
              <Button
                size="icon"
                variant={active ? 'default' : 'ghost'}
                className={cn(
                  className ?? 'h-7 w-7',
                  active && 'bg-foreground/80 text-background hover:bg-foreground/90',
                  showHint && 'ring-2 ring-ring/45 ring-offset-1 ring-offset-background'
                )}
                onClick={startMarkup}
                disabled={disabled}
                aria-label={label}
                aria-pressed={active}
              >
                <PenTool className="size-4" />
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {label}
          </TooltipContent>
        </Tooltip>
      </span>
    </MarkupDrawHintPopover>
  )
}
