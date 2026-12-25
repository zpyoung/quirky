/**
 * @vitest-environment happy-dom
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Worktree } from '../../../../shared/worktree/types'
import { folderWorkspaceToWorktree } from '../../../../shared/folder-workspace-worktree'
import { TooltipProvider } from '@/components/ui/tooltip'
import WorktreeContextMenu from './WorktreeContextMenu'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const state = {
  repos: [],
  unifiedTabsByWorktree: {},
  updateWorktreeMeta: vi.fn(),
  setWorktreesPinnedAndReveal: vi.fn(),
  workspaceStatuses: [],
  openModal: vi.fn(),
  projectGroups: [],
  createProjectGroup: vi.fn(),
  moveProjectToGroup: vi.fn(),
  deleteStateByWorktreeId: {},
  worktreeLineageById: {},
  workspaceLineageByChildKey: {},
  updateWorktreeLineage: vi.fn(),
  tabsByWorktree: {},
  ptyIdsByTabId: {},
  browserTabsByWorktree: {},
  keybindings: {},
  settings: { activeRuntimeEnvironmentId: null, openInApplications: [] },
  openSettingsPage: vi.fn(),
  openSettingsTarget: vi.fn()
}

vi.mock('@/store', () => ({
  useAppStore: Object.assign((selector: (s: typeof state) => unknown) => selector(state), {
    getState: () => state
  })
}))

vi.mock('@/store/selectors', () => ({
  useAllWorktrees: () => [],
  useRepoById: (repoId?: string) =>
    repoId ? { id: repoId, name: repoId, displayName: repoId, projectGroupId: null } : undefined,
  useRepoMap: () => new Map(),
  useWorktreeMap: () => new Map()
}))

vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string) => fallback,
  i18n: { language: 'en', on: () => {}, off: () => {} }
}))

vi.mock('./ProjectGroupNameDialog', () => ({ ProjectGroupNameDialog: () => null }))
vi.mock('./WorktreeParentPickerPopover', () => ({ WorktreeParentPickerPopover: () => null }))

const openInMenu = vi.hoisted(() => vi.fn(() => null))
vi.mock('./WorktreeOpenInMenu', () => ({ WorktreeOpenInSubMenu: openInMenu }))

const writeClipboardText = vi.fn()
const mounted: { container: HTMLDivElement; root: Root }[] = []

beforeEach(() => {
  writeClipboardText.mockReset()
  openInMenu.mockClear()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { ui: { writeClipboardText } }
  })
})

afterEach(() => {
  for (const { root, container } of mounted) {
    act(() => root.unmount())
    container.remove()
  }
  mounted.length = 0
})

function worktreeFixture(overrides: Partial<Worktree> = {}): Worktree {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the menu reads only the fields set here.
  return {
    id: 'repo::wt-1',
    repoId: 'repo',
    displayName: 'Fix authentication race',
    branch: 'refs/heads/feature/auth-race',
    path: '/path/to/wt-1',
    isMainWorktree: false,
    ...overrides
  } as Worktree
}

function openMenu(worktree: Worktree): void {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mounted.push({ container, root })
  act(() => {
    root.render(
      <TooltipProvider>
        <WorktreeContextMenu worktree={worktree}>
          <div>Card</div>
        </WorktreeContextMenu>
      </TooltipProvider>
    )
  })
  const scope = container.querySelector('[data-worktree-context-menu-scope]')
  act(() => {
    scope?.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
    )
  })
}

function getMenuItem(label: string): HTMLElement {
  const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
    (element) => element.textContent === label
  )
  if (!item) {
    throw new Error(`Missing menu item "${label}"`)
  }
  return item
}

async function copyWorktreeName(): Promise<void> {
  const copy = getMenuItem('Copy')
  await act(async () => {
    copy.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowRight' }))
  })
  const item = getMenuItem('Copy Worktree Name')
  // Why: the menu swallows clicks until a primary pointerdown proves they aren't the opening right-click.
  act(() => {
    item.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    item.click()
  })
}

describe('WorktreeContextMenu Copy Worktree Name', () => {
  it('passes an inactive row owner even before that row reaches the catalog', () => {
    openMenu(worktreeFixture({ hostId: 'runtime:remote-owner' }))

    expect(openInMenu).toHaveBeenCalledWith(
      expect.objectContaining({ runtimeEnvironmentId: 'remote-owner' }),
      undefined
    )
  })

  it('copies the workspace display name', async () => {
    openMenu(worktreeFixture())

    await copyWorktreeName()

    expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith('Fix authentication race')
  })

  it('falls back like every other name read when the custom name is blank', async () => {
    openMenu(worktreeFixture({ displayName: '' }))

    await copyWorktreeName()

    expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith('feature/auth-race')
  })

  it.each([
    ['its name', 'Refund fix', 'Refund fix'],
    ['the folder name when its name is blank', '', 'platform']
  ])('copies a non-git folder workspace by %s', async (_case, name, expected) => {
    openMenu(
      folderWorkspaceToWorktree({
        id: 'folder-1',
        projectGroupId: 'group-1',
        name,
        folderPath: '/workspace/platform',
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 0,
        createdAt: 0,
        updatedAt: 0
      })
    )

    await copyWorktreeName()

    expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith(expected)
  })
})

describe('focus after the menu closes', () => {
  const settled = () =>
    act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 10)
      })
    })
  const sidebarOfMenu = () => {
    const sidebar = mounted[0].container
    sidebar.dataset.worktreeSidebar = ''
    sidebar.tabIndex = -1
    return sidebar
  }

  it('goes back to the sidebar when nothing else has it', async () => {
    openMenu(worktreeFixture())
    const sidebar = sidebarOfMenu()

    act(() => {
      getMenuItem('Copy').dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' })
      )
    })
    await settled()

    expect(document.activeElement).toBe(sidebar)
  })

  it('stays with what the chosen item opened', async () => {
    openMenu(worktreeFixture())
    sidebarOfMenu()
    const opened = document.createElement('input')
    document.body.append(opened)

    await copyWorktreeName()
    opened.focus()
    await settled()

    expect(document.querySelector('[role="menu"]')).toBeNull()
    expect(document.activeElement).toBe(opened)
    opened.remove()
  })
})
