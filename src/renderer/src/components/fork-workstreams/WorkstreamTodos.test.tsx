// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Decision } from '../../../../shared/fork-workstreams/workstream-decision-types'
import type { Todo } from '../../../../shared/fork-workstreams/workstream-types'
import { WorkstreamTodos, type WorkstreamTodoOwner } from './WorkstreamTodos'

const mocks = vi.hoisted(() => ({
  runWorkstreamMutation: vi.fn(),
  decisions: new Array<Decision>()
}))

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      workstreamsById: { 'ws-1': { decisions: mocks.decisions } },
      runWorkstreamMutation: mocks.runWorkstreamMutation
    })
}))

function waitingDecision(overrides: Partial<Decision>): Decision {
  return {
    id: 'dec_1',
    number: 1,
    question: 'Add decimal.js?',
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
    updatedAt: '2026-12-03T10:00:00.000Z',
    ...overrides
  }
}

function todo(id: string, state: Todo['state'], ownerSessionId: string | null = null): Todo {
  return {
    id,
    text: `Todo ${id}`,
    state,
    ownerSessionId,
    createdBy: 'orchestrator',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z'
  }
}

const TODOS = [
  todo('t1', 'done'),
  todo('t2', 'done'),
  todo('t3', 'in-progress', 'sess-ui'),
  todo('t4', 'in-progress', 'sess-e2e'),
  todo('t5', 'open')
]

const OWNERS = new Map<string, WorkstreamTodoOwner>([
  ['sess-ui', { label: 'tax-ui', waiting: true }],
  ['sess-e2e', { label: 'tax-e2e', waiting: false }]
])

const mountedRoots: Root[] = []

async function renderTodos(): Promise<HTMLDivElement> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mountedRoots.push(root)
  await act(async () => {
    root.render(<WorkstreamTodos workstreamId="ws-1" todos={TODOS} owners={OWNERS} />)
  })
  return container
}

function checkboxFor(container: ParentNode, text: string): HTMLButtonElement {
  const box = container.querySelector<HTMLButtonElement>(`button[aria-label="${text}"]`)
  if (!box) {
    throw new Error(`Checkbox not found: ${text}`)
  }
  return box
}

function setInputValue(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('WorkstreamTodos', () => {
  beforeEach(() => {
    mocks.runWorkstreamMutation.mockReset().mockResolvedValue({})
    mocks.decisions = []
  })

  afterEach(async () => {
    await act(async () => {
      for (const root of mountedRoots.splice(0)) {
        root.unmount()
      }
    })
    document.body.innerHTML = ''
  })

  it('shows how many todos are done out of the total', async () => {
    const container = await renderTodos()

    expect(container.textContent).toContain('2 of 5')
  })

  it('marks a todo whose owner session has a pending ask as waiting on you', async () => {
    const container = await renderTodos()

    expect(checkboxFor(container, 'Todo t3').dataset.todoVisual).toBe('waiting-on-you')
    expect(container.textContent).toContain('tax-ui · waiting on you')
    expect(checkboxFor(container, 'Todo t4').dataset.todoVisual).toBe('in-progress')
    expect(checkboxFor(container, 'Todo t1').dataset.todoVisual).toBe('done')
  })

  it('marks a todo a waiting decision names as waiting on you, until the decision settles', async () => {
    mocks.decisions = [waitingDecision({ refs: { todoIds: ['t4'], workerSessionIds: [] } })]
    const container = await renderTodos()

    expect(checkboxFor(container, 'Todo t4').dataset.todoVisual).toBe('waiting-on-you')
    expect(container.textContent).toContain('tax-e2e · waiting on you')

    mocks.decisions = [
      waitingDecision({ state: 'settled', refs: { todoIds: ['t4'], workerSessionIds: [] } })
    ]
    const settled = await renderTodos()

    expect(checkboxFor(settled, 'Todo t4').dataset.todoVisual).toBe('in-progress')
  })

  it('marks the in-progress todos of an escalating worker as waiting on you', async () => {
    mocks.decisions = [
      waitingDecision({
        source: { kind: 'worker-escalation', workerSessionId: 'sess-e2e', requestId: null }
      })
    ]
    const container = await renderTodos()

    expect(checkboxFor(container, 'Todo t4').dataset.todoVisual).toBe('waiting-on-you')
    expect(checkboxFor(container, 'Todo t5').dataset.todoVisual).toBe('open')
  })

  it('marks an open todo done through todoUpdate', async () => {
    const container = await renderTodos()

    await act(async () => {
      checkboxFor(container, 'Todo t5').click()
    })

    expect(mocks.runWorkstreamMutation).toHaveBeenCalledWith('ws-1', 'todoUpdate', {
      id: 'ws-1',
      todoId: 't5',
      state: 'done'
    })
  })

  it('reopens a done todo through todoUpdate', async () => {
    const container = await renderTodos()

    await act(async () => {
      checkboxFor(container, 'Todo t1').click()
    })

    expect(mocks.runWorkstreamMutation).toHaveBeenCalledWith('ws-1', 'todoUpdate', {
      id: 'ws-1',
      todoId: 't1',
      state: 'open'
    })
  })

  it('adds a todo from the inline row through todoAdd', async () => {
    const container = await renderTodos()
    const addRow = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Add a todo for the orchestrator')
    )
    await act(async () => {
      addRow?.click()
    })
    const input = container.querySelector<HTMLInputElement>('input')
    if (!input) {
      throw new Error('Add input not shown')
    }

    await act(async () => {
      setInputValue(input, '  Ship the tax row  ')
    })
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })

    expect(mocks.runWorkstreamMutation).toHaveBeenCalledTimes(1)
    expect(mocks.runWorkstreamMutation).toHaveBeenCalledWith('ws-1', 'todoAdd', {
      id: 'ws-1',
      text: 'Ship the tax row'
    })
    expect(container.querySelector('input')).toBeNull()
  })

  it('does not add a todo when the input is empty', async () => {
    const container = await renderTodos()
    const addRow = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Add a todo for the orchestrator')
    )
    await act(async () => {
      addRow?.click()
    })
    const input = container.querySelector<HTMLInputElement>('input')

    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })

    expect(mocks.runWorkstreamMutation).not.toHaveBeenCalled()
  })
})
