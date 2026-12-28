import { isPluginPanelTabKey } from '../../../../shared/plugins/plugin-tab-key'
import type { RightSidebarTab } from '../../../../shared/ui-chrome-types'

export const DOCK_SLOTS = [
  'left-top',
  'left-bottom',
  'right-top',
  'right-bottom',
  'bottom-left',
  'bottom-right'
] as const
export type DockSlot = (typeof DOCK_SLOTS)[number]

const DEFAULT_GROUPS = {
  'left-top': ['worktrees'],
  'left-bottom': ['needs-you', 'heimdall', 'bots'],
  'right-top': [],
  'right-bottom': [
    'files',
    'source-control',
    'checks',
    'folder-source-control',
    'folder-checks',
    'attached-worktrees'
  ],
  'bottom-left': ['agent-sessions', 'loops'],
  'bottom-right': ['session-info', 'ports']
} as const satisfies Record<DockSlot, readonly string[]>

export const RAIL_PAGES = [
  'tasks',
  'automations',
  'artifacts',
  'skills',
  'plugins',
  'mobile'
] as const
export type RailPage = (typeof RAIL_PAGES)[number]
export type DockToolId = (typeof DEFAULT_GROUPS)[DockSlot][number] | `plugin:${string}`
export type RailPageId = RailPage | `plugin:${string}`
export type DockWorkspace = {
  kind: 'git' | 'folder' | 'none'
  ssh: boolean
  aggregate?: boolean
  /** Whether it has review notes, which a folder project shows in Source Control too. */
  notes?: boolean
}

const BUILTIN_TOOLS = DOCK_SLOTS.flatMap<Exclude<DockToolId, `plugin:${string}`>>(
  (slot) => DEFAULT_GROUPS[slot]
)

export const DOCK_DIMENSIONS = {
  leftWidth: { initial: 280, min: 220, max: 2000 },
  rightWidth: { initial: 280, min: 220, max: 2000 },
  leftSplit: { initial: 50, min: 20, max: 80 },
  rightSplit: { initial: 50, min: 20, max: 80 },
  bottomHeight: { initial: 272, min: 104, max: 2000 },
  bottomSplit: { initial: 50, min: 20, max: 80 }
}

export type DockDimension = keyof typeof DOCK_DIMENSIONS

type DockSizes = Record<DockDimension, number>
export type DockOpenTools = Record<DockSlot, DockToolId | null>
export type DockLayout = {
  version: 1
  moved: readonly { id: DockToolId; slot: DockSlot }[]
  open: DockOpenTools
  sizes: DockSizes
  hiddenTools: readonly DockToolId[]
  hiddenPages: readonly RailPage[]
  visiblePluginPages: readonly `plugin:${string}`[]
  shortcuts: readonly { id: DockToolId; binding: string }[]
}

export const DEFAULT_DOCK_LAYOUT: DockLayout = {
  version: 1,
  moved: [],
  open: {
    'left-top': 'worktrees',
    'left-bottom': null,
    'right-top': null,
    'right-bottom': null,
    'bottom-left': null,
    'bottom-right': null
  },
  sizes: {
    leftWidth: DOCK_DIMENSIONS.leftWidth.initial,
    rightWidth: DOCK_DIMENSIONS.rightWidth.initial,
    leftSplit: DOCK_DIMENSIONS.leftSplit.initial,
    rightSplit: DOCK_DIMENSIONS.rightSplit.initial,
    bottomHeight: DOCK_DIMENSIONS.bottomHeight.initial,
    bottomSplit: DOCK_DIMENSIONS.bottomSplit.initial
  },
  hiddenTools: ['bots', 'folder-source-control', 'folder-checks', 'attached-worktrees'],
  hiddenPages: [],
  visiblePluginPages: [],
  shortcuts: []
}

export function isDockTool(value: unknown): value is DockToolId {
  return (
    typeof value === 'string' &&
    (BUILTIN_TOOLS.some((id) => id === value) || isPluginPanelTabKey(value))
  )
}

function isRailPage(value: unknown): value is RailPage {
  return RAIL_PAGES.some((page) => page === value)
}

