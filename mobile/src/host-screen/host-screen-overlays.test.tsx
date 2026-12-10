import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active' },
  Linking: { openURL: vi.fn() },
  Platform: { OS: 'ios', select: (options: { ios?: unknown }) => options.ios },
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: 'Text',
  View: 'View'
}))
vi.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'when-unlocked' }))
vi.mock('lucide-react-native', () => ({
  Archive: 'Archive',
  ArchiveRestore: 'ArchiveRestore',
  List: 'List',
  Moon: 'Moon',
  Pencil: 'Pencil',
  Pin: 'Pin',
  PinOff: 'PinOff'
}))
vi.mock('../agent-history/worktree-navigation-actions', () => ({
  buildWorktreeNavigationActions: () => []
}))
vi.mock('../components/ActionSheetModal', () => ({ ActionSheetContent: 'ActionSheetContent' }))
vi.mock('../components/BottomDrawer', () => ({ BottomDrawer: 'BottomDrawer' }))
vi.mock('../components/ConfirmModal', () => ({ ConfirmModal: 'ConfirmModal' }))
vi.mock('../components/TextInputModal', () => ({ TextInputModal: 'TextInputModal' }))
vi.mock('../components/NewWorktreeModalController', () => ({
  NewWorktreeModalController: 'NewWorktreeModalController'
}))
vi.mock('./workspace-options-sheet', () => ({ WorkspaceOptionsSheet: 'WorkspaceOptionsSheet' }))
vi.mock('./workspace-details-sheet', () => ({ WorkspaceDetailsSheet: 'WorkspaceDetailsSheet' }))
vi.mock('./MobileWorkspaceItemsPage', () => ({
  MobileWorkspaceItemsPage: 'MobileWorkspaceItemsPage'
}))

import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../src/shared/mobile-desktop-relay-contract'
import { FakeSession } from '../transport/rpc-session-test-fake'
import type { Worktree } from '../worktree/workspace-list-types'
import type { HostScreenController } from './use-host-screen-controller'
import { INITIAL_MOBILE_VIEW } from '../worktree/workspace-view-settings'
import { HostScreenOverlays } from './host-screen-overlays'

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

/** The long-press sheet for `row`. */
async function renderSheet(
  row: Partial<Worktree>,
  actions: Partial<HostScreenController['actions']> = {}
) {
  const controller = {
    actions,
    catalog: {},
    client: new FakeSession('connected'),
    connState: 'connected',
    existingWorktreePaths: [],
    hostCapabilities: [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY],
    hostId: 'host-1',
    settings: {},
    showNewWorktree: false,
    state: {
      actionTarget: { worktreeId: 'wt', repo: 'quirky', branch: 'main', ...row },
      confirmDelete: null,
      setActionTarget: vi.fn(),
      view: INITIAL_MOBILE_VIEW,
      hostLabelById: new Map(),
      pinnedIds: new Set()
    }
  }
  await act(async () => {
    renderer = create(
      createElement(HostScreenOverlays, {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the action sheet reads only these members; the drawers and pickers that read the rest are mocked.
        controller: controller as unknown as Parameters<typeof HostScreenOverlays>[0]['controller']
      })
    )
  })
  return {
    sheet: renderer!.root.find((node) => String(node.type) === 'ActionSheetContent'),
    details: renderer!.root.find((node) => String(node.type) === 'WorkspaceDetailsSheet')
  }
}

/** The long-press sheet's action labels for `row`. */
async function actionLabels(row: Partial<Worktree>): Promise<string[]> {
  const { sheet } = await renderSheet(row)
  return sheet.props.actions.map((action: { label: string }) => action.label)
}

describe('the workspace long-press sheet', () => {
  it("offers Sleep for the desktop's own workspace", async () => {
    expect(await actionLabels({})).toContain('Sleep')
  })

  it("keeps Delete disabled on a primary checkout with the desktop's reason", async () => {
    const { sheet } = await renderSheet({ isMainWorktree: true })
    const remove = sheet.props.actions.find(
      (action: { label: string }) => action.label === 'Delete'
    )
    expect(remove).toMatchObject({
      disabled: true,
      hint: "Primary worktree — can't be deleted. Remove the project instead."
    })
  })

  it('marks Pin with the pin icon, and Unpin with the crossed-out one', async () => {
    const icon = async (row: Partial<Worktree>, label: string) =>
      (await renderSheet(row)).sheet.props.actions.find(
        (action: { label: string }) => action.label === label
      ).icon
    expect(await icon({}, 'Pin')).toBe('Pin')
    act(() => renderer?.unmount())
    expect(await icon({ isPinned: true }, 'Unpin')).toBe('PinOff')
  })

  it('offers Archive, and Unarchive for an archived row, with the matching icon', async () => {
    const find = async (row: Partial<Worktree>, label: string) =>
      (await renderSheet(row)).sheet.props.actions.find(
        (action: { label: string }) => action.label === label
      )
    expect((await find({}, 'Archive')).icon).toBe('Archive')
    act(() => renderer?.unmount())
    expect((await find({ isArchived: true }, 'Unarchive')).icon).toBe('ArchiveRestore')
  })

  it('archives the pressed row', async () => {
    const toggleArchive = vi.fn()
    const { sheet } = await renderSheet({}, { toggleArchive })
    const archive = sheet.props.actions.find(
      (action: { label: string }) => action.label === 'Archive'
    )
    archive.onPress()
    expect(toggleArchive).toHaveBeenCalledWith(expect.objectContaining({ worktreeId: 'wt' }))
  })

  it("shows the workspace's details above its actions", async () => {
    const { details } = await renderSheet({ comment: 'Check iPad' })
    expect(details.props.row).toMatchObject({ worktreeId: 'wt', comment: 'Check iPad' })
  })
})
