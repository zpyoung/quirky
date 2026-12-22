import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  buildSidebarRows,
  headerKeys,
  headerRows,
  makeProjectGroup,
  repo,
  worktree
} from './worktree-list-groups-test-fixtures'

const repoA: Repo = { ...repo, id: 'repo-a', displayName: 'alpha' }
const repoB: Repo = { ...repo, id: 'repo-b', displayName: 'beta' }
const repoC: Repo = { ...repo, id: 'repo-c', displayName: 'gamma' }
const repos = [repoA, repoB, repoC]

function child(id: string, owner: Repo, lastActivityAt: number): Worktree {
  return { ...worktree, id, repoId: owner.id, displayName: id, lastActivityAt }
}

describe('buildRows project grouping order', () => {
  // Activity: C (300) is freshest, then A (200), then B (100). wAStale (50) is
  // an older sibling of A so a repo's rank is its max child, not its first.
  const wA = child('wt-a', repoA, 200)
  const wAStale = child('wt-a-stale', repoA, 50)
  const wB = child('wt-b', repoB, 100)
  const wC = child('wt-c', repoC, 300)
  const bac = [repoB.id, repoA.id, repoC.id]

  it.each([
    [
      'orders repo headers by explicit repoOrder, not first-encounter',
      [wC, wA, wB],
      bac,
      'manual',
      ['repo:repo-b', 'repo:repo-a', 'repo:repo-c']
    ],
    [
      // Only repoB is in repoOrder; repoA and repoC fall through to label sort.
      'places unknown repo ids last and sorts them by label',
      [wC, wA, wB],
      [repoB.id],
      'manual',
      ['repo:repo-b', 'repo:repo-a', 'repo:repo-c']
    ],
    [
      // The input is name-sorted, so the timestamp must be computed, not taken from encounter order.
      'orders repo headers by max(lastActivityAt) per repo in Recent mode',
      [wA, wB, wC],
      bac,
      'recent',
      ['repo:repo-c', 'repo:repo-a', 'repo:repo-b']
    ]
  ] as const)('%s', (_title, worktrees, repoOrder, projectOrderBy, expected) => {
    const rows = buildSidebarRows('repo', [...worktrees], { repos, repoOrder, projectOrderBy })

    expect(headerKeys(rows)).toEqual(expected)
  })

  it("uses each repo's freshest visible child, not its first, in Recent mode", () => {
    const rows = buildSidebarRows('repo', [wAStale, wA, wB, wC], {
      repos,
      projectOrderBy: 'recent'
    })

    expect(rows).toMatchObject([
      { type: 'header', key: 'repo:repo-c' },
      { type: 'item', worktree: { id: 'wt-c' } },
      { type: 'header', key: 'repo:repo-a' },
      // Child rows keep their input order; only the header rank uses max activity.
      { type: 'item', worktree: { id: 'wt-a-stale' } },
      { type: 'item', worktree: { id: 'wt-a' } },
      { type: 'header', key: 'repo:repo-b' },
      { type: 'item', worktree: { id: 'wt-b' } }
    ])
  })

  it('keeps the main workspace first inside its project group in Recent mode', () => {
    const main = { ...child('wt-a-main', repoA, 10), isMainWorktree: true }
    const freshChild = child('wt-a-fresh-child', repoA, 500)

    const rows = buildSidebarRows('repo', [freshChild, wB, main], {
      repos,
      projectOrderBy: 'recent'
    })

    expect(rows).toMatchObject([
      { type: 'header', key: 'repo:repo-a' },
      { type: 'item', worktree: { id: 'wt-a-main' } },
      { type: 'item', worktree: { id: 'wt-a-fresh-child' } },
      { type: 'header', key: 'repo:repo-b' },
      { type: 'item', worktree: { id: 'wt-b' } }
    ])
  })

  it('builds rows for a very large repo-group list', () => {
    const many = Array.from({ length: 130_000 }, (_, index): Repo => ({
      ...repo,
      id: `repo-${index}`,
      displayName: `repo ${index}`
    }))
    const worktrees = many.map((owner, index) => ({
      ...worktree,
      id: `wt-${index}`,
      repoId: owner.id,
      displayName: `workspace ${index}`
    }))

    const rows = buildSidebarRows('repo', worktrees, { repos: many })

    expect(rows).toHaveLength(many.length * 2)
    expect(rows[0]).toMatchObject({ type: 'header', key: 'repo:repo-0' })
    expect(rows.at(-1)).toMatchObject({ type: 'item', worktree: { id: 'wt-129999' } })
  })
})

