import { describe, expect, it } from 'vitest'
import { makeRepo, makeWorktree } from './worktree-list-lineage-card-test-fixtures'
import { buildRows } from './worktree-list/grouping/build-rows.test-fixture'
import { addHostSectionRows } from '../../../../shared/sidebar-list/host-section-rows'
import {
  scopeHostSectionCollapse,
  deferHostSectionCollapse
} from '../../../../shared/sidebar-list/host-section-collapse'
import type { GroupHeaderRow } from '../../../../shared/sidebar-list/row-types'

for (const [groupBy, sectionKey, pinned] of [
  ['none', 'pinned', true],
  ['none', 'all', false],
  ['workspace-status', 'workspace-status:in-progress', false],
  ['pr-status', 'pr:in-progress', false]
] as const) {
  for (const hostId of ['ssh:builder', 'runtime:builder'] as const) {
    describe(`${sectionKey} sections on ${hostId}`, () => {
      const localRepo = makeRepo()
      const remoteRepo = { ...localRepo, id: 'remote-repo', executionHostId: hostId }
      const repoMap = new Map([
        [localRepo.id, localRepo],
        [remoteRepo.id, remoteRepo]
      ])
      const local = {
        ...makeWorktree({
          id: 'local',
          instanceId: 'local',
          displayName: 'Local pin',
          branch: 'local',
          sortOrder: 0
        }),
        hostId: 'local' as const,
        isPinned: pinned
      }
      const remote = { ...local, id: 'remote', repoId: remoteRepo.id, hostId }
      const rows = buildRows(groupBy, [local, remote], repoMap, null, new Set())
      const sectioned = addHostSectionRows({
        rows,
        hostOptions: [
          { id: 'local', kind: 'local', label: 'Local', detail: '', health: 'local' },
          {
            id: hostId,
            kind: hostId.startsWith('ssh:') ? 'ssh' : 'runtime',
            label: 'Remote',
            detail: '',
            health: 'available'
          }
        ],
        workspaceHostScope: 'all',
        visibleWorkspaceHostIds: ['local', hostId],
        defaultHostId: 'local',
        localHostLabel: 'Local Mac'
      })

      it('keeps remote pins visible while local pins are collapsed', () => {
        const result = scopeHostSectionCollapse({
          rows: sectioned,
          plannedRows: rows,
          collapsedGroups: new Set([sectionKey])
        })
        expect(result.filter((row) => row.type === 'item').map((row) => row.worktree.id)).toEqual([
          'remote'
        ])
        expect(result.filter((row) => row.type === 'header').map((row) => row.collapseKey)).toEqual(
          [sectionKey, `${sectionKey}:host:${hostId}`]
        )
      })

      it('keeps local pins visible while remote pins are collapsed', () => {
        const result = scopeHostSectionCollapse({
          rows: sectioned,
          plannedRows: rows,
          collapsedGroups: new Set([`${sectionKey}:host:${hostId}`])
        })
        expect(result.filter((row) => row.type === 'item').map((row) => row.worktree.id)).toEqual([
          'local'
        ])
      })

      it('retains remote collapse ownership when it is the only visible host', () => {
        const remoteRows = buildRows(groupBy, [remote], repoMap, null, new Set())
        const result = scopeHostSectionCollapse({
          rows: remoteRows,
          plannedRows: remoteRows,
          collapsedGroups: new Set([`${sectionKey}:host:${hostId}`])
        })
        expect(result.filter((row) => row.type === 'item')).toEqual([])
        expect(result.filter((row) => row.type === 'header').map((row) => row.collapseKey)).toEqual(
          [`${sectionKey}:host:${hostId}`]
        )
      })
    })
  }
}

it('defers only lane collapse and retains unrelated project/lineage collapse', () => {
  const groups = new Set([
    'pinned',
    'all',
    'pr:in-progress',
    'workspace-status:done',
    'repo:1',
    'lineage:local|parent'
  ])
  expect([...deferHostSectionCollapse(groups, false)]).toEqual(['repo:1', 'lineage:local|parent'])
  expect(groups.size).toBe(6)
  const unchanged = new Set(['repo:1'])
  expect(deferHostSectionCollapse(unchanged, false)).toBe(unchanged)
})

it('keeps a collapsed project group on both hosts without leaking an empty nested group', () => {
  const group = (id: string, parentGroupId: string | null): GroupHeaderRow => ({
    type: 'header',
    key: `project-group:${id}`,
    label: id,
    count: 0,
    icon: { kind: 'project' },
    projectGroupDepth: parentGroupId ? 1 : 0,
    projectGroup: {
      id,
      name: id,
      parentGroupId,
      parentPath: null,
      createdFrom: 'manual',
      isCollapsed: false,
      color: null,
      tabOrder: 0,
      createdAt: 0,
      updatedAt: 0
    }
  })
  const localRepo = makeRepo()
  const remoteRepo = { ...localRepo, id: 'remote-repo', executionHostId: 'ssh:remote' as const }
  const local = makeWorktree({
    id: 'local-item',
    instanceId: 'local-item',
    displayName: 'Local',
    branch: 'main',
    sortOrder: 0
  })
  const remote = {
    ...local,
    id: 'remote-item',
    repoId: remoteRepo.id,
    hostId: 'ssh:remote' as const
  }
  const members = buildRows(
    'repo',
    [local, remote],
    new Map([
      [localRepo.id, localRepo],
      [remoteRepo.id, remoteRepo]
    ]),
    null,
    new Set()
  ).map((row) => (row.type === 'header' ? { ...row, projectGroupDepth: 1 } : row))
  const parent = group('shared', null)
  const empty = group('nested', 'shared')
  const plannedRows = [parent, ...members, empty]
  const sectioned = addHostSectionRows({
    rows: plannedRows,
    hostOptions: [
      { id: 'local', kind: 'local', label: 'Local', detail: '', health: 'local' },
      { id: 'ssh:remote', kind: 'ssh', label: 'Remote', detail: '', health: 'available' }
    ],
    workspaceHostScope: 'all',
    visibleWorkspaceHostIds: ['local', 'ssh:remote'],
    defaultHostId: 'local',
    localHostLabel: 'Local'
  })
  const collapsed = scopeHostSectionCollapse({
    rows: sectioned,
    plannedRows,
    collapsedGroups: new Set([parent.key])
  })
  expect(collapsed.map((row) => (row.type === 'item' ? row.rowKey : row.key))).toEqual([
    'host:local',
    parent.key,
    'host:ssh:remote',
    parent.key
  ])
  expect(collapsed.filter((row) => row.type === 'host-header').map((row) => row.count)).toEqual([
    1, 1
  ])
})
