import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import {
  AGENT_STATUS_SYNC_UPDATED_AT_BUCKET_MS_FOR_TESTS as BUCKET_MS,
  buildRuntimeMobileAgentStatusProjectionForTests,
  resetRuntimeMobileAgentStatusProjectionCacheForTests
} from './sync-runtime-graph/agent-status-projection'
import { referenceAgentStatusProjection } from './sync-runtime-graph-agent-status-reference-fixture'

// The projection is only ever `===`-compared, never displayed, so it sorts by code unit to be
// deterministic rather than locale-correct.
function referenceProjection(map: AppState['agentStatusByPaneKey']): string {
  return referenceAgentStatusProjection(map, (a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

function makeEntry(index: number, overrides: Record<string, unknown> = {}): never {
  return {
    paneKey: `tab-${index}:leaf-0`,
    state: 'working',
    prompt: `prompt ${index} with "quotes" and \\ backslash`,
    updatedAt: 1740000000000 + index * 17,
    stateStartedAt: 1740000000000,
    agentType: 'claude',
    terminalTitle: `agent ${index} 日本 \u{1f389}`,
    stateHistory: Array.from({ length: 3 }, (_value, h) => ({
      state: 'working',
      prompt: `step ${h}`,
      startedAt: 1740000000000 + h
    })),
    toolName: 'shell_command',
    toolInput: 'ls -la',
    lastAssistantMessage: 'answer',
    ...overrides
  } as never
}

/** A smaller row than `makeEntry`, so the 500-pane heartbeat case stays cheap. */
function makeJoinEntry(index: number, overrides: Record<string, unknown> = {}): never {
  return makeEntry(index, {
    prompt: `prompt ${index}`,
    terminalTitle: `agent ${index}`,
    stateHistory: [{ state: 'working', prompt: 'step', startedAt: 1740000000000 }],
    ...overrides
  })
}

describe('mobile agent-status projection equivalence', () => {
  it('matches the whole-array serialization across status maps and cache reuse', () => {
    resetRuntimeMobileAgentStatusProjectionCacheForTests()
    const statusMaps: AppState['agentStatusByPaneKey'][] = []
    statusMaps.push({})
    statusMaps.push({ 'tab-0:leaf-0': makeEntry(0) })
    statusMaps.push({ 'tab-0:leaf-0': makeEntry(0, { workingMode: 'monitoring' }) })
    statusMaps.push({ 'tab-0:leaf-0': makeEntry(0, { turnStartedAt: 1740000000500 }) })
    const many: AppState['agentStatusByPaneKey'] = {}
    for (let index = 0; index < 12; index += 1) {
      many[`tab-${index}:leaf-0`] = makeEntry(index)
    }
    statusMaps.push(many)
    // Optional fields absent entirely, which the ?? null fallbacks must cover.
    statusMaps.push({
      'tab-9:leaf-1': makeEntry(9, {
        agentType: undefined,
        terminalTitle: undefined,
        toolName: undefined,
        toolInput: undefined,
        interactivePrompt: undefined,
        lastAssistantMessage: undefined,
        interrupted: undefined
      })
    })
    // Keys deliberately out of insertion order to pin the sort.
    statusMaps.push({
      'tab-z:leaf-0': makeEntry(2),
      'tab-a:leaf-0': makeEntry(1),
      'tab-m:leaf-0': makeEntry(3)
    })

    for (const [index, statusMap] of statusMaps.entries()) {
      expect({
        index,
        projection: buildRuntimeMobileAgentStatusProjectionForTests(statusMap)
      }).toEqual({ index, projection: referenceProjection(statusMap) })
    }

    // Now exercise the cache: replace one entry the way setAgentStatus does and
    // confirm the reused rows still produce the reference output. The changes must
    // be observable in the projection — a sub-bucket updatedAt nudge is not, so a
    // stale-entry reuse bug would slip through.
    let current = many
    for (let round = 0; round < 4; round += 1) {
      current = {
        ...current,
        'tab-0:leaf-0': makeEntry(0, {
          updatedAt: 1740000000000 + BUCKET_MS * 3 * (round + 1),
          state: round % 2 === 0 ? 'done' : 'working',
          prompt: `changed prompt round ${round}`,
          lastAssistantMessage: `answer round ${round}`
        })
      }
      expect({
        round,
        projection: buildRuntimeMobileAgentStatusProjectionForTests(current)
      }).toEqual({ round, projection: referenceProjection(current) })
    }
  })

  it('serializes the same entries the localeCompare order did', () => {
    resetRuntimeMobileAgentStatusProjectionCacheForTests()
    // Keys where locale and code-unit order disagree: 'tab-1:' sorts after 'tab-10:' by code unit
    // (':' > '0') and before it by locale, and case/accent handling differs too.
    const map: AppState['agentStatusByPaneKey'] = {}
    for (const paneKey of ['tab-1:leaf-0', 'tab-10:leaf-0', 'B:leaf-0', 'a:leaf-0', 'á:leaf-0']) {
      map[paneKey] = makeEntry(0, { paneKey })
    }
    const localeCompareOrderedEntries = JSON.parse(
      JSON.stringify(
        Object.entries(map)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([paneKey]) => paneKey)
      )
    ) as string[]
    const projected = (
      JSON.parse(buildRuntimeMobileAgentStatusProjectionForTests(map)) as { paneKey: string }[]
    ).map((entry) => entry.paneKey)
    expect([...projected].sort()).toEqual([...localeCompareOrderedEntries].sort())
    expect(projected).toHaveLength(localeCompareOrderedEntries.length)
  })

  it('republishes a verdict change that leaves the interrupted flag as it was', () => {
    resetRuntimeMobileAgentStatusProjectionCacheForTests()
    const project = (live: 'success' | 'failure', history: 'success' | 'failure'): string =>
      buildRuntimeMobileAgentStatusProjectionForTests({
        'tab-0:leaf-0': makeEntry(0, {
          state: 'done',
          mainAgent: { state: 'done', outcome: live, stateStartedAt: 1740000000000 },
          stateHistory: [
            {
              state: 'done',
              prompt: 'p',
              startedAt: 1,
              mainAgent: { state: 'done', outcome: history, stateStartedAt: 1 }
            }
          ]
        })
      })
    expect(project('failure', 'success')).not.toBe(project('success', 'success'))
    expect(project('success', 'failure')).not.toBe(project('success', 'success'))
  })

  it('republishes a main agent failing while its subagents keep the row working', () => {
    resetRuntimeMobileAgentStatusProjectionCacheForTests()
    const project = (outcome?: 'failure', stateStartedAt = 1740000000000): string =>
      buildRuntimeMobileAgentStatusProjectionForTests({
        'tab-0:leaf-0': makeEntry(0, {
          state: 'working',
          mainAgent: { state: 'done', ...(outcome ? { outcome } : {}), stateStartedAt }
        })
      })
    expect(project('failure')).not.toBe(project())
    // The main agent's own clock dates the failure on mobile, so moving it republishes too.
    expect(project('failure', 1740000001000)).not.toBe(project('failure'))
  })
})

describe('mobile agent-status projection program-status facet', () => {
  it('republishes on facet content but not on a new observedAt alone', () => {
    resetRuntimeMobileAgentStatusProjectionCacheForTests()
    const facet = { state: 'working', progress: 10, observedAt: 1 }
    const base = buildRuntimeMobileAgentStatusProjectionForTests({
      'tab-0:leaf-0': makeEntry(0, { programStatus: facet })
    })
    const reobserved = buildRuntimeMobileAgentStatusProjectionForTests({
      'tab-0:leaf-0': makeEntry(0, { programStatus: { ...facet, observedAt: 2 } })
    })
    const progressed = buildRuntimeMobileAgentStatusProjectionForTests({
      'tab-0:leaf-0': makeEntry(0, { programStatus: { ...facet, progress: 20 } })
    })
    expect(reobserved).toBe(base)
    expect(progressed).not.toBe(base)
  })
})

function mapOf(indices: readonly number[]): AppState['agentStatusByPaneKey'] {
  const map: AppState['agentStatusByPaneKey'] = {}
  for (const index of indices) {
    map[`tab-${index}:leaf-0`] = makeJoinEntry(index)
  }
  return map
}

/** A collection refresh can replace its container while preserving the rows. */
function respread(map: AppState['agentStatusByPaneKey']): AppState['agentStatusByPaneKey'] {
  return { ...map }
}

function countJoins(run: () => string): {
  result: string
  joins: number
  sorts: number
} {
  const originalJoin = Array.prototype.join
  const originalSort = Array.prototype.sort
  let joins = 0
  let sorts = 0
  const joinSpy = vi.spyOn(Array.prototype, 'join').mockImplementation(function (
    this: unknown[],
    separator?: string
  ) {
    joins += 1
    return originalJoin.call(this, separator)
  })
  const sortSpy = vi.spyOn(Array.prototype, 'sort').mockImplementation(function (
    this: unknown[],
    compare?: (a: unknown, b: unknown) => number
  ) {
    sorts += 1
    return originalSort.call(this, compare)
  })
  try {
    return { result: run(), joins, sorts }
  } finally {
    joinSpy.mockRestore()
    sortSpy.mockRestore()
  }
}

describe('agent-status projection join short circuit', () => {
  beforeEach(() => {
    resetRuntimeMobileAgentStatusProjectionCacheForTests()
  })

  it('skips the join when a re-spread reuses every entry', () => {
    const map = mapOf([0, 1, 2])
    const first = buildRuntimeMobileAgentStatusProjectionForTests(map)

    // A new map identity with identical entry references.
    const { result, joins, sorts } = countJoins(() =>
      buildRuntimeMobileAgentStatusProjectionForTests(respread(map))
    )

    expect(result).toBe(first)
    expect(joins).toBe(0)
    expect(sorts).toBe(0)
  })

  it('caches the new map identity on the short-circuit path', () => {
    const map = mapOf([0, 1])
    buildRuntimeMobileAgentStatusProjectionForTests(map)
    const again = respread(map)
    buildRuntimeMobileAgentStatusProjectionForTests(again)

    // A repeat call with the same identity must hit the identity early-out, not re-walk the keys.
    const { joins, sorts } = countJoins(() =>
      buildRuntimeMobileAgentStatusProjectionForTests(again)
    )
    expect(joins).toBe(0)
    expect(sorts).toBe(0)
  })

  it('does not rejoin accumulated previews for timestamp-only heartbeats', () => {
    let map = mapOf(Array.from({ length: 500 }, (_, index) => index))
    for (const paneKey of Object.keys(map)) {
      map[paneKey] = {
        ...map[paneKey],
        updatedAt: 30_000_000,
        lastAssistantMessage: 'answer '.repeat(1_000)
      }
    }
    const first = buildRuntimeMobileAgentStatusProjectionForTests(map)

    const { result, joins } = countJoins(() => {
      let projection = first
      for (let index = 0; index < 50; index++) {
        const paneKey = `tab-${index}:leaf-0`
        map = { ...map, [paneKey]: { ...map[paneKey], updatedAt: 30_000_001 + index } }
        projection = buildRuntimeMobileAgentStatusProjectionForTests(map)
      }
      return projection
    })

    expect(result).toBe(first)
    expect(joins).toBe(0)

    const paneKey = 'tab-0:leaf-0'
    const nextBucket = { ...map, [paneKey]: { ...map[paneKey], updatedAt: 30_030_000 } }
    expect(buildRuntimeMobileAgentStatusProjectionForTests(nextBucket)).not.toBe(first)
    expect(
      buildRuntimeMobileAgentStatusProjectionForTests({
        ...map,
        [paneKey]: { ...map[paneKey], lastAssistantMessage: 'A new answer' }
      })
    ).not.toBe(first)
  })

  it('still rebuilds when an entry changes', () => {
    const map = mapOf([0, 1])
    const first = buildRuntimeMobileAgentStatusProjectionForTests(map)

    const changed = { ...map, 'tab-1:leaf-0': makeJoinEntry(1, { state: 'idle' }) }
    const { result, joins } = countJoins(() =>
      buildRuntimeMobileAgentStatusProjectionForTests(changed)
    )

    expect(result).not.toBe(first)
    expect(joins).toBeGreaterThan(0)
  })

  it('still rebuilds when a pane is removed, even though every survivor is reused', () => {
    // The reuse check alone cannot see a removal; only the entry-count check does.
    const map = mapOf([0, 1])
    const first = buildRuntimeMobileAgentStatusProjectionForTests(map)

    const removed = { 'tab-0:leaf-0': map['tab-0:leaf-0'] }
    const result = buildRuntimeMobileAgentStatusProjectionForTests(removed)

    expect(result).not.toBe(first)
    expect(result).toBe(
      buildRuntimeMobileAgentStatusProjectionForTests({
        'tab-0:leaf-0': map['tab-0:leaf-0']
      })
    )
  })

  it('still rebuilds when key membership swaps at a constant entry count', () => {
    // The entry-count check cannot see a same-size swap; only the per-key lookup does.
    const map = mapOf([0, 1])
    const first = buildRuntimeMobileAgentStatusProjectionForTests(map)

    const swapped = { 'tab-0:leaf-0': map['tab-0:leaf-0'], 'tab-9:leaf-0': makeJoinEntry(9) }
    const result = buildRuntimeMobileAgentStatusProjectionForTests(swapped)

    expect(result).not.toBe(first)
    expect(result).toContain('tab-9:leaf-0')
    expect(result).not.toContain('tab-1:leaf-0')
  })

  it('still rebuilds when a pane is added', () => {
    const map = mapOf([0])
    const first = buildRuntimeMobileAgentStatusProjectionForTests(map)

    const added = { ...map, 'tab-9:leaf-0': makeJoinEntry(9) }
    const result = buildRuntimeMobileAgentStatusProjectionForTests(added)

    expect(result).not.toBe(first)
    expect(result).toContain('tab-9:leaf-0')
  })
})
