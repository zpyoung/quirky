// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as RuntimeRpcClient from '@/runtime/runtime-rpc-client'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import type { SidebarHostOption } from './sidebar/sidebar-host-options'
import { EMPTY_PALETTE_FILTER } from './cmd-j/palette-filter'
import { buildPaletteFilterModel } from './cmd-j/palette-filter-options'
import { linkFound, linksPlugin, linksReply } from './cmd-j/plugin-search.test-fixture'
import { useWorktreeJumpPalettePluginSearch } from './use-worktree-jump-palette-plugin-search'
import { makeRepo } from './worktree-jump-palette-test-fixtures'

vi.mock('@/runtime/runtime-rpc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeRpcClient>()),
  callRuntimeRpc: vi.fn(),
  runtimeEnvironmentSupportsCapability: vi.fn()
}))

const host = (id: SidebarHostOption['id'], kind: SidebarHostOption['kind'], label: string) => ({
  id,
  kind,
  label,
  detail: '',
  health: 'available' as const,
  presence: 'configured' as const
})
const input: Parameters<typeof useWorktreeJumpPalettePluginSearch>[0] = {
  visible: true,
  query: 'baseline',
  repos: [],
  hostOptions: [
    host('local', 'local', 'This Mac'),
    host('ssh:box', 'ssh', 'Box'),
    host('runtime:studio', 'runtime', 'Studio')
  ],
  filter: EMPTY_PALETTE_FILTER,
  filterModel: buildPaletteFilterModel({
    repos: [],
    worktrees: [],
    hostOptions: [],
    projects: [],
    projectHostSetups: []
  })
}
const invokeCommand = vi.fn<(call: { args: Record<string, unknown> }) => Promise<unknown>>()
const remote = vi.mocked(callRuntimeRpc)
const searched = () => remote.mock.calls.filter(([, method]) => method === 'plugins.invokeCommand')
const render = () => renderHook(useWorktreeJumpPalettePluginSearch, { initialProps: input })
const settle = (ms = 300) => act(async () => vi.advanceTimersByTimeAsync(ms))
const initialPlugins = usePluginPanelsStore.getInitialState()

beforeEach(() => {
  vi.useFakeTimers()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { plugins: { invokeCommand } }
  })
  usePluginPanelsStore.setState({ plugins: [linksPlugin], fetchStatus: 'ready' })
  invokeCommand.mockReset().mockResolvedValue(linksReply([linkFound('Mac link')]))
  vi.mocked(runtimeEnvironmentSupportsCapability).mockReset().mockResolvedValue(true)
  remote
    .mockReset()
    .mockImplementation(async (_target, method) =>
      method === 'plugins.list' ? [linksPlugin] : linksReply([linkFound('Studio link')])
    )
})
afterEach(() => {
  cleanup()
  usePluginPanelsStore.setState(initialPlugins, true)
  Reflect.deleteProperty(window, 'api')
  vi.useRealTimers()
})

it('keeps the same saved item from two hosts apart and never asks a plain SSH host', async () => {
  const { result } = render()
  await settle()
  expect(
    result.current.pluginSearchItems.map(({ id, result: { hostLabel, item } }) => [
      id,
      hostLabel,
      item.title
    ])
  ).toEqual([
    ['plugin-search:local:acme.links:quirky://links/one', 'This Mac', 'Mac link'],
    ['plugin-search:runtime:studio:acme.links:quirky://links/one', 'Studio', 'Studio link']
  ])
  expect(result.current.pluginSearchSections).toHaveLength(1)
  expect(new Set(remote.mock.calls.map(([target]) => JSON.stringify(target)))).toEqual(
    new Set([JSON.stringify({ kind: 'environment', environmentId: 'studio' })])
  )
})

it('drops a slow answer to an earlier query and cancels its request', async () => {
  const slow = Promise.withResolvers<unknown>()
  invokeCommand.mockReturnValueOnce(slow.promise)
  const { result, rerender } = render()
  await settle()
  rerender({ ...input, query: 'newer' })
  expect(searched()[0]?.[3]?.signal?.aborted).toBe(true)
  await settle()
  await act(async () => slow.resolve(linksReply([linkFound('Old answer')])))
  expect(result.current.pluginSearchItems.map(({ result }) => result.item.title)).toEqual([
    'Mac link',
    'Studio link'
  ])
})

it('shows what one host found while another is offline, and retries only when asked', async () => {
  remote.mockRejectedValue(new Error('offline'))
  const { result } = render()
  await settle()
  expect(result.current.pluginSearchItems.map(({ result }) => result.hostLabel)).toEqual([
    'This Mac'
  ])
  expect(result.current.pluginSearchFailures).toEqual(['Studio'])
  remote.mockImplementation(async (_target, method) =>
    method === 'plugins.list' ? [linksPlugin] : linksReply([linkFound('Studio link')])
  )
  act(() => result.current.retryPluginSearch())
  await settle()
  expect(result.current.pluginSearchItems).toHaveLength(2)
  expect(result.current.pluginSearchFailures).toEqual([])
})

it('stays quiet about an offline host when nothing is known to answer searches', async () => {
  usePluginPanelsStore.setState({ plugins: [] })
  remote.mockRejectedValue(new Error('offline'))
  const { result } = render()
  await settle(600)
  expect(result.current.pluginSearchFailures).toEqual([])
  expect(result.current.pluginSearchLoading).toBe(false)
})

it('limits the search to the filtered host and repository', async () => {
  const local = makeRepo()
  const { rerender } = render()
  rerender({
    ...input,
    repos: [local, { ...local, id: 'repo-2', executionHostId: 'runtime:studio' }],
    filter: { hostIds: [], repoIds: ['repo-1'] }
  })
  await settle()
  expect(invokeCommand.mock.calls.map(([{ args }]) => args.projectKeys)).toEqual([
    ['project:repo:repo-1']
  ])
  expect(searched()).toEqual([])
  rerender({ ...input, filter: { hostIds: ['runtime:studio'], repoIds: [] } })
  await settle()
  expect(invokeCommand).toHaveBeenCalledTimes(1)
  expect(searched().map(([, , call]) => call)).toEqual([
    { pluginKey: 'acme.links', commandId: 'links.search', args: { query: 'baseline', limit: 50 } }
  ])
})

it('drops results as soon as a project grant is taken away', async () => {
  const { result } = render()
  await settle()
  expect(result.current.pluginSearchItems).toHaveLength(2)
  act(() => usePluginPanelsStore.setState({ plugins: [{ ...linksPlugin, projectScopes: [] }] }))
  expect(result.current.pluginSearchItems).toEqual([])
})

it('previews a few results and then shows the rest without asking again', async () => {
  const items = Array.from({ length: 20 }, (_, index) =>
    linkFound(`Link ${index}`, { route: `quirky://links/${index}` })
  )
  invokeCommand.mockResolvedValue(linksReply(items, 75))
  const { result } = renderHook(useWorktreeJumpPalettePluginSearch, {
    initialProps: { ...input, filter: { hostIds: ['local'], repoIds: [] } }
  })
  await settle()
  expect(result.current.pluginSearchSections).toMatchObject([{ more: 67 }])
  expect(result.current.pluginSearchItems).toHaveLength(8)
  act(() => result.current.pluginSearchSections[0]?.onSeeMore?.())
  expect(result.current.pluginSearchItems).toHaveLength(20)
  expect(result.current.pluginSearchSections).toMatchObject([{ more: 55 }])
  expect(result.current.pluginSearchSections[0]?.onSeeMore).toBeUndefined()
  expect(invokeCommand).toHaveBeenCalledTimes(1)
})
