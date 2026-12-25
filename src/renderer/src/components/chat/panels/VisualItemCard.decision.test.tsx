// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AcceptedViewReply,
  ViewReply,
  ViewReplyResult
} from '../../../../../shared/view-spec/view-interaction-types'
import {
  EVERY_FIELD_VIEW,
  storedVisual
} from '../../../../../shared/view-spec/view-interaction.test-fixture'
import { INTERACTIVE_VIEW_EXAMPLES } from '../../../../../shared/view-spec/view-spec-catalog-interaction'
import type { ViewSpec } from '../../../../../shared/view-spec/view-spec-types'
import type { ViewReplySurface } from '../../../../../shared/view-spec/view-answer-phase'
import {
  clearViewReplyProgressForTests,
  readViewReplyProgress,
  viewReplyKey
} from '../../../../../shared/view-spec/view-reply-progress'
import { structuredAgentSessionHostKey } from '@/runtime/structured-agent-session-host-capability'
import { VisualItemCard } from './VisualItemCard'
import type { VisualRenderItem } from '../../../../../shared/view-spec/visual-item-spec'

vi.mock('../markdown', () => ({ ChatMarkdown: () => null }))
vi.mock('./panel-link-opening', () => ({ openPanelLink: vi.fn(), openPanelPreview: vi.fn() }))
vi.mock('@/runtime/structured-agent-session-client', () => ({
  supportsStructuredAgentSessionItemDetail: async () => false,
  readStructuredAgentSessionItem: vi.fn(),
  callStructuredAgentSession: vi.fn()
}))

const { action: ACTION, form: FORM } = INTERACTIVE_VIEW_EXAMPLES
const TARGET = { kind: 'local' } as const

afterEach(() => {
  cleanup()
  clearViewReplyProgressForTests()
})

function decision(spec: ViewSpec, body: Partial<VisualRenderItem['body']> = {}): VisualRenderItem {
  const stored = { ...storedVisual(spec), ...body }
  return { itemId: 'item-1', revision: stored.version, sequence: 1, observedAt: 1, body: stored }
}

type Ask = {
  reply: ViewReply
  operationId: string
  settle: (result: ViewReplyResult | null) => void
}

/** A chat whose host answers only when the test says so. */
function chat(overrides: Partial<ViewReplySurface> = {}) {
  const asks: Ask[] = []
  const surface: ViewReplySurface = {
    support: 'supported',
    answer: (reply, operationId) =>
      new Promise((settle) => {
        asks.push({ reply, operationId, settle })
      }),
    delivery: () => undefined,
    ...overrides
  }
  return { asks, surface }
}

/** The card where the turn draws it and, unless closed, in the panel beside it. */
function Surfaces({
  item,
  surface,
  panel = true
}: {
  item: VisualRenderItem
  surface: ViewReplySurface
  panel?: boolean
}) {
  const card = { item, sessionId: 's1', target: TARGET, workspaceRoot: null, viewReplies: surface }
  return (
    <>
      <div data-testid="inline">
        <VisualItemCard {...card} />
      </div>
      {panel && (
        <div data-testid="panel">
          <VisualItemCard {...card} framed={false} />
        </div>
      )}
    </>
  )
}

const inline = () => within(screen.getByTestId('inline'))
const panel = () => within(screen.getByTestId('panel'))
const press = (name: string) => inline().getByRole('button', { name })

function accepted({ reply, operationId }: Ask, actionLabel: string): AcceptedViewReply {
  return {
    viewVersion: reply.expectedVersion,
    messageId: operationId,
    actionId: reply.actionId,
    actionLabel,
    fields: []
  }
}

async function settle(ask: Ask | undefined, result: ViewReplyResult | null): Promise<void> {
  await act(async () => ask?.settle(result))
}

