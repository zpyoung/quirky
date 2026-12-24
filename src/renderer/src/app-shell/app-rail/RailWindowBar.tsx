import { useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Ellipsis, Plus, Search, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { QuickLaunchAgentMenuItems } from '@/components/tab-bar/QuickLaunchButton'
import { NeedsYouTitlebarCount } from '@/components/needs-you/NeedsYouTitlebarCount'
import { openWorkspaceCreationComposerWithTourHandoff } from '@/components/contextual-tours/workspace-creation-tour-handoff'
import { focusTerminalTabSurface } from '@/lib/focus-terminal-tab-surface'
import { useAppStore } from '@/store'
import {
  canGoBackWorktreeHistory,
  canGoForwardWorktreeHistory
} from '@/store/slices/worktree-nav-history'
import { translate } from '@/i18n/i18n'
import { hasMacTrafficLights } from '../app-window-chrome'
import { WindowWorkspacePickers } from './WindowWorkspacePickers'
import type { ReactNode } from 'react'

function WindowIconButton({
  label,
  children,
  onClick,
  disabled
}: {
  label: string
  children: ReactNode
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          onClick={onClick}
          disabled={disabled}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  )
}

function LaunchAgentButton({ returnToWorkspace }: { returnToWorkspace: () => void }) {
  const [open, setOpen] = useState(false)
  // focus goes to what was launched, so the closing menu must not give it back to the button
  const launched = useRef(false)
  const showLaunched = (): void => {
    launched.current = true
    returnToWorkspace()
  }
  const worktreeId = useAppStore((state) => state.activeWorktreeId)
  const groupId = useAppStore((state) =>
    worktreeId
      ? (state.activeGroupIdByWorktree[worktreeId] ?? state.groupsByWorktree[worktreeId]?.[0]?.id)
      : undefined
  )
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="xs" disabled={!worktreeId || !groupId}>
          <Sparkles />
          <span className="@max-[40rem]/rail-window:sr-only">
            {translate('auto.components.editor.ReviewNotesSendMenuContent.a49800405b', 'New agent')}
          </span>
        </Button>
      </DropdownMenuTrigger>
      {worktreeId && groupId ? (
        <DropdownMenuContent
          align="start"
          onCloseAutoFocus={(event) => {
            if (launched.current) {
              event.preventDefault()
              launched.current = false
            }
          }}
          onClick={(event) => {
            // the workflow rows launch without calling `onDone`; Agent settings leaves the view
            const row =
              event.target instanceof Element &&
              event.target.closest('[role="menuitem"]:not([aria-haspopup])')
            if (row && useAppStore.getState().activeView !== 'settings') {
              showLaunched()
            }
          }}
        >
          <QuickLaunchAgentMenuItems
            worktreeId={worktreeId}
            groupId={groupId}
            onFocusTerminal={(tabId) => {
              showLaunched()
              focusTerminalTabSurface(tabId)
            }}
            onDone={() => {
              showLaunched()
              setOpen(false)
            }}
          />
        </DropdownMenuContent>
      ) : null}
    </DropdownMenu>
  )
}

export function RailWindowBar({
  pageOpen,
  returnToWorkspace,
  needsYouOpen,
  toggleNeedsYou
}: {
  pageOpen: boolean
  returnToWorkspace: () => void
  needsYouOpen: boolean
  toggleNeedsYou: () => void
}) {
  const fullScreen = useAppStore((state) => state.isFullScreen)
  const canGoBack = useAppStore(canGoBackWorktreeHistory)
  const tasksOpen = useAppStore((state) => state.activeView === 'tasks')
  const canGoForward = useAppStore(canGoForwardWorktreeHistory)
  return (
    <div className="titlebar @container/rail-window gap-1 bg-sidebar pr-2" data-rail-window-bar="">
      {hasMacTrafficLights && !fullScreen ? <div className="titlebar-traffic-light-pad" /> : null}
      <div className="flex min-w-0 items-center gap-1 [-webkit-app-region:no-drag]">
        <WindowWorkspacePickers />
        <WindowIconButton
          label={translate('auto.components.sidebar.SidebarHeader.92154beb7e', 'New workspace')}
          onClick={openWorkspaceCreationComposerWithTourHandoff}
        >
          <Plus />
        </WindowIconButton>
        <WindowIconButton
          label={translate('auto.App.064bd07810', 'Go back')}
          disabled={!pageOpen && !canGoBack}
          onClick={
            pageOpen && !(tasksOpen && canGoBack)
              ? returnToWorkspace
              : () => useAppStore.getState().goBackWorktree()
          }
        >
          <ArrowLeft />
        </WindowIconButton>
        <WindowIconButton
          label={translate('auto.App.cf9099fe98', 'Go forward')}
          disabled={!canGoForward}
          onClick={() => useAppStore.getState().goForwardWorktree()}
        >
          <ArrowRight />
        </WindowIconButton>
        <LaunchAgentButton returnToWorkspace={returnToWorkspace} />
      </div>
      <div className="min-w-1 flex-1" />
      <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
        <NeedsYouTitlebarCount railOpen={needsYouOpen} onToggle={toggleNeedsYou} />
        <WindowIconButton
          label={translate(
            'auto.components.sidebar.SidebarNav.0c3395fd32',
            'Search worktrees and browser tabs'
          )}
          onClick={() => useAppStore.getState().openModal('worktree-palette')}
        >
          <Search />
        </WindowIconButton>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-xs" aria-label={translate('appRail.more', 'More')}>
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => void window.api.ui.popupMenu()}>
              {translate('auto.App.8b0b8eb54f', 'Application menu')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="window-controls-titlebar-spacer" aria-hidden="true" />
    </div>
  )
}
