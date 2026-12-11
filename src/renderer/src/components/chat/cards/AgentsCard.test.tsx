// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildNativeChatTaskRoster } from '../../../../../shared/native-chat-task-roster'
import { ChatTaskRosterContext, type ChatTaskRosterEnv } from '../chat-task-roster'
import { AgentsCard } from './AgentsCard'

afterEach(cleanup)

describe('a background task on its card', () => {
  it('selects a waiting command that has no linked prompt', () => {
    const select = vi.fn()
    const env: ChatTaskRosterEnv = {
      roster: buildNativeChatTaskRoster({
        sightings: [
          {
            id: 'task-1',
            kind: 'task',
            taskKind: 'command',
            label: 'pnpm build',
            state: 'needs-you',
            turnKey: 'turn-1'
          }
        ]
      }),
      select
    }
    render(
      <ChatTaskRosterContext.Provider value={env}>
        <AgentsCard agentIds={[]} roster={new Map()} turnKey="turn-1" />
      </ChatTaskRosterContext.Provider>
    )
    fireEvent.click(screen.getByRole('button', { name: /pnpm build/ }))
    expect(select).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: 'task-1', kind: 'task', state: 'needs-you' }),
      expect.any(HTMLElement)
    )
  })
})

describe('a task card once every task settles (SC-12)', () => {
  it('keeps each task row with its final state until the reader folds it', () => {
    const env: ChatTaskRosterEnv = {
      roster: buildNativeChatTaskRoster({
        sightings: ['lint', 'build'].map((label) => ({
          id: `task-${label}`,
          kind: 'task' as const,
          taskKind: 'command' as const,
          label,
          state: 'done' as const,
          turnKey: 'turn-1'
        }))
      }),
      select: vi.fn()
    }
    const { container } = render(
      <ChatTaskRosterContext.Provider value={env}>
        <AgentsCard agentIds={[]} roster={new Map()} turnKey="turn-1" />
      </ChatTaskRosterContext.Provider>
    )
    const doneRows = () => container.querySelectorAll('li[data-task-state="done"]').length
    expect(doneRows()).toBe(2)
    fireEvent.click(screen.getByRole('button', { name: /Tasks/, expanded: true }))
    expect(doneRows()).toBe(0)
  })
})
