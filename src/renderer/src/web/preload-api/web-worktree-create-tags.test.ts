import { beforeEach, expect, it, vi } from 'vitest'
import { createWorktreesApi } from './web-worktrees-api'

const mocks = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('./web-runtime-calls', () => ({
  getRemoteRuntimeStatus: vi.fn(),
  callRuntimeResultWithOwner: mocks.call,
  callRuntimeResult: vi.fn(),
  withRuntimeWorktreeOwner: (row: unknown) => row
}))
vi.mock('./web-runtime-session', () => ({
  invalidateRuntimeWorktreeCaches: vi.fn(),
  requireActiveEnvironment: () => ({ id: 'env' }),
  assertActiveEnvironment: vi.fn()
}))
vi.mock('./web-runtime-worktree-catalog', () => ({
  WEB_RUNTIME_WORKTREE_LIST_LIMIT: 500,
  callRuntimeDetectedWorktrees: vi.fn(),
  listAllRuntimeWorktrees: vi.fn()
}))

beforeEach(() => {
  mocks.call.mockReset()
  mocks.call.mockResolvedValue({ result: { worktree: { id: 'wt' } }, hostId: 'runtime:env' })
})

it('forwards create tags to the paired server with a key that Retry repeats', async () => {
  const args = { repoId: 'repo', name: 'feature', creationId: 'creation-1' }
  await createWorktreesApi().create({ ...args, tags: ['urgent'] })
  expect(mocks.call).toHaveBeenCalledWith(
    'worktree.create',
    expect.objectContaining({ tags: ['urgent'], clientMutationId: 'creation-1' })
  )
  await createWorktreesApi().create(args)
  expect(mocks.call.mock.calls[1]?.[1]).not.toHaveProperty('tags')
})
