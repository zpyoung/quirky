import { describe, expect, it } from 'vitest'
import { DEFAULT_WORKSPACE_STATUSES } from '../../../src/shared/workspace-statuses'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../src/shared/workspace-view/workspace-row-filters'
import { CREATE_GRACE_MS } from '../../../src/shared/workspace-view/workspace-row-sort'
import { getMobileWorkspaceLineageGroupKey } from './mobile-workspace-lineage'
import { mobileWorktree } from './mobile-worktree-row.test-fixture'
import { getWorktreeDotStatus, hostSortsByStamps } from './workspace-list-ordering'
import {
  NO_PROJECT_SECTION_CATALOG,
  buildSections,
  filterWorktrees,
  getWorktreeStatus,
  sortWorktrees,
  type FilterState,
  type ProjectSectionCatalog,
  type Section,
  type Worktree
} from './workspace-list-sections'

function worktree(overrides: Partial<Worktree> = {}): Worktree {
  return mobileWorktree({ workspaceKind: 'git', status: 'inactive', agents: [], ...overrides })
}

/** A row whose id and display name are the same word. */
function named(name: string, overrides: Partial<Worktree> = {}): Worktree {
  return worktree({ worktreeId: name, displayName: name, ...overrides })
}

type BuildOptions = {
  sort?: Parameters<typeof buildSections>[1]
  filters?: Partial<FilterState>
  search?: string
  group?: Parameters<typeof buildSections>[4]
  localPins?: string[]
  catalog?: ProjectSectionCatalog
  statuses?: Parameters<typeof buildSections>[7]
  collapsed?: Set<string>
  showPinnedInGroups?: boolean
}

function build(rows: Worktree[], options: BuildOptions = {}): Section[] {
  return buildSections(
    rows,
    options.sort ?? 'name',
    { ...NO_WORKSPACE_ROW_FILTERS, ...options.filters },
    options.search ?? '',
    options.group ?? 'none',
    new Set(options.localPins),
    options.catalog,
    options.statuses,
    options.collapsed,
    options.showPinnedInGroups
  )
}

function ids(rows: readonly Worktree[] | undefined) {
  return rows?.map((row) => row.worktreeId)
}

function headers(sections: Section[]) {
  return sections.map(({ key, title }) => ({ key, title }))
}

/** Sections without the header's repo record, for whole-value comparison. */
function withoutRepo(sections: Section[]) {
  return sections.map(({ repo: _repo, ...section }) => section)
}

// A catalog of [displayName, id] repos with no project rows, as an old desktop answers.
function catalogOf(...repos: [string, string][]): ProjectSectionCatalog {
  return {
    ...NO_PROJECT_SECTION_CATALOG,
    repos: repos.map(([displayName, id]) => ({ id, displayName, path: `/repos/${id}` }))
  }
}

describe('filterWorktrees', () => {
  const main = named('main', { branch: 'main', isMainWorktree: true })
  // A folder workspace has no branch, so the legacy default-branch heuristic cannot see it.
  const folder = worktree({
    workspaceKind: 'folder-workspace',
    worktreeId: 'folder:workspace-1',
    branch: '',
    isMainWorktree: true
  })
  const legacyFolder = worktree({
    workspaceKind: 'folder-workspace',
    worktreeId: 'folder:legacy-1',
    branch: ''
  })
  const sleeping = { hideSleepingWorkspaces: true }
  const noDefaultBranch = { hideDefaultBranchWorkspace: true }

  it.each<[string, Worktree[], Partial<FilterState>, Worktree[]?]>([
    ['hides archived worktrees', [named('visible'), named('archived', { isArchived: true })], {}],
    [
      'uses host sidebar activity for sleeping filtering when available',
      [
        named('visible', { hasHostSidebarActivity: true }),
        named('retained-pty-only', {
          status: 'active',
          liveTerminalCount: 3,
          hasHostSidebarActivity: false
        })
      ],
      sleeping
    ],
    [
      'uses the host-provided main-worktree flag for default branch hiding',
      [
        named('feature-main', { branch: 'main', isMainWorktree: false }),
        named('main', { branch: 'main', isMainWorktree: true })
      ],
      noDefaultBranch
    ],
    [
      'keeps a sleeping main worktree visible under hide-sleeping by default (#8873)',
      [main, named('feature', { isMainWorktree: false })],
      sleeping
    ],
    ['keeps a sleeping folder workspace visible under hide-sleeping', [folder], sleeping, [folder]],
    [
      're-hides the sleeping main worktree when the desktop setting is off',
      [main],
      { ...sleeping, alwaysShowDefaultBranchWorkspace: false },
      []
    ],
    [
      'falls back to the branch heuristic for hosts that omit isMainWorktree',
      [named('legacy-main', { branch: 'refs/heads/master' })],
      sleeping
    ],
    [
      'keeps a sleeping folder workspace on hosts that omit isMainWorktree',
      [legacyFolder],
      sleeping,
      [legacyFolder]
    ],
    [
      'lets hide-default-branch still win over the sleeping exemption',
      [main],
      { ...sleeping, ...noDefaultBranch },
      []
    ],
    [
      'keeps folder workspaces when default branch hiding is enabled',
      [folder],
      noDefaultBranch,
      [folder]
    ]
  ])('%s', (_name, rows, filters, kept) => {
    // Without an explicit expectation, only the first row survives.
    expect(filterWorktrees(rows, { ...NO_WORKSPACE_ROW_FILTERS, ...filters }, '')).toEqual(
      kept ?? [rows[0]]
    )
  })

  it("drops other-client rows only while the desktop's Hide other-client workspaces is on", () => {
    const mine = named('mine')
    const other = named('other', { desktopOtherClient: true })
    const hiding = { ...NO_WORKSPACE_ROW_FILTERS, hideWorkspacesFromOtherDevices: true }

    expect(filterWorktrees([mine, other], hiding, '')).toEqual([mine])
    expect(filterWorktrees([mine, other], NO_WORKSPACE_ROW_FILTERS, '')).toEqual([mine, other])
  })
})

