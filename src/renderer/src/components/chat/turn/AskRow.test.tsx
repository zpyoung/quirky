// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { AgentJournalResolution } from '../../../../../shared/agent-session-journal-types'
import type { RenderItemOf } from '../chat-turns'
import { AskRow, ChatQuestionBand } from './AskRow'
import { ChatTurnEnvContext, type ChatTurnEnv } from './chat-turn-env'

const resolution: AgentJournalResolution = {
  state: 'pending',
  selectedOptionId: null,
  resolvedBy: null,
  resolvedAt: null
}
const question: RenderItemOf<'question'> = {
  itemId: 'question-1',
  revision: 1,
  sequence: 1,
  observedAt: 0,
  body: {
    kind: 'question',
    question: 'Use the [project guide](https://example.com/guide)?',
    options: [{ id: 'use-guide', label: 'Use it' }],
    resolution
  }
}
const approval: RenderItemOf<'approval'> = {
  itemId: 'approval-1',
  revision: 2,
  sequence: 2,
  observedAt: 0,
  body: {
    kind: 'approval',
    title: 'Allow workspace access?',
    blockedPath: '/outside/workspace',
    detail: 'Read the configuration file',
    options: [
      { id: 'allow-once', label: 'Allow once' },
      { id: 'deny', label: 'Deny' }
    ],
    resolution
  }
}

afterEach(cleanup)

function setup() {
  const respond = vi.fn(async () => undefined)
  const onOpenLink = vi.fn()
  const env: ChatTurnEnv = {
    sessionId: 'session-1',
    target: { kind: 'local' },
    roster: new Map(),
    rewind: undefined,
    answerableAskIds: new Set([question.itemId, approval.itemId]),
    respond,
    cancelAsk: vi.fn(),
    markdown: { assets: undefined, onOpenLink },
    onOpenPlan: undefined,
    onOpenVisual: undefined,
    onSendComments: undefined,
    hostServesV1ChatMethods: true
  }
  const pane = document.createElement('div')
  pane.dataset.nativeChatRoot = 'true'
  pane.tabIndex = -1
  document.body.appendChild(pane)
  return { respond, onOpenLink, env, pane }
}

describe('chat prompts', () => {
  it('answers the live question in the band without putting controls in history or stealing the draft', async () => {
    const { respond, onOpenLink, env, pane } = setup()
    const view = (pending: boolean) => (
      <>
        <textarea aria-label="Compose" defaultValue="unsent draft" />
        <TooltipProvider>
          <ChatTurnEnvContext.Provider value={env}>
            {pending ? (
              <>
                <article aria-label="Transcript">
                  <AskRow item={question} />
                </article>
                <AskRow item={approval} />
                <ChatQuestionBand prompts={[question]} />
              </>
            ) : null}
          </ChatTurnEnvContext.Provider>
        </TooltipProvider>
      </>
    )
    const { rerender } = render(view(false), { container: pane })
    const composer = screen.getByRole('textbox', { name: 'Compose' })
    composer.focus()
    rerender(view(true))
    expect(composer).toHaveFocus()
    expect(composer).toHaveValue('unsent draft')
    const transcript = within(screen.getByRole('article', { name: 'Transcript' }))
    expect(transcript.getByText('Waiting')).toBeTruthy()
    expect(transcript.queryByRole('button')).toBeNull()
    fireEvent.click(screen.getByRole('link', { name: 'project guide' }))
    expect(onOpenLink).toHaveBeenCalledExactlyOnceWith('https://example.com/guide')
    fireEvent.click(screen.getByRole('button', { name: /Use it/ }))
    await act(async () => screen.getByRole('button', { name: 'Submit' }).click())
    expect(respond).toHaveBeenCalledExactlyOnceWith(question, {
      kind: 'answers',
      answers: [{ questionId: 'q1', optionIds: ['use-guide'] }]
    })
  })

  it('protects the focused default action from a held key and keeps the offered option id', async () => {
    const { pane, respond, env } = setup()
    pane.focus()
    render(
      <ChatTurnEnvContext.Provider value={env}>
        <AskRow item={approval} />
      </ChatTurnEnvContext.Provider>,
      { container: pane }
    )
    const allow = screen.getByRole('button', { name: 'Allow once' })
    expect(allow).toHaveFocus()
    expect(allow).toHaveAccessibleDescription(/Needs access to: \/outside\/workspace/)
    expect(fireEvent.keyDown(allow, { key: 'Enter', repeat: true })).toBe(false)
    expect(fireEvent.keyDown(allow, { key: ' ', repeat: true })).toBe(false)
    expect(fireEvent.keyUp(allow, { key: ' ' })).toBe(false)
    expect(fireEvent.keyDown(allow, { key: ' ' })).toBe(true)
    expect(fireEvent.keyUp(allow, { key: ' ' })).toBe(true)
    expect(fireEvent.keyDown(allow, { key: 'Enter' })).toBe(true)
    await act(async () => allow.click())
    expect(respond).toHaveBeenCalledExactlyOnceWith(approval, {
      kind: 'option',
      optionId: 'allow-once'
    })
  })
})
