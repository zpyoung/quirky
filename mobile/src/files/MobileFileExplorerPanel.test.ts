import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileFileExplorerPanel } from './MobileFileExplorerPanel'
import type { MobileDirEntry } from './file-tree'
import type { RpcResponse } from '../transport/types'
import { MOBILE_FILE_SEARCH_RUNTIME_CAPABILITY } from '../../../src/shared/files-runtime-capabilities'

type MockClient = {
  sendRequest: ReturnType<typeof vi.fn>
}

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
  return {
    ActivityIndicator: 'ActivityIndicator',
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
      ),
    Pressable: 'Pressable',
    StyleSheet: {
      create: (styles: unknown) => styles,
      hairlineWidth: 1
    },
    Text: 'Text',
    TextInput: 'TextInput',
    View: 'View'
  }
})

vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: 'SafeAreaView'
}))

vi.mock('expo-router', () => ({
  useRouter: () => ({
    back: vi.fn(),
    push: mockTransport.push
  })
}))

vi.mock('lucide-react-native', () => ({
  ChevronDown: 'ChevronDown',
  ChevronLeft: 'ChevronLeft',
  ChevronRight: 'ChevronRight',
  Ellipsis: 'Ellipsis',
  File: 'File',
  FileText: 'FileText',
  Folder: 'Folder',
  Image: 'Image',
  X: 'X'
}))

