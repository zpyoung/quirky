// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrainstormPanel } from './BrainstormPanel'
import {
  brainstormEnv,
  brainstormState,
  fakeActions,
  openStepEntry,
  WithBrainstorm
} from './brainstorm-env.test-fixture'
import { BrainstormPausedBanner } from './BrainstormPausedBanner'
import { BrainstormTranscriptFooter } from './BrainstormTranscriptFooter'

vi.mock('@/lib/chat-provider-agents', () => ({
  chatProviderAgents: () => ['claude', 'codex'],
  useHostStructuredAgentsVersion: () => 0
}))
vi.mock('@/store', () => ({
  useAppStore: (
    selector: (value: { runtimeStatusByEnvironmentId: Map<string, unknown> }) => unknown
  ) => selector({ runtimeStatusByEnvironmentId: new Map() })
}))

afterEach(cleanup)

const stagesIn = (): string[] =>
  [...document.querySelectorAll('[data-brainstorm-stage]')].map(
    (node) => node.getAttribute('data-brainstorm-stage') ?? ''
  )

describe('BrainstormPanel', () => {
  it('leaves ux-review off the rail until a mock review, a decision or a mock exists', () => {
    const { rerender } = render(
      <WithBrainstorm env={brainstormEnv()}>
        <BrainstormPanel onClose={vi.fn()} />
      </WithBrainstorm>
    )
    expect(stagesIn()).not.toContain('ux-review')
    expect(stagesIn()).toContain('approaches')
    rerender(
      <WithBrainstorm
        env={brainstormEnv({
          state: brainstormState({ mocks: [{ version: 1, screens: 2, states: 4, gaps: 1 }] })
        })}
      >
        <BrainstormPanel onClose={vi.fn()} />
      </WithBrainstorm>
    )
    expect(stagesIn()).toContain('ux-review')
  })

  it('asks the host to change a decision and opens nothing itself', async () => {
    const actions = fakeActions()
    render(
      <WithBrainstorm
        env={brainstormEnv({
          actions,
          state: brainstormState({
            decisions: [
              {
                id: 'columns',
                stage: 'questions',
                area: 'Format',
                label: 'Columns',
                value: 'Visible columns',
                status: 'confirmed'
              }
            ]
          })
        })}
      >
        <BrainstormPanel onClose={vi.fn()} />
      </WithBrainstorm>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Change' }))
    await waitFor(() => expect(actions.change).toHaveBeenCalledWith('columns'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('swaps Change for "changing" while its edit card is open', () => {
    const decision = {
      id: 'columns',
      stage: 'questions' as const,
      area: 'Format',
      label: 'Columns',
      value: 'Visible columns',
      status: 'confirmed' as const
    }
    const edit = openStepEntry('0005', {
      v: 1,
      kind: 'edit-card',
      stage: 'questions',
      title: 'Change',
      decision_id: 'columns',
      from: 'a',
      to: 'b',
      invalidates: [],
      origin: 'rail'
    })
    render(
      <WithBrainstorm
        env={brainstormEnv({ state: brainstormState({ decisions: [decision] }), steps: [edit] })}
      >
        <BrainstormPanel onClose={vi.fn()} />
      </WithBrainstorm>
    )
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull()
    expect(screen.getByText('changing')).toBeTruthy()
  })
})

describe('pause, stall and research notices', () => {
  it('resumes in place or with another agent', async () => {
    const actions = fakeActions()
    render(
      <WithBrainstorm
        env={brainstormEnv({
          actions,
          state: brainstormState({ paused: { reason: 'usage-limit' } })
        })}
      >
        <BrainstormPausedBanner paused={{ reason: 'usage-limit' }} />
      </WithBrainstorm>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() => expect(actions.resume).toHaveBeenCalledWith(undefined))
  })

  it('offers Remind again when the agent posted no step, and Continue while research runs', async () => {
    const actions = fakeActions()
    render(
      <WithBrainstorm
        env={brainstormEnv({
          actions,
          state: brainstormState({
            stalled: true,
            status: {
              text: 'Researching',
              interruptible: true,
              startedAt: new Date().toISOString()
            }
          })
        })}
      >
        <BrainstormTranscriptFooter />
      </WithBrainstorm>
    )
    expect(screen.getByText("The agent didn't post a step")).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remind again' }))
    fireEvent.click(screen.getByRole('button', { name: 'Continue without the rest' }))
    await waitFor(() => expect(actions.remind).toHaveBeenCalled())
    expect(actions.continueResearch).toHaveBeenCalled()
  })

  it('says research was skipped when the agent had no web search', () => {
    render(
      <WithBrainstorm env={brainstormEnv({ state: brainstormState({ research: 'skipped' }) })}>
        <BrainstormPanel onClose={vi.fn()} />
      </WithBrainstorm>
    )
    expect(screen.getByText('Research: skipped (no web search)')).toBeTruthy()
  })
})