describe('answering a form', () => {
  it('submits every kind of answer as its fields show it, and says what it will send', async () => {
    const user = userEvent.setup()
    const { asks, surface } = chat()
    render(<Surfaces item={decision(EVERY_FIELD_VIEW)} surface={surface} panel={false} />)

    await user.click(screen.getByRole('radio', { name: 'Beta channel' }))
    await user.click(screen.getByRole('checkbox', { name: 'iPhone' }))
    await user.type(screen.getByRole('textbox', { name: 'Which ticket?' }), 'FAB-93')
    await user.type(screen.getByRole('textbox', { name: /Who to email/ }), 'team@example.com')
    await user.type(screen.getByRole('textbox', { name: /Anything else/ }), 'Slowly')
    const days = screen.getByRole('textbox', { name: 'Days to bake?' })
    await user.clear(days)
    await user.type(days, '3')
    await user.click(screen.getByRole('radio', { name: 'Yes' }))

    const outgoing = screen.getByRole('region', { name: 'Your answer' })
    const rows = within(outgoing)
      .getAllByRole('definition')
      .map((row) => row.textContent)
    expect(rows).toEqual([
      'Beta channel',
      'Mac, iPhone',
      'FAB-93',
      'team@example.com',
      'Slowly',
      '3',
      'Yes'
    ])
    expect(asks).toHaveLength(0)

    await user.click(press('Use this plan'))
    expect(asks.map((ask) => ask.reply)).toEqual([
      {
        viewId: 'view-1',
        expectedVersion: 3,
        actionId: 'save',
        values: {
          channel: 'beta',
          targets: ['mac', 'ios'],
          ticket: 'FAB-93',
          contact: 'team@example.com',
          notes: 'Slowly',
          'bake-days': 3,
          notify: true
        }
      }
    ])
  })

  it('names what is wrong beside each field, goes to the first and sends nothing', async () => {
    const user = userEvent.setup()
    const { asks, surface } = chat()
    render(<Surfaces item={decision(EVERY_FIELD_VIEW)} surface={surface} panel={false} />)
    const days = screen.getByRole('textbox', { name: 'Days to bake?' })
    await user.clear(days)
    await user.type(days, 'soon')
    expect(screen.queryByText('Choose an answer.')).toBeNull()

    await user.click(press('Use this plan'))

    expect(asks).toHaveLength(0)
    expect(screen.getByRole('radio', { name: 'Beta channel' })).toHaveFocus()
    expect(screen.getByRole('radiogroup', { name: 'Which channel?' })).toHaveAccessibleDescription(
      'Choose an answer.'
    )
    expect(days).toBeInvalid()
    expect(days).toHaveAccessibleDescription('Enter a whole number from 0 to 30.')
    expect(screen.getByRole('textbox', { name: /Who to email/ })).toBeValid()
  })

  it('keeps an unsent draft while the card is off screen, and its values out of storage', async () => {
    const user = userEvent.setup()
    const { surface } = chat()
    const drawn = render(<Surfaces item={decision(FORM)} surface={surface} />)
    const days = inline().getByRole('textbox', { name: /Days to bake/ })
    await user.clear(days)
    await user.type(days, '4242')
    expect(panel().getByRole('textbox', { name: /Days to bake/ })).toHaveValue('4242')

    drawn.unmount()
    render(<Surfaces item={decision(FORM)} surface={surface} panel={false} />)

    expect(inline().getByRole('textbox', { name: /Days to bake/ })).toHaveValue('4242')
    const stored = [localStorage, sessionStorage].flatMap((storage) => Object.values(storage))
    expect(stored.join()).not.toContain('4242')
  })
})