describe('getWorktreeStatus', () => {
  it('uses host sidebar inactivity for the row status dot when available', () => {
    const row = worktree({ status: 'active', liveTerminalCount: 3, hasHostSidebarActivity: false })
    expect(getWorktreeStatus(row)).toBe('inactive')
  })

  it('marks host sidebar activity active when runtime status has not caught up', () => {
    expect(getWorktreeStatus(worktree({ hasHostSidebarActivity: true }))).toBe('active')
  })
})

describe('getWorktreeDotStatus', () => {
  it('shows the host’s agent verdict and keeps the phone rule for activity and unknown states', () => {
    const row = worktree({ status: 'active', hasHostSidebarActivity: true })
    expect(getWorktreeDotStatus({ ...row, sidebarStatus: 'failed' })).toBe('failed')
    expect(getWorktreeDotStatus({ ...row, sidebarStatus: 'inactive' })).toBe('active')
    expect(getWorktreeDotStatus({ ...row, sidebarStatus: 'from-a-newer-host' })).toBe('active')
    expect(getWorktreeDotStatus(row)).toBe('active')
  })
})

describe('sortWorktrees', () => {
  const now = 10_000

  it.each<[string, Parameters<typeof sortWorktrees>[1], Worktree[], string[], number?]>([
    [
      'matches desktop Name sort by display name',
      'name',
      [
        worktree({ worktreeId: 'beta', displayName: 'Beta', repo: 'aaa' }),
        worktree({ worktreeId: 'alpha', displayName: 'Alpha', repo: 'zzz' })
      ],
      ['alpha', 'beta']
    ],
    [
      'uses desktop display-name tie-breaks in Manual sort mode',
      'manual',
      [
        worktree({ worktreeId: 'zed', displayName: 'Zed', manualOrder: 10 }),
        worktree({ worktreeId: 'alpha', displayName: 'Alpha', manualOrder: 10 })
      ],
      ['alpha', 'zed']
    ],
    [
      'uses desktop display-name tie-breaks for equal persisted smart ranks',
      'smart',
      [
        worktree({ worktreeId: 'zed', displayName: 'Zed', sortOrder: 20, unread: true }),
        worktree({
          worktreeId: 'alpha',
          displayName: 'Alpha',
          sortOrder: 20,
          status: 'working',
          lastOutputAt: 100
        })
      ],
      ['alpha', 'zed']
    ],
    [
      'ranks Recent by desktop activity, not terminal output',
      'recent',
      [
        named('streaming', { lastActivityAt: 100, lastOutputAt: 1_000 }),
        named('touched', { lastActivityAt: 200, lastOutputAt: 1 })
      ],
      ['touched', 'streaming']
    ],
    [
      // Display names are deliberately reverse-alphabetical to prove status ranks.
      'falls back to agent attention order in Smart when no desktop ranks exist',
      'smart',
      [
        worktree({ worktreeId: 'idle', displayName: 'Aardvark' }),
        worktree({ worktreeId: 'working', displayName: 'Yak', status: 'working' }),
        worktree({ worktreeId: 'needs-permission', displayName: 'Zebra', status: 'permission' })
      ],
      ['needs-permission', 'working', 'idle']
    ],
    [
      'keeps desktop-ranked rows above unranked attention-fallback rows in Smart',
      'smart',
      [named('unranked-working', { status: 'working' }), named('ranked', { sortOrder: 5 })],
      ['ranked', 'unranked-working']
    ],
    [
      'matches desktop Recent create grace for newly-created workspaces',
      'recent',
      [
        named('active', { lastActivityAt: now + CREATE_GRACE_MS - 2_000 }),
        named('created', { lastActivityAt: 100, createdAt: now - 1_000 })
      ],
      ['created', 'active'],
      now
    ],
    [
      'matches desktop Repo sort by repo display name then workspace display name',
      'repo',
      [
        worktree({ worktreeId: 'beta-bravo', repo: 'Beta Repo', displayName: 'Bravo' }),
        worktree({ worktreeId: 'beta-alpha', repo: 'Beta Repo', displayName: 'Alpha' }),
        worktree({ worktreeId: 'alpha-zed', repo: 'Alpha Repo', displayName: 'Zed' })
      ],
      ['alpha-zed', 'beta-alpha', 'beta-bravo']
    ],
    [
      'uses desktop localeCompare semantics for Repo sort names',
      'repo',
      [
        worktree({ worktreeId: 'accent-repo', repo: 'áb repo', displayName: 'Alpha' }),
        worktree({ worktreeId: 'plain-repo', repo: 'ab repo', displayName: 'Zed' })
      ],
      ['plain-repo', 'accent-repo']
    ]
  ])('%s', (_name, mode, rows, expected, at) => {
    expect(ids(sortWorktrees(rows, mode, at))).toEqual(expected)
  })
})

