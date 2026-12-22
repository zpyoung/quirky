import { describe, expect, it, vi } from 'vitest'
import type { RuntimeWorktreeAgentRow } from '../../../src/shared/runtime-types'
import {
  buildAgentRowLineageTree,
  flattenAgentRowLineage,
  type AgentRowNode
} from './agent-row-lineage'

function row(
  paneKey: string,
  parentPaneKey: string | null = null,
  overrides: Partial<RuntimeWorktreeAgentRow> = {}
): RuntimeWorktreeAgentRow {
  return {
    paneKey,
    parentPaneKey,
    state: 'working',
    agentType: 'claude',
    prompt: '',
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

describe('buildAgentRowLineageTree', () => {
  it('groups children under their parent and leaves roots flat', () => {
    const rows = [row('a'), row('b', 'a'), row('c', 'a'), row('d')]
    const { rootRows, childrenByParentPaneKey } = buildAgentRowLineageTree(rows)

    expect(rootRows.map((r) => r.paneKey)).toEqual(['a', 'd'])
    expect(childrenByParentPaneKey.get('a')?.map((r) => r.paneKey)).toEqual(['b', 'c'])
  })

  it('treats a dangling parent pointer as a root', () => {
    const rows = [row('a', 'missing-parent'), row('b')]
    const { rootRows } = buildAgentRowLineageTree(rows)

    expect(rootRows.map((r) => r.paneKey).sort()).toEqual(['a', 'b'])
  })

  it('keeps all rows visible when the parent links form a cycle', () => {
    const rows = [row('a', 'b'), row('b', 'a')]
    const { rootRows, childrenByParentPaneKey } = buildAgentRowLineageTree(rows)

    expect(rootRows.map((r) => r.paneKey).sort()).toEqual(['a', 'b'])
    expect(childrenByParentPaneKey.size).toBe(0)
  })

  it('ignores a self-referential parent', () => {
    const { rootRows } = buildAgentRowLineageTree([row('a', 'a')])
    expect(rootRows.map((r) => r.paneKey)).toEqual(['a'])
  })
})

describe('flattenAgentRowLineage', () => {
  it('emits parent then descendants with increasing depth', () => {
    const rows = [row('a'), row('b', 'a'), row('c', 'b'), row('d')]
    const flat = flattenAgentRowLineage(rows)

    expect(flat.map((n) => [n.row.paneKey, n.depth])).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 2],
      ['d', 0]
    ])
  })

  it('keeps a cyclic component visible even when other roots exist', () => {
    // 'root' is a normal root; a<->b form a disconnected cycle that has no root
    // entry and is unreachable from 'root' — it must still be surfaced.
    const rows = [row('root'), row('a', 'b'), row('b', 'a')]
    const flat = flattenAgentRowLineage(rows)
    expect(flat.map((n) => n.row.paneKey).sort()).toEqual(['a', 'b', 'root'])
  })
})

describe('agent lineage traversal', () => {
  it('releases the ancestor path between duplicate roots and sibling branches', () => {
    const firstRoot = row('root')
    const secondRoot = row('root')
    const firstChild = row('child', 'root')
    const secondChild = row('child', 'root')
    const grandchild = row('grandchild', 'child')
    const rows = [firstRoot, firstChild, secondChild, grandchild, secondRoot]
    const actual = flattenAgentRowLineage(rows)
    expect(actual.map((node) => [rows.indexOf(node.row), node.depth])).toEqual([
      [0, 0],
      [1, 1],
      [3, 2],
      [2, 1],
      [3, 2],
      [4, 0],
      [1, 1],
      [3, 2],
      [2, 1],
      [3, 2]
    ])
  })

  it('copies no ancestor members while traversing a long lineage', () => {
    const rows = Array.from({ length: 512 }, (_, index) =>
      row(`pane-${index}`, index === 0 ? null : `pane-${index - 1}`)
    )
    const NativeSet = globalThis.Set
    let copiedMembers = 0
    class ObservedSet<T> extends NativeSet<T> {
      constructor(values?: Iterable<T> | null) {
        super()
        if (values) {
          for (const value of values) {
            copiedMembers += 1
            this.add(value)
          }
        }
      }
    }
    vi.stubGlobal('Set', ObservedSet)
    let actual: AgentRowNode[]
    try {
      actual = flattenAgentRowLineage(rows)
    } finally {
      vi.unstubAllGlobals()
    }
    expect(copiedMembers).toBe(0)
    expect(actual.map((node) => [node.row.paneKey, node.depth])).toEqual(
      rows.map((agent, index) => [agent.paneKey, index])
    )
  })
})
