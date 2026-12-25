import { createElement } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    Platform: { OS: 'android' }
  })
)
vi.mock('../navigation/use-back-claim', () => ({ useBackClaim: () => {} }))
vi.mock('../platform/use-reduced-motion', () => ({ useReducedMotionEnabled: () => false }))
// The slide settles at once, so a back press unmounts the page in the same act.
vi.mock('react-native-reanimated', () => ({
  default: { View: 'AnimatedView' },
  runOnJS:
    <Args extends unknown[]>(fn: (...args: Args) => void) =>
    (...args: Args) =>
      fn(...args),
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: number) => ({ value }),
  withTiming: (to: number, _config: unknown, done?: (finished: boolean) => void) => {
    done?.(true)
    return to
  }
}))
vi.mock('../components/BottomDrawer', () => ({ BottomDrawer: 'BottomDrawer' }))
vi.mock('../components/MobileSearchField', () => ({ MobileSearchField: 'MobileSearchField' }))

import { NO_WORKSPACE_ROW_FILTERS } from '../../../src/shared/workspace-view/workspace-row-filters'
import type { SavedWorkspaceView } from '../../../src/shared/workspace-view/workspace-view-ui'
import { mountTree } from '../test-support/mounted-react'
import { INITIAL_MOBILE_VIEW, type MobileViewState } from '../worktree/workspace-view-settings'
import { PHONE_AUTO_CARD_LAYOUT_NOTE } from '../worktree/workspace-options-copy'
import type { ViewSaveRequest } from '../worktree/workspace-view-saving'
import { WorkspaceOptionsSheet } from './workspace-options-sheet'

let renderer: ReactTestRenderer

type SheetOptions = {
  newCardStyle: boolean
  hideSleeping: boolean
  hasFolderRow?: boolean
  savedViews?: SavedWorkspaceView[]
  hiddenBuiltinViews?: string[]
  activeViewId?: string
  view?: Partial<MobileViewState>
  autoCardLayout?: boolean
  cardLayoutError?: string
  saveView?: (request: ViewSaveRequest) => Promise<string | null>
}

function buildController(options: SheetOptions) {
  const settings = {
    autoCardLayout: options.autoCardLayout ?? false,
    cardLayoutError: options.cardLayoutError ?? null,
    clearFilters: vi.fn(),
    handleGroupChange: vi.fn(),
    handleSortChange: vi.fn(),
    setAgentActivityDisplayMode: vi.fn(),
    setCardLayout: vi.fn(),
    setFilter: vi.fn(),
    setProjectOrderBy: vi.fn(),
    switchView: vi.fn(),
    toggleCardProperty: vi.fn(),
    toggleRepoFilter: vi.fn(),
    canSaveViews: options.saveView !== undefined,
    saveView: options.saveView,
    pendingViewChanges: { pending: [], stale: false }
  }
  const controller = {
    activeFilterCount: 0,
    projectOrderBy: 'manual',
    needsYouCount: 3,
    displayWorktrees: [],
    sectionsResult: {
      uniqueRepos: [
        { key: 'r1', id: 'r1', name: 'quirky', color: '#fff' },
        { key: 'r2', id: 'r2', name: 'docs', color: '#000' }
      ]
    },
    settings,
    state: {
      view: {
        ...INITIAL_MOBILE_VIEW,
        filters: { ...NO_WORKSPACE_ROW_FILTERS, hideSleepingWorkspaces: options.hideSleeping },
        groupBy: 'repo',
        sortBy: 'smart',
        sharesOtherClientFilter: true,
        savedViews: options.savedViews ?? [],
        hiddenBuiltinViews: options.hiddenBuiltinViews ?? [],
        activeViewId: options.activeViewId ?? 'all',
        newCardStyle: options.newCardStyle,
        ...options.view
      },
      hostLabelById: new Map([['ssh:box', 'Box']]),
      hostPlatform: null,
      repoHostIdByRepoId: new Map([['r2', 'ssh:box']]),
      setShowWorkspaceOptions: vi.fn(),
      showWorkspaceOptions: true,
      worktrees: options.hasFolderRow ? [{ workspaceKind: 'folder-workspace' }] : []
    }
  }
  return { controller, settings }
}

function sheetElement(controller: ReturnType<typeof buildController>['controller']) {
  return createElement(WorkspaceOptionsSheet, {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sheet reads only these members.
    controller: controller as unknown as Parameters<typeof WorkspaceOptionsSheet>[0]['controller']
  })
}

function render(options: SheetOptions) {
  const { controller, settings } = buildController(options)
  renderer = mountTree(sheetElement(controller))
  return settings
}

const rerender = (options: SheetOptions) =>
  act(() => renderer.update(sheetElement(buildController(options).controller)))

