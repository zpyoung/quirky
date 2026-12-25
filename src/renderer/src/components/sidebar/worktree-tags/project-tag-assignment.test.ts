import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../shared/repo-types'

const app = vi.hoisted(() => ({
  runtimeStatusByEnvironmentId: new Map([
    ['new', { status: { capabilities: ['worktree-tags.v1', 'project-tags.v1'] } }],
    ['old', { status: { capabilities: ['worktree-tags.v1'] } }]
  ]),
  updateRepo: vi.fn(async () => true)
}))
const publishAssignedTags = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/store', () => ({ useAppStore: { getState: () => app } }))
vi.mock('./tag-catalog-store', () => ({ publishAssignedTags }))

import { assignRepoTags } from './project-tag-assignment'

function repoOn(executionHostId?: Repo['executionHostId']): Repo {
  return {
    id: 'api',
    path: '/api',
    displayName: 'api',
    badgeColor: '',
    addedAt: 0,
    executionHostId
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  app.updateRepo.mockResolvedValue(true)
})

describe('assignRepoTags', () => {
  it('writes to the host that owns the checkout, then lists the tag it learned', async () => {
    await expect(assignRepoTags(repoOn('runtime:new'), { addTags: ['service'] })).resolves.toEqual({
      ok: true
    })
    expect(app.updateRepo).toHaveBeenCalledExactlyOnceWith(
      'api',
      { addTags: ['service'] },
      { hostId: 'runtime:new' }
    )
    expect(publishAssignedTags).toHaveBeenCalledExactlyOnceWith('runtime:new', ['service'])
  })

  it('never writes to a paired server that would drop the tags, or that has not answered', async () => {
    for (const hostId of ['runtime:old', 'runtime:offline'] as const) {
      await expect(assignRepoTags(repoOn(hostId), { addTags: ['service'] })).resolves.toMatchObject(
        {
          ok: false,
          code: 'unsupported_host'
        }
      )
    }
    expect(app.updateRepo).not.toHaveBeenCalled()
  })

  it('reports a write the host refused', async () => {
    app.updateRepo.mockResolvedValue(false)
    await expect(assignRepoTags(repoOn(), { addTags: ['service'] })).resolves.toMatchObject({
      ok: false,
      code: 'write_failed'
    })
    expect(publishAssignedTags).not.toHaveBeenCalled()
  })
})
