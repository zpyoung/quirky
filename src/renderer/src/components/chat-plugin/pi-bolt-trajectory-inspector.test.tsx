// @vitest-environment happy-dom

// FAB-69 interactive acceptance at the component seam: selecting a warning opens that
// finding's own evidence (two findings can share a pattern and a first evidence id),
// large payloads render bounded, a session switch remounts with no stale expansion,
// a missing summary (revoked, off, older host) renders nothing, and raw fields a
// hostile payload carries are never shown. The host publishes `trajectory:summary`
// through agent-data; that row is the only input mocked here.

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TrajectoryInspector } from '../../../../../plugins/pi-bolt/src/chat-view/trajectory-inspector'

type Row = {
  key: string
  format: 'json'
  value: unknown
  truncated: boolean
  updatedAt: number
}

const rowsState = vi.hoisted(() => ({ rows: [] as Row[] }))

vi.mock('@quirky/plugin-sdk/chat-view', () => ({
  useAgentData: () => rowsState.rows
}))

type Finding = Record<string, unknown>

function finding(overrides: Finding): Finding {
  return {
    pattern: 'identical-failure-retry',
    status: 'open',
    confidence: 'high',
    reason: 'same command failed again',
    attempts: ['attempt-a'],
    evidence: ['shared-1'],
    evidenceEvents: [
      { id: 'shared-1', actor: 'agent', kind: 'command', outcome: 'failed', at: 10 }
    ],
    evidenceTotal: 1,
    count: 2,
    ...overrides
  }
}

function summaryWith(findings: Finding[], attempts: Record<string, unknown>[] = []) {
  return {
    version: 1,
    capturedAt: 100,
    objective: 0,
    coverage: { complete: true, gaps: [], ending: 'running' },
    totals: { calls: 3, failed: 3, recovered: 0, redundant: 2 },
    attempts,
    findings,
    context: { usedTokens: 10, windowTokens: 100 },
    spend: { usd: null, unpricedMessages: true }
  }
}

function publish(value: unknown): void {
  rowsState.rows =
    value === null
      ? []
      : [{ key: 'trajectory:summary', format: 'json', value, truncated: false, updatedAt: 100 }]
}

function publishWithPages(value: unknown, pages: unknown, truncated = false): void {
  rowsState.rows =
    value === null
      ? []
      : [
          { key: 'trajectory:summary', format: 'json', value, truncated: false, updatedAt: 100 },
          { key: 'trajectory:evidence', format: 'json', value: pages, truncated, updatedAt: 100 }
        ]
}

function deepEvents(count: number): Record<string, unknown>[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `deep-${index + 1}`,
    actor: 'agent',
    kind: 'command',
    outcome: 'failed',
    at: (index + 1) * 10,
    attempt: `attempt-${index + 1}`,
    inputFingerprint: `input-${index + 1}`
  }))
}

function deepFinding(): Finding {
  return finding({
    attempts: ['attempt-1'],
    evidence: deepEvents(8).map((event) => String(event.id)),
    evidenceEvents: deepEvents(2),
    evidenceTotal: 9,
    count: 9
  })
}

function deepPage(attempts: string[], generation?: string): Record<string, unknown> {
  return {
    version: 1,
    capturedAt: 100,
    generation,
    pages: [
      {
        pattern: 'identical-failure-retry',
        status: 'open',
        attempts,
        count: 9,
        evidenceTotal: 9,
        events: deepEvents(9)
      }
    ]
  }
}

function openPanel(container: HTMLElement): void {
  const toggle = container.querySelector('.pi-bolt-view-trajectory-toggle')
  if (!toggle) {
    throw new Error('trajectory toggle missing')
  }
  fireEvent.click(toggle)
}

function findingButton(index: number): HTMLElement {
  const buttons = screen.getAllByRole('button', { name: /identical-failure-retry/ })
  const button = buttons[index]
  if (!button) {
    throw new Error(`finding button ${index} missing`)
  }
  return button
}

