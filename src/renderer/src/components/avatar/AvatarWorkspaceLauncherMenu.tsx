import { Check, PanelBottom, PanelTop } from 'lucide-react'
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
import { cn } from '@/lib/utils'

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
