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

const mocks = vi.hoisted(() => {
  const state: Record<string, unknown> = {}
  return {
    state,
    openDecisionDetail: vi.fn(),
    runWorkstreamMutation: vi.fn()
  }
})

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) => selector(mocks.state)
}))

import { DecisionDetailSheet } from './DecisionDetailSheet'
import { WorkstreamSettledForYouRow } from './WorkstreamDecisionBatchRow'

const OPTIONS = [
  { id: 'skip', label: 'Skip the retry' },
  { id: 'keep', label: 'Keep retrying' }
]

function settlement(overrides: Partial<DecisionSettlement> = {}): DecisionSettlement {
  return {
    by: 'liaison',
    optionId: 'skip',
    text: null,
    precedentId: 'dec_3',
    reopened: false,
    at: '2026-12-03T14:31:00.000Z',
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
    state: 'settled',
    askId: null,
    batchId: null,
    sentAt: null,
    settlement: settlement(),
    history: [],
    retired: false,
    createdAt: '2026-12-03T14:30:00.000Z',
    updatedAt: '2026-12-03T14:31:00.000Z',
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

const precedent = decision(3, {
  question: 'Skip the flaky e2e retry in CI?',
  settlement: settlement({
    by: 'user',
    precedentId: null,
    at: '2026-12-03T11:02:00.000Z'
  })
})

const mounted: Root[] = []

async function renderSheet(decisions: Decision[], decisionId: string): Promise<void> {
  mocks.state = {
    workstreamsById: { 'ws-1': workstream(decisions) },
    openDecisionDetail: mocks.openDecisionDetail,
    runWorkstreamMutation: mocks.runWorkstreamMutation
  }
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mounted.push(root)
  await act(async () => {
    root.render(
      <DecisionDetailSheet workstreamId="ws-1" decisionId={decisionId} onClose={vi.fn()} />
    )
  })
}

function findButton(matches: (label: string) => boolean, description: string): HTMLButtonElement {
  const button = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
    (candidate) => matches(candidate.textContent?.trim() ?? '')
  )
  if (!button) {
    throw new Error(`Button not found: ${description}`)
  }
  return button
}

const buttonByText = (text: string): HTMLButtonElement =>
  findButton((label) => label === text, text)

const buttonStartingWith = (prefix: string): HTMLButtonElement =>
  findButton((label) => label.startsWith(prefix), prefix)

async function click(button: HTMLButtonElement): Promise<void> {
  await act(async () => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

const text = (): string => document.body.textContent ?? ''

describe('DecisionDetailSheet', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    mocks.runWorkstreamMutation.mockResolvedValue({})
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

  it('shows a liaison-settled decision with its precedent, Reopen and thread', async () => {
    await renderSheet([precedent, decision(7)], 'dec_7')

    expect(text()).toContain('Decision #7')
    expect(text()).toContain('Skip the retry')
    expect(document.body.querySelector('[data-testid="decision-settlement"]')).not.toBeNull()
    expect(text()).toContain('Liaison,')
    await click(buttonStartingWith('Decision #3, your answer at'))
    expect(mocks.openDecisionDetail).toHaveBeenCalledWith('ws-1', 'dec_3')
    expect(buttonByText('Reopen')).toBeTruthy()
    expect(document.body.querySelectorAll('[data-testid="decision-thread-entry"]')).toHaveLength(1)
  })

  describe('a worker decision that was withdrawn', () => {
    const withdrawn = decision(9, {
      retired: true,
      source: { kind: 'worker-escalation', workerSessionId: 'sess-1', requestId: 'req-1' },
      settlement: settlement({
        optionId: null,
        text: 'Withdrawn: the worker resolved it',
        precedentId: null
      })
    })

    it('reads as withdrawn in the sheet, with no precedent, answer or Reopen', async () => {
      await renderSheet([withdrawn], 'dec_9')

      const section = document.body.querySelector('[data-testid="decision-settlement"]')
      expect(section?.textContent).toContain('Withdrawn — the worker resolved it')
      expect(section?.getAttribute('data-withdrawn')).toBe('true')
      expect(text()).not.toContain('Precedent')
      expect(text()).not.toContain('Settled by')
      expect(document.body.querySelector('[data-testid="decision-reopen"]')).toBeNull()
      expect(
        document.body.querySelector('[data-testid="decision-thread-entry"]')?.textContent
      ).toContain('Withdrawn — the worker resolved it')
    })

    it('reads as withdrawn in the liaison chat’s quiet line', async () => {
      mocks.state = {
        workstreamsById: { 'ws-1': workstream([withdrawn]) },
        openDecisionDetail: mocks.openDecisionDetail
      }
      const container = document.createElement('div')
      document.body.appendChild(container)
      const root = createRoot(container)
      mounted.push(root)
      await act(async () => {
        root.render(<WorkstreamSettledForYouRow workstreamId="ws-1" decisionId="dec_9" />)
      })

      const line = container.querySelector('[data-testid="settled-for-you-line"]')
      expect(line?.textContent).toContain('Withdrawn — the worker resolved it')
      expect(line?.textContent).not.toContain('Settled for you')
      expect(line?.textContent).not.toContain('from your answer')
    })

    it('keeps an ordinary liaison settlement’s precedent and Reopen', async () => {
      await renderSheet([precedent, decision(7)], 'dec_7')

      expect(text()).toContain('Precedent')
      expect(buttonByText('Reopen')).toBeTruthy()
    })
  })

  it('shows the new answer, the replaced one and the retired precedent after a reopen', async () => {
    const reopened = decision(7, {
      settlement: settlement({
        by: 'user',
        optionId: 'keep',
        precedentId: null,
        reopened: true,
        at: '2026-12-03T15:05:00.000Z'
      }),
      history: [settlement()]
    })
    await renderSheet([{ ...precedent, retired: true }, reopened], 'dec_7')

    expect(text()).toContain('Your new answer')
    expect(text()).toContain('Replaces')
    expect(text()).toContain('Skip the retry (Liaison)')
    expect(text()).toContain('Precedent #3')
    expect(text()).toContain('Retired; won’t be reused')
    expect(document.body.querySelectorAll('[data-testid="decision-thread-entry"]')).toHaveLength(2)
  })

  it('shows the original request and the presented rewrite, with the answer from the options you saw', async () => {
    const rewritten = decision(7, {
      question: 'Skip the flaky e2e retry in CI?',
      presented: {
        question: 'Drop the retry that hides the flake?',
        options: [{ id: 'drop', label: 'Drop the retry' }]
      },
      settlement: settlement({ by: 'user', optionId: 'drop', precedentId: null })
    })
    await renderSheet([rewritten], 'dec_7')

    const original = document.body.querySelector('[data-testid="decision-request-original"]')
    const presented = document.body.querySelector('[data-testid="decision-request-presented"]')
    expect(original?.textContent).toContain('Original request')
    expect(original?.textContent).toContain('Skip the flaky e2e retry in CI?')
    expect(original?.textContent).toContain('Skip the retry')
    expect(presented?.textContent).toContain('As presented to you')
    expect(presented?.textContent).toContain('Drop the retry that hides the flake?')
    expect(presented?.textContent).toContain('Drop the retry')
    expect(
      document.body.querySelector('[data-testid="decision-settlement"]')?.textContent
    ).toContain('Drop the retry')
  })

  it('shows a single unlabeled request when nothing was rewritten', async () => {
    await renderSheet([decision(7)], 'dec_7')

    expect(document.body.querySelector('[data-testid="decision-request-original"]')).toBeNull()
    expect(text()).not.toContain('As presented to you')
  })

  it('marks a floor decision as always coming to you without any settled wording', async () => {
    const floor = decision(9, {
      state: 'waiting-on-you',
      floor: 'scope-change',
      settlement: null,
      question: 'Drop tax on gift cards from scope?'
    })
    await renderSheet([floor], 'dec_9')

    const badge = document.body.querySelector('[data-testid="decision-floor-badge"]')
    expect(badge?.textContent).toBe('Always comes to you · Changes scope')
    expect(document.body.querySelector('[data-testid="decision-settlement"]')).toBeNull()
    expect(text()).not.toContain('Settled')
    expect(text()).not.toContain('Reopen')
  })

  it('reopens with the chosen option', async () => {
    await renderSheet([precedent, decision(7)], 'dec_7')

    await click(buttonByText('Reopen'))
    await click(buttonByText('Keep retrying'))

    expect(mocks.runWorkstreamMutation).toHaveBeenCalledWith('ws-1', 'decisionReopen', {
      id: 'ws-1',
      decisionId: 'dec_7',
      optionId: 'keep'
    })
  })

  it('answers a waiting decision through decisionAnswer', async () => {
    const waiting = decision(8, { state: 'waiting-on-you', settlement: null })
    await renderSheet([waiting], 'dec_8')

    await click(buttonByText('Skip the retry'))

    expect(mocks.runWorkstreamMutation).toHaveBeenCalledWith('ws-1', 'decisionAnswer', {
      id: 'ws-1',
      decisionId: 'dec_8',
      optionId: 'skip'
    })
  })

  it('shows a mutation failure inline', async () => {
    mocks.runWorkstreamMutation.mockRejectedValue(new Error('decision_state'))
    const waiting = decision(8, { state: 'waiting-on-you', settlement: null })
    await renderSheet([waiting], 'dec_8')

    await click(buttonByText('Keep retrying'))

    const alert = document.body.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('Not sent')
    expect(alert?.textContent).toContain('decision_state')
  })
})
