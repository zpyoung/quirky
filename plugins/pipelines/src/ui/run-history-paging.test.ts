import { describe, expect, it } from 'vitest'
import { createRunHistoryPager, mergeRunPage, runHistoryKey } from './run-history-paging.js'

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('missing fixture value')
  }
  return value
}

const run = (runId: string) => ({ runId })
const keyA = runHistoryKey({ projectKey: 'project:p1', workspaceId: 'ws_a' })
const keyB = runHistoryKey({ projectKey: 'project:p1', workspaceId: 'ws_b' })

describe('mergeRunPage', () => {
  it('keeps existing runs first and appends only new ids', () => {
    const merged = mergeRunPage([run('a'), run('b')], [run('b'), run('c'), run('c')])
    expect(merged.map((entry) => entry.runId)).toEqual(['a', 'b', 'c'])
  })
})

describe('runHistoryPager', () => {
  it('seeds from the overview page and reports more', () => {
    const pager = createRunHistoryPager()
    const runs = pager.sync(keyA, [run('a'), run('b')])
    expect(runs.map((entry) => entry.runId)).toEqual(['a', 'b'])
    expect(pager.hasMore()).toBe(true)
    expect(pager.nextCursor()).toBeNull()
  })

  it('appends fetched pages without duplicating the overlap', () => {
    const pager = createRunHistoryPager()
    pager.sync(keyA, [run('a'), run('b')])
    expect(pager.append(keyA, { runs: [run('b'), run('c')], cursor: 'run_c' })).toBe(true)
    expect(pager.current().runs.map((entry) => entry.runId)).toEqual(['a', 'b', 'c'])
    expect(pager.nextCursor()).toBe('run_c')
    expect(pager.hasMore()).toBe(true)
  })

  it('drops a page fetched for a stale key', () => {
    const pager = createRunHistoryPager()
    pager.sync(keyA, [run('a')])
    pager.sync(keyB, [run('x')])
    expect(pager.append(keyA, { runs: [run('b')], cursor: 'run_b' })).toBe(false)
    expect(pager.current().runs.map((entry) => entry.runId)).toEqual(['x'])
  })

  it('resets when the project or workspace changes', () => {
    const pager = createRunHistoryPager()
    pager.sync(keyA, [run('a')])
    pager.append(keyA, { runs: [run('b')], cursor: 'run_b' })
    const runs = pager.sync(keyB, [run('x')])
    expect(runs.map((entry) => entry.runId)).toEqual(['x'])
    expect(pager.nextCursor()).toBeNull()
  })

  it('stops offering more after a page with no cursor', () => {
    const pager = createRunHistoryPager()
    pager.sync(keyA, [run('a')])
    pager.append(keyA, { runs: [run('b')], cursor: null })
    expect(pager.hasMore()).toBe(false)
    expect(must(pager.current().runs[1]).runId).toBe('b')
  })

  it('clears older pages when a project loses access to its runs', () => {
    const pager = createRunHistoryPager()
    pager.sync(keyA, [run('a')], 'older')
    pager.append(keyA, { runs: [run('b')], cursor: 'next' })
    expect(pager.sync(keyA, [], null)).toEqual([])
    expect(pager.hasMore()).toBe(false)
  })

  it('offers nothing before any run is loaded', () => {
    const pager = createRunHistoryPager()
    pager.sync(keyA, [])
    expect(pager.hasMore()).toBe(false)
  })
})
