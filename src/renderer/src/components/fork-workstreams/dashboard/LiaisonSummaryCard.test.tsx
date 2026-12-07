// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WORKSTREAM_LIAISON_SUMMARY_RUNTIME_CAPABILITY } from '../../../../../shared/fork-workstreams/liaison-summary-capability'
import type * as LiaisonSummaryStamp from '../../../../../shared/fork-workstreams/liaison-summary-stamp'
import type { LiaisonSummaryVersion } from '../../../../../shared/fork-workstreams/liaison-summary-types'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'

const mocks = vi.hoisted(() => {
  const state: Record<string, unknown> = {}
  return {
    state,
    listeners: new Set<() => void>(),
    runWorkstreamMutation: vi.fn(),
    summaryStamp: vi.fn()
  }
})

vi.mock('@/store', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
      useSyncExternalStore(
        (listener) => {
          mocks.listeners.add(listener)
          return () => mocks.listeners.delete(listener)
        },
        () => selector(mocks.state)
      )
  }
})

vi.mock('../../../../../shared/fork-workstreams/liaison-summary-stamp', async (importOriginal) => {
  const original = await importOriginal<typeof LiaisonSummaryStamp>()
  mocks.summaryStamp.mockImplementation(original.summaryStamp)
  return { ...original, summaryStamp: mocks.summaryStamp }
})

import { LiaisonSummaryCard } from './LiaisonSummaryCard'

const MINUTE = 60_000

function minutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * MINUTE - 5_000).toISOString()
}

function version(
  number: number,
  overrides: Partial<LiaisonSummaryVersion> = {}
): LiaisonSummaryVersion {
  return {
    version: number,
    whereThingsStand: 'API endpoints in review.',
    next: 'Merge the API PR.',
    risks: 'Ordering after a reconnect isn’t tested yet.',
    reason: 'report',
    writtenAt: minutesAgo(12),
    ...overrides
  }
}

function workstream(overrides: Partial<Workstream> = {}): Workstream {
  return {
    id: 'ws-1',
    schemaVersion: 1,
    name: 'QRK-47 Group chat',
    slug: 'qrk-47',
    ownerHostId: 'local',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    archivedAt: null,
    tracker: null,
    branchBase: 'you/qrk-47',
    settings: { workerCap: 3, defaultWorkerAgent: null, liaisonEnabled: true },
    home: { hostId: 'local', workspaceKey: 'folder:home-1', folderPath: '/tmp/home' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: 'orch-session',
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run-1',
    members: [],
    todos: [],
    activity: [],
    liaison: {
      agent: 'claude',
      model: null,
      agentSessionId: 'liaison-session',
      providerSessionId: null,
      runId: 'run-1',
      state: 'running',
      restarts: []
    },
    decisions: [],
    rules: [],
    liaisonSummaries: [version(1)],
    liaisonSummarySeenVersion: 1,
    lastOrchestratorReportAt: null,
    ...overrides
  }
}

const mountedRoots: Root[] = []

async function renderCard(ws: Workstream): Promise<HTMLDivElement> {
  mocks.state = {
    runWorkstreamMutation: mocks.runWorkstreamMutation,
    runtimeStatusByEnvironmentId: new Map(),
    workstreamOwnerEnvironmentById: {}
  }
  return renderCardWithState(ws)
}

async function renderCardWithState(ws: Workstream): Promise<HTMLDivElement> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mountedRoots.push(root)
  await act(async () => {
    root.render(<LiaisonSummaryCard workstream={ws} />)
  })
  return container
}

function stamp(container: ParentNode): HTMLElement {
  return container.querySelector<HTMLElement>('[data-testid="summary-stamp"]')!
}

function buttonByText(container: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent === text
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listeners.clear()
  mocks.runWorkstreamMutation.mockResolvedValue({})
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  for (const root of mountedRoots.splice(0)) {
    act(() => root.unmount())
  }
  document.body.innerHTML = ''
})

