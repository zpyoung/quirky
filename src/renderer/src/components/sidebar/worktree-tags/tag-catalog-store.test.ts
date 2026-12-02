import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PendingTagCatalogOp } from '../../../../../shared/workspace-view/workspace-view-ui'
import { PENDING_TAG_OP_MAX_AGE_MS } from '../../../../../shared/workspace-view/workspace-view-ui'

const app = vi.hoisted(() => ({
  runtimeEnvironments: [{ id: 'remote' }],
  runtimeStatusByEnvironmentId: new Map([
    ['remote', { status: { capabilities: ['worktree-tags.v1'] } }]
  ]),
  pendingTagCatalogOps: new Array<PendingTagCatalogOp>(),
  setPendingTagCatalogOps(ops: PendingTagCatalogOp[]) {
    app.pendingTagCatalogOps = ops
  }
}))
const rpc = vi.hoisted(() => ({
  calls: new Array<{ host: string; method: string; params: unknown }>()
}))
const failures = vi.hoisted(() => ({ recolor: false }))
const hostTags = vi.hoisted(() => ({
  remote: new Array<{ name: string; color: null; createdAt: number }>()
}))

vi.mock('@/store', () => ({ useAppStore: { getState: () => app } }))
vi.mock('@/runtime/runtime-rpc-client', () => ({
  callRuntimeRpc: async (
    target: { kind: string; environmentId?: string },
    method: string,
    params: { name?: string; newName?: string; color?: string | null }
  ) => {
    const host = target.kind === 'local' ? 'local' : (target.environmentId ?? '')
    if (method === 'worktreeTag.list') {
      return { tags: host === 'local' ? [] : hostTags.remote }
    }
    rpc.calls.push({ host, method, params })
    if (failures.recolor && 'color' in params) {
      throw new Error('host unreachable')
    }
    if (host === 'remote' && method === 'worktreeTag.update' && params.newName) {
      hostTags.remote = hostTags.remote.map((tag) =>
        tag.name === params.name ? { ...tag, name: params.newName ?? tag.name } : tag
      )
    }
    return {}
  }
}))

import {
  isTagCatalogComplete,
  refreshForUnlistedRowTags,
  refreshTagCatalog,
  refreshTagCatalogOnWake,
  useTagCatalogStore
} from './tag-catalog-store'

beforeEach(() => {
  rpc.calls.length = 0
  failures.recolor = false
  hostTags.remote = [{ name: 'a', color: null, createdAt: 1 }]
  app.pendingTagCatalogOps = []
  useTagCatalogStore.setState({ tagsByHost: {} })
})

describe('catalog completeness', () => {
  it('is incomplete until every tag-capable host has answered', () => {
    expect(isTagCatalogComplete({ local: [] }, ['local', 'remote'])).toBe(false)
    expect(isTagCatalogComplete({ local: [], remote: [] }, ['local', 'remote'])).toBe(true)
  })
})

describe('replaying owed catalog ops', () => {
  const local = ['local']

  it('applies a recolor of a renamed tag to a host that still holds the old name', async () => {
    const at = Date.now()
    app.pendingTagCatalogOps = [
      { op: 'rename', name: 'a', newName: 'b', at, appliedHostIds: local },
      { op: 'recolor', name: 'b', color: 'red', at: at + 1, appliedHostIds: local }
    ]
    await refreshTagCatalog()
    expect(rpc.calls.map((call) => [call.method, call.params])).toEqual([
      ['worktreeTag.update', { name: 'a', newName: 'b' }],
      ['worktreeTag.update', { name: 'b', color: 'red' }]
    ])
  })

  it('does not replay an op past its retention', async () => {
    app.pendingTagCatalogOps = [
      {
        op: 'delete',
        name: 'a',
        at: Date.now() - PENDING_TAG_OP_MAX_AGE_MS - 1000,
        appliedHostIds: local
      }
    ]
    await refreshTagCatalog()
    expect(rpc.calls).toEqual([])
  })

  it('holds the ops after a failed recolor, including ones on the name a held rename reaches', async () => {
    const at = Date.now()
    hostTags.remote = [
      { name: 'a', color: null, createdAt: 1 },
      { name: 'c', color: null, createdAt: 2 }
    ]
    app.pendingTagCatalogOps = [
      { op: 'recolor', name: 'a', color: 'red', at, appliedHostIds: local },
      { op: 'rename', name: 'a', newName: 'b', at: at + 1, appliedHostIds: local },
      { op: 'rename', name: 'b', newName: 'c', at: at + 2, appliedHostIds: local },
      { op: 'delete', name: 'c', at: at + 3, appliedHostIds: local }
    ]
    failures.recolor = true
    await refreshTagCatalog()
    expect(rpc.calls.map((call) => call.params)).toEqual([{ name: 'a', color: 'red' }])
    expect(hostTags.remote.map((tag) => tag.name)).toEqual(['a', 'c'])

    failures.recolor = false
    await refreshTagCatalog()
    expect(rpc.calls.map((call) => call.params)).toEqual([
      { name: 'a', color: 'red' },
      { name: 'a', color: 'red' },
      { name: 'a', newName: 'b' },
      { name: 'b', newName: 'c' },
      { name: 'c' }
    ])
  })
})

describe('tags created outside this app', () => {
  it('refreshes once when a row carries a tag the catalog does not list', async () => {
    await refreshTagCatalog()
    hostTags.remote = [...hostTags.remote, { name: 'clitag', color: null, createdAt: 2 }]

    await refreshForUnlistedRowTags([{ tags: ['Clitag'] }])
    expect(useTagCatalogStore.getState().tagsByHost.remote?.map((tag) => tag.name)).toContain(
      'clitag'
    )

    expect(refreshForUnlistedRowTags([{ tags: ['Clitag'] }])).toBeNull()
    expect(refreshForUnlistedRowTags([{ tags: ['Other'] }])).toBeInstanceOf(Promise)
    expect(refreshForUnlistedRowTags([{ tags: ['Other'] }])).toBeNull()
  })
})

describe('refreshing when the window wakes', () => {
  it('re-reads at most once per ten seconds', async () => {
    const start = 1_000_000
    await refreshTagCatalogOnWake(start)
    expect(useTagCatalogStore.getState().tagsByHost.remote).toHaveLength(1)

    hostTags.remote = [
      { name: 'a', color: null, createdAt: 1 },
      { name: 'b', color: null, createdAt: 2 }
    ]
    expect(refreshTagCatalogOnWake(start + 9_999)).toBeNull()
    expect(useTagCatalogStore.getState().tagsByHost.remote).toHaveLength(1)

    await refreshTagCatalogOnWake(start + 10_000)
    expect(useTagCatalogStore.getState().tagsByHost.remote).toHaveLength(2)
  })
})
