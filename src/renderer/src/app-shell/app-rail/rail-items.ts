import type { ComponentType } from 'react'
import {
  Activity,
  BookOpen,
  CalendarClock,
  CircleCheck,
  CircleDot,
  ClipboardList,
  Folder,
  GitBranch,
  GitFork,
  Inbox,
  ListTodo,
  Network,
  Package,
  Plug,
  Repeat2,
  Smartphone,
  Terminal
} from 'lucide-react'
import { translate } from '@/i18n/i18n'
import {
  RAIL_PAGES,
  type DockSlot,
  type DockToolId,
  type RailPage,
  type RailPageId
} from './dock-layout'

export type RailItem = {
  icon: ComponentType<{ size?: number; className?: string }>
  label: string
  badge?: number
  badgeLabel?: string
  /** Host-owned health indicator, such as a suspended plugin panel. */
  failed?: boolean
}

export type RailToolItem = RailItem & {
  id: DockToolId
  canOpenAsPage?: boolean
}
export type RailPageItem = RailItem & { id: RailPageId }

type BuiltinDockTool = Exclude<DockToolId, `plugin:${string}`>

export function railItemAriaLabel({ label, badgeLabel, failed }: RailItem): string {
  const name = badgeLabel ? `${label}, ${badgeLabel}` : label
  return failed
    ? `${name} — ${translate('auto.components.right.sidebar.activityBar.error', 'Error')}`
    : name
}

export function getBuiltinRailTools(): RailToolItem[] {
  const tools: Record<BuiltinDockTool, RailItem> = {
    worktrees: { icon: GitFork, label: translate('appRail.tools.worktrees', 'Worktrees') },
    'needs-you': { icon: Inbox, label: translate('appRail.tools.needsYou', 'Needs you') },
    heimdall: { icon: Activity, label: translate('appRail.tools.heimdall', 'Heimdall') },
    bots: { icon: Terminal, label: translate('appRail.tools.bots', 'Bots') },
    avatar: { icon: CircleDot, label: translate('appRail.tools.avatar', 'Avatar') },
    files: { icon: Folder, label: translate('appRail.tools.files', 'Files') },
    'source-control': {
      icon: GitBranch,
      label: translate('appRail.tools.sourceControl', 'Source control')
    },
    checks: { icon: CircleCheck, label: translate('appRail.tools.checks', 'Checks') },
    'folder-source-control': {
      icon: GitBranch,
      label: translate('auto.components.right.sidebar.index.0314901467', 'Source Control')
    },
    'folder-checks': {
      icon: CircleCheck,
      label: translate('auto.components.right.sidebar.index.parentPrChecks', 'PR Checks')
    },
    'attached-worktrees': {
      icon: GitFork,
      label: translate('auto.components.right.sidebar.index.folderWorkspaces', 'Attached worktrees')
    },
    'agent-sessions': {
      icon: Terminal,
      label: translate('appRail.tools.agentSessions', 'Agent sessions')
    },
    loops: { icon: Repeat2, label: translate('appRail.tools.loops', 'Loops') },
    'session-info': {
      icon: ClipboardList,
      label: translate('appRail.tools.sessionInfo', 'Session info')
    },
    ports: { icon: Network, label: translate('appRail.tools.ports', 'Ports') }
  }
  return Object.entries(tools).map(([key, item]) => {
    // SAFETY: the only keys in the literal above are BuiltinDockTool ids.
    const id = key as BuiltinDockTool
    return { ...item, id, canOpenAsPage: id === 'heimdall' }
  })
}

export function getBuiltinRailPages(): RailPageItem[] {
  const items: Record<RailPage, RailItem> = {
    tasks: { icon: ListTodo, label: translate('appRail.pages.tasks', 'Tasks') },
    automations: {
      icon: CalendarClock,
      label: translate('appRail.pages.automations', 'Automations')
    },
    artifacts: { icon: Package, label: translate('appRail.pages.artifacts', 'Artifacts') },
    skills: { icon: BookOpen, label: translate('appRail.pages.skills', 'Skills') },
    plugins: { icon: Plug, label: translate('appRail.pages.plugins', 'Plugins') },
    mobile: { icon: Smartphone, label: translate('appRail.pages.mobile', 'Mobile') }
  }
  return RAIL_PAGES.map((id) => ({ id, ...items[id] }))
}

export function dockSlotLabel(slot: DockSlot): string {
  switch (slot) {
    case 'left-top':
      return translate('appRail.slots.leftTop', 'Left top')
    case 'left-bottom':
      return translate('appRail.slots.leftBottom', 'Left bottom')
    case 'right-top':
      return translate('appRail.slots.rightTop', 'Right top')
    case 'right-bottom':
      return translate('appRail.slots.rightBottom', 'Right bottom')
    case 'bottom-left':
      return translate('appRail.slots.bottomLeft', 'Bottom left')
    case 'bottom-right':
      return translate('appRail.slots.bottomRight', 'Bottom right')
  }
}
