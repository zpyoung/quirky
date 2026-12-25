import { useEffect } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'

vi.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'when-unlocked' }))

import {
  MOBILE_TAG_COLORS_RUNTIME_CAPABILITY,
  WORKTREE_TAGS_RUNTIME_CAPABILITY
} from '../../../src/shared/worktree-runtime-capabilities'
import type { WorktreeTagColor } from '../../../src/shared/worktree-tags/worktree-tag-types'
import { mountTreeAsync } from '../test-support/mounted-react'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { ConnectionState } from '../transport/types'
import type { Worktree } from '../worktree/workspace-list-types'
import type { HostScreenController } from './use-host-screen-controller'
import { useHostScreenState } from './use-host-screen-state'
import { useWorkspaceTags } from './use-workspace-tags'
import { workspaceRowOwner } from './workspace-row-operations'
import { WorkspaceTagsSheet } from './workspace-tags-sheet'

const BOTH = [WORKTREE_TAGS_RUNTIME_CAPABILITY, MOBILE_TAG_COLORS_RUNTIME_CAPABILITY]
const NO_REPO_HOSTS = new Map()

function workspace(overrides: Partial<Worktree> = {}): Worktree {
  return {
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
    linkedPR: null,
    tags: ['Backend'],
    ...overrides
  }
}

type WireTagChange = { addTags?: string[]; removeTags?: string[] }

/** A host holding one workspace and a catalog, answering as Quirky's own methods do. */
function tagHost(canColor = true) {
  const catalog = new Map<string, WorktreeTagColor | null>([
    ['Backend', 'blue'],
    ['Docs', null]
  ])
  const held = new Set(['Backend'])
  const change = ({ addTags = [], removeTags = [] }: WireTagChange) => {
    for (const name of addTags) {
      held.add(name)
      catalog.set(name, catalog.get(name) ?? null)
    }
    removeTags.forEach((name) => held.delete(name))
    return { tags: [...held] }
  }
  const client = rpcTestClient((method, params) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sheet's own requests, asserted below.
    const sent = params as WireTagChange & {
      name: string
      color: WorktreeTagColor | null
      updates: WireTagChange
    }
    switch (method) {
      case 'worktreeTag.list':
        return rpcOk({ tags: [...catalog].map(([name, color]) => ({ name, color })) })
      case 'worktreeTag.create':
      case 'worktreeTag.update':
        if (!canColor) {
          return rpcFail('forbidden', 'forbidden')
        }
        catalog.set(sent.name, sent.color)
        return rpcOk({ tag: { name: sent.name, color: sent.color } })
      case 'worktree.set':
        return rpcOk({ worktree: change(sent) })
      case 'folderWorkspace.update':
        return rpcOk({ folderWorkspace: change(sent.updates) })
      default:
        throw new Error(`Unexpected request: ${method}`)
    }
  })
  return { client, catalog, held }
}

let hostSequence = 0

async function openSheet(
  host: ReturnType<typeof tagHost>,
  options: { row?: Worktree; hostCapabilities?: readonly string[] } = {}
) {
  const { row = workspace(), hostCapabilities = BOTH } = options
  const { client } = host
  hostSequence += 1
  const hostId = `host-${hostSequence}`
  let rows: readonly Worktree[] = []
  const ownerForRow = (item: Worktree) =>
    workspaceRowOwner(client, hostCapabilities, item, NO_REPO_HOSTS)
  function Probe({ connState }: { connState: ConnectionState }) {
    const state = useHostScreenState(undefined, undefined)
    const { clientRef, setWorktrees } = state
    clientRef.current = client
    useEffect(() => setWorktrees([row]), [setWorktrees])
    rows = state.worktrees
    const tags = useWorkspaceTags({
      client,
      connState,
      hostId,
      hostCapabilities,
      state,
      ownerForRow,
      fetchWorktrees
    })
    const controller = {
      actions: { ownerForRow },
      client,
      connState,
      hostCapabilities,
      state,
      tags
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sheet reads only these members.
    return (
      <WorkspaceTagsSheet controller={controller as unknown as HostScreenController} row={row} />
    )
  }
  const fetchWorktrees = async () => {}
  const renderer: ReactTestRenderer = await mountTreeAsync(<Probe connState="connected" />)
  const find = (label: string) =>
    renderer.root.findAll(
      (node) => String(node.type) === 'Pressable' && node.props.accessibilityLabel === label
    )[0]
  return {
    find,
    rows: () => rows,
    checked: (label: string) => find(label)?.props.accessibilityState.checked,
    press: async (label: string) => {
      const target = find(label)
      if (!target) {
        throw new Error(`No control named ${label}`)
      }
      await act(async () => target.props.onPress())
    },
    search: (value: string) =>
      act(() =>
        renderer.root.find((node) => String(node.type) === 'TextInput').props.onChangeText(value)
      ),
    connect: (connState: ConnectionState) =>
      act(async () => renderer.update(<Probe connState={connState} />))
  }
}

const writes = (host: ReturnType<typeof tagHost>) =>
  host.client.sendRequest.mock.calls.flatMap(([method, params]) =>
    method === 'worktreeTag.list' ? [] : [[method, params]]
  )

describe("the phone's Tags sheet", () => {
  it('creates a colored tag, assigns, removes and recolors on the host', async () => {
    const host = tagHost()
    const sheet = await openSheet(host)
    expect([sheet.checked('Backend'), sheet.checked('Docs')]).toEqual([true, false])

    sheet.search('Urgent')
    await sheet.press('Red')
    await sheet.press('Create tag Urgent')
    await sheet.press('Docs')
    await sheet.press('Backend')
    await sheet.press('Color of Docs, Grey')
    await sheet.press('Teal')

    expect([...host.held].sort()).toEqual(['Docs', 'Urgent'])
    expect(Object.fromEntries(host.catalog)).toEqual({
      Backend: 'blue',
      Docs: 'teal',
      Urgent: 'red'
    })
    expect(sheet.rows()[0]?.tags).toEqual(expect.arrayContaining(['Docs', 'Urgent']))
    expect(sheet.checked('Urgent')).toBe(true)
    expect(sheet.checked('Backend')).toBe(false)
  })

  it('shows an edit made offline at once and lands it on reconnect', async () => {
    const host = tagHost()
    const sheet = await openSheet(host)
    await sheet.connect('reconnecting')
    await sheet.press('Docs')
    expect(sheet.checked('Docs')).toBe(true)
    expect(writes(host)).toEqual([])

    await sheet.connect('connected')
    expect([...host.held]).toEqual(['Backend', 'Docs'])
    expect(sheet.checked('Docs')).toBe(true)
  })

  it('assigns on an older host without offering colors', async () => {
    const host = tagHost(false)
    const sheet = await openSheet(host, { hostCapabilities: [WORKTREE_TAGS_RUNTIME_CAPABILITY] })
    expect(sheet.find('Color of Docs, Grey')).toBeUndefined()
    sheet.search('Urgent')
    expect(sheet.find('Red')).toBeUndefined()
    await sheet.press('Create tag Urgent')
    expect(writes(host)).toEqual([['worktree.set', { worktree: 'id:wt', addTags: ['Urgent'] }]])
  })

  it('tags a folder workspace through its own method', async () => {
    const host = tagHost()
    const row = workspace({ worktreeId: 'folder:f1', workspaceKind: 'folder-workspace' })
    const sheet = await openSheet(host, { row })
    await sheet.press('Docs')
    expect(writes(host)).toEqual([
      ['folderWorkspace.update', { folderWorkspaceId: 'f1', updates: { addTags: ['Docs'] } }]
    ])
  })
})
