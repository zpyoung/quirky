import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/runtime-compatibility-test-fixture'
import type { RuntimeStatus } from '../../../../../shared/runtime-types'
import type { TagWriteResult } from './tag-catalog-store'

const store = vi.hoisted(() => ({
  assign: vi.fn<(worktree: unknown, change: unknown) => Promise<TagWriteResult>>(),
  publish: vi.fn<(hostId: unknown, names: unknown) => Promise<void>>()
}))
const toastError = vi.hoisted(() =>
  vi.fn<
    (message: string, options: { description: string; action: { onClick: () => void } }) => void
  >()
)

vi.mock('./tag-catalog-store', () => ({
  assignWorktreeTags: store.assign,
  publishAssignedTags: store.publish
}))
vi.mock('./tag-write-failure-message', () => ({
  describeTagWriteFailure: (result: { message?: string }) => result.message ?? 'failed'
}))
vi.mock('sonner', () => ({ toast: { error: toastError } }))

import { hostLacksTagSupport, settleCreatedWorkspaceTags } from './created-workspace-tags'

const created = {
  id: 'repo::/feature',
  hostId: 'runtime:env-1' as const,
  displayName: 'feature',
  tags: ['Urgent']
}

beforeEach(() => {
  vi.clearAllMocks()
  store.assign.mockResolvedValue({ ok: true })
  store.publish.mockResolvedValue(undefined)
})

describe('settling a created workspace’s tags', () => {
  it('writes nothing more when the host assigned them all, whatever their casing', async () => {
    await settleCreatedWorkspaceTags(created, ['urgent'])
    expect(store.assign).not.toHaveBeenCalled()
    expect(store.publish).toHaveBeenCalledWith('runtime:env-1', ['urgent'])
    expect(toastError).not.toHaveBeenCalled()
  })

  it('writes the names an older host dropped to the workspace it created', async () => {
    await settleCreatedWorkspaceTags({ ...created, tags: undefined }, ['urgent', 'api'])
    expect(store.assign).toHaveBeenCalledWith(
      expect.objectContaining({ id: created.id, hostId: created.hostId, tags: [] }),
      { addTags: ['urgent', 'api'] }
    )
  })

  it('reports a failed write and offers only that write again', async () => {
    store.assign.mockResolvedValueOnce({ ok: false, code: 'write_failed', message: 'offline' })
    await settleCreatedWorkspaceTags(created, ['urgent', 'api'])
    expect(toastError).toHaveBeenCalledTimes(1)
    expect(toastError.mock.calls[0]?.[1].description).toBe('offline')

    toastError.mock.calls[0]?.[1].action.onClick()
    await vi.waitFor(() => expect(store.assign).toHaveBeenCalledTimes(2))
    expect(store.assign.mock.calls[1]).toEqual(store.assign.mock.calls[0])
    expect(toastError).toHaveBeenCalledTimes(1)
  })
})

describe('whether a host can take tags', () => {
  const statusWith = (capabilities: RuntimeStatus['capabilities']) => ({
    runtimeStatusByEnvironmentId: new Map([
      [
        'env-1',
        {
          status: { ...createCompatibleRuntimeStatusResponse().result, capabilities },
          checkedAt: 1
        }
      ]
    ])
  })

  it('is ruled out only by a paired server that answered without the capability', () => {
    const older = statusWith([])
    expect(hostLacksTagSupport(older, 'runtime:env-1')).toBe(true)
    expect(hostLacksTagSupport(statusWith(['worktree-tags.v1']), 'runtime:env-1')).toBe(false)
    expect(hostLacksTagSupport(older, 'runtime:offline')).toBe(false)
    expect(hostLacksTagSupport(older, 'ssh:box')).toBe(false)
    expect(hostLacksTagSupport(older, 'local')).toBe(false)
  })
})
