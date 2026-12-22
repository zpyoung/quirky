import { createElement, Suspense, type ComponentProps, type ReactElement } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountTreeAsync } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'

vi.mock('./BottomDrawer', () => ({ BottomDrawer: 'BottomDrawer' }))
vi.mock('./bottom-drawer-modal-host', () => ({ BottomDrawerModalHost: 'BottomDrawerModalHost' }))
vi.mock('./PickerListDrawer', () => ({ PickerListDrawer: 'PickerListDrawer' }))
vi.mock('./MobileAgentIcon', () => ({ MobileAgentIcon: 'MobileAgentIcon' }))
vi.mock('./TaskProviderLogo', () => ({ TaskProviderLogo: 'TaskProviderLogo' }))

import { setCachedRepos } from '../cache/repo-cache'
import { getLocalExecutionHostLabel } from '../../../src/shared/execution-host'
import { NewWorktreeModal } from './NewWorktreeModal'

const LOCAL_HOST_LABEL = getLocalExecutionHostLabel('darwin')

const repos = [
  {
    id: 'repo-1',
    displayName: 'quirky',
    path: '/src/quirky',
    kind: 'git',
    upstream: { owner: 'stablyai', repo: 'quirky' }
  }
]
const remoteRepo = {
  ...repos[0]!,
  id: 'repo-remote',
  path: '/home/dev/quirky',
  connectionId: 'build-server'
}

/** Answers the listed methods; every other request stays in flight unless `unlisted` says empty. */
function hostClient(results: Record<string, unknown>, unlisted: 'hang' | 'empty' = 'hang') {
  return rpcTestClient((method) => {
    if (method in results) {
      return rpcOk(results[method])
    }
    return unlisted === 'empty' ? rpcOk({}) : new Promise<never>(() => {})
  })
}

const silentClient = () => hostClient({})

const darwinHost = (listed: unknown[] = repos) => ({
  'repo.list': { repos: listed },
  'status.get': { hostPlatform: 'darwin' }
})

const agentHost = (listed: unknown[], platform: string) => ({
  'repo.list': { repos: listed },
  'status.get': { hostPlatform: platform },
  'settings.get': { settings: { defaultTuiAgent: 'codex' } },
  'ui.get': { ui: {} },
  'repo.hooks': { hooks: null, source: null }
})

type ModalProps = ComponentProps<typeof NewWorktreeModal>

function modal(props: Pick<ModalProps, 'client'> & Partial<ModalProps>) {
  const full: ModalProps = {
    visible: true,
    hostId: 'host-1',
    onCreated: () => {},
    onClose: () => {},
    openExternalUrl: () => {},
    ...props
  }
  return createElement(NewWorktreeModal, full)
}