describe('LiaisonSummaryCard', () => {
  it('shows the three parts with a fresh stamp and no changes once everything is seen', async () => {
    const container = await renderCard(workstream())

    expect(stamp(container).dataset.stamp).toBe('fresh')
    expect(stamp(container).textContent).toBe('liaison · updated 12m ago')
    const parts = Array.from(
      container.querySelectorAll<HTMLElement>('[data-testid="summary-part"]')
    )
    expect(parts.map((part) => part.dataset.part)).toEqual(['whereThingsStand', 'next', 'risks'])
    expect(parts.some((part) => part.dataset.changed === 'true')).toBe(false)
    expect(container.querySelector('[data-testid="summary-changes"]')?.textContent).toBe(
      'Up to date'
    )
  })

  it('states the empty summary when the liaison has not written one yet', async () => {
    const container = await renderCard(workstream({ liaisonSummaries: [] }))

    expect(stamp(container).dataset.stamp).toBe('none')
    expect(container.querySelector('[data-testid="summary-empty"]')?.textContent).toBe(
      'The liaison writes a summary after the orchestrator’s first report.'
    )
    expect(buttonByText(container, 'Mark seen')).toBeUndefined()
  })

  it('marks the stamp behind when an orchestrator report is newer than the summary', async () => {
    const container = await renderCard(workstream({ lastOrchestratorReportAt: minutesAgo(1) }))

    expect(stamp(container).dataset.stamp).toBe('behind')
    expect(stamp(container).textContent).toContain('behind a newer orchestrator report')
  })

  it('marks the stamp stale while the liaison is stopped, even when a report is newer', async () => {
    const base = workstream()
    const container = await renderCard(
      workstream({
        liaison: base.liaison ? { ...base.liaison, state: 'stopped' } : null,
        lastOrchestratorReportAt: minutesAgo(1)
      })
    )

    expect(stamp(container).dataset.stamp).toBe('stale')
    expect(stamp(container).textContent).toBe('liaison isn’t running · last updated 12m ago')
  })

  it('highlights the changed parts and marks the latest version seen', async () => {
    const container = await renderCard(
      workstream({
        liaisonSummaries: [
          version(2),
          version(3, {
            whereThingsStand: 'Message model and API merged (PR #801).',
            next: 'Open the UI PR once you answer #5.'
          })
        ],
        liaisonSummarySeenVersion: 2
      })
    )

    const changed = Array.from(
      container.querySelectorAll<HTMLElement>('[data-testid="summary-part"][data-changed="true"]')
    )
    expect(changed.map((part) => part.dataset.part)).toEqual(['whereThingsStand', 'next'])
    expect(container.querySelector('[data-testid="summary-changes"]')?.textContent).toContain(
      '2 changes since you looked'
    )
    await act(async () => {
      buttonByText(container, 'Mark seen')!.click()
    })

    expect(mocks.runWorkstreamMutation).toHaveBeenCalledWith('ws-1', 'summaryMarkSeen', {
      id: 'ws-1',
      version: 3
    })
  })

  it('offers History only from the second version, newest first with the change inline', async () => {
    const single = await renderCard(workstream())
    expect(buttonByText(single, 'History')).toBeUndefined()

    const container = await renderCard(
      workstream({
        liaisonSummaries: [
          version(1, { whereThingsStand: 'Endpoints under review.', reason: 'first-report' }),
          version(2, { whereThingsStand: 'Shipped to production.', reason: 'asked' })
        ],
        liaisonSummarySeenVersion: 2
      })
    )
    await act(async () => {
      buttonByText(container, 'History')!.click()
    })

    const entries = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="summary-history-version"]')
    )
    expect(entries).toHaveLength(2)
    expect(entries[0].textContent).toContain('v2')
    expect(entries[0].textContent).toContain('you asked')
    expect(entries[0].querySelector('ins')?.textContent?.trim()).toBe('Shipped to production.')
    expect(entries[0].querySelector('del')?.textContent?.trim()).toBe('Endpoints under review.')
    expect(entries[1].textContent).toContain('v1')
    expect(entries[1].textContent).toContain('first report')
    expect(entries[1].querySelectorAll('[data-testid="summary-history-part"]')).toHaveLength(3)
  })

  it('renders nothing while the liaison is switched off', async () => {
    const container = await renderCard(
      workstream({ settings: { workerCap: 3, defaultWorkerAgent: null, liaisonEnabled: false } })
    )

    expect(container.innerHTML).toBe('')
  })

  it('renders nothing, and never computes a stamp, on a host without the summary capability', async () => {
    mocks.state = {
      runWorkstreamMutation: mocks.runWorkstreamMutation,
      runtimeStatusByEnvironmentId: new Map([['env-1', { status: { capabilities: [] } }]]),
      workstreamOwnerEnvironmentById: { 'ws-1': 'env-1' }
    }
    const container = await renderCardWithState(workstream())

    expect(container.innerHTML).toBe('')
    expect(mocks.summaryStamp).not.toHaveBeenCalled()
  })

  it('shows the card on a paired host that advertises the summary capability', async () => {
    mocks.state = {
      runWorkstreamMutation: mocks.runWorkstreamMutation,
      runtimeStatusByEnvironmentId: new Map([
        ['env-1', { status: { capabilities: [WORKSTREAM_LIAISON_SUMMARY_RUNTIME_CAPABILITY] } }]
      ]),
      workstreamOwnerEnvironmentById: { 'ws-1': 'env-1' }
    }
    const container = await renderCardWithState(workstream())

    expect(container.querySelector('[data-testid="liaison-summary-card"]')).not.toBeNull()
  })
})
