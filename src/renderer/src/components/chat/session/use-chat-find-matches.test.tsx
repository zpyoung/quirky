// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { useRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../../shared/agent-session-journal-types'
import { projectChatTurns } from '../chat-turns'
import { planChatTranscript } from '../chat-transcript-plan'
import {
  ChatWorkRunOverridesProvider,
  useChatWorkRunOverridesStore
} from '../chat-work-run-overrides'
import { ChatTurnEnvContext, type ChatTurnEnv } from '../turn/chat-turn-env'
import { WorkRun } from '../turn/Activity'
import { useChatFindMatches } from './use-chat-find-matches'

afterEach(cleanup)

const env: ChatTurnEnv = {
  sessionId: 'session-1',
  target: { kind: 'local' },
  roster: new Map(),
  rewind: undefined,
  answerableAskIds: new Set(),
  respond: async () => undefined,
  cancelAsk: () => {},
  markdown: { assets: undefined, onOpenLink: () => {} },
  onOpenPlan: undefined,
  onOpenVisual: undefined,
  onSendComments: undefined,
  hostServesV1ChatMethods: true
}

let sequence = 0
function row(itemId: string, body: AgentJournalItemBody): AgentJournalRenderItem {
  sequence += 1
  return { itemId, revision: 1, body, sequence, observedAt: 1_000 * sequence }
}

/** SC-15's turn: the term shows only in a folded step's output, twice, once the turn settles. */
const items: AgentJournalRenderItem[] = [
  row('u1', { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] }),
  row('c1', {
    kind: 'tool-call',
    name: 'Bash',
    input: { command: 'echo one' },
    callId: 'c1',
    state: 'completed',
    exitCode: 0,
    output: {
      head: 'SkillFileSheet here, SkillFileSheet there',
      byteLength: 41,
      digest: 'd',
      truncated: false
    }
  }),
  row('c2', {
    kind: 'tool-call',
    name: 'Bash',
    input: { command: 'echo two' },
    callId: 'c2',
    state: 'completed',
    exitCode: 0
  }),
  row('a1', { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Done.' }] })
]

function FindProbe({
  rootRef,
  query,
  revealMatch
}: {
  rootRef: React.RefObject<HTMLDivElement | null>
  query: string
  revealMatch: (match: Range) => void
}): React.JSX.Element {
  const barRef = useRef<HTMLElement>(null)
  const { matchCount, activeIndex, step } = useChatFindMatches({
    rootRef,
    barRef,
    query,
    isVisible: true,
    revealMatch
  })
  return (
    <div>
      <output data-testid="find-status">{`${activeIndex + 1}/${matchCount}`}</output>
      <button type="button" onClick={() => step(1)}>
        next
      </button>
      <button type="button" onClick={() => step(-1)}>
        previous
      </button>
    </div>
  )
}

function Chat({
  reply,
  findOpen,
  revealMatch
}: {
  /** Drawn prose above the run, searched in the DOM. */
  reply: string
  findOpen: boolean
  revealMatch: (match: Range) => void
}): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null)
  const overrides = useChatWorkRunOverridesStore('session-1')
  const turns = projectChatTurns(items, { sessionAgent: 'claude' })
  const plan = planChatTranscript(turns, { sessionId: 'session-1', epoch: 1 })
  const runs = turns.flatMap(
    (turn) => plan.rowsByTurn.get(turn.key)?.filter((planned) => planned.kind === 'run') ?? []
  )
  return (
    <div ref={rootRef}>
      {findOpen ? (
        <FindProbe rootRef={rootRef} query="SkillFileSheet" revealMatch={revealMatch} />
      ) : null}
      <div data-native-chat-scroll="">
        <div data-native-chat-transcript-column="">
          <p>{reply}</p>
          <ChatTurnEnvContext.Provider value={env}>
            <ChatWorkRunOverridesProvider value={overrides}>
              {runs.map((run) => (
                <WorkRun
                  key={run.key}
                  stepKeys={run.stepKeys}
                  sources={plan.sources}
                  boundaryAt={run.boundaryAt}
                  live={false}
                  trailing={false}
                  turnEnded
                  workDetail="compact"
                  renderBlock={() => null}
                />
              ))}
            </ChatWorkRunOverridesProvider>
          </ChatTurnEnvContext.Provider>
        </div>
      </div>
    </div>
  )
}

const status = (): string | null => screen.getByTestId('find-status').textContent
function runButton(): HTMLElement {
  const button = document.querySelector<HTMLElement>('[data-work-run] button[aria-expanded]')
  if (!button) {
    throw new Error('no work run drawn')
  }
  return button
}
const runOpen = (): boolean => runButton().getAttribute('aria-expanded') === 'true'
/** Lets the find's re-search, which waits for a frame after the DOM changes, run. */
const settle = (): Promise<void> =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)))