describe('sortWorktrees with host stamps', () => {
  const stampedRow = (name: string, displayName: string, overrides: Partial<Worktree>) =>
    worktree({ worktreeId: name, displayName, sortedByStamps: true, ...overrides })

  it('sorts by the host’s stamps when it writes them, with no output or saved ranks', () => {
    const rows = [
      stampedRow('rest', 'A', { lastActivityAt: 900, lastOutputAt: 5_000, sortOrder: 9 }),
      stampedRow('done', 'B', { lastActivityAt: 10, smartTier: 'done', smartAt: 20, unread: true }),
      stampedRow('needs-you', 'C', { lastActivityAt: 5, smartTier: 'needs-you', smartAt: 1 }),
      // A row from an older paired server writes no tier: it rests by Recent among them.
      worktree({ worktreeId: 'older', displayName: 'D', lastActivityAt: 950 })
    ]
    expect(ids(sortWorktrees(rows, 'smart'))).toEqual(['needs-you', 'done', 'older', 'rest'])
    expect(ids(sortWorktrees(rows, 'recent'))).toEqual(['older', 'rest', 'done', 'needs-you'])
  })

  it('keeps the host’s order when a filter leaves only an older server’s rows', () => {
    const stamped = worktree({ worktreeId: 'stamped', lastActivityAt: 1, sortedByStamps: true })
    const quiet = worktree({ worktreeId: 'quiet', displayName: 'A', lastActivityAt: 10 })
    const busy = worktree({ worktreeId: 'busy', displayName: 'B', lastActivityAt: 5, createdAt: 0 })
    const hostStamps = hostSortsByStamps([stamped, quiet, busy])
    expect(ids(sortWorktrees([quiet, busy], 'recent', 0, hostStamps))).toEqual(['quiet', 'busy'])
    // Without the host's answer the phone applies the new-workspace grace.
    expect(ids(sortWorktrees([quiet, busy], 'recent', 0))).toEqual(['busy', 'quiet'])
  })

  it('a Done the user has seen rests by Recent (owner decision Q1)', () => {
    const rows = [
      stampedRow('seen', 'A', { lastActivityAt: 30, smartTier: 'done', smartAt: 30 }),
      stampedRow('working', 'B', { lastActivityAt: 1, smartTier: 'working', smartAt: 1 })
    ]
    expect(ids(sortWorktrees(rows, 'smart'))).toEqual(['working', 'seen'])
  })
})

