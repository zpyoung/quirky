import { createElement } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileFileExplorerPanel } from './MobileFileExplorerPanel'
import type { MobileDirEntry } from './file-tree'
import type { RpcFailure, RpcResponse } from '../transport/types'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountTreeAsync } from '../test-support/mounted-react'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { MOBILE_FILE_SEARCH_RUNTIME_CAPABILITY } from '../../../src/shared/files-runtime-capabilities'

type MockClient = ReturnType<typeof rpcTestClient>

const mockTransport = vi.hoisted(
  (): {
    client: MockClient | null
    connectionState: string
    forceReconnect: ReturnType<typeof vi.fn> | null
    capabilities: string[]
    push: ReturnType<typeof vi.fn>
  } => ({
    client: null,
    connectionState: 'connected',
    forceReconnect: vi.fn(),
    capabilities: [],
    push: vi.fn()
  })
)

vi.mock('react-native', async () => {
  const React = await import('react')
  return (await import('../test-support/native-module-stubs')).reactNativeStub({
    FlatList: (props: {
      data: unknown[]
      keyExtractor: (item: unknown, index: number) => string
      renderItem: (info: {
        item: unknown
        index: number
        separators: Record<string, never>
      }) => unknown
    }) =>
      React.createElement(
        'FlatList',
        props,
        props.data.map((item, index) =>
          React.createElement(
            'FlatListItem',
            { key: props.keyExtractor(item, index) },
            props.renderItem({ item, index, separators: {} })
          )
        )
      )
  })
})

vi.mock('expo-router', () => ({
  useRouter: () => ({
    back: vi.fn(),
    push: mockTransport.push
  })
}))

vi.mock('./MobileFileExplorerActions', () => ({ MobileFileExplorerActions: () => null }))
vi.mock('../components/host-protocol-gates-context', () => ({
  useOptionalHostProtocolGates: () => ({
    hostCapabilities: mockTransport.capabilities,
    statusPending: false
  })
}))

vi.mock('../transport/host-client-hooks', () => ({
  useForceReconnect: () => mockTransport.forceReconnect,
  useHostClient: () => ({
    client: mockTransport.client,
    state: mockTransport.connectionState
  })
}))

function entry(name: string, isDirectory = false): MobileDirEntry {
  return { name, isDirectory }
}

type ReadDirParams = { relativePath: string }

const relativePathOf = (params: unknown) => (params as ReadDirParams).relativePath
const readDirOf = (relativePath: string) => [
  'files.readDir',
  { worktree: 'id:worktree-a', relativePath, limit: 500 }
]

function treeClient(entriesByPath: Record<string, MobileDirEntry[]>): MockClient {
  return rpcTestClient((_method, params) => rpcOk(entriesByPath[relativePathOf(params)] ?? []))
}

const rootTree = () => treeClient({ '': [entry('src', true), entry('README.md')] })

const panel = () =>
  createElement(MobileFileExplorerPanel, {
    hostId: 'host-a',
    worktreeId: 'worktree-a',
    name: 'Example Worktree',
    embedded: true
  })

const renderExplorer = () => mountTreeAsync(panel())

async function updateExplorer(renderer: ReactTestRenderer): Promise<void> {
  await act(async () => {
    renderer.update(panel())
  })
}

/** Moves the host to `state` with `client`, and re-renders against it. */
async function reconnect(
  renderer: ReactTestRenderer,
  state: string,
  client: MockClient | null = mockTransport.client
): Promise<void> {
  mockTransport.client = client
  mockTransport.connectionState = state
  await updateExplorer(renderer)
}

async function explore(client: MockClient) {
  mockTransport.client = client
  return renderExplorer()
}

async function pressByLabel(
  renderer: ReactTestRenderer,
  accessibilityLabel: string
): Promise<void> {
  const pressable = renderer.root
    .findAllByType('Pressable')
    .find((node) => node.props.accessibilityLabel === accessibilityLabel)
  if (!pressable) {
    throw new Error(`Unable to find pressable: ${accessibilityLabel}`)
  }
  await act(async () => {
    pressable.props.onPress()
  })
}

function renderedText(renderer: ReactTestRenderer): string {
  return renderer.root
    .findAllByType('Text')
    .flatMap((node) => node.props.children)
    .join(' ')
}

/** A desktop predating `files.readDir`, answering `files.list` with `listed`. */
function legacyClient(readDirRefusal: RpcFailure, listed: RpcResponse): MockClient {
  return rpcTestClient((method) => (method === 'files.readDir' ? readDirRefusal : listed))
}