describe('useChatFindMatches over work runs', () => {
  it('counts a folded step once and opens its run and step to show the match', async () => {
    const revealMatch = vi.fn()
    render(<Chat reply="SkillFileSheet in the reply" findOpen revealMatch={revealMatch} />)
    await waitFor(() => expect(status()).toBe('1/3'))
    expect(runOpen()).toBe(false)
    expect(document.querySelector('[data-chat-find-step]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'next' }))
    await waitFor(() => expect(runOpen()).toBe(true))
    await waitFor(() => expect(String(revealMatch.mock.lastCall?.[0])).toBe('SkillFileSheet'))
    const revealed: unknown = revealMatch.mock.lastCall?.[0]
    expect(revealed instanceof Range && revealed.startOffset).toBe(0)
    expect(status()).toBe('2/3')
    expect(document.querySelector('[data-chat-find-field="output"]')).toHaveTextContent(
      'SkillFileSheet here, SkillFileSheet there'
    )
  })

  it('cycles forward and back through drawn and folded matches, folding the run behind it', async () => {
    render(<Chat reply="SkillFileSheet in the reply" findOpen revealMatch={() => {}} />)
    await waitFor(() => expect(status()).toBe('1/3'))
    const next = screen.getByRole('button', { name: 'next' })
    const previous = screen.getByRole('button', { name: 'previous' })

    fireEvent.click(next)
    fireEvent.click(next)
    await waitFor(() => expect(status()).toBe('3/3'))
    expect(runOpen()).toBe(true)

    fireEvent.click(next)
    await waitFor(() => expect(status()).toBe('1/3'))
    await waitFor(() => expect(runOpen()).toBe(false))

    fireEvent.click(previous)
    await waitFor(() => expect(status()).toBe('3/3'))
    await waitFor(() => expect(runOpen()).toBe(true))
  })

  it('folds the run back when find closes', async () => {
    const { rerender } = render(
      <Chat reply="SkillFileSheet in the reply" findOpen revealMatch={() => {}} />
    )
    await waitFor(() => expect(status()).toBe('1/3'))
    fireEvent.click(screen.getByRole('button', { name: 'next' }))
    await waitFor(() => expect(runOpen()).toBe(true))

    rerender(<Chat reply="SkillFileSheet in the reply" findOpen={false} revealMatch={() => {}} />)
    await waitFor(() => expect(runOpen()).toBe(false))
  })

  it("keeps the reader's own choice made while find held the run open", async () => {
    const { rerender } = render(
      <Chat reply="SkillFileSheet in the reply" findOpen revealMatch={() => {}} />
    )
    await waitFor(() => expect(status()).toBe('1/3'))
    fireEvent.click(screen.getByRole('button', { name: 'next' }))
    await waitFor(() => expect(runOpen()).toBe(true))

    fireEvent.click(runButton())
    expect(runOpen()).toBe(false)
    fireEvent.click(runButton())
    expect(runOpen()).toBe(true)

    rerender(<Chat reply="SkillFileSheet in the reply" findOpen={false} revealMatch={() => {}} />)
    await settle()
    expect(runOpen()).toBe(true)
  })

  it('keeps the count when the reader opens or folds a run', async () => {
    render(<Chat reply="SkillFileSheet in the reply" findOpen revealMatch={() => {}} />)
    await waitFor(() => expect(status()).toBe('1/3'))

    fireEvent.click(runButton())
    await waitFor(() => expect(document.querySelector('[data-chat-find-step]')).not.toBeNull())
    await settle()
    expect(status()).toBe('1/3')

    fireEvent.click(runButton())
    await waitFor(() => expect(document.querySelector('[data-chat-find-step]')).toBeNull())
    await settle()
    expect(status()).toBe('1/3')
  })

  it('keeps the active step match when an update draws new matches before it', async () => {
    const { rerender } = render(
      <Chat reply="SkillFileSheet in the reply" findOpen revealMatch={() => {}} />
    )
    await waitFor(() => expect(status()).toBe('1/3'))
    fireEvent.click(screen.getByRole('button', { name: 'next' }))
    await waitFor(() => expect(status()).toBe('2/3'))

    rerender(
      <Chat
        reply="SkillFileSheet in the reply, and SkillFileSheet again"
        findOpen
        revealMatch={() => {}}
      />
    )
    await waitFor(() => expect(status()).toBe('3/4'))
    expect(runOpen()).toBe(true)
  })
})