describe('buildRows Recent project order fallbacks', () => {
  it('sorts placeholder projects after projects with activity', () => {
    // empty.addedAt (999) is numerically higher than active's worktree (100),
    // but a real activity timestamp must always outrank an addedAt fallback.
    const active: Repo = { ...repo, id: 'repo-active', displayName: 'active', addedAt: 0 }
    const empty: Repo = { ...repo, id: 'repo-empty', displayName: 'empty', addedAt: 999 }

    const rows = buildSidebarRows('repo', [child('wt-active', active, 100)], {
      repos: [active, empty],
      projectOrderBy: 'recent',
      placeholderRepoIds: [empty.id]
    })

    expect(headerKeys(rows)).toEqual(['repo:repo-active', 'repo:repo-empty'])
  })
})

describe('project groups', () => {
  const group = makeProjectGroup()
  const member = (base: Repo, projectGroupOrder?: number): Repo => ({
    ...base,
    projectGroupId: group.id,
    ...(projectGroupOrder === undefined ? {} : { projectGroupOrder })
  })

  it.each([
    [
      'orders repos inside a Project Group by projectGroupOrder in manual mode',
      [member(repoA, 1), member(repoB, 0)],
      ['repo:repo-b', 'repo:repo-a']
    ],
    [
      'falls back to repoOrder for grouped repos missing projectGroupOrder in manual mode',
      [member(repoA), member(repoB), member(repoC)],
      ['repo:repo-a', 'repo:repo-b', 'repo:repo-c']
    ],
    [
      'sorts a dragged project between repo-order fallbacks inside a group',
      [member(repoA), member(repoB), member(repoC, 500)],
      ['repo:repo-a', 'repo:repo-c', 'repo:repo-b']
    ]
  ])('%s', (_title, members, expected) => {
    const rows = buildSidebarRows(
      'repo',
      members.map((owner) => ({ ...worktree, id: `wt-${owner.id}`, repoId: owner.id })),
      { repos: members, repoOrder: members.map((owner) => owner.id), projectGroups: [group] }
    )

    expect(headerKeys(rows)).toEqual(['project-group:group-1', ...expected])
  })

  it('orders repos inside a Project Group by activity in recent mode, keeping tabOrder', () => {
    const groupA = makeProjectGroup({ id: 'group-a', tabOrder: 1 })
    const groupB = makeProjectGroup({ id: 'group-b', name: 'Infra', tabOrder: 0 })
    // repo-stale leads by projectGroupOrder, but recent mode must lift the fresher repo above it.
    const repoStale: Repo = {
      ...repo,
      id: 'repo-stale',
      displayName: 'stale',
      projectGroupId: groupA.id,
      projectGroupOrder: 0
    }
    const repoFresh: Repo = {
      ...repo,
      id: 'repo-fresh',
      displayName: 'fresh',
      projectGroupId: groupA.id,
      projectGroupOrder: 1
    }

    const rows = buildSidebarRows(
      'repo',
      [child('wt-stale', repoStale, 10), child('wt-fresh', repoFresh, 500)],
      {
        repos: [repoStale, repoFresh],
        projectOrderBy: 'recent',
        // Group headers always follow tabOrder, independent of projectOrderBy.
        projectGroups: [groupA, groupB]
      }
    )

    expect(headerKeys(rows)).toEqual([
      'project-group:group-b',
      'project-group:group-a',
      'repo:repo-fresh',
      'repo:repo-stale'
    ])
  })

  it('orders Project Group siblings by tabOrder within each parent bucket', () => {
    const rootA = makeProjectGroup({ id: 'group-root-a', tabOrder: 20 })
    const rootB = makeProjectGroup({ id: 'group-root-b', name: 'Infrastructure', tabOrder: 10 })
    const childLate = makeProjectGroup({
      id: 'group-child-late',
      name: 'late',
      parentGroupId: rootB.id,
      tabOrder: 30
    })
    const childEarly = makeProjectGroup({
      id: 'group-child-early',
      name: 'early',
      parentGroupId: rootB.id,
      tabOrder: 5
    })

    const rows = buildSidebarRows('repo', [], {
      repos: [],
      projectOrderBy: 'recent',
      projectGroups: [rootA, rootB, childLate, childEarly]
    })

    expect(headerKeys(rows)).toEqual([
      'project-group:group-root-b',
      'project-group:group-child-early',
      'project-group:group-child-late',
      'project-group:group-root-a'
    ])
    expect(headerRows(rows).map((row) => row.projectGroupDepth)).toEqual([0, 1, 1, 0])
  })
})
