// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Todo } from '../../../../shared/fork-workstreams/workstream-types'
import { WorkstreamTodos, type WorkstreamTodoOwner } from './WorkstreamTodos'

const mocks = vi.hoisted(() => ({
  todoUpdate: vi.fn(),
  todoAdd: vi.fn()
}))

vi.mock('@/fork-workstreams/workstreams-bridge-access', () => ({
  getWorkstreamsBridge: () => ({ todoUpdate: mocks.todoUpdate, todoAdd: mocks.todoAdd })
}))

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
    mocks.todoUpdate.mockReset().mockResolvedValue({})
    mocks.todoAdd.mockReset().mockResolvedValue({})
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

  it('marks an open todo done through todoUpdate', async () => {
    const container = await renderTodos()

    await act(async () => {
      checkboxFor(container, 'Todo t5').click()
    })

    expect(mocks.todoUpdate).toHaveBeenCalledWith({ id: 'ws-1', todoId: 't5', state: 'done' })
  })

  it('reopens a done todo through todoUpdate', async () => {
    const container = await renderTodos()

    await act(async () => {
      checkboxFor(container, 'Todo t1').click()
    })

    expect(mocks.todoUpdate).toHaveBeenCalledWith({ id: 'ws-1', todoId: 't1', state: 'open' })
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

    expect(mocks.todoAdd).toHaveBeenCalledTimes(1)
    expect(mocks.todoAdd).toHaveBeenCalledWith({ id: 'ws-1', text: 'Ship the tax row' })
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

    expect(mocks.todoAdd).not.toHaveBeenCalled()
  })
})