vi.mock('./MobileFileExplorerActions', () => ({ MobileFileExplorerActions: () => null }))
vi.mock('../components/host-protocol-gates-context', () => ({
  useOptionalHostProtocolGates: () => ({
    hostCapabilities: mockTransport.capabilities,
    statusPending: false
  })
}))
vi.mock('../platform/haptics', () => ({
  triggerSelection: vi.fn()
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

function ok(result: unknown): RpcResponse {
  return { id: 'response-id', ok: true, result, _meta: { runtimeId: 'runtime-id' } }
}

function createMockClient(entriesByPath: Record<string, MobileDirEntry[]>): MockClient {
  return {
    sendRequest: vi.fn(async (_method: string, params: { relativePath: string }) => {
      return ok(entriesByPath[params.relativePath] ?? [])
    })
  }
}

async function renderExplorer(): Promise<ReactTestRenderer> {
  let renderer: ReactTestRenderer | null = null
  await act(async () => {
    renderer = create(
      createElement(MobileFileExplorerPanel, {
        hostId: 'host-a',
        worktreeId: 'worktree-a',
        name: 'Example Worktree',
        embedded: true
      })
    )
  })
  if (!renderer) {
    throw new Error('MobileFileExplorerPanel did not render')
  }
  return renderer
}

async function updateExplorer(renderer: ReactTestRenderer): Promise<void> {
  await act(async () => {
    renderer.update(
      createElement(MobileFileExplorerPanel, {
        hostId: 'host-a',
        worktreeId: 'worktree-a',
        name: 'Example Worktree',
        embedded: true
      })
    )
  })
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
      const client = {
        sendRequest: vi.fn(async (method: string): Promise<RpcResponse> => {
          if (method === 'files.search') {
            return ok({
              files: [
                {
                  relativePath: 'deep/notes.md',
                  matches: [{ line: 12, column: 4, lineContent: 'The needle' }]
                }
              ],
              truncated: false
            })
          }
          if (method === 'files.searchPaths' && supportsContentSearch) {
            return ok({ files: [{ relativePath: 'deep/needle.md' }], truncated: false })
          }
          if (method === 'files.searchPaths') {
            return {
              id: 'reply',
              ok: false,
              error: { code: 'method_not_found', message: 'Unknown method' },
              _meta: { runtimeId: 'runtime-id' }
            }
          }
          if (method === 'files.list') {
            return ok({ files: [{ relativePath: 'deep/needle.md' }], truncated: false })
          }
          return ok([entry('deep', true)])
        })
      }
      mockTransport.client = client
      const renderer = await renderExplorer()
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
        expect(client.sendRequest.mock.calls.some(([method]) => method === 'files.search')).toBe(
          false
        )
      }
      await act(async () => renderer.unmount())
    }
  )

  it('loads directories lazily and reuses cached children when reopened', async () => {
    const client = createMockClient({
      '': [entry('src', true), entry('README.md')],
      src: [entry('app.ts'), entry('components', true)]
    })
    mockTransport.client = client

    const renderer = await renderExplorer()

    expect(client.sendRequest).toHaveBeenCalledTimes(1)
    expect(client.sendRequest).toHaveBeenLastCalledWith('files.readDir', {
      worktree: 'id:worktree-a',
      relativePath: '',
      limit: 500
    })

    await pressByLabel(renderer, 'Open folder src')
    await vi.waitFor(() => expect(client.sendRequest).toHaveBeenCalledTimes(2))
    expect(client.sendRequest).toHaveBeenLastCalledWith('files.readDir', {
      worktree: 'id:worktree-a',
      relativePath: 'src',
      limit: 500
    })
    expect(renderedText(renderer)).toContain('app.ts')

    await pressByLabel(renderer, 'Open folder src')
    await pressByLabel(renderer, 'Open folder src')

    expect(client.sendRequest).toHaveBeenCalledTimes(2)
  })

  it('keeps the loaded tree visible during a transient disconnect', async () => {
    const client = createMockClient({
      '': [entry('src', true), entry('README.md')]
    })
    mockTransport.client = client

    const renderer = await renderExplorer()
    expect(renderedText(renderer)).toContain('src')

    mockTransport.client = null
    mockTransport.connectionState = 'disconnected'
    await updateExplorer(renderer)

    expect(client.sendRequest).toHaveBeenCalledTimes(1)
    expect(renderedText(renderer)).toContain('src')
    expect(renderedText(renderer)).toContain('README.md')
    expect(renderedText(renderer)).not.toContain('Waiting for desktop...')
  })

  it('refreshes the root in the background after reconnect without blanking the tree', async () => {
    const client = createMockClient({
      '': [entry('src', true), entry('README.md')]
    })
    mockTransport.client = client

    const renderer = await renderExplorer()
    expect(renderedText(renderer)).toContain('README.md')

    mockTransport.client = null
    mockTransport.connectionState = 'disconnected'
    await updateExplorer(renderer)

    let resolveReload: ((response: RpcResponse) => void) | undefined
    const reconnectedClient: MockClient = {
      sendRequest: vi.fn(
        () =>
          new Promise<RpcResponse>((resolve) => {
            resolveReload = resolve
          })
      )
    }
    mockTransport.client = reconnectedClient
    mockTransport.connectionState = 'connected'
    await updateExplorer(renderer)

    expect(reconnectedClient.sendRequest).toHaveBeenCalledTimes(1)
    expect(renderedText(renderer)).toContain('src')
    expect(renderedText(renderer)).toContain('README.md')

    await act(async () => {
      resolveReload?.(ok([entry('src', true), entry('README.md'), entry('CHANGELOG.md')]))
    })
    expect(renderedText(renderer)).toContain('CHANGELOG.md')
  })

  it('keeps the cached tree when a post-reconnect root refresh fails', async () => {
    const client = createMockClient({
      '': [entry('src', true), entry('README.md')]
    })
    mockTransport.client = client

    const renderer = await renderExplorer()
    expect(renderedText(renderer)).toContain('README.md')

    mockTransport.client = null
    mockTransport.connectionState = 'disconnected'
    await updateExplorer(renderer)

    const failingClient: MockClient = {
      sendRequest: vi.fn(async () => {
        throw new Error('refresh failed')
      })
    }
    mockTransport.client = failingClient
    mockTransport.connectionState = 'connected'
    await updateExplorer(renderer)

    expect(failingClient.sendRequest).toHaveBeenCalledTimes(1)
    expect(renderedText(renderer)).toContain('src')
    expect(renderedText(renderer)).toContain('README.md')
    expect(renderedText(renderer)).not.toContain('refresh failed')
  })

  it('falls back to the capped files.list against desktops without files.readDir', async () => {
    const legacyClient: MockClient = {
      sendRequest: vi.fn(async (method: string): Promise<RpcResponse> => {
        if (method === 'files.readDir') {
          return {
            id: 'response-id',
            ok: false,
            error: {
              code: 'forbidden',
              message: "Method 'files.readDir' is not available to mobile clients"
            },
            _meta: { runtimeId: 'runtime-id' }
          }
        }
        return {
          id: 'response-id',
          ok: true,
          result: {
            files: [
              { relativePath: 'src/app.ts', basename: 'app.ts', kind: 'text' },
              { relativePath: 'README.md', basename: 'README.md', kind: 'text' }
            ],
            totalCount: 2,
            truncated: false
          },
          _meta: { runtimeId: 'runtime-id' }
        }
      })
    }
    mockTransport.client = legacyClient

    const renderer = await renderExplorer()

    expect(legacyClient.sendRequest).toHaveBeenCalledWith('files.list', {
      worktree: 'id:worktree-a'
    })
    expect(renderedText(renderer)).toContain('src')
    expect(renderedText(renderer)).toContain('README.md')

    await pressByLabel(renderer, 'Open folder src')
    expect(renderedText(renderer)).toContain('app.ts')
    // Every directory comes from the synthesized cache: one readDir attempt
    // plus one files.list call total, no per-directory RPCs afterwards.
    expect(legacyClient.sendRequest).toHaveBeenCalledTimes(2)
  })

  it('surfaces the legacy cap note when the files.list fallback is truncated', async () => {
    const legacyClient: MockClient = {
      sendRequest: vi.fn(async (method: string): Promise<RpcResponse> => {
        if (method === 'files.readDir') {
          return {
            id: 'response-id',
            ok: false,
            error: { code: 'method_not_found', message: 'Unknown method' },
            _meta: { runtimeId: 'runtime-id' }
          }
        }
        return {
          id: 'response-id',
          ok: true,
          result: {
            files: [{ relativePath: 'README.md', basename: 'README.md', kind: 'text' }],
            totalCount: 6000,
            truncated: true
          },
          _meta: { runtimeId: 'runtime-id' }
        }
      })
    }
    mockTransport.client = legacyClient

    const renderer = await renderExplorer()

    expect(renderedText(renderer)).toContain('README.md')
    expect(renderedText(renderer)).toContain('Showing first 5000')
  })

  it('reports the files.list failure when the fallback itself fails', async () => {
    const legacyClient: MockClient = {
      sendRequest: vi.fn(async (method: string): Promise<RpcResponse> => {
        if (method === 'files.readDir') {
          return {
            id: 'response-id',
            ok: false,
            error: {
              code: 'forbidden',
              message: "Method 'files.readDir' is not available to mobile clients"
            },
            _meta: { runtimeId: 'runtime-id' }
          }
        }
        return {
          id: 'response-id',
          ok: false,
          error: { code: 'internal', message: 'legacy list failed' },
          _meta: { runtimeId: 'runtime-id' }
        }
      })
    }
    mockTransport.client = legacyClient

    const renderer = await renderExplorer()

    expect(renderedText(renderer)).toContain('legacy list failed')
    expect(renderedText(renderer)).not.toContain('not available to mobile clients')
  })

  describe('Retry while the host is unreachable', () => {
    function failingClient(failedPaths: Set<string>): MockClient {
      return {
        sendRequest: vi.fn(async (_method: string, params: { relativePath: string }) =>
          failedPaths.has(params.relativePath)
            ? {
                id: 'response-id',
                ok: false,
                error: { code: 'internal', message: 'read failed' },
                _meta: { runtimeId: 'runtime-id' }
              }
            : ok(params.relativePath === '' ? [entry('src', true)] : [entry('app.ts')])
        )
      }
    }

    async function unreachableAfterRootFailure(): Promise<ReactTestRenderer> {
      mockTransport.client = failingClient(new Set(['']))
      const renderer = await renderExplorer()
      mockTransport.connectionState = 'reconnecting'
      await updateExplorer(renderer)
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
      // The one retry that does something without a re-dial: it queues the folder, and the
      // queue drains on the next `connected` whoever brought it back.
      mockTransport.forceReconnect = null
      const client = failingClient(new Set(['src']))
      mockTransport.client = client
      const renderer = await renderExplorer()
      await pressByLabel(renderer, 'Open folder src')
      await vi.waitFor(() => expect(renderedText(renderer)).toContain('read failed'))
      mockTransport.connectionState = 'reconnecting'
      await updateExplorer(renderer)
      client.sendRequest = failingClient(new Set()).sendRequest
      await pressByLabel(renderer, 'Retry loading src')
      mockTransport.connectionState = 'connected'
      await updateExplorer(renderer)
      await vi.waitFor(() =>
        expect(client.sendRequest).toHaveBeenLastCalledWith('files.readDir', {
          worktree: 'id:worktree-a',
          relativePath: 'src',
          limit: 500
        })
      )
    })
  })
})
