// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import {
  arrangeWorkspaceCleanupHeldRows,
  createWorkspaceCleanupHeldRowOrder,
  extendWorkspaceCleanupHeldRowOrder,
  useWorkspaceCleanupHeldRows
} from './use-workspace-cleanup-row-order'

type Row = { identity: string; rev: number }
type Props = Parameters<typeof useWorkspaceCleanupHeldRows<Row>>[0]

const row = (identity: string, rev = 0): Row => ({ identity, rev })
const ids = (rows: readonly Row[]): string[] => rows.map((entry) => entry.identity)

function makeProps(rows: Row[], extra: Partial<Props> = {}): Props {
  return {
    liveRows: rows,
    liveRowByIdentity: new Map(rows.map((entry) => [entry.identity, entry])),
    resetKey: 'last-activity:asc:{}',
    filterKey: '{}',
    open: true,
    loading: false,
    shouldResortAtSettle: () => true,
    ...extra
  }
}

describe('workspace cleanup held row order', () => {
  it('keeps held slots, uses live data, drops vanished rows and appends unseen ones', () => {
    const order = createWorkspaceCleanupHeldRowOrder([row('a'), row('b'), row('c')], 'k')
    const live = [row('d'), row('c', 2), row('a', 2)]
    const byIdentity = new Map([...live, row('b', 2)].map((entry) => [entry.identity, entry]))
    byIdentity.delete('c')

    expect(arrangeWorkspaceCleanupHeldRows(live, byIdentity, order)).toEqual([
      row('a', 2),
      row('b', 2),
      row('d')
    ])
  })

  it('grows the held order from empty during a cold-start stream', () => {
    const order = createWorkspaceCleanupHeldRowOrder([], 'name:asc')
    const firstRows = [row('b'), row('d')]
    const firstById = new Map(firstRows.map((entry) => [entry.identity, entry]))

    expect(ids(arrangeWorkspaceCleanupHeldRows(firstRows, firstById, order))).toEqual(['b', 'd'])
    const extendedOrder = extendWorkspaceCleanupHeldRowOrder(firstRows, order)
    const allRows = [row('a'), row('b'), row('c'), row('d')]
    const allById = new Map(allRows.map((entry) => [entry.identity, entry]))
    expect(ids(arrangeWorkspaceCleanupHeldRows(allRows, allById, extendedOrder))).toEqual([
      'b',
      'd',
      'a',
      'c'
    ])
  })

  it('holds order across settle and evidence updates while refreshing row data in place', () => {
    const view = renderHook((props: Props) => useWorkspaceCleanupHeldRows(props), {
      initialProps: makeProps([row('a'), row('b'), row('c')], { loading: true })
    })

    view.rerender(
      makeProps([row('a'), row('b'), row('c')], {
        loading: false,
        shouldResortAtSettle: () => false
      })
    )
    expect(ids(view.result.current.rows)).toEqual(['a', 'b', 'c'])

    view.rerender(
      makeProps([row('c', 1), row('b', 1), row('a', 1)], { shouldResortAtSettle: () => false })
    )
    expect(view.result.current.rows).toEqual([row('a', 1), row('b', 1), row('c', 1)])
  })
})
