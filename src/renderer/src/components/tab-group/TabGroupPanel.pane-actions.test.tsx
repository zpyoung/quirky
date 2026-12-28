// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const state = {
    activeWorktreeId: 'wt-a',
    rightSidebarOpen: true,
    sidebarOpen: true,
    groupsByWorktree: {}
  }
  const useAppStore = (selector: (current: typeof state) => unknown): unknown => selector(state)
  useAppStore.getState = () => state
  return { useAppStore }
})
vi.mock('@/store', () => ({ useAppStore: mocks.useAppStore }))
vi.mock('../../store', () => ({ useAppStore: mocks.useAppStore }))
vi.mock('../tab-bar/TabBar', () => ({
  default: (props: { fixedLeadingTab?: React.ReactNode }) => <>{props.fixedLeadingTab}</>
}))
vi.mock('../tab-bar/TabBarQuickCommandsButton', () => ({
  TabBarQuickCommandsButton: () => null
}))
vi.mock('@/lib/pane-manager/client-hosted-browser-row-state', () => ({
  useClientHostedBrowserRows: () => []
}))
vi.mock('./useTabGroupWorkspaceModel', () => ({
  useTabGroupWorkspaceModel: () => ({
    activeTab: { id: 'tab-1', entityId: 'term-1', contentType: 'terminal' },
    agentSessionItems: [],
    browserItems: [],
    commands: { focusGroup: () => undefined, closeGroup: () => undefined },
    editorItems: [],
    tabBarOrder: [],
    terminalTabs: [],
    groupTabs: [],
    expandedPaneByTabId: {}
  })
}))

import { TooltipProvider } from '@/components/ui/tooltip'
import TabGroupPanel from './TabGroupPanel'
import {
  WorkspacePaneProjectionContext,
  type WorkspacePaneProjection
} from './workspace-pane-projection'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'

function panel(isFocused: boolean): React.JSX.Element {
  return (
    <TooltipProvider>
      <TabGroupPanel
        groupId="group-a"
        worktreeId="wt-a"
        isVisible
        isFocused={isFocused}
        hasSplitGroups
        touchesLeftEdge={false}
        touchesRightEdge={false}
        reserveClosedExplorerToggleSpace={false}
        reserveCollapsedSidebarHeaderSpace={false}
      />
    </TooltipProvider>
  )
}

afterEach(cleanup)

describe('TabGroupPanel Pane Actions menu', () => {
  it('closes without restoring focus to the old group', async () => {
    const view = render(panel(true))
    const trigger = view.getByRole('button', { name: 'Pane Actions' })
    act(() => {
      fireEvent.pointerDown(trigger, {
        button: 0,
        ctrlKey: false,
        pointerType: 'mouse'
      })
    })
    expect(view.queryByRole('menuitem', { name: 'Close split pane' })).not.toBeNull()

    await act(async () => {
      view.rerender(panel(false))
      // Radix restores trigger focus on the next task after its focus scope unmounts.
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(view.queryByRole('menuitem', { name: 'Close split pane' })).toBeNull()
    expect(document.activeElement).not.toBe(trigger)

    view.rerender(panel(true))
    expect(view.queryByRole('menuitem', { name: 'Close split pane' })).toBeNull()
  })
})

describe('fixed Avatar strip chrome', () => {
  it('keeps Avatar non-closable and non-draggable while exposing its real selection', () => {
    const selectAvatar = vi.fn()
    const projection: WorkspacePaneProjection = {
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      avatarGroupId: 'original',
      avatarSelected: true,
      toolsEnabled: true,
      visibleToolGroupIds: new Set(),
      selectAvatar
    }
    const surface = (value: WorkspacePaneProjection) => (
      <WorkspacePaneProjectionContext.Provider value={value}>
        <TabGroupPanel
          groupId="original"
          worktreeId={FLOATING_TERMINAL_WORKTREE_ID}
          isVisible
          isFocused
          hasSplitGroups
          touchesLeftEdge
          touchesRightEdge
          reserveClosedExplorerToggleSpace={false}
          reserveCollapsedSidebarHeaderSpace={false}
        />
      </WorkspacePaneProjectionContext.Provider>
    )
    const view = render(surface(projection))
    const tab = view.getByRole('tab', { name: 'Avatar' })
    expect(tab.getAttribute('data-testid')).toBe('avatar-workspace-tab')
    expect(tab.getAttribute('aria-selected')).toBe('true')
    expect(tab.hasAttribute('draggable')).toBe(false)
    expect(tab.querySelector('button')).toBeNull()
    expect(view.queryByRole('button', { name: 'Pane Actions' })).toBeNull()
    view.rerender(surface({ ...projection, avatarSelected: false }))
    expect(tab.getAttribute('aria-selected')).toBe('false')
    fireEvent.click(tab)
    expect(selectAvatar).toHaveBeenCalledOnce()
  })
})
