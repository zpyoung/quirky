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
