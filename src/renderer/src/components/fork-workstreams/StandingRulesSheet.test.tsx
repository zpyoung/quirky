// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  Decision,
  StandingRule
} from '../../../../shared/fork-workstreams/workstream-decision-types'
import type { Workstream } from '../../../../shared/fork-workstreams/workstream-types'
import { i18n } from '../../i18n/i18n'

const mocks = vi.hoisted(() => {
  const state: Record<string, unknown> = {}
  return {
    state,
    runWorkstreamMutation: vi.fn()
  }
})

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) => selector(mocks.state)
}))

import { StandingRulesSheet } from './StandingRulesSheet'

function rule(id: string, text: string, overrides: Partial<StandingRule> = {}): StandingRule {
  return {
    id,
    text,
    createdBy: 'user',
    fromDecisionId: null,
    createdAt: '2026-12-03T10:00:00.000Z',
    removedAt: null,
    ...overrides
  }
}

function sourceDecision(number: number): Decision {
  return {
    id: `dec_${number}`,
    number,
    question: `Question ${number}?`,
    options: [],
    presented: null,
    refs: { todoIds: [], workerSessionIds: [] },
    floor: null,
    source: { kind: 'orchestrator', workerSessionId: null, requestId: null },
    state: 'waiting-on-you',
    askId: null,
    batchId: null,
    sentAt: null,
    settlement: null,
    history: [],
    retired: false,
    createdAt: '2026-12-03T10:00:00.000Z',
    updatedAt: '2026-12-03T10:00:00.000Z'
  }
}

function workstream(rules: StandingRule[], decisions: Decision[] = []): Workstream {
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
    rules
  }
}

const mounted: Root[] = []

async function renderSheet(rules: StandingRule[], decisions: Decision[] = []): Promise<void> {
  mocks.state = {
    workstreamsById: { 'ws-1': workstream(rules, decisions) },
    runWorkstreamMutation: mocks.runWorkstreamMutation
  }
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mounted.push(root)
  await act(async () => {
    root.render(<StandingRulesSheet workstreamId="ws-1" onClose={vi.fn()} />)
  })
}

function buttonByText(text: string): HTMLButtonElement {
  const button = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
    (candidate) => candidate.textContent?.trim() === text
  )
  if (!button) {
    throw new Error(`Button not found: ${text}`)
  }
  return button
}

async function click(button: HTMLButtonElement): Promise<void> {
  await act(async () => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

async function typeInto(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('StandingRulesSheet', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    mocks.runWorkstreamMutation.mockResolvedValue(undefined)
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

  it('lists active rules and the fixed floor, hiding removed rules', async () => {
    await renderSheet(
      [
        rule('rule_1', 'No new dependencies without asking'),
        rule('rule_2', 'Skip flaky e2e retries', { fromDecisionId: 'dec_3' }),
        rule('rule_3', 'Old rule', { removedAt: '2026-12-03T11:00:00.000Z' })
      ],
      [sourceDecision(3)]
    )

    const rows = Array.from(document.body.querySelectorAll('[data-testid="standing-rule"]'))
    expect(rows.map((row) => row.textContent)).toEqual([
      'No new dependencies without askingRemove',
      'Skip flaky e2e retriesfrom decision #3Remove'
    ])
    const floor = document.body.querySelectorAll('[data-testid="standing-rules-floor"] li')
    expect(floor).toHaveLength(3)
    expect(document.body.querySelector('[data-testid="standing-rules-empty"]')).toBeNull()
  })

  it('shows the empty state and still lists the floor', async () => {
    await renderSheet([])

    expect(document.body.querySelector('[data-testid="standing-rules-empty"]')).not.toBeNull()
    expect(document.body.querySelectorAll('[data-testid="standing-rules-floor"] li')).toHaveLength(
      3
    )
  })

  it('adds a rule through ruleAdd and clears the field', async () => {
    await renderSheet([])
    const input = document.body.querySelector<HTMLInputElement>('input')
    if (!input) {
      throw new Error('rule field missing')
    }

    await typeInto(input, '  api work before web  ')
    await click(buttonByText('Add'))

    expect(mocks.runWorkstreamMutation).toHaveBeenCalledWith('ws-1', 'ruleAdd', {
      id: 'ws-1',
      text: 'api work before web'
    })
    expect(input.value).toBe('')
  })

  it('removes a rule through ruleRemove', async () => {
    await renderSheet([rule('rule_1', 'No new dependencies without asking')])

    await click(buttonByText('Remove'))

    expect(mocks.runWorkstreamMutation).toHaveBeenCalledWith('ws-1', 'ruleRemove', {
      id: 'ws-1',
      ruleId: 'rule_1'
    })
  })
})