describe('one answer from every surface', () => {
  it('sends the first of two rapid presses and a press in the panel, then shows it everywhere', async () => {
    const user = userEvent.setup()
    const { asks, surface } = chat()
    render(<Surfaces item={decision(FORM)} surface={surface} />)
    await user.click(inline().getByRole('radio', { name: 'Beta' }))
    expect(panel().getByRole('radio', { name: 'Beta' })).toBeChecked()

    await user.dblClick(press('Use these settings'))
    await user.click(panel().getByRole('button', { name: 'Use these settings' }))

    expect(asks).toHaveLength(1)
    for (const side of [inline(), panel()]) {
      expect(side.getByText('Sending your answer…')).toBeInTheDocument()
    }
    await user.click(inline().getByRole('radio', { name: 'Stable' }))
    expect(inline().getByRole('radio', { name: 'Beta' })).toBeChecked()

    const reply: AcceptedViewReply = {
      ...accepted(asks[0]!, 'Use these settings'),
      fields: [{ id: 'channel', question: 'Which channel?', value: 'beta', optionLabels: ['Beta'] }]
    }
    await settle(asks[0], { ok: true, reply, delivery: 'queued', replayed: false })

    for (const side of [inline(), panel()]) {
      expect(side.getByText('Answered')).toBeInTheDocument()
      expect(side.getByText('Queued until the agent can take it.')).toBeInTheDocument()
      expect(side.getAllByRole('definition').map((row) => row.textContent)).toEqual([
        'Beta',
        'No answer'
      ])
      expect(side.queryByRole('radio')).toBeNull()
      expect(side.queryByRole('button')).toBeNull()
    }
    // the inline radio held the focus, and it is gone
    expect(inline().getByRole('group', { name: 'Answer status' })).toHaveFocus()
  })

  it.each(['before', 'after'] as const)(
    'keeps a stale press from sending again when the revision arrives %s the refusal',
    async (arrives) => {
      const user = userEvent.setup()
      const { asks, surface } = chat()
      const drawn = render(<Surfaces item={decision(ACTION)} surface={surface} />)
      const revise = () =>
        drawn.rerender(<Surfaces item={decision(ACTION, { version: 4 })} surface={surface} />)
      await user.tab()
      expect(press('Lazy-load zxcvbn')).toHaveFocus()
      await user.keyboard('{Enter}')
      expect(asks).toHaveLength(1)

      if (arrives === 'before') {
        revise()
      }
      await settle(asks[0], { ok: false, reason: 'stale-version' })
      await user.keyboard('{Enter}')
      if (arrives === 'after') {
        revise()
        await user.keyboard('{Enter}')
      }

      expect(asks).toHaveLength(1)
      expect(press('Lazy-load zxcvbn')).toHaveFocus()
      for (const side of [inline(), panel()]) {
        expect(side.getByRole('status')).toHaveTextContent(
          "This card changed before your answer arrived, so it wasn't sent."
        )
      }

      await user.click(inline().getByRole('button', { name: 'Continue' }))
      expect(press('Lazy-load zxcvbn')).toHaveFocus()
      await user.keyboard('{Enter}')
      expect(asks[1]?.reply).toEqual({
        viewId: 'view-1',
        expectedVersion: 4,
        actionId: 'lazy-load',
        values: {}
      })
      expect(asks[1]?.operationId).not.toBe(asks[0]?.operationId)
    }
  )

  it('asks for a look at a form that changed under its edits, keeping the ones that still fit', async () => {
    const user = userEvent.setup()
    const { asks, surface } = chat()
    const drawn = render(<Surfaces item={decision(FORM)} surface={surface} />)
    await user.click(inline().getByRole('radio', { name: 'Beta' }))
    const days = inline().getByRole('textbox', { name: /Days to bake/ })
    await user.clear(days)
    await user.type(days, '7')
    const narrowed: ViewSpec = JSON.parse(
      JSON.stringify(FORM).replace('{"value":"beta","label":"Beta"},', '')
    )
    drawn.rerender(<Surfaces item={decision(narrowed, { version: 4 })} surface={surface} />)

    expect(
      panel().getByText('This card changed since you started. Check it before you answer.')
    ).toBeInTheDocument()
    await user.click(press('Use these settings'))
    expect(asks).toHaveLength(0)
    await user.click(panel().getByRole('button', { name: 'Continue with my answers' }))

    expect(inline().getByRole('radio', { name: 'Stable' })).not.toBeChecked()
    expect(inline().getByRole('textbox', { name: /Days to bake/ })).toHaveValue('7')
    await user.click(inline().getByRole('radio', { name: 'Stable' }))
    await user.click(press('Use these settings'))
    expect(asks[0]?.reply).toMatchObject({
      expectedVersion: 4,
      values: { channel: 'stable', 'bake-days': 7 }
    })
  })

  it('tries an unconfirmed answer again only under its own id', async () => {
    const user = userEvent.setup()
    const { asks, surface } = chat()
    render(<Surfaces item={decision(ACTION)} surface={surface} />)
    await user.click(press('Keep it'))
    await settle(asks[0], null)

    expect(
      panel().getByText(
        "Quirky couldn't confirm that the chat got your answer. Trying again can't send it twice."
      )
    ).toBeInTheDocument()
    await user.click(press('Lazy-load zxcvbn'))
    expect(asks).toHaveLength(1)

    await user.click(panel().getByRole('button', { name: 'Try again' }))
    expect(asks).toHaveLength(2)
    expect(asks[1]).toMatchObject({ reply: asks[0]?.reply, operationId: asks[0]?.operationId })
    await settle(asks[1], { ok: true, reply: accepted(asks[1]!, 'Keep it'), replayed: true })
    expect(inline().getByText('Answered: Keep it')).toBeInTheDocument()
  })

  it('shows an answer accepted from another device and lets go of the one held here', async () => {
    const user = userEvent.setup()
    const { surface } = chat()
    const drawn = render(<Surfaces item={decision(FORM)} surface={surface} />)
    await user.click(inline().getByRole('radio', { name: 'Beta' }))
    const { interaction, ...stored } = storedVisual(FORM)
    const reply: AcceptedViewReply = {
      viewVersion: 3,
      messageId: 'from-the-phone',
      actionId: 'submit',
      actionLabel: 'Use these settings',
      fields: [
        { id: 'channel', question: 'Which channel?', value: 'stable', optionLabels: ['Stable'] }
      ]
    }
    drawn.rerender(
      <Surfaces
        item={decision(FORM, {
          ...stored,
          version: 4,
          closed: true,
          interaction: { ...interaction!, reply }
        })}
        surface={surface}
      />
    )

    expect(inline().getByText('Stable')).toBeInTheDocument()
    expect(inline().queryByText('Beta')).toBeNull()
    expect(
      inline().getByText("This answer was accepted first, so what you had here wasn't sent.")
    ).toBeInTheDocument()
    expect(
      readViewReplyProgress(viewReplyKey(structuredAgentSessionHostKey(TARGET), 's1', 'view-1'))
        .draft
    ).toBeNull()
  })

  it.each([
    ['the queue is full', 'session-refused', 'The queue is full.', 'The queue is full.'],
    [
      'the host had stopped taking answers from cards',
      'unsupported',
      undefined,
      "The host can't take an answer from this card, so yours wasn't sent. Reply in a message."
    ]
  ] as const)('says that %s and takes another answer', async (_why, reason, message, words) => {
    const user = userEvent.setup()
    const { asks, surface } = chat()
    render(<Surfaces item={decision(ACTION)} surface={surface} panel={false} />)
    await user.click(press('Keep it'))
    await settle(asks[0], { ok: false, reason, ...(message ? { message } : {}) })

    expect(screen.getByRole('status')).toHaveTextContent(words)
    await user.click(press('Keep it'))
    expect(asks).toHaveLength(2)
  })
})

