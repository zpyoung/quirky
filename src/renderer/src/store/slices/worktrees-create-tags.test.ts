import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WORKTREE_TAGS_RUNTIME_CAPABILITY } from '../../../../shared/worktree-runtime-capabilities'
import {
  createCompatibleRuntimeStatusResponse,
  type RuntimeEnvironmentCallRequest
} from '../../runtime/runtime-compatibility-test-fixture'
import { clearRuntimeCompatibilityCacheForTests } from '../../runtime/runtime-rpc-client'
import { makeWorktree } from './worktrees-slice-test-fixtures'
import {
  createTestStore,
  mockApi,
  resetRemoteRuntimeMocks,
  resetWorktreeSliceModuleMemory,
  runtimeEnvironmentCall,
  runtimeEnvironmentTransportCall
} from './worktrees-slice-test-harness'

vi.mock('sonner', () => ({
  toast: { warning: vi.fn(), info: vi.fn(), success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }
}))

function statusResponse(supportsTags: boolean) {
  const response = createCompatibleRuntimeStatusResponse()
  const capabilities = response.result.capabilities?.filter(
    (capability) => supportsTags || capability !== WORKTREE_TAGS_RUNTIME_CAPABILITY
  )
  return { ...response, result: { ...response.result, capabilities } }
}

function createTagged(
  executionHostId: 'local' | 'runtime:env-1',
  tags: string[]
): Promise<unknown> {
  const store = createTestStore()
  store.setState({ repos: [], worktreesByRepo: { repo1: [] } })
  const createWorktree = store.getState().createWorktree
  const args: Parameters<typeof createWorktree> = ['repo1', 'feature']
  args[17] = 'creation-1'
  args[21] = { executionHostId, tags }
  return createWorktree(...args)
}

const worktree = makeWorktree({ id: 'repo1::/path/feature', repoId: 'repo1' })

beforeEach(() => {
  vi.clearAllMocks()
  resetRemoteRuntimeMocks()
  resetWorktreeSliceModuleMemory()
  clearRuntimeCompatibilityCacheForTests()
  mockApi.worktrees.create.mockResolvedValue({ worktree })
  runtimeEnvironmentCall.mockResolvedValue({
    id: 'create',
    ok: true,
    result: { worktree },
    _meta: { runtimeId: 'remote-runtime' }
  })
})

describe('creating a tagged workspace', () => {
  it('sends the tags to a paired server under a key that Retry repeats', async () => {
    await createTagged('runtime:env-1', ['urgent', 'api'])
    expect(runtimeEnvironmentCall).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'worktree.create',
        params: expect.objectContaining({
          tags: ['urgent', 'api'],
          clientMutationId: 'creation-1'
        })
      })
    )
  })

  it('creates nothing on a server that would drop the tags', async () => {
    runtimeEnvironmentTransportCall.mockImplementation((args: RuntimeEnvironmentCallRequest) =>
      args.method === 'status.get' ? statusResponse(false) : runtimeEnvironmentCall(args)
    )
    await expect(createTagged('runtime:env-1', ['urgent'])).rejects.toThrow(
      'Update the remote runtime to tag this workspace'
    )
    expect(runtimeEnvironmentCall).not.toHaveBeenCalled()

    await createTagged('runtime:env-1', [])
    expect(runtimeEnvironmentCall).toHaveBeenCalledTimes(1)
    expect(runtimeEnvironmentCall.mock.calls[0]?.[0].params).not.toHaveProperty('tags')
  })

  it('asks the local host too, since a web client’s local host may be an older server', async () => {
    mockApi.runtime.call.mockResolvedValue(statusResponse(true))
    await createTagged('local', ['urgent'])
    expect(mockApi.worktrees.create).toHaveBeenCalledWith(
      expect.objectContaining({ tags: ['urgent'] })
    )

    mockApi.worktrees.create.mockClear()
    mockApi.runtime.call.mockResolvedValue(statusResponse(false))
    await expect(createTagged('local', ['urgent'])).rejects.toThrow('Update the remote runtime')
    expect(mockApi.worktrees.create).not.toHaveBeenCalled()
  })
})
