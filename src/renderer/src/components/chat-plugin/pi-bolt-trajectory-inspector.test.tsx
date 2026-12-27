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
})