export function dockHome(layout: DockLayout, id: DockToolId): DockSlot {
  return (
    layout.moved.find((placement) => placement.id === id)?.slot ??
    DOCK_SLOTS.find((slot) => DEFAULT_GROUPS[slot].some((tool) => tool === id)) ??
    'right-bottom'
  )
}

export function dockGroups(layout: DockLayout, plugins: readonly `plugin:${string}`[]) {
  const groups: Record<DockSlot, DockToolId[]> = {
    'left-top': [],
    'left-bottom': [],
    'right-top': [],
    'right-bottom': [],
    'bottom-left': [],
    'bottom-right': []
  }
  const moved = new Set(layout.moved.map(({ id }) => id))
  for (const slot of DOCK_SLOTS) {
    for (const id of DEFAULT_GROUPS[slot]) {
      if (!moved.has(id)) {
        groups[slot].push(id)
      }
    }
  }
  for (const id of plugins) {
    if (!moved.has(id)) {
      groups['right-bottom'].push(id)
    }
  }
  for (const { id, slot } of layout.moved) {
    if (!isPluginPanelTabKey(id) || plugins.includes(id)) {
      groups[slot].push(id)
    }
  }
  return groups
}

export function toolApplies(id: DockToolId, workspace: DockWorkspace): boolean {
  switch (id) {
    case 'source-control':
      return workspace.kind === 'git' || (workspace.notes === true && !workspace.aggregate)
    case 'checks':
      return workspace.kind === 'git'
    case 'folder-source-control':
    case 'folder-checks':
    case 'attached-worktrees':
      return Boolean(workspace.aggregate)
    case 'ports':
      return workspace.ssh
    default:
      return true
  }
}

export function resolveDockOpen(
  layout: DockLayout,
  groups: Record<DockSlot, readonly DockToolId[]>,
  available: ReadonlySet<DockToolId>
): DockOpenTools {
  const open = { ...layout.open }
  for (const slot of DOCK_SLOTS) {
    const preferred = open[slot]
    if (preferred === null || available.has(preferred)) {
      continue
    }
    const group = groups[slot]
    const nextIndex = group.indexOf(preferred) + 1
    open[slot] =
      group.find((id, index) => index >= nextIndex && available.has(id)) ??
      group.find((id) => available.has(id)) ??
      null
  }
  return open
}

export function isPageHidden(layout: DockLayout, id: RailPageId): boolean {
  return isRailPage(id) ? layout.hiddenPages.includes(id) : !layout.visiblePluginPages.includes(id)
}

function withMembership<T>(items: readonly T[], item: T, member: boolean): readonly T[] {
  if (items.includes(item) === member) {
    return items
  }
  return member ? [...items, item] : items.filter((entry) => entry !== item)
}

export type DockLayoutAction =
  | { type: 'open'; id: DockToolId }
  | { type: 'close'; slot: DockSlot }
  | { type: 'move'; id: DockToolId; slot: DockSlot }
  | { type: 'tool-visibility'; id: DockToolId; hidden: boolean }
  | { type: 'page-visibility'; id: RailPageId; hidden: boolean }
  | { type: 'shortcut'; id: DockToolId; binding: string | null }
  | { type: 'resize'; dimension: DockDimension; value: number }
  | { type: 'reset' }

export function sizeValue(dimension: DockDimension, value: unknown, fallback: number): number {
  const { min, max } = DOCK_DIMENSIONS[dimension]
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback
}