describe('controls that cannot answer', () => {
  const { interaction: _interaction, ...PASSIVE } = ACTION

  it.each([
    ['a legacy view', PASSIVE, {}, {}, "This card can't take an answer. Reply in a message."],
    [
      'an older host',
      ACTION,
      {},
      { support: 'unsupported' },
      "This chat's host isn't taking answers from cards: they're turned off there, or Quirky there needs an update. Reply in a message."
    ],
    ['a closed view', ACTION, { closed: true }, {}, 'The agent closed this card without an answer.']
  ] as const)('are off for %s, which says so', (_label, spec, body, overrides, words) => {
    render(<Surfaces item={decision(spec, body)} surface={chat(overrides).surface} panel={false} />)
    expect(screen.getByRole('status')).toHaveTextContent(words)
    expect(press('Keep it')).toBeDisabled()
  })

  it.each([
    ['its host is asked', { support: 'unknown' }, 'Checking whether this chat takes answers…'],
    ['the chat connects', { answer: null }, 'Connecting to this chat…']
  ] as const)('wait while %s', async (_label, overrides, words) => {
    const user = userEvent.setup()
    const { asks, surface } = chat()
    const drawn = render(
      <Surfaces item={decision(ACTION)} surface={{ ...surface, ...overrides }} panel={false} />
    )
    expect(screen.getByRole('status')).toHaveTextContent(words)
    await user.click(press('Keep it'))
    expect(asks).toHaveLength(0)

    drawn.rerender(<Surfaces item={decision(ACTION)} surface={surface} panel={false} />)
    await user.click(press('Keep it'))
    expect(asks).toHaveLength(1)
  })

  it('go off for good once the chat has moved on from the agent that asked', async () => {
    const user = userEvent.setup()
    const { asks, surface } = chat()
    render(<Surfaces item={decision(ACTION)} surface={surface} panel={false} />)
    await user.click(press('Keep it'))
    await settle(asks[0], { ok: false, reason: 'superseded' })

    expect(screen.getByRole('status')).toHaveTextContent('The chat has moved on')
    expect(press('Keep it')).toBeDisabled()
  })

  it('give way to the question in words when the card is not all here', async () => {
    const stored = storedVisual(ACTION)
    const cut = { ...stored.spec, head: stored.spec.head.slice(0, 20), truncated: true }
    render(
      <Surfaces item={decision(ACTION, { spec: cut })} surface={chat().surface} panel={false} />
    )
    expect(await screen.findByText(ACTION.interaction?.text ?? '')).toBeInTheDocument()
    expect(screen.getByText(/it can't take an answer/)).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })
})
