// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionCancelResult } from '../../../../../shared/agent-session-wire'
import type { AgentChildWorkView } from '../../../../../shared/agent-status-child-work-view'
import { structuredSessionBackgroundTasksView } from '../../../../../shared/structured-session-background-tasks-view'
import {
  buildNativeChatTaskRoster,
  type NativeChatTaskSighting
} from '../../../../../shared/native-chat-task-roster'
import { ChatTaskRosterContext, type ChatTaskRosterEnv } from '../chat-task-roster'
import { BackgroundTasksPanel } from './BackgroundTasksPanel'

vi.mock('@/components/native-chat/use-structured-session-child-row-context', () => ({
  useStructuredSessionChildRowContext: () => undefined
}))

afterEach(cleanup)

function helper(invocation: AgentChildWorkView['invocation']): AgentChildWorkView {
  return {
    id: 'helper',
    providerId: 'thread-helper',
    kind: 'agent',
    description: 'audit_build',
    state: 'working',
    membership: 'live',
    firstObservedAt: Date.now() - 65_000,
    observedAt: Date.now() - 1_000,
    stoppable: true,
    invocation
  }
}

describe('BackgroundTasksPanel', () => {
  it("offers Stop again on a helper's next run, which reuses the stopped run's row id", async () => {
    let finish: (result: AgentSessionCancelResult) => void = () => {}
    const stopBackgroundTask = vi.fn(
      () => new Promise<AgentSessionCancelResult>((resolve) => (finish = resolve))
    )
    const strip = (children: AgentChildWorkView[]) => (
      <BackgroundTasksPanel
        sessionId="session-1"
        paneKey="pane-1"
        isVisible
        backgroundTasks={structuredSessionBackgroundTasksView(
          { state: 'monitoring', supportsTaskStop: true, children },
          null
        )}
        stopBackgroundTask={stopBackgroundTask}
      />
    )
    const { rerender } = render(strip([helper({ invocationId: 'turn-1', generation: 1 })]))
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    fireEvent.click(screen.getByLabelText('Stop audit_build'))
    await act(async () => finish({ cancelled: true }))
    expect(screen.getByLabelText('Stop audit_build')).toBeDisabled()

    // The helper's next run, with no render between: same provider id, a new invocation.
    rerender(strip([helper({ invocationId: 'turn-2', generation: 2 })]))
    expect(screen.getByLabelText('Stop audit_build')).toBeEnabled()
  })

  it('counts the roster across turns, opens what a task waits on and goes when the last task ends (SC-12)', () => {
    const select = vi.fn()
    const agent = (
      id: string,
      turnKey: string,
      state: NativeChatTaskSighting['state']
    ): NativeChatTaskSighting => ({ id, kind: 'agent', label: id, state, turnKey })
    const environment = (
      sightings: NativeChatTaskSighting[],
      waitingOn: string | null
    ): ChatTaskRosterEnv => ({
      roster: buildNativeChatTaskRoster({
        sightings,
        prompts: waitingOn ? [{ promptId: 'approval-1', taskId: waitingOn }] : []
      }),
      select
    })
    const panel = (sightings: NativeChatTaskSighting[], waitingOn: string | null) => {
      const env = environment(sightings, waitingOn)
      return (
        <ChatTaskRosterContext.Provider value={env}>
          <BackgroundTasksPanel
            sessionId="session-1"
            paneKey="pane-1"
            isVisible
            backgroundTasks={structuredSessionBackgroundTasksView(null, null)}
            stopBackgroundTask={vi.fn(async () => null)}
          />
        </ChatTaskRosterContext.Provider>
      )
    }
    const { rerender } = render(
      panel(
        [
          agent('T1', 'turn-1', 'done'),
          agent('T2', 'turn-1', 'working'),
          agent('T3', 'turn-1', 'working'),
          agent('T4', 'turn-2', 'working')
        ],
        'T3'
      )
    )
    const header = screen.getByRole('button', { expanded: false })
    expect(header).toHaveAccessibleName('3 tasks running, 1 needs you')
    fireEvent.click(header)
    fireEvent.click(screen.getByRole('button', { name: /T3/ }))
    expect(select).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: 'T3', state: 'needs-you', promptId: 'approval-1' }),
      expect.any(HTMLElement)
    )

    rerender(
      panel(
        [
          agent('T1', 'turn-1', 'done'),
          agent('T2', 'turn-1', 'done'),
          agent('T3', 'turn-1', 'done'),
          agent('T4', 'turn-2', 'failed')
        ],
        null
      )
    )
    expect(document.querySelector('[data-native-chat-background-tasks]')).toBeNull()
  })

  it("opens the strip at a background task selected on its card and focuses that task's row", () => {
    const roster = buildNativeChatTaskRoster({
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
    })
    const select = vi.fn()
    const environment = (revealed: ChatTaskRosterEnv['revealed']): ChatTaskRosterEnv => ({
      roster,
      select,
      revealed
    })
    const panel = (revealed: ChatTaskRosterEnv['revealed']) => (
      <ChatTaskRosterContext.Provider value={environment(revealed)}>
        <BackgroundTasksPanel
          sessionId="session-1"
          paneKey="pane-1"
          isVisible
          backgroundTasks={structuredSessionBackgroundTasksView(
            {
              state: 'monitoring',
              supportsTaskStop: true,
              tasks: [
                { id: 'task-0', kind: 'command', description: 'pnpm lint', state: 'working' },
                { id: 'task-1', kind: 'command', description: 'pnpm build', state: 'waiting' }
              ]
            },
            null
          )}
          stopBackgroundTask={vi.fn(async () => null)}
        />
      </ChatTaskRosterContext.Provider>
    )
    const { rerender } = render(panel(null))
    expect(screen.getByRole('button', { expanded: false })).toBeInTheDocument()

    rerender(panel({ taskId: 'task-1' }))
    expect(screen.getByRole('button', { expanded: true })).toBeInTheDocument()
    expect(document.activeElement).toHaveAttribute('data-background-task-id', 'task-1')
  })
})