export function updateDockLayout(layout: DockLayout, action: DockLayoutAction): DockLayout {
  switch (action.type) {
    case 'open': {
      const slot = dockHome(layout, action.id)
      const hiddenTools = withMembership(layout.hiddenTools, action.id, false)
      return layout.open[slot] === action.id && hiddenTools === layout.hiddenTools
        ? layout
        : { ...layout, hiddenTools, open: { ...layout.open, [slot]: action.id } }
    }
    case 'close':
      return layout.open[action.slot] === null
        ? layout
        : { ...layout, open: { ...layout.open, [action.slot]: null } }
    case 'move': {
      const { id, slot } = action
      const home = dockHome(layout, id)
      if (home === slot) {
        return layout
      }
      return {
        ...layout,
        moved: [...layout.moved.filter((placement) => placement.id !== id), { id, slot }],
        open: layout.open[home] === id ? { ...layout.open, [home]: null, [slot]: id } : layout.open
      }
    }
    case 'tool-visibility': {
      const hiddenTools = withMembership(layout.hiddenTools, action.id, action.hidden)
      const slot = dockHome(layout, action.id)
      if (hiddenTools === layout.hiddenTools) {
        return layout
      }
      return {
        ...layout,
        hiddenTools,
        open:
          action.hidden && layout.open[slot] === action.id
            ? { ...layout.open, [slot]: null }
            : layout.open
      }
    }
    case 'page-visibility': {
      const { id, hidden } = action
      if (isRailPage(id)) {
        const hiddenPages = withMembership(layout.hiddenPages, id, hidden)
        return hiddenPages === layout.hiddenPages ? layout : { ...layout, hiddenPages }
      }
      const visiblePluginPages = withMembership(layout.visiblePluginPages, id, !hidden)
      return visiblePluginPages === layout.visiblePluginPages
        ? layout
        : { ...layout, visiblePluginPages }
    }
    case 'shortcut': {
      const shortcuts = layout.shortcuts.filter(({ id }) => id !== action.id)
      if (action.binding) {
        shortcuts.push({ id: action.id, binding: action.binding })
      }
      return { ...layout, shortcuts }
    }
    case 'resize': {
      const old = layout.sizes[action.dimension]
      const value = sizeValue(action.dimension, action.value, old)
      return value === old
        ? layout
        : { ...layout, sizes: { ...layout.sizes, [action.dimension]: value } }
    }
    case 'reset':
      return { ...DEFAULT_DOCK_LAYOUT, shortcuts: layout.shortcuts }
  }
}

const LEGACY_TOOL: Partial<Record<RightSidebarTab, DockToolId>> = {
  explorer: 'files',
  search: 'files',
  vault: 'agent-sessions',
  'session-info': 'session-info',
  workspaces: 'worktrees',
  'pr-checks': 'checks',
  'source-control': 'source-control',
  checks: 'checks',
  ports: 'ports',
  avatar: 'files',
  'needs-you': 'needs-you',
  bots: 'bots'
} satisfies Record<Exclude<RightSidebarTab, `plugin:${string}`>, DockToolId>

export function legacyDockTool(tab: RightSidebarTab, aggregateFolder = false): DockToolId {
  if (aggregateFolder) {
    switch (tab) {
      case 'source-control':
        return 'folder-source-control'
      case 'pr-checks':
        return 'folder-checks'
      case 'workspaces':
        return 'attached-worktrees'
    }
  }
  return isPluginPanelTabKey(tab) ? tab : (LEGACY_TOOL[tab] ?? 'files')
}

export type LegacyDockLayout = {
  sidebarWidth: number
  rightSidebarWidth: number
  rightSidebarOpen: boolean
  rightSidebarTab: RightSidebarTab
  hiddenPages: readonly RailPage[]
}

export function migrateDockLayout(legacy: LegacyDockLayout): DockLayout {
  const layout = {
    ...DEFAULT_DOCK_LAYOUT,
    sizes: {
      ...DEFAULT_DOCK_LAYOUT.sizes,
      leftWidth: sizeValue('leftWidth', legacy.sidebarWidth, DEFAULT_DOCK_LAYOUT.sizes.leftWidth),
      rightWidth: sizeValue(
        'rightWidth',
        legacy.rightSidebarWidth,
        DEFAULT_DOCK_LAYOUT.sizes.rightWidth
      )
    },
    hiddenPages: legacy.hiddenPages
  }
  // The retired conversation destination must not open an unrelated dock on upgrade.
  return legacy.rightSidebarOpen && legacy.rightSidebarTab !== 'avatar'
    ? updateDockLayout(layout, { type: 'open', id: legacyDockTool(legacy.rightSidebarTab) })
    : layout
}
