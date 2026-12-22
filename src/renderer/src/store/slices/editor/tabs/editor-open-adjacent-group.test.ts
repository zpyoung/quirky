import { describe, expect, it } from 'vitest'
import type { Tab, TabGroup, TabGroupLayoutNode } from '../../../../../../shared/tab-types'
import { findNeighbor, pickAdjacentEditorOpenGroupId } from './editor-open-adjacent-group'

const FILE_ID = '/repo/src/main.ts'

const leaf = (groupId: string): TabGroupLayoutNode => ({ type: 'leaf', groupId })
const columns = (
  first: TabGroupLayoutNode,
  second: TabGroupLayoutNode,
  ratio?: number
): TabGroupLayoutNode => ({ type: 'split', direction: 'horizontal', first, second, ratio })
const rows = (
  first: TabGroupLayoutNode,
  second: TabGroupLayoutNode,
  ratio?: number
): TabGroupLayoutNode => ({ type: 'split', direction: 'vertical', first, second, ratio })

function tab(id: string, groupId: string, contentType: Tab['contentType'], entityId = id): Tab {
  return {
    id,
    entityId,
    groupId,
    worktreeId: 'wt-1',
    contentType,
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

type Fixture = {
  /** Groups whose selected tab is an editor (other than the file); the rest show a terminal. */
  editors?: string[]
  /** Groups holding an unselected tab of the file. */
  withFile?: string[]
  /** Groups holding an unselected, unrelated editor tab behind their terminal. */
  inactiveEditors?: string[]
}

function collectGroupIds(node: TabGroupLayoutNode): string[] {
  return node.type === 'leaf'
    ? [node.groupId]
    : [...collectGroupIds(node.first), ...collectGroupIds(node.second)]
}

function buildState(layout: TabGroupLayoutNode, fixture: Fixture = {}) {
  const groups: TabGroup[] = []
  const tabs: Tab[] = []
  for (const groupId of collectGroupIds(layout)) {
    const active = fixture.editors?.includes(groupId)
      ? tab(`${groupId}-editor`, groupId, 'editor')
      : tab(`${groupId}-terminal`, groupId, 'terminal')
    tabs.push(active)
    if (fixture.withFile?.includes(groupId)) {
      tabs.push(tab(`${groupId}-file`, groupId, 'editor', FILE_ID))
    }
    if (fixture.inactiveEditors?.includes(groupId)) {
      tabs.push(tab(`${groupId}-old-editor`, groupId, 'editor'))
    }
    groups.push({
      id: groupId,
      worktreeId: 'wt-1',
      activeTabId: active.id,
      tabOrder: tabs.filter((t) => t.groupId === groupId).map((t) => t.id)
    })
  }
  return { groups, tabs }
}

function pick(layout: TabGroupLayoutNode, sourceGroupId: string, fixture?: Fixture) {
  const { groups, tabs } = buildState(layout, fixture)
  return pickAdjacentEditorOpenGroupId({
    layout,
    groups,
    tabs,
    sourceGroupId,
    fileId: FILE_ID,
    contentType: 'editor'
  })
}

const pairColumns = columns(leaf('A'), leaf('B'))
const threeColumns = columns(leaf('A'), columns(leaf('B'), leaf('C')))
const fourColumns = columns(leaf('A'), columns(leaf('B'), columns(leaf('C'), leaf('D'))))
const tallBeside = (ratio?: number) => columns(leaf('A'), rows(leaf('B'), leaf('C'), ratio))
const grid = columns(rows(leaf('TL'), leaf('BL')), rows(leaf('TR'), leaf('BR')))
const cross = rows(leaf('T'), rows(columns(leaf('L'), columns(leaf('S'), leaf('R'))), leaf('B')))

/** [layout, source group, expected group, what the groups hold] */
type Pick = [TabGroupLayoutNode, string, string | null, Fixture?]

const placements: [string, Pick[]][] = [
  [
    'opens across a two-column split in both directions',
    [
      [pairColumns, 'A', 'B'],
      [pairColumns, 'B', 'A']
    ]
  ],
  [
    'opens across a two-row split in both directions',
    [
      [rows(leaf('A'), leaf('B')), 'A', 'B'],
      [rows(leaf('A'), leaf('B')), 'B', 'A']
    ]
  ],
  ['prefers the right neighbor over the left in three columns', [[threeColumns, 'B', 'C']]],
  [
    'ignores the diagonal group in a four-way grid',
    [
      [grid, 'BR', 'BL'],
      // Why: corner-only contact is not adjacency, so TL's editor earns no preference.
      [grid, 'BR', 'BL', { editors: ['TL'] }]
    ]
  ],
  [
    'picks the upper-right group beside a tall source regardless of their height ratio',
    [0.2, 0.5, 0.8].map((ratio): Pick => [tallBeside(ratio), 'A', 'B'])
  ],
  [
    'lets a neighbor showing an editor beat side order',
    [[tallBeside(), 'A', 'C', { editors: ['C'] }]]
  ],
  [
    'orders neighbors below a wide source left to right',
    [[rows(leaf('A'), columns(leaf('L'), leaf('R'))), 'A', 'L']]
  ],
  [
    'compares equal-priority editors right, left, below, above',
    [
      [cross, 'S', 'R', { editors: ['L', 'R', 'T', 'B'] }],
      [cross, 'S', 'L', { editors: ['L', 'T', 'B'] }],
      [cross, 'S', 'B', { editors: ['T', 'B'] }],
      [cross, 'S', 'T', { editors: ['T'] }]
    ]
  ],
  [
    'reuses a nonadjacent visible group that already holds the file',
    [[threeColumns, 'A', 'C', { withFile: ['C'] }]]
  ],
  [
    'prefers a neighboring view when the file has several',
    [
      [fourColumns, 'A', 'B', { withFile: ['B', 'D'] }],
      [fourColumns, 'A', 'C', { withFile: ['C', 'D'] }]
    ]
  ],
  [
    'reuses the source view when only the source has the file',
    [[pairColumns, 'A', 'A', { withFile: ['A'] }]]
  ],
  ['keeps a single group in place', [[leaf('A'), 'A', 'A']]],
  [
    'covers an adjacent agent before a nonadjacent editor without the file',
    [[threeColumns, 'A', 'B', { editors: ['C'] }]]
  ],
  [
    'selects an old unselected matching tab over a nearby editor',
    [[threeColumns, 'A', 'C', { editors: ['B'], withFile: ['C'] }]]
  ],
  [
    'does not treat an inactive editor tab as showing an editor',
    [
      [
        columns(leaf('L'), columns(leaf('S'), leaf('R'))),
        'S',
        'L',
        { editors: ['L'], inactiveEditors: ['R'] }
      ]
    ]
  ],
  ['returns null when the source is not a live leaf', [[pairColumns, 'gone', null]]]
]

describe('pickAdjacentEditorOpenGroupId', () => {
  it.each(placements)('%s', (_name, picks) => {
    for (const [layout, source, expected, fixture] of picks) {
      expect(pick(layout, source, fixture)).toBe(expected)
    }
  })

  it('does not match a diff of the same file as a reusable view', () => {
    const layout = threeColumns
    const { groups, tabs } = buildState(layout)
    tabs.push(tab('C-diff', 'C', 'diff', FILE_ID))
    expect(
      pickAdjacentEditorOpenGroupId({
        layout,
        groups,
        tabs,
        sourceGroupId: 'A',
        fileId: FILE_ID,
        contentType: 'editor'
      })
    ).toBe('B')
  })

  it('is invariant to candidate order', () => {
    const layout = tallBeside()
    const { groups, tabs } = buildState(layout, { editors: ['B', 'C'] })
    const input = { layout, sourceGroupId: 'A', fileId: FILE_ID, contentType: 'editor' as const }
    const forward = pickAdjacentEditorOpenGroupId({ ...input, groups, tabs })
    const reversed = pickAdjacentEditorOpenGroupId({
      ...input,
      groups: groups.toReversed(),
      tabs: tabs.toReversed()
    })
    expect(forward).toBe('B')
    expect(reversed).toBe(forward)
  })

  it('agrees across split histories that draw the same grid', () => {
    const byRows = rows(columns(leaf('TL'), leaf('TR')), columns(leaf('BL'), leaf('BR')))
    for (const source of ['TL', 'TR', 'BL', 'BR']) {
      expect(pick(byRows, source)).toBe(pick(grid, source))
    }
  })
})

describe('findNeighbor', () => {
  it('requires positive overlap along the shared edge', () => {
    const source = { left: 0, top: 0, right: 0.5, bottom: 0.5 }
    expect(findNeighbor(source, { left: 0.5, top: 0.5, right: 1, bottom: 1 })).toBeNull()
    expect(findNeighbor(source, { left: 0.5, top: 0.25, right: 1, bottom: 1 })).toEqual({
      side: 'right',
      position: 0.25
    })
  })
})
