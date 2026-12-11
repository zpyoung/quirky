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
  it('answers the live question in the band without drawing it in history or stealing the draft', async () => {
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
                  <AskRow item={approval} />
                </article>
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
    expect(screen.getByRole('article', { name: 'Transcript' })).toBeEmptyDOMElement()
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
        <ChatQuestionBand prompts={[approval]} />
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

  it('keeps open prompts in host queue order and leaves plan approvals to the plan panel', () => {
    const { env } = setup()
    const plan = { ...approval, itemId: 'plan-approval' }
    render(
      <ChatTurnEnvContext.Provider value={env}>
        <ChatQuestionBand
          prompts={[approval, plan, question]}
          planApprovalIds={new Set(['plan-approval'])}
        />
      </ChatTurnEnvContext.Provider>
    )
    const held = [...document.querySelectorAll<HTMLElement>('[data-chat-prompt-id]')].map(
      (element) => element.dataset.chatPromptId
    )
    expect(held).toEqual(['approval-1', 'question-1'])
  })

  it('shows a subagent permission answered on another device as a step, and clears the band (SC-13)', () => {
    const { env } = setup()
    const asked = {
      ...approval,
      agentId: 'T3',
      body: { ...approval.body, detail: 'pnpm vitest run' }
    }
    const view = (item: RenderItemOf<'approval'>, prompts: RenderItemOf<'approval'>[]) => (
      <ChatTurnEnvContext.Provider value={env}>
        <article aria-label="Transcript">
          <AskRow item={item} />
        </article>
        <ChatQuestionBand prompts={prompts} />
      </ChatTurnEnvContext.Provider>
    )
    const { rerender } = render(view(asked, [asked]))
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeTruthy()
    const answered = {
      ...asked,
      revision: 3,
      body: {
        ...asked.body,
        resolution: {
          state: 'resolved' as const,
          selectedOptionId: 'allow-once',
          resolvedBy: 'iPhone',
          resolvedAt: 5
        }
      }
    }
    rerender(view(answered, []))
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull()
    const transcript = within(screen.getByRole('article', { name: 'Transcript' }))
    expect(transcript.getByText('Allowed')).toBeTruthy()
    expect(transcript.getByText('pnpm vitest run')).toBeTruthy()
  })

  it('keeps retry after a lost race and then draws the winning answer (two racing answers)', async () => {
    const { env } = setup()
    const respond = vi.fn(async () => null)
    const racing = { ...env, respond }
    const view = (item: RenderItemOf<'approval'>, prompts: RenderItemOf<'approval'>[]) => (
      <ChatTurnEnvContext.Provider value={racing}>
        <article aria-label="Transcript">
          <AskRow item={item} />
        </article>
        <ChatQuestionBand prompts={prompts} />
      </ChatTurnEnvContext.Provider>
    )
    const { rerender } = render(view(approval, [approval]))
    await act(async () => screen.getByRole('button', { name: 'Allow once' }).click())
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't send")
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeEnabled()
    const won = {
      ...approval,
      revision: 3,
      body: {
        ...approval.body,
        resolution: {
          state: 'resolved' as const,
          selectedOptionId: 'deny',
          resolvedBy: 'iPhone',
          resolvedAt: 5
        }
      }
    }
    rerender(view(won, []))
    const transcript = within(screen.getByRole('article', { name: 'Transcript' }))
    expect(transcript.getByText('Denied')).toBeTruthy()
    expect(transcript.queryByText('Allowed')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps a cancelled prompt cancelled, never denied', () => {
    const { env } = setup()
    const cancelled = {
      state: 'cancelled' as const,
      selectedOptionId: null,
      resolvedBy: null,
      resolvedAt: 5
    }
    render(
      <ChatTurnEnvContext.Provider value={env}>
        <AskRow item={{ ...approval, body: { ...approval.body, resolution: cancelled } }} />
        <AskRow item={{ ...question, body: { ...question.body, resolution: cancelled } }} />
      </ChatTurnEnvContext.Provider>
    )
    expect(screen.queryByText('Denied')).toBeNull()
    expect(screen.getAllByText('Cancelled')).toHaveLength(2)
    expect(document.querySelector('[data-selected]')).toBeNull()
  })

  it('draws an answered question as a bubble with numbered options and the pick checked (SC-14)', () => {
    const { env } = setup()
    const asked: RenderItemOf<'question'> = {
      ...question,
      body: {
        kind: 'question',
        question: 'What should unified skills mean?',
        options: [
          { id: 'library', label: 'Library only' },
          { id: 'picker', label: 'Library and picker' },
          { id: 'all', label: 'Everything' }
        ],
        resolution: {
          state: 'resolved',
          selectedOptionId: 'picker',
          answers: [{ questionId: 'q1', optionIds: ['picker'] }],
          resolvedBy: null,
          resolvedAt: 5
        }
      }
    }
    render(
      <ChatTurnEnvContext.Provider value={env}>
        <AskRow item={asked} />
      </ChatTurnEnvContext.Provider>
    )
    const items = screen.getAllByRole('listitem')
    expect(items.map((item) => item.textContent)).toEqual([
      '1.Library only',
      '2.Library and picker',
      '3.Everything'
    ])
    expect(items.map((item) => item.dataset.selected ?? '')).toEqual(['', 'true', ''])
  })
})
