// What the desktop window shows at startup, drawn from main's layout frames, for the partitions a
// phone on a host with no window is compared against in headless-mobile-session-absorbed-rows.test.ts.

import { expect, it, vi } from 'vitest'
import type * as AgentStatusModule from '@/lib/agent-status'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import {
  HEADLESS_PHONE_LAYOUT_CASES,
  HEADLESS_PHONE_WORKTREES,
  type PhoneLayoutView
} from '../../../shared/workspace-layout/headless-phone-layout.test-fixture'
import { loadWorkspaceLayoutWithoutReport } from '../../../shared/workspace-layout/workspace-layout-load'
import { nameBasedLoadContext } from '../../../shared/workspace-layout/workspace-layout-minted-ids'
import { publishWorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-published'
import type { WorkspaceSessionState } from '../../../shared/workspace-session-state-types'
import { createStoreSessionMockApi } from '../store/slices/store-session-test-harness'
import { createTestStore } from '../store/slices/store-test-helpers'
import {
  buildLayoutFrameSlices,
  type LayoutFrameSlices
} from '../store/workspace-layout-frame-slices'
import { sweptAtStartup } from './startup-window-parity-differences.test-fixture'
import {
  bootWindowFromPartitions,
  projectStartupWindowView
} from './startup-window-view.test-fixture'

vi.mock('sonner', () => ({ toast: { info: vi.fn(), success: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/agent-status', async (importOriginal) => {
  const actual = await importOriginal<typeof AgentStatusModule>()
  return { ...actual, detectAgentStatusFromTitle: vi.fn().mockReturnValue(null) }
})

createStoreSessionMockApi()

/** Terminals of a projected pane tree, in order; see `projectStartupWindowView`. */
function paneTerminals(node: unknown): (string | null)[] {
  if (typeof node !== 'object' || node === null) {
    return []
  }
  if ('pane' in node) {
    return [typeof node.pane === 'string' ? node.pane : null]
  }
  return [
    ...('first' in node ? paneTerminals(node.first) : []),
    ...('second' in node ? paneTerminals(node.second) : [])
  ]
}

function windowView(view: Record<string, unknown>, worktreeIds: string[]): PhoneLayoutView {
  const result: PhoneLayoutView = {}
  for (const worktreeId of worktreeIds) {
    const tabIds = Object.keys(view)
      .filter((key) => key.startsWith(`${worktreeId} group `) && key.endsWith(' tabs'))
      .flatMap((key) => (Array.isArray(view[key]) ? view[key].map(String) : []))
    const panes = tabIds.flatMap((tabId) => {
      const terminal = `${worktreeId} terminal ${tabId}`
      if (!(`${terminal} panes` in view)) {
        return []
      }
      const title = String(view[`${terminal} phone and CLI title`])
      const terminals = paneTerminals(view[`${terminal} panes`])
      return terminals.length === 0
        ? [`${tabId} (no layout yet) ${title}`]
        : terminals.map((ptyId) => `${tabId} ${ptyId ?? '-'} ${title}`)
    })
    const active = view[`${worktreeId} active terminal`]
    const groups = Object.keys(view)
      .filter((key) => key.startsWith(`${worktreeId} group `) && key.endsWith(' tabs'))
      .map((key) => {
        const groupActive = view[key.replace(/ tabs$/, ' active tab')]
        return {
          tabs: Array.isArray(view[key]) ? view[key].map(String) : [],
          active: typeof groupActive === 'string' ? groupActive : null
        }
      })
    result[worktreeId] = { panes, active: typeof active === 'string' ? active : null, groups }
  }
  return result
}

/** The slices main's first frames give the window for a stored partition of this machine. */
function startupFrameSlices(stored: WorkspaceSessionState): LayoutFrameSlices {
  const { layout, facts, desktopView } = loadWorkspaceLayoutWithoutReport(
    LOCAL_EXECUTION_HOST_ID,
    sweptAtStartup(LOCAL_EXECUTION_HOST_ID, stored),
    nameBasedLoadContext()
  )
  return buildLayoutFrameSlices({
    layouts: Object.fromEntries(
      Object.entries(layout.workspaces).map(([key, workspace]) => [
        key,
        publishWorkspaceLayout(workspace, LOCAL_EXECUTION_HOST_ID)
      ])
    ),
    facts,
    view: desktopView
  })
}

const { B, C, D } = HEADLESS_PHONE_WORKTREES
const onlyTab = (tab: string, pane: string, active: string | null = tab) => ({
  panes: [pane],
  active,
  groups: [{ tabs: [tab], active: tab }]
})
const labelledTab = onlyTab('tab-e', 'tab-e pty-e vim')
const boundLayoutlessRow = onlyTab('tab-old', 'tab-old pty-old Terminal 1', null)

/** Where main's frames show a worktree unlike the fixture's restore from disk, by case name. */
const SHOWN_BY_FRAMES: Record<string, PhoneLayoutView> = {
  'duplicate in one worktree, with a tombstone, a label and a layoutless row in others': {
    // Main retires the pane a legacy surface tombstone names.
    [B]: onlyTab('tab-c', 'tab-c pty-c Terminal 1'),
    [C]: labelledTab,
    [D]: boundLayoutlessRow
  },
  'tab-bar row whose stale row terminal is another tab’s pane': {
    [C]: labelledTab,
    [D]: boundLayoutlessRow
  },
  'one terminal in tab-bar tabs of two worktrees': {
    // Main leaves a terminal in one pane only.
    [B]: onlyTab('tab-b', 'tab-b - Terminal 1')
  }
}

it.each(HEADLESS_PHONE_LAYOUT_CASES)('window at startup: $name', async (scenario) => {
  const restored = await bootWindowFromPartitions(createTestStore(), [
    { hostId: LOCAL_EXECUTION_HOST_ID, session: scenario.build() }
  ])
  const shown = projectStartupWindowView({ ...restored, ...startupFrameSlices(scenario.build()) })
  expect(windowView(shown, Object.keys(scenario.desktop))).toEqual({
    ...scenario.desktop,
    ...SHOWN_BY_FRAMES[scenario.name]
  })
})
