import { describe, expect, it } from 'vitest'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../src/shared/workspace-view/workspace-row-filters'
import { getMobileWorkspaceLineageGroupKey } from './mobile-workspace-lineage'
import {
  buildSections,
  buildMobileWorkspacePlan,
  NO_PROJECT_SECTION_CATALOG,
  type Worktree
} from './workspace-list-sections'
import { mobileWorktree } from './mobile-worktree-row.test-fixture'

function worktree(overrides: Partial<Worktree> = {}): Worktree {
  return mobileWorktree({
    workspaceKind: 'git',
    worktreeId: 'worktree',
    displayName: 'worktree',
    status: 'inactive',
    agents: [],
    ...overrides
  })
}

function lineageRows(worktrees: Worktree[]): Worktree[] {
  return buildSections(worktrees, 'name', NO_WORKSPACE_ROW_FILTERS, '', 'none', new Set()).flatMap(
    (section) => section.data
  )
}

describe('mobile workspace lineage', () => {
  it.each([false, true])(
    'keeps deep project identity in each occurrence (duplicate pins: %s)',
    (duplicate) => {
      const parent = worktree({ worktreeId: 'parent', isPinned: true })
      const child = worktree({
        worktreeId: 'child',
        repoId: 'repo-2',
        repo: 'Backend',
        parentWorktreeId: parent.worktreeId
      })
      const grandchild = { ...child, worktreeId: 'grandchild', parentWorktreeId: child.worktreeId }
      const filters = NO_WORKSPACE_ROW_FILTERS
      const plan = buildMobileWorkspacePlan(
        [grandchild, child, parent],
        'name',
        filters,
        '',
        'repo',
        new Set(),
        NO_PROJECT_SECTION_CATALOG,
        undefined,
        undefined,
        duplicate
      )
      const collapsed = new Set([getMobileWorkspaceLineageGroupKey(parent)])
      expect(
        plan
          .render(collapsed)
          .flatMap((section) => section.data)
          .map((row) => row.worktreeId)
      ).toEqual(duplicate ? ['parent', 'parent'] : ['parent'])
      expect(plan.render(collapsed)[0]?.data[0]).toMatchObject({
        lineageChildCount: 1,
        lineageCollapsed: true
      })
      const sections = plan.render(new Set())
      expect(sections).toHaveLength(duplicate ? 2 : 1)
      for (const section of sections) {
        expect(section.data.map((row) => row.worktreeId)).toEqual(['parent', 'child', 'grandchild'])
        expect(section.data.map((row) => row.lineageDepth)).toEqual([0, 1, 2])
        expect(section.data.map((row) => row.showProjectName)).toEqual([false, true, false])
      }
      const keys = sections.flatMap((section) => section.data.map((row) => row.sectionListKey))
      expect(new Set(keys).size).toBe(keys.length)
      const filtered = buildSections(
        [parent, child, { ...grandchild, repoId: 'repo-3' }],
        'name',
        { ...filters, filterRepoIds: ['repo-1', 'repo-3'] },
        '',
        'repo',
        new Set()
      )
      expect(
        filtered.map((section) => [
          section.key,
          section.data.map((row) => [row.worktreeId, row.lineageDepth])
        ])
      ).toEqual([
        ['pinned', [['parent', 0]]],
        ['repo:repo-3', [['grandchild', 0]]]
      ])
    }
  )

  it('does not nest stale lineage when instance ids no longer match', () => {
    const parent = worktree({
      worktreeId: 'parent',
      displayName: 'b',
      worktreeInstanceId: 'new-parent-instance'
    })
    const child = worktree({
      worktreeId: 'child',
      displayName: 'a',
      parentWorktreeId: 'parent',
      worktreeInstanceId: 'child-instance',
      lineageWorktreeInstanceId: 'child-instance',
      parentWorktreeInstanceId: 'old-parent-instance'
    })

    const rows = lineageRows([child, parent])

    expect(rows.map((row) => row.worktreeId)).toEqual(['child', 'parent'])
    expect(rows.map((row) => row.lineageDepth)).toEqual([0, 0])
  })

  it('keeps rows visible when lineage is cyclic', () => {
    const first = worktree({ worktreeId: 'first', parentWorktreeId: 'second' })
    const second = worktree({ worktreeId: 'second', parentWorktreeId: 'first' })

    const rows = lineageRows([first, second])

    expect(rows.map((row) => row.worktreeId).sort()).toEqual(['first', 'second'])
  })

  it('keeps same-id rows on different hosts visible', () => {
    const local = worktree({ worktreeId: 'shared', displayName: 'a', hostId: 'local' })
    const remote = worktree({ worktreeId: 'shared', displayName: 'b', hostId: 'ssh:builder' })

    const rows = lineageRows([local, remote])

    expect(rows.map((row) => row.hostId)).toEqual(['local', 'ssh:builder'])
  })
})