const NOT_FOR_MOBILE = rpcFail(
  "Method 'files.readDir' is not available to mobile clients",
  'forbidden'
)
const listedFiles = (paths: string[], extra: { totalCount: number; truncated: boolean }) =>
  rpcOk({
    files: paths.map((path) => ({
      relativePath: path,
      basename: path.split('/').at(-1),
      kind: 'text'
    })),
    ...extra
  })

describe('MobileFileExplorerPanel', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    mockTransport.client = null
    mockTransport.capabilities = []
    mockTransport.push.mockClear()
    vi.useRealTimers()
    mockTransport.connectionState = 'connected'
    mockTransport.forceReconnect = vi.fn()
  })

  it.each([true, false])(
    'searches unopened folders (content search supported: %s)',
    async (supportsContentSearch) => {
      vi.useFakeTimers()
      mockTransport.capabilities = supportsContentSearch
        ? [MOBILE_FILE_SEARCH_RUNTIME_CAPABILITY]
        : []
      const paths = rpcOk({ files: [{ relativePath: 'deep/needle.md' }], truncated: false })
      const match = { line: 12, column: 4, lineContent: 'The needle' }
      const replies: Record<string, RpcResponse> = {
        'files.search': rpcOk({
          files: [{ relativePath: 'deep/notes.md', matches: [match] }],
          truncated: false
        }),
        'files.searchPaths': supportsContentSearch
          ? paths
          : rpcFail('Unknown method', 'method_not_found'),
        'files.list': paths
      }
      const client = rpcTestClient((method) => replies[method] ?? rpcOk([entry('deep', true)]))
      const renderer = await explore(client)
      await act(async () => {
        renderer.root.findByType('TextInput').props.onChangeText('needle')
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200)
      })
      expect(renderedText(renderer)).toContain('deep/needle.md')
      if (supportsContentSearch) {
        await pressByLabel(renderer, 'Open deep/notes.md at line 12')
        expect(mockTransport.push).toHaveBeenCalledWith(
          expect.objectContaining({
            params: expect.objectContaining({
              worktreeId: 'worktree-a',
              relativePath: 'deep/notes.md',
              line: '12',
              column: '4'
            })
          })
        )
      } else {
        expect(client.sendRequest.mock.calls.map(([method]) => method)).not.toContain(
          'files.search'
        )
      }
    }
  )

  it('loads directories lazily and reuses cached children when reopened', async () => {
    const client = treeClient({
      '': [entry('src', true), entry('README.md')],
      src: [entry('app.ts'), entry('components', true)]
    })
    const renderer = await explore(client)

    expect(client.sendRequest.mock.calls).toEqual([readDirOf('')])

    await pressByLabel(renderer, 'Open folder src')
    await vi.waitFor(() => expect(client.sendRequest).toHaveBeenCalledTimes(2))
    expect(client.sendRequest.mock.calls[1]).toEqual(readDirOf('src'))
    expect(renderedText(renderer)).toContain('app.ts')

    await pressByLabel(renderer, 'Open folder src')
    await pressByLabel(renderer, 'Open folder src')

    expect(client.sendRequest).toHaveBeenCalledTimes(2)
  })

  it('keeps the loaded tree visible during a transient disconnect', async () => {
    const client = rootTree()
    const renderer = await explore(client)
    expect(renderedText(renderer)).toContain('src')

    await reconnect(renderer, 'disconnected', null)

    expect(client.sendRequest).toHaveBeenCalledTimes(1)
    expect(renderedText(renderer)).toContain('src')
    expect(renderedText(renderer)).toContain('README.md')
    expect(renderedText(renderer)).not.toContain('Waiting for desktop...')
  })

  it('refreshes the root in the background after reconnect without blanking the tree', async () => {
    const renderer = await explore(rootTree())
    expect(renderedText(renderer)).toContain('README.md')
    await reconnect(renderer, 'disconnected', null)

    const reload = deferredPromise<RpcResponse>()
    const reconnected = rpcTestClient(() => reload.promise)
    await reconnect(renderer, 'connected', reconnected)

    expect(reconnected.sendRequest).toHaveBeenCalledTimes(1)
    expect(renderedText(renderer)).toContain('src')
    expect(renderedText(renderer)).toContain('README.md')

    await act(async () => {
      reload.resolve(rpcOk([entry('src', true), entry('README.md'), entry('CHANGELOG.md')]))
    })
    expect(renderedText(renderer)).toContain('CHANGELOG.md')
  })

  it('keeps the cached tree when a post-reconnect root refresh fails', async () => {
    const renderer = await explore(rootTree())
    expect(renderedText(renderer)).toContain('README.md')
    await reconnect(renderer, 'disconnected', null)

    const failing = rpcTestClient(() => Promise.reject(new Error('refresh failed')))
    await reconnect(renderer, 'connected', failing)

    expect(failing.sendRequest).toHaveBeenCalledTimes(1)
    expect(renderedText(renderer)).toContain('src')
    expect(renderedText(renderer)).toContain('README.md')
    expect(renderedText(renderer)).not.toContain('refresh failed')
  })

  it('falls back to the capped files.list against desktops without files.readDir', async () => {
    const client = legacyClient(
      NOT_FOR_MOBILE,
      listedFiles(['src/app.ts', 'README.md'], { totalCount: 2, truncated: false })
    )
    const renderer = await explore(client)

    expect(client.sendRequest).toHaveBeenCalledWith('files.list', { worktree: 'id:worktree-a' })
    expect(renderedText(renderer)).toContain('src')
    expect(renderedText(renderer)).toContain('README.md')

    await pressByLabel(renderer, 'Open folder src')
    expect(renderedText(renderer)).toContain('app.ts')
    // Every directory comes from the synthesized cache, so no per-directory RPCs follow.
    expect(client.sendRequest).toHaveBeenCalledTimes(2)
  })

  it('surfaces the legacy cap note when the files.list fallback is truncated', async () => {
    const renderer = await explore(
      legacyClient(
        rpcFail('Unknown method', 'method_not_found'),
        listedFiles(['README.md'], { totalCount: 6000, truncated: true })
      )
    )

    expect(renderedText(renderer)).toContain('README.md')
    expect(renderedText(renderer)).toContain('Showing first 5000')
  })

  it('reports the files.list failure when the fallback itself fails', async () => {
    const renderer = await explore(
      legacyClient(NOT_FOR_MOBILE, rpcFail('legacy list failed', 'internal'))
    )

    expect(renderedText(renderer)).toContain('legacy list failed')
    expect(renderedText(renderer)).not.toContain('not available to mobile clients')
  })

  describe('Retry while the host is unreachable', () => {
    function failingClient(failedPaths: Set<string>): MockClient {
      return rpcTestClient((_method, params) => {
        const path = relativePathOf(params)
        if (failedPaths.has(path)) {
          return rpcFail('read failed', 'internal')
        }
        return rpcOk(path === '' ? [entry('src', true)] : [entry('app.ts')])
      })
    }

    async function unreachableAfterRootFailure(): Promise<ReactTestRenderer> {
      const renderer = await explore(failingClient(new Set([''])))
      await reconnect(renderer, 'reconnecting')
      return renderer
    }

    function retryButtons(renderer: ReactTestRenderer) {
      return renderer.root
        .findAllByType('Pressable')
        .filter((node) =>
          node.findAllByType('Text').some((text) => text.props.children === 'Retry')
        )
    }

    it('offers no root Retry on the page, where nothing can re-dial', async () => {
      mockTransport.forceReconnect = null
      const renderer = await unreachableAfterRootFailure()
      expect(renderedText(renderer)).toContain('Waiting for desktop...')
      expect(retryButtons(renderer)).toHaveLength(0)
    })

    it('still offers it natively, and re-dials this host', async () => {
      const forceReconnect = vi.fn()
      mockTransport.forceReconnect = forceReconnect
      const renderer = await unreachableAfterRootFailure()
      const [retry] = retryButtons(renderer)
      await act(async () => {
        retry?.props.onPress()
      })
      expect(forceReconnect.mock.calls).toEqual([['host-a']])
    })

    it("keeps a folder's Retry on the page, whose read runs when the shell reconnects", async () => {
      // It queues the folder, and the queue drains on the next `connected` whoever brought it back.
      mockTransport.forceReconnect = null
      const client = failingClient(new Set(['src']))
      const renderer = await explore(client)
      await pressByLabel(renderer, 'Open folder src')
      await vi.waitFor(() => expect(renderedText(renderer)).toContain('read failed'))
      await reconnect(renderer, 'reconnecting')
      client.sendRequest = failingClient(new Set()).sendRequest
      await pressByLabel(renderer, 'Retry loading src')
      await reconnect(renderer, 'connected')
      await vi.waitFor(() => expect(client.sendRequest.mock.calls.at(-1)).toEqual(readDirOf('src')))
    })
  })
})