const texts = () =>
  renderer.root
    .findAll((node) => String(node.type) === 'Text')
    .map((node) => node.props.children)
    .filter((child): child is string => typeof child === 'string')

/** Taps the control whose accessibility label is `label`. */
const press = (label: string) => {
  act(() => {
    renderer.root
      .find((node) => String(node.type) === 'Pressable' && node.props.accessibilityLabel === label)
      .props.onPress()
  })
}

const back = () => press('Back to Workspace options')

/** Flips the filter switch whose accessibility label is `label`. */
const flip = (label: string, value: boolean) => {
  act(() => {
    renderer.root
      .find((node) => String(node.type) === 'Switch' && node.props.accessibilityLabel === label)
      .props.onValueChange(value)
  })
}

describe('the phone Workspace options sheet', () => {
  it('shows the classic card options as rows with their values, and filters as switches', () => {
    render({ newCardStyle: false, hideSleeping: true })
    const shown = texts()
    for (const label of [
      'Show',
      'Hosts',
      'All hosts',
      'Projects',
      'All projects',
      'Group by',
      'Project',
      'Sort by',
      'Agent Activity',
      'Project order',
      'Card layout',
      'Detailed',
      'Show properties',
      'Filters',
      'Hide sleeping',
      'Except default branch',
      'Hide detached HEAD'
    ]) {
      expect(shown).toContain(label)
    }
    expect(shown).not.toContain('Card display')
    expect(shown).not.toContain('Hide other-client workspaces')
    // The choices themselves live on each option's page.
    expect(shown).not.toContain('Agent activity layout')
  })

  it('lists All, Attention with its count and the saved views, and switches on a tap', () => {
    const savedView: SavedWorkspaceView = {
      id: 'v1',
      name: 'Release 2.4',
      starred: true,
      filters: { ...NO_WORKSPACE_ROW_FILTERS, tags: ['release'] },
      groupBy: 'tag',
      sortBy: 'recent',
      createdAt: 1
    }
    const settings = render({
      newCardStyle: false,
      hideSleeping: false,
      savedViews: [savedView]
    })
    const shown = texts()
    for (const label of ['Views', 'All', 'Attention', '3', 'Release 2.4']) {
      expect(shown).toContain(label)
    }
    press('Release 2.4')
    expect(settings.switchView).toHaveBeenCalledWith('v1')
    press('Attention')
    expect(settings.switchView).toHaveBeenCalledWith('needs-you')
  })

  it('leaves out Needs you when the desktop hides it, and the section when no view is left', () => {
    render({ newCardStyle: false, hideSleeping: false, hiddenBuiltinViews: ['needs-you'] })
    expect(texts()).not.toContain('Views')
  })

  describe('saving a view', () => {
    const release: SavedWorkspaceView = {
      id: 'v1',
      name: 'Release 2.4',
      starred: true,
      filters: { ...NO_WORKSPACE_ROW_FILTERS, tags: ['release'] },
      groupBy: 'repo',
      sortBy: 'smart',
      createdAt: 1
    }
    const base = { newCardStyle: false, hideSleeping: false }
    const pressAsync = async (label: string) => {
      await act(async () => press(label))
    }
    const type = (value: string) =>
      act(() => {
        renderer.root
          .find(
            (node) =>
              String(node.type) === 'TextInput' && node.props.accessibilityLabel === 'View name'
          )
          .props.onChangeText(value)
      })

    it('names a new view, keeps the name through a failure and repeats the same view', async () => {
      const replies = ['Reconnect to save this view.', null]
      const saveView = vi.fn(async (_request: ViewSaveRequest) => replies.shift() ?? null)
      render({ ...base, saveView })
      press('Save as new view')
      await pressAsync('Save view')
      expect(saveView).not.toHaveBeenCalled()

      type('Mine')
      flip('Show as a tab', false)
      await pressAsync('Save view')
      expect(texts()).toContain('Reconnect to save this view.')
      await pressAsync('Save view')

      const [first, second] = saveView.mock.calls.map(([request]) => request)
      expect(first).toMatchObject({ kind: 'new', name: 'Mine', starred: false })
      expect(second).toEqual(first)
      expect(texts()).not.toContain('Show as a tab')
    })

    it('offers to save or revert only the changes made to the open view', async () => {
      const saveView = vi.fn(async (_request: ViewSaveRequest) => null)
      const open = { savedViews: [release], activeViewId: 'v1', saveView }
      render({ ...base, ...open, view: { filters: release.filters } })
      expect(texts()).not.toContain('Save changes to Release 2.4')

      const settings = render({
        ...base,
        ...open,
        view: { filters: release.filters, sortBy: 'name' }
      })
      press('Release 2.4')
      expect(settings.switchView).not.toHaveBeenCalled()
      await pressAsync('Save changes to Release 2.4')
      expect(saveView).toHaveBeenCalledWith({ kind: 'changes' })
      press('Revert changes')
      expect(settings.switchView).toHaveBeenCalledWith('v1')
    })

    it('drops the failure of a save once the desktop turns out to hold it', async () => {
      const failure = 'Could not confirm the save. Try again.'
      const open = { savedViews: [release], activeViewId: 'v1', saveView: async () => failure }
      render({ ...base, ...open, view: { filters: release.filters, sortBy: 'name' } })
      await pressAsync('Save changes to Release 2.4')
      expect(texts()).toContain(failure)
      rerender({
        ...base,
        ...open,
        savedViews: [{ ...release, sortBy: 'name' }],
        view: { filters: release.filters, sortBy: 'name' }
      })
      expect(texts()).not.toContain(failure)
    })

    it('saves nothing from Attention, or to a desktop without saved views', () => {
      render({ ...base, activeViewId: 'needs-you', saveView: async () => null })
      expect(texts()).not.toContain('Save as new view')
      render(base)
      expect(texts()).not.toContain('Save as new view')
    })
  })

  it('swaps in Card display for the new card style and drops the exemption when nothing sleeps', () => {
    render({ newCardStyle: true, hideSleeping: false })
    const shown = texts()
    expect(shown).toContain('Card display')
    expect(shown).not.toContain('Card layout')
    expect(shown).not.toContain('Show properties')
    expect(shown).not.toContain('Except default branch')
    press('Card display')
    expect(texts()).toContain('Quirky CLI')
    expect(texts()).toContain('Branch name')
    expect(texts()).not.toContain('Ports')
  })

  it('names the branch choice for folder paths too once the desktop has folder workspaces', () => {
    render({ newCardStyle: true, hideSleeping: false, hasFolderRow: true })
    press('Card display')
    expect(texts()).toContain('Branch / folder path')
  })

  it('opens an option page from its row, stays there after a pick, and goes back', () => {
    const settings = render({ newCardStyle: false, hideSleeping: false })
    press('Sort by, Agent Activity')
    expect(texts()).toContain('Agents that need attention, then most recent activity.')
    press('Recent')
    expect(settings.handleSortChange).toHaveBeenCalledWith('recent')
    expect(texts()).toContain('Name')
    back()
    expect(texts()).toContain('Filters')
  })

  it("offers this phone's own Auto card layout and shows it over the shared one", () => {
    const off = render({ newCardStyle: false, hideSleeping: false })
    press('Card layout, Detailed')
    press('Auto')
    expect(off.setCardLayout).toHaveBeenCalledWith('auto')

    render({
      newCardStyle: false,
      hideSleeping: false,
      autoCardLayout: true,
      view: { compactWorktreeCards: true }
    })
    // Its expanded cards show the properties a shared Compact layout keeps for the hover card.
    expect(texts()).not.toContain('Hover')
    press('Card layout, Auto')
    expect(texts()).toContain(PHONE_AUTO_CARD_LAYOUT_NOTE)
  })

  it('says on the Card layout page that the choice did not stick', () => {
    render({ newCardStyle: false, hideSleeping: false, cardLayoutError: 'Not saved' })
    expect(texts()).not.toContain('Not saved')
    press('Card layout, Detailed')
    expect(texts()).toContain('Not saved')
  })

  it('writes each control to the shared value it names', () => {
    const settings = render({ newCardStyle: false, hideSleeping: false })
    flip('Hide CLI-created', true)
    expect(settings.setFilter).toHaveBeenCalledWith('hideCliCreatedWorkspaces', true)
    press('PR')
    expect(settings.handleGroupChange).toHaveBeenCalledWith('pr-status')
    press('Card layout, Detailed')
    press('Compact')
    expect(settings.setCardLayout).toHaveBeenCalledWith('compact')
    back()
    press('Project order, Manual')
    press('Recent')
    expect(settings.setProjectOrderBy).toHaveBeenCalledWith('recent')
    back()
    press('Hosts, All hosts')
    press('Box')
    expect(settings.setFilter).toHaveBeenCalledWith('visibleHostIds', ['ssh:box'])
    back()
    press('Projects, All projects')
    press('docs')
    expect(settings.toggleRepoFilter).toHaveBeenCalledWith('r2')
    back()
    press('Show properties, 9')
    // Ports is the desktop's own; the phone leaves it out.
    expect(texts()).not.toContain('Ports')
    press('Automation')
    expect(settings.toggleCardProperty).toHaveBeenCalledWith('automation')
    expect(settings.toggleCardProperty).not.toHaveBeenCalledWith('ports')
    press('Full list')
    expect(settings.setAgentActivityDisplayMode).toHaveBeenCalledWith('full')
  })
})
