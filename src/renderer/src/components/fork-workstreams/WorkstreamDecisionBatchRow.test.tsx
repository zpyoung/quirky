// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  Decision,
  DecisionSettlement
} from '../../../../shared/fork-workstreams/workstream-decision-types'
import type { Workstream } from '../../../../shared/fork-workstreams/workstream-types'
import { i18n } from '../../i18n/i18n'

const mocks = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  openDecisionDetail: vi.fn(),
  bridge: { decisionAnswer: vi.fn() }
}))

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) => selector(mocks.state)
}))

vi.mock('@/fork-workstreams/workstreams-bridge-access', () => ({
  getWorkstreamsBridge: () => mocks.bridge
}))

import { WorkstreamDecisionBatchRow } from './WorkstreamDecisionBatchRow'

const OPTIONS = [
  { id: 'helper', label: 'Write a local helper' },
  { id: 'allow', label: 'Allow decimal.js' }
]

function settlement(at: string, overrides: Partial<DecisionSettlement> = {}): DecisionSettlement {
  return {
    by: 'liaison',
    optionId: 'allow',
    text: null,
    precedentId: 'dec_1',
    reopened: false,
    at,
    ...overrides
  }
}

function decision(number: number, overrides: Partial<Decision> = {}): Decision {
  return {
    id: `dec_${number}`,
    number,
    question: `Question ${number}?`,
    options: OPTIONS,
    presented: null,
    refs: { todoIds: [], workerSessionIds: [] },
    floor: null,
    source: { kind: 'orchestrator', workerSessionId: null, requestId: null },
    state: 'waiting-on-you',
    askId: null,
    batchId: 'batch-2',
    sentAt: '2026-12-03T14:52:00.000Z',
    settlement: null,
    history: [],
    retired: false,
    createdAt: '2026-12-03T14:40:00.000Z',
    updatedAt: '2026-12-03T14:52:00.000Z',
    ...overrides
  }
}

function workstream(decisions: Decision[]): Workstream {
  return {
    id: 'ws-1',
    schemaVersion: 1,
    name: 'ACME-412 checkout tax',
    slug: 'acme-412',
    ownerHostId: 'local',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    archivedAt: null,
    tracker: null,
    branchBase: 'main',
    settings: { workerCap: 3, defaultWorkerAgent: null, liaisonEnabled: true },
    home: { hostId: 'local', workspaceKey: 'folder:home-1', folderPath: '/tmp/home' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: 'orch',
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run-1',
    members: [],
    todos: [],
    activity: [],
    decisions,
    rules: []
  }
}

const mounted: Root[] = []

async function renderRow(decisions: Decision[], batchId = 'batch-2'): Promise<HTMLElement> {
  mocks.state = {
    workstreamsById: { 'ws-1': workstream(decisions) },
    openDecisionDetail: mocks.openDecisionDetail
  }
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mounted.push(root)
  await act(async () => {
    root.render(<WorkstreamDecisionBatchRow workstreamId="ws-1" batchId={batchId} />)
  })
  return container
}

function buttonsByText(container: ParentNode, label: string): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).filter(
    (button) => button.textContent?.trim() === label
  )
}

async function click(button: HTMLButtonElement | undefined): Promise<void> {
  if (!button) {
    throw new Error('Button not found')
  }
  await act(async () => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

describe('WorkstreamDecisionBatchRow', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    mocks.bridge.decisionAnswer.mockResolvedValue({})
    await i18n.changeLanguage('en')
  })

  afterEach(async () => {
    await act(async () => {
      for (const root of mounted.splice(0)) {
        root.unmount()
      }
    })
    document.body.innerHTML = ''
  })

  it('titles the batch with the number of decisions still waiting on you', async () => {
    const container = await renderRow([
      decision(8),
      decision(9),
      decision(10, {
        state: 'settled',
        settlement: settlement('2026-12-03T14:55:00.000Z', { by: 'user' })
      })
    ])

    expect(container.querySelector('h3')?.textContent).toBe('2 decisions need you')
    expect(container.querySelectorAll('[data-testid="batch-decision"]')).toHaveLength(2)
  })

  it('answers a decision with the chosen option', async () => {
    const container = await renderRow([decision(8), decision(9)])

    await click(buttonsByText(container, 'Allow decimal.js')[1])

    expect(mocks.bridge.decisionAnswer).toHaveBeenCalledWith({
      id: 'ws-1',
      decisionId: 'dec_9',
      optionId: 'allow'
    })
  })

  it('lists what the liaison settled since the previous batch, each linking to its detail', async () => {
    const earlierBatch = decision(1, {
      batchId: 'batch-1',
      sentAt: '2026-12-03T12:00:00.000Z',
      state: 'settled',
      settlement: settlement('2026-12-03T12:10:00.000Z', { by: 'user', precedentId: null })
    })
    const settledBefore = decision(2, {
      batchId: null,
      sentAt: null,
      state: 'settled',
      settlement: settlement('2026-12-03T11:30:00.000Z')
    })
    const settledSince = decision(7, {
      batchId: null,
      sentAt: null,
      state: 'settled',
      question: 'Retry the devbox SSH copy?',
      settlement: settlement('2026-12-03T14:30:00.000Z', { optionId: 'helper' })
    })
    const container = await renderRow([earlierBatch, settledBefore, settledSince, decision(8)])

    const lines = container.querySelectorAll('[data-testid="settled-for-you-line"]')
    expect(lines).toHaveLength(1)
    expect(lines[0].textContent).toContain('Settled for you')
    expect(lines[0].textContent).toContain('Retry the devbox SSH copy?')
    expect(lines[0].textContent).toContain('→ Write a local helper')

    const details = lines[0].querySelector('button')
    await click(details ?? undefined)
    expect(mocks.openDecisionDetail).toHaveBeenCalledWith('ws-1', 'dec_7')
  })

  it('renders nothing once the batch is answered and nothing was settled for you', async () => {
    const container = await renderRow([
      decision(8, {
        state: 'settled',
        settlement: settlement('2026-12-03T14:55:00.000Z', { by: 'user' })
      })
    ])

    expect(container.querySelector('[data-testid="decision-batch-row"]')).toBeNull()
  })
})