describe('buildSections', () => {
  const statuses = DEFAULT_WORKSPACE_STATUSES
  const inProgress = { workspaceStatus: 'in-progress' }

  it('keys same-id rows by host inside a section', () => {
    const worktreeId = 'repo-1::/work/quirky'
    const sections = build([
      worktree({ worktreeId, hostId: 'local' }),
      worktree({ worktreeId, hostId: 'ssh:builder' })
    ])
    const keys = sections[0]?.data.map((item) => item.sectionListKey) ?? []

    expect(new Set(keys).size).toBe(2)
    expect(keys).toEqual(
      expect.arrayContaining([`all:local|${worktreeId}`, `all:ssh:builder|${worktreeId}`])
    )
  })

  it('uses desktop manual order ranks in Manual sort mode', () => {
    const sections = build(
      [
        named('low', { manualOrder: 10 }),
        named('high', { manualOrder: 30 }),
        named('fallback', { sortOrder: 20 })
      ],
      { sort: 'manual', group: 'workspace-status', statuses }
    )

    expect(ids(sections[0]?.data)).toEqual(['high', 'fallback', 'low'])
  })

  it('uses desktop-persisted smart order before mobile fallback signals', () => {
    const sections = build(
      [
        named('mobile-fallback-first', {
          sortOrder: 10,
          status: 'working',
          unread: true,
          lastOutputAt: 100
        }),
        named('desktop-first', { sortOrder: 30, lastOutputAt: 1 })
      ],
      { sort: 'smart', group: 'workspace-status', statuses }
    )

    expect(ids(sections.flatMap((section) => section.data))).toEqual([
      'desktop-first',
      'mobile-fallback-first'
    ])
  })

  it('keeps a desktop-ranked parent and child stack above unrelated active rows', () => {
    const sections = build(
      [
        worktree({
          worktreeId: 'active',
          displayName: 'Overlapping tui output',
          sortOrder: 10,
          status: 'working',
          unread: true,
          lastOutputAt: 100
        }),
        worktree({
          worktreeId: 'child',
          displayName: 'Agent Session History resume (PR2)',
          parentWorktreeId: 'parent',
          sortOrder: 20
        }),
        worktree({ worktreeId: 'parent', displayName: 'Add agents to mobile', sortOrder: 30 })
      ],
      { sort: 'smart', group: 'repo', catalog: catalogOf(['quirky', 'repo-1']), statuses }
    )

    expect(ids(sections[0]?.data)).toEqual(['parent', 'child', 'active'])
    expect(sections[0]?.data.map((item) => item.lineageDepth)).toEqual([0, 1, 0])
  })

  it('keeps the main workspace first inside repo-grouped sections like desktop', () => {
    const sections = build(
      [
        named('child', { sortOrder: 30, isMainWorktree: false }),
        named('main', { sortOrder: 10, isMainWorktree: true })
      ],
      { sort: 'smart', group: 'repo', catalog: catalogOf(['quirky', 'repo-1']) }
    )

    expect(ids(sections[0]?.data)).toEqual(['main', 'child'])
  })

  it('renders empty repo sections from repo placeholders in repo grouping', () => {
    const sections = build([worktree()], {
      sort: 'manual',
      group: 'repo',
      catalog: catalogOf(['quirky', 'repo-1'], ['zoom-img', 'repo-missing'])
    })
    const shape = withoutRepo(sections).map((section) => ({
      ...section,
      data: section.data.map(
        ({
          sectionListKey: _sectionListKey,
          lineageDepth: _lineageDepth,
          lineageChildCount: _lineageChildCount,
          lineageCollapsed: _lineageCollapsed,
          isLastLineageChild: _isLastLineageChild,
          showProjectName: _showProjectName,
          ...item
        }) => item
      )
    }))

    expect(shape).toEqual([
      { key: 'repo:repo-1', title: 'quirky', data: [worktree()] },
      { key: 'repo:repo-missing', title: 'zoom-img', data: [] }
    ])
  })

  it('does not render empty repo sections outside repo grouping', () => {
    const catalog = catalogOf(['zoom-img', 'repo-missing'])
    expect(build([], { sort: 'manual', catalog })).toEqual([])
  })

  it('applies repo filters and search to empty repo sections', () => {
    const sections = build([], {
      sort: 'manual',
      group: 'repo',
      search: 'zoom',
      filters: { filterRepoIds: ['repo-matching', 'repo-hidden'] },
      catalog: catalogOf(
        ['zoom-img', 'repo-matching'],
        ['repo', 'repo-hidden'],
        ['zoom-hidden', 'repo-unfiltered']
      )
    })

    expect(withoutRepo(sections)).toEqual([
      { key: 'repo:repo-matching', title: 'zoom-img', data: [] }
    ])
  })

  it('does not add an empty repo section when all of its worktrees are filtered out', () => {
    const sleeping = worktree({
      repoId: 'repo-sleeping',
      repo: 'sleeping-repo',
      hasHostSidebarActivity: false
    })
    const sections = build([sleeping], {
      sort: 'manual',
      group: 'repo',
      filters: { hideSleepingWorkspaces: true },
      catalog: catalogOf(['sleeping-repo', 'repo-sleeping'], ['empty-repo', 'repo-empty'])
    })

    expect(withoutRepo(sections)).toEqual([
      { key: 'repo:repo-empty', title: 'empty-repo', data: [] }
    ])
  })

  it("groups by PR into the desktop's lanes, order and labels", () => {
    const sections = build(
      [
        named('none'),
        named('open', { linkedPR: { number: 1, state: 'open' } }),
        named('merged', { linkedPR: { number: 2, state: 'merged' } }),
        named('uncached', { linkedPR: { number: 3, state: 'unknown' } })
      ],
      { group: 'pr-status' }
    )
    expect(headers(sections)).toEqual([
      { key: 'pr:done', title: 'Done' },
      { key: 'pr:in-review', title: 'In review' },
      { key: 'pr:in-progress', title: 'In progress' }
    ])
    expect(ids(sections.at(-1)?.data)).toEqual(['none', 'uncached'])
  })

  it('groups by desktop workspace status labels and order', () => {
    const sections = build(
      [
        named('progress', { ...inProgress, status: 'working' }),
        named('review', { workspaceStatus: 'in-review', status: 'active' })
      ],
      { sort: 'manual', group: 'workspace-status', statuses }
    )

    // The desktop's default catalog order.
    expect(headers(sections)).toEqual([
      { key: 'workspace-status:in-progress', title: 'In progress' },
      { key: 'workspace-status:in-review', title: 'In review' }
    ])
  })

  it('falls back to the default status catalog when desktop sends none', () => {
    const sections = build([named('progress', { ...inProgress, status: 'working' })], {
      sort: 'manual',
      group: 'workspace-status',
      statuses: []
    })

    expect(headers(sections)).toEqual([
      { key: 'workspace-status:in-progress', title: 'In progress' }
    ])
    expect(ids(sections[0]?.data)).toEqual(['progress'])
  })

  describe.each(['none', 'repo', 'workspace-status', 'pr-status'] as const)(
    'pinned placement in %s grouping',
    (group) => {
      function placement(showPinnedInGroups: boolean) {
        const sections = build(
          [
            named('sibling', inProgress),
            named('host-pinned', { ...inProgress, isPinned: true }),
            named('local-pinned', inProgress)
          ],
          { group, localPins: ['local-pinned'], statuses, showPinnedInGroups }
        )
        const sorted = (keep: (key: string) => boolean) =>
          ids(sections.filter(({ key }) => keep(key)).flatMap(({ data }) => data))?.sort()
        return {
          pinned: sorted((key) => key === 'pinned'),
          groups: sorted((key) => key !== 'pinned')
        }
      }

      it('shows host and local pins only in Pinned by default', () => {
        expect(placement(false)).toEqual({
          pinned: ['host-pinned', 'local-pinned'],
          groups: ['sibling']
        })
      })

      it('also keeps them in their groups when the desktop setting is on', () => {
        expect(placement(true)).toEqual({
          pinned: ['host-pinned', 'local-pinned'],
          groups: ['host-pinned', 'local-pinned', 'sibling']
        })
      })
    }
  )

  describe('a pinned parent with an unpinned child', () => {
    function nesting(showPinnedInGroups: boolean) {
      const sections = build(
        [named('child', { parentWorktreeId: 'parent' }), named('parent', { isPinned: true })],
        { group: 'repo', statuses, showPinnedInGroups }
      )
      return sections.map((section) => ({
        key: section.key,
        rows: section.data.map((row) => [row.worktreeId, row.lineageDepth])
      }))
    }

    const nested = [
      ['parent', 0],
      ['child', 1]
    ]

    it('moves the child into Pinned under its parent by default', () => {
      expect(nesting(false)).toEqual([{ key: 'pinned', rows: nested }])
    })

    it('nests the child under its parent in both sections when the desktop setting is on', () => {
      expect(nesting(true)).toEqual([
        { key: 'pinned', rows: nested },
        { key: 'repo:repo-1', rows: nested }
      ])
    })
  })

  it('follows a pin through a child hidden by search, like desktop', () => {
    const sections = build(
      [
        worktree({ worktreeId: 'root', displayName: 'alpha-root', isPinned: true }),
        named('middle', { parentWorktreeId: 'root' }),
        worktree({ worktreeId: 'leaf', displayName: 'alpha-sub', parentWorktreeId: 'middle' })
      ],
      { group: 'repo', search: 'alpha' }
    )

    expect(sections.map((section) => [section.key, ids(section.data)])).toEqual([
      ['pinned', ['root', 'leaf']]
    ])
  })

  it('drops a repo group whose only worktree is pinned, like desktop', () => {
    const sections = build([named('pinned', { isPinned: true })], {
      group: 'repo',
      catalog: catalogOf(['quirky', 'repo-1'])
    })

    expect(sections.map((section) => section.key)).toEqual(['pinned'])
  })

  it('renders one sorted All section when grouping is off like desktop', () => {
    const sections = build(
      [
        named('active-second', { manualOrder: 10, status: 'working' }),
        named('inactive-first', { manualOrder: 30 })
      ],
      { sort: 'manual', statuses }
    )

    expect(sections.map((section) => section.key)).toEqual(['all'])
    expect(ids(sections[0]?.data)).toEqual(['inactive-first', 'active-second'])
  })

  const parent = named('parent', inProgress)
  const child = named('child', { ...inProgress, parentWorktreeId: 'parent' })

  it('nests child workspaces under visible parents in grouped sections', () => {
    const sections = build([child, parent], { sort: 'manual', group: 'workspace-status', statuses })

    expect(ids(sections[0]?.data)).toEqual(['parent', 'child'])
    expect(sections[0]?.data.map((row) => row.lineageDepth)).toEqual([0, 1])
  })

  it('collapses child workspaces under lineage parent rows', () => {
    const sections = build([child, parent], {
      sort: 'manual',
      group: 'workspace-status',
      statuses,
      collapsed: new Set([getMobileWorkspaceLineageGroupKey(parent)])
    })

    expect(ids(sections[0]?.data)).toEqual(['parent'])
    expect(sections[0]?.data[0]).toMatchObject({ lineageChildCount: 1, lineageCollapsed: true })
  })

  describe('tags', () => {
    const group = (rows: Worktree[]) => build(rows, { group: 'tag' })

    it("groups under each of a row's tags, Untagged last, and puts a row from a host without tags there", () => {
      const sections = group([
        named('both', { tags: ['Release', 'Bug'] }),
        named('release', { tags: ['release'] }),
        named('none', { tags: [] }),
        named('older')
      ])
      expect(sections.map((section) => [section.title, ids(section.data)])).toEqual([
        ['Bug', ['both']],
        ['Release', ['both', 'release']],
        ['Untagged', ['none', 'older']]
      ])
    })

    it('keys the same worktree separately in each tag section', () => {
      const sections = group([named('both', { tags: ['a', 'b'] })])
      const keys = sections.flatMap((section) => section.data.map((row) => row.sectionListKey))
      expect(new Set(keys).size).toBe(2)
    })

    it('groups and filters by the tags a row inherits from its project or group', () => {
      const rows = [
        named('inherits', { tags: ['mine'], inheritedTags: ['Service'] }),
        named('plain', { tags: [] })
      ]
      expect(group(rows).map((section) => [section.title, ids(section.data)])).toEqual([
        ['mine', ['inherits']],
        ['Service', ['inherits']],
        ['Untagged', ['plain']]
      ])
      const kept = filterWorktrees(rows, { ...NO_WORKSPACE_ROW_FILTERS, tags: ['service'] }, '')
      expect(ids(kept)).toEqual(['inherits'])
    })

    it('filters by tag and leaves out a row whose host reports no tags', () => {
      const rows = [
        named('tagged', { tags: ['Urgent'] }),
        named('untagged', { tags: [] }),
        named('older')
      ]
      const kept = filterWorktrees(rows, { ...NO_WORKSPACE_ROW_FILTERS, tags: ['urgent'] }, '')
      expect(ids(kept)).toEqual(['tagged'])
    })
  })
})