describe('TrajectoryInspector', () => {
  afterEach(cleanup)

  it('opens the selected warning on its own call when findings share pattern and first evidence', () => {
    publish(
      summaryWith([
        finding({
          attempts: ['attempt-a'],
          evidence: ['shared-1', 'a2'],
          evidenceEvents: [
            { id: 'shared-1', actor: 'agent', kind: 'command', outcome: 'failed', at: 10 },
            { id: 'a2', actor: 'agent', kind: 'command', outcome: 'failed', at: 11 }
          ],
          evidenceTotal: 2
        }),
        finding({
          attempts: ['attempt-b'],
          evidence: ['shared-1', 'b2'],
          reason: 'second attempt repeats it',
          evidenceEvents: [
            { id: 'shared-1', actor: 'agent', kind: 'command', outcome: 'failed', at: 20 },
            { id: 'b2', actor: 'agent', kind: 'command', outcome: 'failed', at: 21 }
          ],
          evidenceTotal: 2
        })
      ])
    )
    const { container } = render(<TrajectoryInspector />)
    openPanel(container)
    expect(screen.getAllByRole('button', { name: /identical-failure-retry/ })).toHaveLength(2)
    fireEvent.click(findingButton(1))
    const detail = container.querySelector('.pi-bolt-view-trajectory-detail')
    expect(detail?.textContent).toContain('second attempt repeats it')
    expect(detail?.textContent).toContain('b2')
    expect(detail?.textContent).not.toContain('a2')
    fireEvent.click(findingButton(0))
    const firstDetail = container.querySelector('.pi-bolt-view-trajectory-detail')
    expect(firstDetail?.textContent).toContain('a2')
    expect(firstDetail?.textContent).not.toContain('b2')
  })

  it('shows each evidence event once even when the payload repeats it', () => {
    publish(
      summaryWith([
        finding({
          evidence: ['e1', 'e1'],
          evidenceEvents: [
            { id: 'e1', actor: 'agent', kind: 'command', outcome: 'failed', at: 10 },
            { id: 'e1', actor: 'agent', kind: 'command', outcome: 'failed', at: 10 },
            { id: '', actor: 'agent', kind: 'command', outcome: 'failed', at: 10 }
          ],
          evidenceTotal: 3
        })
      ])
    )
    const { container } = render(<TrajectoryInspector />)
    openPanel(container)
    fireEvent.click(findingButton(0))
    expect(container.querySelector('.pi-bolt-view-trajectory-detail')?.textContent).toContain(
      'Showing 1 of 3 evidence events.'
    )
  })

  it('bounds a large history payload', () => {
    const attempts = Array.from({ length: 40 }, (_, index) => ({
      label: `request ${index + 1}`,
      calls: 1,
      failed: 1,
      succeeded: 0,
      unknown: 0,
      lastMeaningfulChangeAt: null
    }))
    const findings = Array.from({ length: 40 }, (_, index) =>
      finding({ attempts: [`attempt-${index}`], evidence: [`ev-${index}`] })
    )
    publish(summaryWith(findings, attempts))
    const { container } = render(<TrajectoryInspector />)
    openPanel(container)
    const attemptsList = container.querySelectorAll('.pi-bolt-view-trajectory-list')[0]
    if (!attemptsList) {
      throw new Error('attempts list missing')
    }
    expect(attemptsList.querySelectorAll('li')).toHaveLength(16)
    expect(screen.getAllByRole('button', { name: /identical-failure-retry/ })).toHaveLength(16)
  })

  it('carries no stale expansion across a session switch remount', () => {
    publish(summaryWith([finding({})]))
    const { container, rerender } = render(<TrajectoryInspector key="session-a" />)
    openPanel(container)
    fireEvent.click(findingButton(0))
    expect(container.querySelector('.pi-bolt-view-trajectory-detail')).not.toBeNull()
    publish(summaryWith([finding({ attempts: ['attempt-b'], evidence: ['other-ev'] })]))
    rerender(<TrajectoryInspector key="session-b" />)
    expect(container.querySelector('.pi-bolt-view-trajectory-detail')).toBeNull()
    const toggle = container.querySelector('.pi-bolt-view-trajectory-toggle')
    expect(toggle?.getAttribute('aria-expanded')).toBe('false')
  })

  it('renders nothing without a summary and clears when access ends', () => {
    publish(null)
    const { container, rerender } = render(<TrajectoryInspector />)
    expect(container.textContent).toBe('')
    publish(summaryWith([finding({})]))
    rerender(<TrajectoryInspector />)
    expect(container.querySelector('.pi-bolt-view-trajectory-toggle')).not.toBeNull()
    publish(null)
    rerender(<TrajectoryInspector />)
    expect(container.textContent).toBe('')
    publish('not json at all {')
    rerender(<TrajectoryInspector />)
    expect(container.textContent).toBe('')
  })

  it('never renders raw payload fields', () => {
    publish(
      summaryWith([
        finding({
          evidence: ['e1'],
          rawOutput: 'RAWSECRET',
          evidenceEvents: [
            {
              id: 'e1',
              actor: 'agent',
              kind: 'command',
              outcome: 'failed',
              at: 10,
              raw: 'RAWSECRET2'
            }
          ]
        })
      ])
    )
    const { container } = render(<TrajectoryInspector />)
    openPanel(container)
    fireEvent.click(findingButton(0))
    expect(container.textContent).not.toContain('RAWSECRET')
    expect(container.textContent).toContain('e1')
  })

  it('bounds the unknown input window before processing any of it', () => {
    const manyAttempts = Array.from({ length: 100 }, (_, index) => `attempt-${index}`)
    const manyEvents = Array.from({ length: 10 }, (_, index) => ({
      id: `ev-${index}`,
      actor: 'agent',
      kind: 'command',
      outcome: 'failed',
      at: index
    }))
    publish(
      summaryWith([
        finding({
          attempts: manyAttempts,
          evidence: ['ev-0'],
          evidenceEvents: manyEvents,
          evidenceTotal: 10
        })
      ])
    )
    const { container } = render(<TrajectoryInspector />)
    openPanel(container)
    fireEvent.click(findingButton(0))
    // Only the permitted window (6 evidence events) is processed or shown, and the
    // oversized attempts list never reaches the finding key unbounded.
    expect(container.querySelector('.pi-bolt-view-trajectory-detail')?.textContent).toContain(
      'Showing 6 of 10 evidence events.'
    )
    expect(container.querySelector('.pi-bolt-view-trajectory-detail')?.textContent).not.toContain(
      'ev-9'
    )
  })

  it('pages deep evidence and navigates to the exact selected call', () => {
    publishWithPages(summaryWith([deepFinding()]), deepPage(['attempt-1']))
    const { container } = render(<TrajectoryInspector />)
    openPanel(container)
    fireEvent.click(findingButton(0))
    const detail = () => container.querySelector('.pi-bolt-view-trajectory-detail')
    expect(detail()?.textContent).toContain('Showing 6 of 9 evidence events.')
    expect(detail()?.textContent).toContain(
      'Selected call deep-1: agent · command · failed · at 10 · attempt attempt-1 · revision unknown · input fingerprint input-1'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Show more evidence' }))
    expect(detail()?.textContent).toContain('Showing 9 of 9 evidence events.')
    for (let step = 0; step < 8; step += 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Next call' }))
    }
    expect(detail()?.textContent).toContain(
      'Selected call deep-9: agent · command · failed · at 90 · attempt attempt-9 · revision unknown · input fingerprint input-9'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Previous call' }))
    expect(detail()?.textContent).toContain('Selected call deep-8:')
  })

  it('reads attempt and revision as unknown from an older host payload', () => {
    publish(
      summaryWith([
        finding({
          evidenceEvents: [
            { id: 'e1', actor: 'agent', kind: 'command', outcome: 'failed', at: 10 }
          ],
          evidenceTotal: 1
        })
      ])
    )
    const { container } = render(<TrajectoryInspector />)
    openPanel(container)
    fireEvent.click(findingButton(0))
    expect(container.querySelector('.pi-bolt-view-trajectory-detail')?.textContent).toContain(
      'Selected call e1: agent · command · failed · at 10 · attempt unknown · revision unknown · input fingerprint unknown'
    )
  })

  it('ignores a stale page that does not belong to the selected finding', () => {
    publishWithPages(summaryWith([deepFinding()]), deepPage(['someone-else']))
    const { container } = render(<TrajectoryInspector />)
    openPanel(container)
    fireEvent.click(findingButton(0))
    const text = container.querySelector('.pi-bolt-view-trajectory-detail')?.textContent ?? ''
    expect(text).toContain('Showing 2 of 9 evidence events.')
    expect(text).not.toContain('deep-9')
    expect(text).not.toContain('input-9')
  })

  it('falls back to the summary when the page row is truncated or removed', () => {
    publishWithPages(summaryWith([deepFinding()]), deepPage(['attempt-1']), true)
    const { container, rerender } = render(<TrajectoryInspector />)
    openPanel(container)
    fireEvent.click(findingButton(0))
    expect(container.querySelector('.pi-bolt-view-trajectory-detail')?.textContent).toContain(
      'Showing 2 of 9 evidence events.'
    )
    publishWithPages(summaryWith([deepFinding()]), deepPage(['attempt-1']))
    rerender(<TrajectoryInspector />)
    expect(container.querySelector('.pi-bolt-view-trajectory-detail')?.textContent).toContain(
      'Showing 6 of 9 evidence events.'
    )
    publish(summaryWith([deepFinding()]))
    rerender(<TrajectoryInspector />)
    expect(container.querySelector('.pi-bolt-view-trajectory-detail')?.textContent).toContain(
      'Showing 2 of 9 evidence events.'
    )
    expect(container.querySelector('.pi-bolt-view-trajectory-toggle')).not.toBeNull()
  })

  it('resets paging on a session switch remount', () => {
    publishWithPages(summaryWith([deepFinding()]), deepPage(['attempt-1']))
    const { container, rerender } = render(<TrajectoryInspector key="session-a" />)
    openPanel(container)
    fireEvent.click(findingButton(0))
    fireEvent.click(screen.getByRole('button', { name: 'Show more evidence' }))
    expect(container.querySelector('.pi-bolt-view-trajectory-detail')?.textContent).toContain(
      'Showing 9 of 9 evidence events.'
    )
    rerender(<TrajectoryInspector key="session-b" />)
    openPanel(container)
    fireEvent.click(findingButton(0))
    expect(container.querySelector('.pi-bolt-view-trajectory-detail')?.textContent).toContain(
      'Showing 6 of 9 evidence events.'
    )
  })

  it('compares two findings over published evidence only', () => {
    publish(
      summaryWith([
        finding({
          attempts: ['attempt-a'],
          evidence: ['s1', 'a2'],
          evidenceEvents: [
            { id: 's1', actor: 'agent', kind: 'command', outcome: 'failed', at: 10 },
            { id: 'a2', actor: 'agent', kind: 'command', outcome: 'failed', at: 11 }
          ],
          evidenceTotal: 2
        }),
        finding({
          attempts: ['attempt-a', 'attempt-b'],
          evidence: ['s1', 'b2'],
          reason: 'other branch repeats it',
          evidenceEvents: [
            { id: 's1', actor: 'agent', kind: 'command', outcome: 'failed', at: 20 },
            { id: 'b2', actor: 'agent', kind: 'command', outcome: 'failed', at: 21 }
          ],
          evidenceTotal: 2
        })
      ])
    )
    const { container } = render(<TrajectoryInspector />)
    openPanel(container)
    fireEvent.click(findingButton(0))
    const select = container.querySelector('select')
    if (!select) {
      throw new Error('compare select missing')
    }
    const other = select.querySelectorAll('option')[1]
    if (!other) {
      throw new Error('compare option missing')
    }
    fireEvent.change(select, { target: { value: other.value } })
    const text = container.querySelector('.pi-bolt-view-trajectory-detail')?.textContent ?? ''
    expect(text).toContain('Common attempts: attempt-a')
    expect(text).toContain('Common evidence: 1')
    expect(text).toContain('first divergence at step 2: a2 vs b2')
    expect(text).toContain('Based on published evidence only.')
  })

  it('ignores a page from another generation even when its evidence matches', () => {
    publishWithPages(
      { ...summaryWith([deepFinding()]), generation: 'gen-2' },
      deepPage(['attempt-1'], 'gen-1')
    )
    const { container } = render(<TrajectoryInspector />)
    openPanel(container)
    fireEvent.click(findingButton(0))
    const text = container.querySelector('.pi-bolt-view-trajectory-detail')?.textContent ?? ''
    expect(text).toContain('Showing 2 of 9 evidence events.')
    expect(text).not.toContain('deep-9')
  })

  it('renders nothing from a page row whose summary is gone', () => {
    rowsState.rows = [
      {
        key: 'trajectory:evidence',
        format: 'json',
        value: deepPage(['attempt-1']),
        truncated: false,
        updatedAt: 100
      }
    ]
    const { container } = render(<TrajectoryInspector />)
    expect(container.textContent).toBe('')
  })

  it('lists coverage gaps in the panel', () => {
    publish({
      ...summaryWith([finding({})]),
      coverage: { complete: false, gaps: ['missing-range-3'], ending: 'incomplete' }
    })
    const { container } = render(<TrajectoryInspector />)
    openPanel(container)
    expect(container.textContent).toContain('Coverage gaps: missing-range-3')
  })
})

function publishWithComparison(
  summaryValue: unknown,
  comparisonValue: unknown,
  truncated = false
): void {
  rowsState.rows = [
    {
      key: 'trajectory:summary',
      format: 'json',
      value: summaryValue,
      truncated: false,
      updatedAt: 100
    },
    {
      key: 'trajectory:comparison',
      format: 'json',
      value: comparisonValue,
      truncated,
      updatedAt: 100
    }
  ]
}

function compareProjection(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    kind: 'compare',
    generation: null,
    objective: 0,
    seq: 1,
    capturedAt: 100,
    left: { run: 'run-1', attempt: 'attempt-failed' },
    right: { run: 'run-1', attempt: 'attempt-passed' },
    commonSteps: 3,
    firstDivergence: {
      leftIndex: 2,
      rightIndex: 2,
      leftKey: 'tool:bash',
      rightKey: 'edit:src/fix.ts'
    },
    leftOnly: { keys: ['tool:bash'], total: 1 },
    rightOnly: { keys: ['edit:src/fix.ts'], total: 1 },
    spend: {
      sharedPrefixSteps: 2,
      combined: [{ currency: 'USD', micros: '3000', requests: 3 }],
      left: [],
      right: []
    },
    coverage: { gaps: [], leftGaps: ['gap-a'], rightGaps: [] },
    ...overrides
  }
}

describe('TrajectoryInspector comparison projection', () => {
  afterEach(cleanup)

  it('drills into an objective-bound compare_runs projection locally', () => {
    publishWithComparison(summaryWith([finding({})]), compareProjection())
    const { container } = render(<TrajectoryInspector />)
    openPanel(container)
    fireEvent.click(screen.getByRole('button', { name: /Historical comparison/ }))
    const detail = container.querySelector('.pi-bolt-view-trajectory-history')?.textContent ?? ''
    expect(detail).toContain('From your last compare_runs request')
    expect(detail).toContain('Opening this view sends nothing')
    expect(detail).toContain('3 common steps')
    expect(detail).toContain('First divergence at left 2 (tool:bash) vs right 2 (edit:src/fix.ts)')
    expect(detail).toContain('Shared prefix 2 steps counted once')
    expect(detail).toContain('Left only (1): tool:bash')
    expect(detail).toContain('Coverage gaps: none; left gap-a')
  })

  it('shows why a similar-run match was not a verified recovery', () => {
    publishWithComparison(summaryWith([finding({})]), {
      version: 1,
      kind: 'similar',
      mode: 'recoveries',
      generation: null,
      objective: 0,
      capturedAt: 100,
      searchedAttempts: 4,
      eligibleAttempts: 3,
      dedupedAttempts: 1,
      insufficientEvidence: false,
      matches: [
        {
          handle: { run: 'run-1', attempt: 'attempt-verified' },
          score: 9,
          recovery: 'verified',
          explanations: ['same failing tool'],
          mismatches: ['different component'],
          spend: [{ currency: 'USD', micros: '1000', requests: 1 }]
        }
      ]
    })
    const { container } = render(<TrajectoryInspector />)
    openPanel(container)
    fireEvent.click(screen.getByRole('button', { name: /Historical comparison/ }))
    const detail = container.querySelector('.pi-bolt-view-trajectory-history')?.textContent ?? ''
    expect(detail).toContain('find_recoveries')
    expect(detail).toContain('Searched 4 attempts (3 eligible, 1 duplicates folded)')
    expect(detail).toContain('recovery: verified')
    expect(detail).toContain('differs: different component')
  })

  it('hides a projection from another objective window or a truncated row', () => {
    publishWithComparison({ ...summaryWith([finding({})]), objective: 1 }, compareProjection())
    const { container, rerender } = render(<TrajectoryInspector />)
    openPanel(container)
    expect(screen.queryByRole('button', { name: /Historical comparison/ })).toBeNull()
    publishWithComparison(summaryWith([finding({})]), compareProjection(), true)
    rerender(<TrajectoryInspector />)
    expect(screen.queryByRole('button', { name: /Historical comparison/ })).toBeNull()
    expect(container.querySelector('.pi-bolt-view-trajectory-toggle')).not.toBeNull()
  })

  it('bounds a hostile projection and never renders raw fields', () => {
    const matches = Array.from({ length: 40 }, (_, index) => ({
      handle: { run: 'run-1', attempt: `attempt-${index}` },
      score: 1,
      recovery: null as string | null,
      explanations: ['ok'],
      mismatches: [],
      spend: [],
      rawOutput: 'RAWSECRET'
    }))
    matches.unshift({
      handle: { run: 'x'.repeat(300), attempt: 'attempt-bad' },
      score: 99,
      recovery: 'verified',
      explanations: ['RAWSECRET'],
      mismatches: [],
      spend: [],
      rawOutput: 'RAWSECRET'
    })
    publishWithComparison(summaryWith([finding({})]), {
      version: 1,
      kind: 'similar',
      mode: 'similar',
      generation: null,
      objective: 0,
      capturedAt: 100,
      searchedAttempts: 41,
      eligibleAttempts: 41,
      dedupedAttempts: 0,
      insufficientEvidence: false,
      matches
    })
    const { container } = render(<TrajectoryInspector />)
    openPanel(container)
    fireEvent.click(screen.getByRole('button', { name: /Historical comparison/ }))
    expect(container.textContent).not.toContain('RAWSECRET')
    const items = container.querySelectorAll('.pi-bolt-view-trajectory-history li')
    expect(items).toHaveLength(7)
    const rendered = [...items].map((item) => item.textContent ?? '')
    expect(rendered[0]).toContain('attempt-0')
    expect(rendered[6]).toContain('attempt-6')
    expect(container.textContent).not.toContain('attempt-7')
    expect(container.textContent).not.toContain('attempt-bad')
  })

  it('renders all eight matches when none is hostile', () => {
    const matches = Array.from({ length: 8 }, (_, index) => ({
      handle: { run: 'run-1', attempt: `attempt-${index}` },
      score: 1,
      recovery: null as string | null,
      explanations: ['ok'],
      mismatches: [],
      spend: [],
      rawOutput: 'RAWSECRET'
    }))
    publishWithComparison(summaryWith([finding({})]), {
      version: 1,
      kind: 'similar',
      mode: 'similar',
      generation: null,
      objective: 0,
      capturedAt: 100,
      searchedAttempts: 8,
      eligibleAttempts: 8,
      dedupedAttempts: 0,
      insufficientEvidence: false,
      matches
    })
    const { container } = render(<TrajectoryInspector />)
    openPanel(container)
    fireEvent.click(screen.getByRole('button', { name: /Historical comparison/ }))
    expect(container.textContent).not.toContain('RAWSECRET')
    expect(container.querySelectorAll('.pi-bolt-view-trajectory-history li')).toHaveLength(8)
  })

  it('renders nothing from a comparison row without a summary', () => {
    rowsState.rows = [
      {
        key: 'trajectory:comparison',
        format: 'json',
        value: compareProjection(),
        truncated: false,
        updatedAt: 100
      }
    ]
    const { container } = render(<TrajectoryInspector />)
    expect(container.textContent).toBe('')
  })

  it('resets the comparison drilldown on a session switch remount', () => {
    publishWithComparison(summaryWith([finding({})]), compareProjection())
    const { container, rerender } = render(<TrajectoryInspector key="session-a" />)
    openPanel(container)
    fireEvent.click(screen.getByRole('button', { name: /Historical comparison/ }))
    expect(
      screen.getByRole('button', { name: /Historical comparison/ }).getAttribute('aria-expanded')
    ).toBe('true')
    rerender(<TrajectoryInspector key="session-b" />)
    openPanel(container)
    expect(
      screen.getByRole('button', { name: /Historical comparison/ }).getAttribute('aria-expanded')
    ).toBe('false')
  })
})
