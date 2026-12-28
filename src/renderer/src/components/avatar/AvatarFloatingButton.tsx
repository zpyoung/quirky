import { Bot, Check, PanelBottom, PanelTop } from 'lucide-react'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import type { FloatingTerminalTriggerLocation } from '../../../../shared/ui-chrome-types'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { AVATAR_TONE_ICON_CLASS, avatarIndicator } from './AvatarStatusSegment'
import { openAvatarTab } from './open-avatar-tab'
import { useAvatarState } from './use-avatar-state'
import { useAvatarWorkspaceEnabled } from './avatar-workspace'

/** The status-bar segment's stand-in while the status bar is hidden: same tone and count, same click. */
export function AvatarFloatingButton(): React.JSX.Element | null {
  const enabled = useAvatarWorkspaceEnabled()
  const { state } = useAvatarState()
  if (!enabled) {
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

/** Avatar stays reachable when tools are hidden; do not reuse the tools-only “Hide workspace” menu. */
export function AvatarWorkspaceLauncherMenu({
  children,
  currentLocation,
  className,
  style
}: {
  children: React.ReactNode
  currentLocation: FloatingTerminalTriggerLocation
  className?: string
  style?: React.CSSProperties
}): React.JSX.Element {
  const toolsEnabled = useAppStore((state) => state.settings?.floatingTerminalEnabled === true)
  const updateSettings = useAppStore((state) => state.updateSettings)
  const moveToStatusBar = currentLocation === 'floating-button'
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <span className={className} style={style}>
          {children}
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem
          onSelect={() => {
            void updateSettings({
              floatingTerminalTriggerLocation: moveToStatusBar ? 'status-bar' : 'floating-button'
            })
          }}
        >
          {moveToStatusBar ? <PanelBottom /> : <PanelTop />}
          {moveToStatusBar
            ? translate('components.avatar.launcher.moveToStatusBar', 'Move to Status Bar')
            : translate(
                'components.avatar.launcher.moveToFloatingButton',
                'Move to Floating Button'
              )}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          role="menuitemcheckbox"
          aria-checked={toolsEnabled}
          onSelect={() => {
            void updateSettings({ floatingTerminalEnabled: !toolsEnabled })
          }}
        >
          <Check className={cn(!toolsEnabled && 'invisible')} aria-hidden />
          {translate('components.avatar.launcher.workspaceTools', 'Workspace tools')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
