// Extension-side tests for the trajectory-history Pi tools: parameters stay scoped (no
// session or project field ever crosses the bridge), results render bounded, and a name
// conflict surfaces on the status strip instead of replacing another tool.

import { describe, expect, it } from 'vitest'
import type { HarnessModuleBridge, HarnessTool } from '@quirky/plugin-sdk/harness-bridge'
import { trajectoryHistory } from '../../../../plugins/pi-bolt/src/extension/trajectory-history'

type Bridge = HarnessModuleBridge<'trajectory-history'>

function fakeBridge(results: Record<string, unknown>) {
  const tools: HarnessTool[] = []
  const shown: (string | null)[] = []
  const requests: { name: string; params: unknown }[] = []
  // SAFETY: only offerTool, request and showStatus are exercised by this module.
  const bridge = {
    offerTool: (tool: HarnessTool) => tools.push(tool),
    showStatus: (value: string | null) => shown.push(value),
    request: async (name: string, params: unknown) => {
      requests.push({ name, params })
      return results[name]
    }
  } as unknown as Bridge
  trajectoryHistory.start(bridge)
  return { tools, shown, requests }
}

const summary = {
  version: 1,
  capturedAt: 100,
  objective: 0,
  coverage: { complete: false, gaps: ['shell-side edits not observed'], ending: 'running' },
  totals: { calls: 4, failed: 3, recovered: 1, redundant: 0 },
  attempts: [
    {
      label: 'request 1',
      calls: 4,
      failed: 3,
      succeeded: 1,
      unknown: 0,
      lastAt: 40,
      lastMeaningfulChangeAt: 40
    }
  ],
  findings: [
    {
      pattern: 'identical-failure-retry',
      status: 'recovered',
      confidence: 'high',
      reason: 'same command succeeded',
      evidence: ['e1'],
      evidenceEvents: [{ id: 'e1', actor: 'agent', kind: 'command', outcome: 'failed', at: 10 }],
      evidenceTotal: 3,
      attempts: ['attempt-1'],
      count: 3
    }
  ],
  context: {
    windowTokens: 200000,
    usedTokens: 1200,
    cacheReadTokens: null,
    cacheWriteTokens: null
  },
  spend: { usd: null, unpricedMessages: true }
}

describe('trajectory-history extension tools', () => {
  it('offers all seven read-only tools', () => {
    const { tools } = fakeBridge({})
    expect(tools.map((tool) => tool.name)).toEqual([
      'inspect_progress',
      'inspect_cost',
      'find_similar_runs',
      'find_recoveries',
      'compare_runs',
      'inspect_timeline',
      'inspect_cohort'
    ])
  })

  it('renders live progress and never sends session fields', async () => {
    const { tools, requests } = fakeBridge({ progress: { kind: 'summary', summary } })
    const tool = tools.find((entry) => entry.name === 'inspect_progress')
    if (!tool) {
      throw new Error('inspect_progress missing')
    }
    const rendered = await tool.execute({}, { signal: undefined } as never)
    expect(rendered.text).toContain('Live progress (read-only)')
    expect(rendered.text).toContain('3 failed')
    expect(requests).toEqual([{ name: 'progress', params: {} }])
  })

  it('keeps similar-run parameters scoped to the allowlist', async () => {
    const { tools, requests } = fakeBridge({
      similar: {
        kind: 'ok',
        matches: [],
        searchedAttempts: 0,
        eligibleAttempts: 0,
        dedupedAttempts: 0,
        insufficientEvidence: true
      }
    })
    const tool = tools.find((entry) => entry.name === 'find_similar_runs')
    if (!tool) {
      throw new Error('find_similar_runs missing')
    }
    const rendered = await tool.execute(
      { failureTool: 'bash', sessionId: 'someone-else', project: 'other' },
      { signal: undefined } as never
    )
    expect(rendered.text).toContain('insufficient evidence')
    expect(requests).toEqual([{ name: 'similar', params: { failureTool: 'bash' } }])
  })

  it('validates compare and cohort parameters locally', async () => {
    const { tools, requests } = fakeBridge({})
    const compare = tools.find((entry) => entry.name === 'compare_runs')
    const cohort = tools.find((entry) => entry.name === 'inspect_cohort')
    if (!compare || !cohort) {
      throw new Error('tools missing')
    }
    const compareResult = await compare.execute({ leftRun: 'r1' }, { signal: undefined } as never)
    expect(compareResult.isError).toBe(true)
    const cohortResult = await cohort.execute({ groupBy: 'rawPrompt' }, {
      signal: undefined
    } as never)
    expect(cohortResult.isError).toBe(true)
    expect(requests).toEqual([])
  })

  it('passes timeline cursors through and reports name conflicts on the status strip', async () => {
    const { tools, requests, shown } = fakeBridge({
      timeline: {
        kind: 'ok',
        attempts: [],
        totalAttempts: 0,
        cursor: null,
        more: false,
        coverageGaps: []
      }
    })
    const timeline = tools.find((entry) => entry.name === 'inspect_timeline')
    if (!timeline) {
      throw new Error('inspect_timeline missing')
    }
    await timeline.execute({ limit: 5, cursor: 'h1.abc' }, { signal: undefined } as never)
    expect(requests).toEqual([{ name: 'timeline', params: { limit: 5, cursor: 'h1.abc' } }])
    timeline.onNameTaken()
    expect(shown.some((line) => line?.includes('inspect_timeline'))).toBe(true)
  })
})
