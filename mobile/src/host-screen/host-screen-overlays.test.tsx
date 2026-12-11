import { createHash } from 'node:crypto'
import { createElement, useEffect } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active' },
  Linking: { openURL: vi.fn() },
  Platform: { OS: 'ios', select: (options: { ios?: unknown }) => options.ios },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: 'Text',
  View: 'View'
}))
vi.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'when-unlocked' }))
vi.mock('expo-router', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
vi.mock('../storage/preferences', () => ({ savePinnedIds: async () => {} }))
vi.mock('../transport/host-removal-lifecycle', () => ({ removeHostAndCloseClient: async () => {} }))
vi.mock('../host-route-exit', () => ({ leaveHostRoute: () => {} }))
vi.mock('lucide-react-native', () => ({
  Archive: 'Archive',
  ArchiveRestore: 'ArchiveRestore',
  Bell: 'Bell',
  BellOff: 'BellOff',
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

import { useRouter } from 'expo-router'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../src/shared/mobile-desktop-relay-contract'
import { FakeSession } from '../transport/rpc-session-test-fake'
import type { RpcResponse } from '../transport/types'
import type { Worktree } from '../worktree/workspace-list-types'
import type { HostScreenController } from './use-host-screen-controller'
import { INITIAL_MOBILE_VIEW } from '../worktree/workspace-view-settings'
import { HostScreenOverlays } from './host-screen-overlays'
import { useHostScreenState } from './use-host-screen-state'
import { useHostWorktreeActions } from './use-host-worktree-actions'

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
    actions: { ownerForRow: () => ({ executionHost: undefined }), ...actions },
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

const removalRow: Worktree = {
  worktreeId: 'wt',
  repoId: 'repo',
  repo: 'quirky',
  branch: 'topic',
  displayName: 'Topic',
  path: '/repos/quirky',
  liveTerminalCount: 0,
  hasAttachedPty: false,
  unread: false,
  isPinned: false,
  linkedPR: null
}
const archiveParams = {
  worktree: `id:${removalRow.worktreeId}`,
  runHooks: true,
  approvedArchiveHash: 'archive-hash'
}
const firstToken = '10000000-0000-4000-8000-000000000000'
const secondToken = '20000000-0000-4000-8000-000000000000'

function dirtyReply(dirtyStatus: string, confirmationToken?: string): RpcResponse {
  return {
    id: 'remove',
    ok: false,
    error: {
      code: 'conflict',
      message: 'Worktree has uncommitted changes.',
      data: {
        reason: 'worktree_removal_dirty',
        next: [],
        dirtyStatus,
        ...(confirmationToken ? { confirmationToken } : {})
      }
    }
  }
}

function removalClient(...replies: (RpcResponse | Promise<RpcResponse>)[]) {
  const client = new FakeSession('connected')
  client.sendRequest.mockImplementation(async (method) => {
    if (method === 'repo.hooks') {
      return {
        id: 'hooks',
        ok: true,
        result: { archiveReview: { kind: 'git', script: 'echo archive', hash: 'archive-hash' } }
      }
    }
    const reply = method === 'worktree.rm' && replies.shift()
    if (!reply) {
      throw new Error(`Unexpected request: ${method}`)
    }
    return reply
  })
  return client
}

const removalRequests = (client: FakeSession) =>
  client.sendRequest.mock.calls.flatMap(([method, params]) =>
    method === 'worktree.rm' ? [params] : []
  )

async function renderRemoval(initialClient: FakeSession, row = removalRow) {
  let actionError = ''
  const hostCapabilities = [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY]
  const connState = 'connected'
  const hostId = 'host-1'
  function Probe({ client }: { client: FakeSession }) {
    const state = useHostScreenState(undefined, undefined)
    const { setActionTarget } = state
    useEffect(() => setActionTarget(row), [row, setActionTarget])
    const actions = useHostWorktreeActions({
      client,
      connState,
      embedded: false,
      fetchWorktrees: async () => {},
      forgetHostClient: () => {},
      hostId,
      hostCapabilities,
      pathname: '/h/host-1',
      router: useRouter(),
      state
    })
    actionError = state.actionError
    const controller = {
      actions,
      catalog: {},
      client,
      connState,
      existingWorktreePaths: [],
      hostCapabilities,
      hostId,
      showNewWorktree: false,
      state
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the overlay receives the actual state and actions; mocked sibling screens don't read the remaining controller members.
    return <HostScreenOverlays controller={controller as unknown as HostScreenController} />
  }
  await act(async () => {
    renderer = create(<Probe client={initialClient} />)
  })
  const root = renderer!.root
  const sheet = root.find((node) => String(node.type) === 'ActionSheetContent')
  const deleteAction = sheet.props.actions.find(
    (action: { label: string }) =>
      action.label === (row.workspaceKind === 'folder-workspace' ? 'Remove workspace' : 'Delete')
  )
  await act(async () => deleteAction.onPress())

  const button = (label: string) =>
    root.findAll(
      (node) =>
        String(node.type) === 'Pressable' &&
        node.findAll((child) => {
          if (String(child.type) !== 'Text') {
            return false
          }
          const { children } = child.props
          return (Array.isArray(children) ? children.join('') : children) === label
        }).length > 0
    )[0]
  return {
    button,
    async press(label: string) {
      const target = button(label)
      if (!target || target.props.disabled) {
        throw new Error(`Could not press ${label}`)
      }
      await act(async () => target.props.onPress())
    },
    isOpen: () => root.findAll((node) => String(node.type) === 'BottomDrawer')[0]?.props.visible,
    text: (value: string) =>
      root.findAll((node) => String(node.type) === 'Text' && node.props.children === value)[0],
    actionError: () => actionError,
    async setClient(client: FakeSession) {
      await act(async () => renderer!.update(<Probe client={client} />))
    }
  }
}

function deferredRemovalReply() {
  let resolve!: (reply: RpcResponse) => void
  const promise = new Promise<RpcResponse>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('worktree deletion review', () => {
  const cwd = '/projects/shared'
  const folder = { ...removalRow, path: cwd, workspaceKind: 'folder-workspace' as const }
  const owner = { runtimeId: 'archive-owner' }
  const script = 'fixture: first line\n  fixture: café and spaces\nfixture: last line'
  const sha = (text: string) => createHash('sha256').update(text).digest('hex')
  const hash = sha(script)
  const completed = (): RpcResponse => ({
    id: 'remove',
    ok: true,
    _meta: owner,
    result: { removed: true, folderArchiveExecution: 'completed', archiveHookRan: true }
  })
  class FolderSession extends FakeSession {
    generation = 1
    getGeneration = () => this.generation
  }
  function folderClient(
    reply: () => RpcResponse | Promise<RpcResponse> = completed,
    version = 1,
    deviceScope: 'mobile' | 'runtime' | 'unknown' = 'runtime'
  ) {
    const client = new FolderSession('connected')
    const preview = {
      script,
      hash,
      cwd,
      registeredAt: 2,
      runtimeId: owner.runtimeId,
      groupId: 'group'
    }
    const readBarrier: { next?: Promise<RpcResponse> } = {}
    client.sendRequest.mockImplementation(async (method) => {
      if (method === 'status.get') {
        return {
          id: 'status',
          ok: true,
          _meta: owner,
          result: deviceScope === 'unknown' ? {} : { deviceScope }
        }
      }
      if (method === 'repo.hooks' || method === 'folderWorkspace.getPathStatus') {
        if (readBarrier.next) {
          return readBarrier.next
        }
        const archiveReview = {
          script: preview.script,
          hash: preview.hash,
          folderArchiveReviewVersion: version
        }
        return {
          id: 'preview',
          ok: true,
          _meta: { runtimeId: preview.runtimeId },
          result:
            method === 'repo.hooks'
              ? {
                  archiveReview: {
                    ...archiveReview,
                    kind: 'folder',
                    cwd: preview.cwd,
                    registeredAt: preview.registeredAt,
                    returnsRemovalReceipt: true
                  }
                }
              : {
                  status: {
                    archiveReview: {
                      ...archiveReview,
                      target: {
                        folderPath: preview.cwd,
                        registeredAt: preview.registeredAt,
                        projectGroupId: preview.groupId
                      }
                    }
                  }
                }
        }
      }
      return reply()
    })
    return { client, preview, readBarrier }
  }
  const folderRequests = (client: FakeSession) =>
    client.sendRequest.mock.calls.filter(
      ([method]) => !['status.get', 'repo.hooks', 'folderWorkspace.getPathStatus'].includes(method)
    )

  it('shows the reviewed folder, waits for its receipt, and sends no duplicate', async () => {
    const pending = deferredRemovalReply()
    const { client } = folderClient(() => pending.promise)
    const sheet = await renderRemoval(client, folder)
    expect(sheet.text(`Runs in the shared folder: ${cwd}`)?.props.selectable).toBe(true)
    expect(sheet.text(script)?.props.selectable).toBe(true)
    expect(String(sheet.text(script)?.parent?.type)).toBe('ScrollView')
    expect(folderRequests(client)).toEqual([])
    const press = sheet.button('Run archive and remove')?.props.onPress
    await act(async () => {
      press()
      press()
    })
    expect(sheet.isOpen()).toBe(true)
    expect(sheet.button('Run archive and remove')?.props.disabled).toBe(true)
    expect(folderRequests(client).map(([method, params]) => [method, params])).toEqual([
      [
        'folderWorkspace.removeReviewed',
        {
          runtimeId: owner.runtimeId,
          target: { folderPath: cwd, registeredAt: 2 },
          approvedHash: hash,
          workspace: { kind: 'folder', id: removalRow.worktreeId }
        }
      ]
    ])
    await act(async () => pending.resolve(completed()))
    expect(sheet.isOpen()).toBe(false)
    expect(sheet.actionError()).toBeFalsy()
  })

  it('only offers removal without archive on a host without the review version', async () => {
    const { client } = folderClient(
      () => ({ id: 'remove', ok: true, result: { removed: true } }),
      0
    )
    const sheet = await renderRemoval(client, folder)
    expect(sheet.button('Run archive and remove')).toBeUndefined()
    expect(sheet.text(script)).toBeUndefined()
    expect(sheet.text(`Runs in the shared folder: ${cwd}`)).toBeUndefined()
    expect(folderRequests(client)).toEqual([])
    await sheet.press('Remove without archive')
    expect(removalRequests(client)).toEqual([{ worktree: `id:${removalRow.worktreeId}` }])
  })

  it.each([
    [{ removed: true }, 'did not confirm'],
    [{ removed: true, folderArchiveExecution: 'not-executed' }, 'did not run']
  ])(
    'reports uncertain or skipped execution separately from removal (%j)',
    async (result, message) => {
      const { client } = folderClient(() => ({ id: 'remove', ok: true, _meta: owner, result }))
      const sheet = await renderRemoval(client, folder)
      await sheet.press('Run archive and remove')
      expect(sheet.actionError()).toContain(message)
      expect(folderRequests(client).map(([method]) => method)).toEqual([
        'folderWorkspace.removeReviewed'
      ])
    }
  )

  it('does not retry a lost receipt or fall back from a refused API', async () => {
    const { client: lost } = folderClient(() => Promise.reject(new Error('socket lost')))
    const sheet = await renderRemoval(lost, folder)
    await sheet.press('Run archive and remove')
    expect(sheet.actionError()).toContain('did not confirm')
    expect(folderRequests(lost).map(([method]) => method)).toEqual([
      'folderWorkspace.removeReviewed'
    ])

    await act(async () => renderer?.unmount())
    const { client: refused } = folderClient(() => ({
      id: 'remove',
      ok: false,
      error: { code: 'method_not_found', message: 'Method refused' }
    }))
    const retry = await renderRemoval(refused, folder)
    await retry.press('Run archive and remove')
    expect(retry.actionError()).toBe('Method refused')
    expect(folderRequests(refused).map(([method]) => method)).toEqual([
      'folderWorkspace.removeReviewed'
    ])
  })

  it.each(['mobile', 'unknown'] as const)(
    'does not fetch or reveal a folder script under %s access',
    async (scope) => {
      const { client } = folderClient(completed, 1, scope)
      const sheet = await renderRemoval(client, folder)
      expect(sheet.button('Run archive and remove')).toBeUndefined()
      expect(sheet.button('Remove without archive')).toBeDefined()
      expect(sheet.text(script)).toBeUndefined()
      expect(client.sendRequest.mock.calls.map(([method]) => method)).toEqual(['status.get'])
    }
  )

  const grouped = { ...folder, worktreeId: 'folder:ws', createdAt: 2 }
  it('requests only the selected grouped workspace and sends the original registration on assent', async () => {
    const { client } = folderClient()
    const sheet = await renderRemoval(client, grouped)
    expect(sheet.text(script)?.props.selectable).toBe(true)
    expect(sheet.text(`Runs in the shared folder: ${cwd}`)?.props.selectable).toBe(true)
    expect(client.sendRequest.mock.calls.map(([method, params]) => [method, params])).toEqual([
      ['status.get', undefined],
      [
        'folderWorkspace.getPathStatus',
        { scope: 'folder-workspace', folderWorkspaceId: 'ws', includeArchiveReview: true }
      ]
    ])
    await sheet.press('Run archive and remove')
    expect(folderRequests(client).map(([method, params]) => [method, params])).toEqual([
      [
        'folderWorkspace.removeReviewed',
        {
          runtimeId: owner.runtimeId,
          target: { folderPath: cwd, registeredAt: 2, projectGroupId: 'group' },
          approvedHash: hash,
          workspace: { kind: 'group-folder', id: 'ws' }
        }
      ]
    ])
  })

  it.each([
    { runtimeId: 'different-owner' },
    { hash: '0'.repeat(64) },
    { cwd: '/projects/unreviewed' }
  ])('hides unverifiable previews (%j)', async (patch) => {
    const { client, preview } = folderClient()
    Object.assign(preview, patch)
    const sheet = await renderRemoval(client, grouped)
    expect(sheet.text(script)).toBeUndefined()
    expect(sheet.text(`Runs in the shared folder: ${preview.cwd}`)).toBeUndefined()
    expect(sheet.button('Run archive and remove')).toBeUndefined()
    expect(folderRequests(client)).toEqual([])
  })

  it.each([65_536, 65_538])(
    'does not truncate a %i-byte multibyte script into an approval',
    async (bytes) => {
      const { client, preview } = folderClient()
      preview.script = 'é'.repeat(bytes / 2)
      preview.hash = sha(preview.script)
      const sheet = await renderRemoval(client, folder)
      expect(Boolean(sheet.text(preview.script))).toBe(bytes === 65_536)
      expect(Boolean(sheet.button('Run archive and remove'))).toBe(bytes === 65_536)
      expect(folderRequests(client)).toEqual([])
    }
  )

  it.each([
    { script: 'new inert content', hash: sha('new inert content') },
    { cwd: '/projects/moved' },
    { registeredAt: 3 },
    { runtimeId: 'new-owner' },
    { groupId: 'new-group' }
  ])(
    'retires the displayed review rather than approving a changed snapshot (%j)',
    async (patch) => {
      const { client, preview } = folderClient()
      const sheet = await renderRemoval(client, grouped)
      Object.assign(preview, patch)
      await sheet.press('Run archive and remove')
      expect(sheet.text(script)).toBeUndefined()
      expect(sheet.button('Run archive and remove')).toBeUndefined()
      expect(
        sheet.text(
          'The folder or its host changed. Review the archive script again before removing the workspace.'
        )
      ).toBeDefined()
      expect(folderRequests(client)).toEqual([])
    }
  )

  it.each(['cancel', 'cutover'] as const)(
    'cannot assent after %s while the owner is revalidating',
    async (invalidator) => {
      const { client, readBarrier } = folderClient()
      const sheet = await renderRemoval(client, grouped)
      const reviewReply = await client.sendRequest('folderWorkspace.getPathStatus')
      const deferred = deferredRemovalReply()
      readBarrier.next = deferred.promise
      await sheet.press('Run archive and remove')
      if (invalidator === 'cancel') {
        await sheet.press('Cancel')
      } else {
        await act(async () => {
          client.generation += 1
          client.publishState('connected')
        })
      }
      await act(async () => deferred.resolve(reviewReply))
      expect(sheet.text(script)).toBeUndefined()
      expect(sheet.button('Run archive and remove')).toBeUndefined()
      expect(folderRequests(client)).toEqual([])
    }
  )

  it('keeps the drawer open, and requires a new tap when the dirty list changes', async () => {
    const initial = deferredRemovalReply()
    const status = ' M notes.txt\n?? "new  file.txt"\n'
    const revisedStatus = 'MM notes.txt\n?? scratch.txt\n'
    const client = removalClient(initial.promise, dirtyReply(revisedStatus, secondToken), {
      id: 'removed',
      ok: true,
      result: { removed: true }
    })
    const sheet = await renderRemoval(client)
    await sheet.press('Run archive and delete')
    expect(removalRequests(client)).toEqual([archiveParams])
    expect(sheet.isOpen()).toBe(true)
    expect(sheet.button('Run archive and delete')?.props.disabled).toBe(true)
    expect(sheet.button('Delete anyway')).toBeUndefined()

    await act(async () => initial.resolve(dirtyReply(status, firstToken)))
    const statusText = sheet.text(status)
    expect(statusText?.props.selectable).toBe(true)
    expect(String(statusText?.parent?.type)).toBe('ScrollView')
    expect(sheet.button('Run archive and delete')).toBeUndefined()
    await sheet.press('Delete anyway')

    const firstRetry = { ...archiveParams, force: true, dirtyConfirmationToken: firstToken }
    expect(removalRequests(client)).toEqual([archiveParams, firstRetry])
    expect(sheet.text(status)).toBeUndefined()
    expect(sheet.text(revisedStatus)?.props.selectable).toBe(true)
    expect(sheet.isOpen()).toBe(true)
    await sheet.press('Delete anyway')
    expect(removalRequests(client)).toEqual([
      archiveParams,
      firstRetry,
      { ...firstRetry, dirtyConfirmationToken: secondToken }
    ])
    expect(sheet.isOpen()).toBe(false)
  })

  it('shows the status without offering a forced delete when there is no token', async () => {
    const status = ' M notes.txt'
    const client = removalClient(dirtyReply(status))
    const sheet = await renderRemoval(client)
    await sheet.press('Delete without archive')
    expect(sheet.text(status)?.props.selectable).toBe(true)
    expect(sheet.text('Review and delete this workspace in the desktop app.')).toBeDefined()
    expect(sheet.button('Delete anyway')).toBeUndefined()
    expect(removalRequests(client)).toEqual([{ worktree: 'id:wt' }])
  })

  it('closes on an older host’s dirty error and directs the user to desktop without retrying', async () => {
    const message = 'Failed to delete worktree at /repos/quirky. M notes.txt'
    const client = removalClient({
      id: 'remove',
      ok: false,
      error: { code: 'runtime_error', message }
    })
    const sheet = await renderRemoval(client)
    await sheet.press('Run archive and delete')
    expect(sheet.isOpen()).toBe(false)
    expect(sheet.actionError()).toContain(message)
    expect(sheet.actionError()).toContain('desktop app')
    expect(sheet.button('Delete anyway')).toBeUndefined()
    expect(removalRequests(client)).toEqual([archiveParams])
  })

  it('treats a malformed dirty refusal as a normal error even if it carries a token', async () => {
    const message = 'Worktree removal was refused.'
    const client = removalClient({
      id: 'remove',
      ok: false,
      error: {
        code: 'conflict',
        message,
        data: {
          reason: 'worktree_removal_dirty',
          dirtyStatus: [' M notes.txt'],
          confirmationToken: firstToken
        }
      }
    })
    const sheet = await renderRemoval(client)
    await sheet.press('Run archive and delete')
    expect(sheet.isOpen()).toBe(false)
    expect(sheet.actionError()).toBe(message)
    expect(sheet.button('Delete anyway')).toBeUndefined()
    expect(removalRequests(client)).toEqual([archiveParams])
  })

  it('does not reuse a dirty response after the execution-owner client changes', async () => {
    const initial = deferredRemovalReply()
    const previousClient = removalClient(initial.promise)
    const sheet = await renderRemoval(previousClient)
    await sheet.press('Run archive and delete')
    await sheet.setClient(removalClient())
    await sheet.setClient(previousClient)
    await act(async () => initial.resolve(dirtyReply(' M stale.txt', firstToken)))
    expect(sheet.button('Delete anyway')).toBeUndefined()
    expect(sheet.text(' M stale.txt')).toBeUndefined()
    expect(sheet.button('Run archive and delete')).toBeDefined()
    expect(sheet.button('Run archive and delete')?.props.disabled).toBeFalsy()
    expect(removalRequests(previousClient)).toEqual([archiveParams])
  })
})
