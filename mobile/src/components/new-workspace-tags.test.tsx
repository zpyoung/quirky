import { createElement, type ReactElement } from 'react'
import { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setCachedRepos } from '../cache/repo-cache'
import { mountTreeAsync } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { HostStatusGates } from '../transport/host-status-gates'
import {
  PROJECT_TAGS_RUNTIME_CAPABILITY,
  WORKTREE_TAGS_RUNTIME_CAPABILITY
} from '../../../src/shared/worktree-runtime-capabilities'
import { HostStatusGatesContext } from './host-protocol-gates-context'
import { NewFolderWorkspaceForm } from './NewFolderWorkspaceForm'
import { NewWorktreeModal } from './NewWorktreeModal'

vi.mock('./BottomDrawer', () => ({ BottomDrawer: 'BottomDrawer' }))
vi.mock('./bottom-drawer-modal-host', () => ({ BottomDrawerModalHost: 'BottomDrawerModalHost' }))
vi.mock('./PickerListDrawer', () => ({ PickerListDrawer: 'PickerListDrawer' }))
vi.mock('./MobileAgentIcon', () => ({ MobileAgentIcon: 'MobileAgentIcon' }))
vi.mock('./TaskProviderLogo', () => ({ TaskProviderLogo: 'TaskProviderLogo' }))

const repo = { id: 'repo-1', displayName: 'quirky', path: '/src/quirky', kind: 'git' }
const group = {
  id: 'group-1',
  name: 'Notes',
  parentPath: '/src/notes',
  parentGroupId: null,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 1,
  updatedAt: 1
}

function hostClient(results: Record<string, unknown>) {
  return rpcTestClient((method) => rpcOk(results[method] ?? {}))
}

function gates(hostCapabilities: string[]): HostStatusGates {
  return {
    hostCapabilities,
    floatingWorkspaceEnabled: false,
    desktopAppVersion: null,
    compatVerdict: { kind: 'ok' },
    hostProtocolWindow: { protocolVersion: undefined, minCompatibleMobileVersion: undefined },
    statusPending: false,
    statusReadable: true
  }
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))

async function open(element: ReactElement): Promise<ReactTestRenderer> {
  const renderer = await mountTreeAsync(element)
  await settle()
  return renderer
}

function pressables(renderer: ReactTestRenderer): ReactTestInstance[] {
  return renderer.root.findAll((node) => String(node.type) === 'Pressable')
}

async function press(renderer: ReactTestRenderer, name: string): Promise<void> {
  const target = pressables(renderer).find(
    (node) =>
      node.props.accessibilityLabel === name ||
      node.findAll((child) => String(child.type) === 'Text' && child.props.children === name)
        .length > 0
  )
  act(() => target!.props.onPress())
  await settle()
}

function type(renderer: ReactTestRenderer, label: string, text: string): void {
  const input = renderer.root.find(
    (node) => String(node.type) === 'TextInput' && node.props.accessibilityLabel === label
  )
  act(() => input.props.onChangeText(text))
}

function checkboxes(renderer: ReactTestRenderer) {
  return pressables(renderer)
    .filter((node) => node.props.accessibilityRole === 'checkbox')
    .map((node) => [node.props.accessibilityLabel, node.props.accessibilityState.checked])
}

function requests(client: ReturnType<typeof hostClient>, method: string) {
  return client.sendRequest.mock.calls.filter(([sent]) => sent === method)
}

function modal(client: ReturnType<typeof hostClient>, capabilities: string[]) {
  const onCreated = vi.fn()
  const element = createElement(
    HostStatusGatesContext.Provider,
    { value: gates(capabilities) },
    createElement(NewWorktreeModal, {
      visible: true,
      hostId: 'host-1',
      client,
      onCreated,
      onClose: () => {},
      openExternalUrl: () => {}
    })
  )
  return { element, onCreated }
}

const gitHost = {
  'repo.list': { repos: [repo] },
  'status.get': { hostPlatform: 'darwin' },
  'settings.get': { settings: { defaultTuiAgent: 'blank' } },
  'ui.get': { ui: {} },
  'repo.hooks': { hooks: null, source: null },
  'worktreeTag.list': { tags: [{ name: 'Backend', color: 'blue' }, { name: 'Urgent' }] },
  'worktree.create': { worktree: { id: 'wt-1', tags: ['Backend', 'Phone'] } }
}

const inheritedLines = (renderer: ReactTestRenderer) =>
  renderer.root
    .findAll((node) => String(node.type) === 'Text')
    .flatMap((node) => node.props.children)
    .filter((text) => typeof text === 'string' && text.startsWith('Inherited from'))

