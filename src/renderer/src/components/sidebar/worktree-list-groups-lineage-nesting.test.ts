import { describe, expect, it } from 'vitest'
import {
  getLineageGroupKey,
  getWorktreeLineageGroupKey
} from '../../../../shared/sidebar-list/group-keys'
import {
  getLineageRenderInfo,
  getWorktreeLineageAncestors
} from '../../../../shared/sidebar-list/worktree-lineage-projection'
import {
  buildSidebarRows,
  itemRows,
  worktree,
  type SidebarRowsOptions
} from './worktree-list-groups-test-fixtures'
import type { WorktreeLineage } from '../../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../../shared/worktree/types'

describe('buildRows workspace lineage nesting', () => {
  type ResolvedLineageWorktree = Worktree & {
    lineage: WorktreeLineage | null
    workspaceLineage?: null
    parentWorktreeId?: string | null
  }

  const parent: Worktree = {
    ...worktree,
    id: 'wt-parent',
    instanceId: 'parent-instance',
    displayName: 'coordinator'
  }
  const child: Worktree = {
    ...worktree,
    id: 'wt-child',
    instanceId: 'child-instance',
    displayName: 'worker'
  }
  const grandchild: Worktree = {
    ...worktree,
    id: 'wt-grandchild',
    instanceId: 'grandchild-instance',
    displayName: 'nested-worker'
  }
  function linkOf(owner: Worktree, above: Worktree): WorktreeLineage {
    return {
      worktreeId: owner.id,
      worktreeInstanceId: owner.instanceId!,
      parentWorktreeId: above.id,
      parentWorktreeInstanceId: above.instanceId!,
      origin: 'cli',
      capture: { source: 'terminal-context', confidence: 'inferred' },
      createdAt: 1
    }
  }
  const lineage = linkOf(child, parent)
  const grandchildLineage = linkOf(grandchild, child)
  const pinnedParent: Worktree = { ...parent, isPinned: true }
  const sideMap = { [child.id]: lineage }
  const chainSideMap = { ...sideMap, [grandchild.id]: grandchildLineage }

  const byId = (...entries: Worktree[]): Map<string, Worktree> =>
    new Map(entries.map((entry) => [entry.id, entry]))

  function nested(worktrees: Worktree[], options: SidebarRowsOptions = {}) {
    return buildSidebarRows('none', worktrees, { nestLineage: true, ...options })
  }

  function depths(rows: ReturnType<typeof nested>): [string, number | undefined][] {
    return itemRows(rows).map((row) => [row.worktree.id, row.depth])
  }

  it('keeps lineage flat when nesting is off', () => {
    const items = itemRows(
      nested([child, parent], {
        lineage: sideMap,
        nestLineage: false,
        worktreeMap: byId(parent, child)
      })
    )

    expect(items[0]).toMatchObject({ type: 'item', worktree: { id: child.id } })
    expect(items[0]).not.toHaveProperty('parentLabel')
    expect(items[1]).toMatchObject({ type: 'item', worktree: { id: parent.id } })
  })

  it('places children directly under their parent when nesting is on', () => {
    const items = itemRows(
      nested([child, parent], { lineage: sideMap, worktreeMap: byId(parent, child) })
    )

    expect(items[0]).toMatchObject({ type: 'item', worktree: { id: parent.id } })
    expect(items[1]).toMatchObject({ type: 'item', worktree: { id: child.id }, depth: 1 })
  })

  it('keeps same-id parent and child lineages partitioned by host', () => {
    const parentA: Worktree = { ...parent, hostId: 'local' }
    const childA: ResolvedLineageWorktree = { ...child, hostId: 'local', lineage }
    const parentB: Worktree = {
      ...parent,
      hostId: 'ssh:host-b',
      instanceId: 'parent-instance-b'
    }
    const childB: ResolvedLineageWorktree = {
      ...child,
      hostId: 'ssh:host-b',
      instanceId: 'child-instance-b',
      lineage: {
        ...lineage,
        worktreeInstanceId: 'child-instance-b',
        parentWorktreeInstanceId: 'parent-instance-b'
      }
    }

    const rows = nested([childA, parentA, childB, parentB], {
      collapsed: [getWorktreeLineageGroupKey(parentA)],
      worktreeMap: byId(parentA, childA)
    })

    expect(
      itemRows(rows).map((row) => [
        row.worktree.hostId,
        row.worktree.id,
        row.depth,
        row.lineageCollapsed
      ])
    ).toEqual([
      ['local', parent.id, 0, true],
      ['ssh:host-b', parent.id, 0, false],
      ['ssh:host-b', child.id, 1, undefined]
    ])
  })

  it('nests stable-update resolved legacy lineage when generalized lineage is absent', () => {
    const workspaces =
      '32a0226d-9f33-42e8-8b7b-24867dea06d4::/Users/jinwoo/quirky/workspaces/quirky'
    const parentId = `${workspaces}/assigned-issues`
    const childId = `${workspaces}/issue-9276-nested-ssh-runtime-routing`
    const secondChildId = `${workspaces}/issue-9744-terminal-close-lifecycle`
    const resolvedParent: ResolvedLineageWorktree = {
      ...parent,
      id: parentId,
      instanceId: 'b0ffd635-91cd-424f-b804-80d4bb277a4c',
      lineage: null,
      workspaceLineage: null
    }
    const resolved = (id: string, instanceId: string): ResolvedLineageWorktree => {
      const entry: Worktree = { ...child, id, instanceId }
      return {
        ...entry,
        lineage: {
          ...linkOf(entry, resolvedParent),
          capture: { source: 'explicit-cli-flag', confidence: 'explicit' }
        },
        workspaceLineage: null
      }
    }
    const resolvedChild = resolved(childId, '1ceb9823-aa98-4f79-8eaa-af0b3a3d551b')
    const secondResolvedChild = resolved(secondChildId, '87e2ef9a-99d3-48e3-9a53-3d1a979b5417')

    const rows = nested([secondResolvedChild, resolvedChild, resolvedParent], {
      worktreeMap: byId(resolvedParent, resolvedChild, secondResolvedChild)
    })

    expect(depths(rows)).toEqual([
      [parentId, 0],
      [secondChildId, 1],
      [childId, 1]
    ])
    expect(itemRows(rows)[0]).toMatchObject({
      lineageChildCount: 2,
      lineageChildWorktreeIds: [secondChildId, childId],
      lineageCollapsed: false
    })
  })

  it('rejects stale resolved lineage after a parent instance is replaced', () => {
    const resolvedChild: ResolvedLineageWorktree = {
      ...child,
      lineage: { ...lineage, parentWorktreeInstanceId: 'replaced-parent-instance' }
    }

    const rows = nested([resolvedChild, parent], { worktreeMap: byId(parent, resolvedChild) })

    expect(itemRows(rows).map((row) => row.depth)).toEqual([0, 0])
  })

  it('keeps mixed cyclic lineage participants visible as roots', () => {
    const rows = nested([grandchild, child, parent], {
      lineage: { ...sideMap, [parent.id]: linkOf(parent, child) },
      worktreeMap: byId(parent, child, grandchild)
    })

    expect(depths(rows)).toEqual([
      [grandchild.id, 0],
      [child.id, 0],
      [parent.id, 0]
    ])
  })

  it('resolves inline-only ancestor chains for reveal and temporary picker expansion', () => {
    const resolvedChild: ResolvedLineageWorktree = { ...child, lineage }
    const resolvedGrandchild: ResolvedLineageWorktree = {
      ...grandchild,
      lineage: grandchildLineage
    }

    expect(
      getWorktreeLineageAncestors(
        resolvedGrandchild,
        {},
        byId(parent, resolvedChild, resolvedGrandchild)
      ).map((entry) => entry.id)
    ).toEqual([child.id, parent.id])
  })

  it('keeps a resolved child at the root when its parent is missing', () => {
    const resolvedChild: ResolvedLineageWorktree = { ...child, lineage }

    expect(itemRows(nested([resolvedChild]))[0]).toMatchObject({ depth: 0 })
  })

  it.each([
    ['repo', { repoId: 'other-repo' }, [0, 1]],
    ['host', { hostId: 'ssh:other-host' as const }, [0, 0]],
    ['project', { projectId: 'github:other/project' }, [0, 1]]
  ] as const)('applies the known %s lineage boundary', (_label, boundary, expected) => {
    const known = {
      repoId: 'repo-1',
      hostId: 'local' as const,
      projectId: 'github:stablyai/orca'
    }
    const boundedChild: ResolvedLineageWorktree = { ...child, ...known, lineage }

    const boundedParent: Worktree = { ...parent, ...known, ...boundary }

    const rows = nested([boundedChild, boundedParent], {
      worktreeMap: byId(boundedParent, boundedChild)
    })

    expect(itemRows(rows).map((row) => row.depth)).toEqual(expected)
  })

  it('keeps the hydrated lineage side-map authoritative when inline metadata disagrees', () => {
    const otherParent: Worktree = {
      ...parent,
      id: 'wt-other-parent',
      instanceId: 'other-parent-instance'
    }
    const resolvedChild: ResolvedLineageWorktree = {
      ...child,
      parentWorktreeId: parent.id,
      lineage
    }

    const rows = nested([resolvedChild, parent, otherParent], {
      lineage: { [child.id]: linkOf(child, otherParent) },
      worktreeMap: byId(parent, otherParent, resolvedChild)
    })

    expect(depths(rows)).toEqual([
      [parent.id, 0],
      [otherParent.id, 0],
      [child.id, 1]
    ])
  })

  it('supports nested lineage chains beyond one level', () => {
    const items = itemRows(
      nested([grandchild, child, parent], {
        lineage: chainSideMap,
        worktreeMap: byId(parent, child, grandchild)
      })
    )

    expect(items.map((row) => row.worktree.id)).toEqual([parent.id, child.id, grandchild.id])
    expect(items[0]).toMatchObject({
      type: 'item',
      depth: 0,
      lineageChildCount: 1,
      lineageCollapsed: false
    })
    expect(items[1]).toMatchObject({
      type: 'item',
      worktree: { id: child.id },
      depth: 1,
      lineageChildCount: 1
    })
    expect(items[2]).toMatchObject({
      type: 'item',
      worktree: { id: grandchild.id },
      depth: 2,
      lineageChildCount: 0
    })
  })

  it('collapses descendants under lineage parents', () => {
    const items = itemRows(
      nested([grandchild, child, parent], {
        collapsed: [getLineageGroupKey(parent.id)],
        lineage: chainSideMap,
        worktreeMap: byId(parent, child, grandchild)
      })
    )

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      type: 'item',
      worktree: { id: parent.id },
      lineageChildCount: 1,
      lineageChildWorktreeIds: [child.id],
      lineageCollapsed: true
    })
  })

  const staleLineage = { ...lineage, parentWorktreeInstanceId: 'old-parent-instance' }

  it('does not create a parent group for stale instance links', () => {
    const rows = nested([child], {
      lineage: { [child.id]: staleLineage },
      worktreeMap: byId(parent, child)
    })

    expect(itemRows(rows)[0]).toMatchObject({
      type: 'item',
      worktree: { id: child.id },
      depth: 0
    })
  })

  it('marks stale instance links as missing for shared context-menu validation', () => {
    const info = getLineageRenderInfo(
      child,
      { [child.id]: staleLineage },
      byId(parent, child),
      new Set()
    )

    expect(info).toMatchObject({ state: 'missing' })
  })

  it('nests unpinned children under a pinned parent in Pinned', () => {
    const rows = nested([child, pinnedParent], {
      lineage: sideMap,
      worktreeMap: byId(pinnedParent, child)
    })

    expect(rows[0]).toMatchObject({ type: 'header', key: 'pinned', count: 2 })
    expect(itemRows(rows).map((row) => [row.worktree.id, row.depth, row.sectionKey])).toEqual([
      [pinnedParent.id, 0, 'pinned'],
      [child.id, 1, 'pinned']
    ])
    expect(rows.some((row) => row.type === 'header' && row.key === 'all')).toBe(false)
  })

  it('nests grandchildren under a pinned ancestor in Pinned', () => {
    const rows = nested([grandchild, child, pinnedParent], {
      lineage: chainSideMap,
      worktreeMap: byId(pinnedParent, child, grandchild)
    })

    expect(depths(rows)).toEqual([
      [pinnedParent.id, 0],
      [child.id, 1],
      [grandchild.id, 2]
    ])
  })

  it('duplicates a pinned parent tree into All when the policy allows it', () => {
    const rows = nested([child, pinnedParent], {
      lineage: sideMap,
      worktreeMap: byId(pinnedParent, child),
      showPinnedInGroups: true
    })

    expect(itemRows(rows).map((row) => [row.sectionKey, row.worktree.id, row.depth])).toEqual([
      ['pinned', pinnedParent.id, 0],
      ['pinned', child.id, 1],
      ['all', pinnedParent.id, 0],
      ['all', child.id, 1]
    ])
  })

  it('nests a pinned child under its pinned parent in Pinned', () => {
    const pinnedChild: Worktree = { ...child, isPinned: true }

    const rows = nested([pinnedChild, pinnedParent], {
      lineage: sideMap,
      worktreeMap: byId(pinnedParent, pinnedChild)
    })

    expect(depths(rows)).toEqual([
      [pinnedParent.id, 0],
      [pinnedChild.id, 1]
    ])
  })

  it('keeps pinned children in Pinned without a parent badge', () => {
    const pinnedChild: Worktree = { ...child, isPinned: true }

    const rows = nested([parent, pinnedChild], {
      lineage: sideMap,
      worktreeMap: byId(parent, pinnedChild)
    })

    expect(rows[0]).toMatchObject({ type: 'header', key: 'pinned' })
    expect(rows[1]).toMatchObject({ type: 'item', worktree: { id: child.id } })
    expect(rows[1]).not.toHaveProperty('parentLabel')
  })
})