async function flushUpdates(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function open(element: ReactElement): Promise<ReactTestRenderer> {
  const renderer = await mountTreeAsync(element)
  await flushUpdates()
  return renderer
}

async function update(renderer: ReactTestRenderer, element: ReactElement): Promise<void> {
  await act(async () => {
    renderer.update(element)
    await Promise.resolve()
  })
}

function pickerItems(
  renderer: ReactTestRenderer,
  title: string
): { label: string; detail: string }[] {
  const pickers = renderer.root.findAll((node) => String(node.type) === 'PickerListDrawer')
  const picker = pickers.find((node) => node.props.title === title)
  return picker?.props.items ?? []
}

function sourceInputs(renderer: ReactTestRenderer) {
  return renderer.root.findAll(
    (node) =>
      String(node.type) === 'TextInput' &&
      node.props.placeholder === 'Type a name or search a source'
  )
}

const sourceValues = (renderer: ReactTestRenderer) =>
  sourceInputs(renderer).map((input) => input.props.value)

function typeSource(renderer: ReactTestRenderer, text: string): void {
  act(() => sourceInputs(renderer)[0]!.props.onChangeText(text))
}

describe('NewWorktreeModal project targets', () => {
  beforeEach(() => {
    setCachedRepos('host-1', repos)
  })

  it('keeps the cached repos when the in-flight repo.list rejects on a dropped connection', async () => {
    const client = rpcTestClient((method) => {
      if (method === 'repo.list') {
        return Promise.reject(new Error('connection closed'))
      }
      if (method === 'status.get') {
        return rpcOk({ hostPlatform: 'darwin' })
      }
      return new Promise<never>(() => {})
    })

    const renderer = await open(modal({ client }))

    expect(client.sendRequest).toHaveBeenCalledWith('repo.list')
    expect(pickerItems(renderer, 'Project')).toEqual([
      expect.objectContaining({ label: 'quirky', detail: 'stablyai/quirky' })
    ])
    expect(pickerItems(renderer, 'Run on')).toEqual([
      expect.objectContaining({ label: LOCAL_HOST_LABEL, detail: '/src/quirky' })
    ])
  })

  it('groups same-name checkouts under one project with separate run targets', async () => {
    const client = hostClient(darwinHost([...repos, { ...remoteRepo, id: 'repo-2' }]))

    const renderer = await open(modal({ client }))

    expect(pickerItems(renderer, 'Project')).toEqual([
      expect.objectContaining({ label: 'quirky', detail: 'stablyai/quirky' })
    ])
    expect(pickerItems(renderer, 'Run on')).toEqual([
      expect.objectContaining({ label: LOCAL_HOST_LABEL, detail: '/src/quirky' }),
      expect.objectContaining({ label: 'build-server', detail: '/home/dev/quirky' })
    ])
  })

  it('loads SSH state before detecting agents on the selected remote target', async () => {
    setCachedRepos('host-ssh', [remoteRepo])
    const client = hostClient(
      {
        ...agentHost([remoteRepo], 'linux'),
        'ssh.getState': {
          state: {
            targetId: 'build-server',
            status: 'connected',
            error: null,
            reconnectAttempt: 0
          }
        },
        'preflight.detectRemoteAgents': ['codex']
      },
      'empty'
    )

    await open(modal({ client, hostId: 'host-ssh' }))

    expect(client.sendRequest).toHaveBeenCalledWith('ssh.getState', { targetId: 'build-server' })
    expect(client.sendRequest).toHaveBeenCalledWith('preflight.detectRemoteAgents', {
      connectionId: 'build-server'
    })
  })

  it('keeps folder workspaces on the local execution and text-only source path', async () => {
    const folderRepo = { id: 'folder-1', displayName: 'notes', path: '/src/notes', kind: 'folder' }
    setCachedRepos('host-folder', [folderRepo])
    const client = hostClient(
      { ...agentHost([folderRepo], 'darwin'), 'preflight.detectAgents': ['codex'] },
      'empty'
    )

    const renderer = await open(modal({ client, hostId: 'host-folder' }))

    expect(renderer.root.findAll((node) => node.props.label === 'Workspace name')).toHaveLength(1)
    expect(client.sendRequest).toHaveBeenCalledWith('preflight.detectAgents')
    expect(client.sendRequest).not.toHaveBeenCalledWith('ssh.getState', expect.anything())
    expect(client.sendRequest.mock.calls.map(([method]) => method)).not.toContain(
      'worktree.prefetchCreateBase'
    )
  })

  it("warms the host's create for the picked repo as soon as the form opens", async () => {
    const client = hostClient(
      { ...darwinHost(), 'repo.hooks': { hooks: null, source: null } },
      'empty'
    )

    await open(modal({ client }))

    // Without this the host fetches the base and checks out every file inside worktree.create.
    const prefetches = client.sendRequest.mock.calls.filter(
      ([method]) => method === 'worktree.prefetchCreateBase'
    )
    expect(prefetches).toHaveLength(1)
    expect(prefetches[0]?.[1]).toEqual({ repo: 'id:repo-1' })
  })

  it('ignores a stale repo list after the client changes', async () => {
    const oldList = Promise.withResolvers<RpcResponse>()
    const oldClient = rpcTestClient((method) =>
      method === 'repo.list' ? oldList.promise : new Promise<never>(() => {})
    )
    const freshRepo = { ...repos[0]!, id: 'repo-fresh', displayName: 'fresh' }
    const freshClient = hostClient(darwinHost([freshRepo]))

    const renderer = await mountTreeAsync(modal({ client: oldClient }))
    const sourceInput = sourceInputs(renderer)[0]!
    act(() => sourceInput.props.onChangeText('stale-client-name'))
    expect(sourceInput.props.value).toBe('stale-client-name')
    await update(renderer, modal({ client: freshClient }))
    // The swap must not restart the form session.
    expect(sourceValues(renderer)).toEqual(['stale-client-name', 'stale-client-name'])
    oldList.resolve(rpcOk({ repos }))
    await flushUpdates()

    expect(pickerItems(renderer, 'Project')).toEqual([expect.objectContaining({ label: 'fresh' })])
  })

  it('remounts before the reopened session renders, so no stale instance sees visible', async () => {
    const client = silentClient()

    const renderer = await mountTreeAsync(modal({ client }))
    act(() => renderer.update(modal({ client, visible: false })))
    act(() => renderer.update(modal({ client })))

    // One repo.list per opening. A third means the previous session's instance
    // re-ran its visible-gated effects before the remount key caught up.
    const repoListCalls = client.sendRequest.mock.calls.filter(([method]) => method === 'repo.list')
    expect(repoListCalls).toHaveLength(2)
  })

  // A reconnect hands the same host a new RpcClient object, which must not remount the form.
  it('keeps the picked source when a reconnect swaps the client for the same host', async () => {
    const renderer = await mountTreeAsync(modal({ client: hostClient(darwinHost()) }))
    typeSource(renderer, 'feat/keep-me')

    await update(renderer, modal({ client: hostClient(darwinHost()) }))

    expect(sourceValues(renderer)).toEqual(['feat/keep-me', 'feat/keep-me'])
  })

  // react-freeze suspends a blurred screen, so React renders this component and discards the work.
  function suspendableTree(frozen: () => boolean, child: ReactElement) {
    const never = new Promise<void>(() => {})
    const Freezer = () => {
      if (frozen()) {
        throw never
      }
      return null
    }
    // The modal renders first, so its render completes before the freeze throws.
    return createElement(Suspense, { fallback: null }, child, createElement(Freezer, null))
  }

  it('keeps the form when a host switch renders but never commits', async () => {
    setCachedRepos('host-2', repos)
    const client = silentClient()
    let frozen = false
    const tree = (hostId: string) => suspendableTree(() => frozen, modal({ client, hostId }))

    const renderer = await mountTreeAsync(tree('host-1'))
    typeSource(renderer, 'keep-me')

    frozen = true
    await update(renderer, tree('host-2'))
    frozen = false
    await update(renderer, tree('host-1'))

    // host-2 never committed, so host-1's session was never superseded.
    expect(sourceValues(renderer)).toEqual(['keep-me', 'keep-me'])
  })

  it('keeps the form when a close renders but never commits', async () => {
    const client = silentClient()
    let frozen = false
    const tree = (visible: boolean) => suspendableTree(() => frozen, modal({ client, visible }))

    const renderer = await mountTreeAsync(tree(true))
    typeSource(renderer, 'keep-me-too')

    frozen = true
    await update(renderer, tree(false))
    frozen = false
    await update(renderer, tree(true))

    // The drawer never committed a closed state, so this is not a reopening.
    expect(sourceValues(renderer)).toEqual(['keep-me-too', 'keep-me-too'])
  })

  it('starts a fresh form session when the modal switches hosts', async () => {
    setCachedRepos('host-2', repos)
    const client = silentClient()

    const renderer = await mountTreeAsync(modal({ client }))
    typeSource(renderer, 'host-one-name')

    await update(renderer, modal({ client, hostId: 'host-2' }))

    expect(sourceValues(renderer)).toEqual(['', ''])
  })

  it('starts with fresh form state after closing and reopening', async () => {
    const client = silentClient()

    const renderer = await mountTreeAsync(modal({ client }))
    typeSource(renderer, 'previous-workspace')

    act(() => renderer.update(modal({ client, visible: false })))
    act(() => renderer.update(modal({ client })))

    expect(sourceValues(renderer)).toEqual(['', ''])
  })
})