describe('tags on the phone’s create forms', () => {
  beforeEach(() => {
    setCachedRepos('host-1', [repo])
  })

  it('creates a worktree with one of the host’s tags and a new one', async () => {
    const client = hostClient(gitHost)
    const { element, onCreated } = modal(client, [WORKTREE_TAGS_RUNTIME_CAPABILITY])
    const renderer = await open(element)
    await press(renderer, 'Advanced')

    await press(renderer, 'Backend')
    type(renderer, 'Search tags', ' Phone ')
    await press(renderer, 'Create tag Phone')

    expect(checkboxes(renderer)).toEqual([
      ['Backend', true],
      ['Phone', true],
      ['Urgent', false]
    ])
    // A chosen tag typed in other casing is the same tag.
    type(renderer, 'Search tags', 'PHONE')
    expect(
      pressables(renderer).filter((node) =>
        String(node.props.accessibilityLabel).startsWith('Create tag')
      )
    ).toHaveLength(0)

    await press(renderer, 'Create worktree')

    expect(requests(client, 'worktree.create')).toHaveLength(1)
    expect(requests(client, 'worktree.create')[0]?.[1]).toMatchObject({
      repo: 'id:repo-1',
      tags: ['Backend', 'Phone']
    })
    expect(requests(client, 'worktree.set')).toHaveLength(0)
    expect(onCreated).toHaveBeenCalledWith('wt-1', expect.any(String), undefined)
  })

  it('names the tags a worktree inherits from its project and every group around it', async () => {
    const tagged = { ...repo, tags: ['Service'], projectGroupId: 'group-1' }
    const client = hostClient({
      ...gitHost,
      'repo.list': { repos: [tagged] },
      'projectGroup.list': {
        groups: [
          { ...group, tags: ['Backend'], parentGroupId: 'org' },
          { ...group, id: 'org', name: 'Org', parentPath: null, tags: ['Company'] }
        ]
      }
    })
    const renderer = await open(
      modal(client, [WORKTREE_TAGS_RUNTIME_CAPABILITY, PROJECT_TAGS_RUNTIME_CAPABILITY]).element
    )
    await press(renderer, 'Advanced')
    expect(inheritedLines(renderer)).toEqual([
      'Inherited from its project or group: Service, Backend, Company'
    ])

    await press(renderer, 'Backend')
    expect(inheritedLines(renderer)).toEqual([
      'Inherited from its project or group: Service, Company'
    ])
    await press(renderer, 'Create worktree')
    expect(requests(client, 'worktree.create')[0]?.[1]).toMatchObject({ tags: ['Backend'] })
  })

  it('names the tags a folder workspace inherits, a parent group without a folder included', async () => {
    const client = hostClient({
      'projectGroup.list': {
        groups: [
          { ...group, parentGroupId: 'org' },
          { ...group, id: 'org', name: 'Org', parentPath: null, tags: ['Company'] }
        ]
      },
      'worktreeTag.list': { tags: [{ name: 'Company' }] }
    })
    const renderer = await open(
      createElement(NewFolderWorkspaceForm, {
        client,
        capabilities: [WORKTREE_TAGS_RUNTIME_CAPABILITY],
        onClose: () => {},
        onCreated: () => {},
        onBusyChange: () => {}
      })
    )
    const radios = pressables(renderer).filter((node) => node.props.accessibilityRole === 'radio')
    expect(radios).toHaveLength(1)
    expect(inheritedLines(renderer)).toEqual([])
    act(() => radios[0]!.props.onPress())
    await settle()
    expect(inheritedLines(renderer)).toEqual(['Inherited from its project or group: Company'])
  })

  it('neither offers nor asks for tags on a host that has none', async () => {
    const client = hostClient(gitHost)
    const renderer = await open(modal(client, []).element)
    await press(renderer, 'Advanced')

    expect(
      renderer.root.findAll((node) => node.props.placeholder === 'Write a note').length
    ).toBeGreaterThan(0)
    expect(
      renderer.root.findAll((node) => node.props.accessibilityLabel === 'Search tags')
    ).toHaveLength(0)
    expect(requests(client, 'worktreeTag.list')).toHaveLength(0)
  })

  it('creates a tagged folder workspace and passes on a tag the host would not assign', async () => {
    const client = hostClient({
      'projectGroup.list': { groups: [group] },
      'worktreeTag.list': { tags: [{ name: 'Backend' }] },
      'folderWorkspace.create': { folderWorkspace: { id: 'folder-1', name: 'Ideas' } },
      'folderWorkspace.update': { folderWorkspace: { id: 'folder-1' } }
    })
    const onCreated = vi.fn()
    const renderer = await open(
      createElement(NewFolderWorkspaceForm, {
        client,
        capabilities: [WORKTREE_TAGS_RUNTIME_CAPABILITY],
        onClose: () => {},
        onCreated,
        onBusyChange: () => {}
      })
    )
    const groupRadio = pressables(renderer).find((node) => node.props.accessibilityRole === 'radio')
    act(() => groupRadio!.props.onPress())
    await settle()
    type(renderer, 'Workspace name', 'Ideas')
    await press(renderer, 'Backend')
    await press(renderer, 'Create workspace')

    expect(requests(client, 'folderWorkspace.create')).toHaveLength(1)
    expect(requests(client, 'folderWorkspace.create')[0]?.[1]).toEqual({
      projectGroupId: 'group-1',
      name: 'Ideas',
      tags: ['Backend']
    })
    expect(requests(client, 'folderWorkspace.update')[0]?.[1]).toEqual({
      folderWorkspaceId: 'folder-1',
      updates: { addTags: ['Backend'] }
    })
    expect(onCreated).toHaveBeenCalledWith(
      'folder:folder-1',
      'Ideas',
      undefined,
      expect.stringContaining('Backend')
    )
  })
})
