import { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../src/shared/agent-session-journal-types'
import { decisionForms } from '../../../../src/shared/harness-bridge/report-templates/decision-form'
import { readOnlyViewSummary } from '../../../../src/shared/view-spec/read-only-view-summary'
import { clearViewReplyProgressForTests } from '../../../../src/shared/view-spec/view-reply-progress'
import { EVERY_FIELD_VIEW } from '../../../../src/shared/view-spec/view-interaction.test-fixture'
import { INTERACTIVE_VIEW_EXAMPLES } from '../../../../src/shared/view-spec/view-spec-catalog-interaction'
import type { ViewSpec } from '../../../../src/shared/view-spec/view-spec-types'
import type { RpcClient } from '../../transport/rpc-client'
import { hostNodes } from '../mobile-native-chat-message-row.test-fixture'
import {
  acceptedReply,
  decisionHost,
  decisionItem,
  drawDecision,
  tap,
  type
} from './decision-card.test-fixture'

vi.mock('../../components/MobileMarkdown', () => ({ MobileMarkdown: 'MobileMarkdown' }))
vi.mock('../MobileNativeChatMessageActionsSheet', () => ({
  MobileNativeChatMessageActionsSheet: 'MessageActionsSheet'
}))
vi.mock('../MobileNativeChatToolRun', () => ({ ToolRun: 'ToolRun' }))
const announced = vi.hoisted(() => vi.fn(async () => true))
vi.mock('../../platform/accessibility-announcer', () => ({
  useAccessibilityAnnouncer: () => announced
}))

const { action: ACTION, form: FORM } = INTERACTIVE_VIEW_EXAMPLES

afterEach(() => {
  clearViewReplyProgressForTests()
  announced.mockClear()
})

describe('answering on a phone', () => {
  it('submits every kind of answer as its fields show it', () => {
    const { asks, connected } = decisionHost()
    const card = drawDecision({ item: decisionItem(EVERY_FIELD_VIEW), host: connected })

    tap(card.choice('Beta channel'))
    tap(card.choice('iPhone'))
    type(card.input('Which ticket?'), 'FAB-94')
    type(card.input('Who to email?'), 'team@example.com')
    type(card.input('Anything else?'), 'Slowly')
    type(card.input('Days to bake?'), '3')
    tap(card.choice('Yes'))
    expect(card.words()).toEqual(expect.arrayContaining(['Your answer', 'Mac, iPhone', 'Slowly']))
    expect(asks).toHaveLength(0)

    tap(card.button('Use this plan'))
    expect(asks.map(({ reply }) => reply)).toEqual([
      {
        viewId: 'view-1',
        expectedVersion: 3,
        actionId: 'save',
        values: {
          channel: 'beta',
          targets: ['mac', 'ios'],
          ticket: 'FAB-94',
          contact: 'team@example.com',
          notes: 'Slowly',
          'bake-days': 3,
          notify: true
        }
      }
    ])
  })

  it('sends the steps a person picked from a plan by their ids, with the changes they wrote', () => {
    const options = ['Add a test', 'Fix it', 'Write it down'].map((label, at) => ({
      id: `step-${at + 1}`,
      label,
      needs: []
    }))
    const [form] = decisionForms({
      v: 1,
      choose: 'many',
      question: 'Which steps should be done?',
      options,
      recommended: null,
      omitted: 0,
      revision: null
    })
    if (!form) {
      throw new Error('the plan asked nothing')
    }
    const spec: ViewSpec = {
      title: 'Plan',
      interaction: form.interaction,
      root: { type: 'stack', children: form.nodes }
    }
    const { asks, connected } = decisionHost()
    const card = drawDecision({ item: decisionItem(spec), host: connected })
    const boxes = ['step-1 · Add a test', 'step-2 · Fix it', 'step-3 · Write it down']
    expect(boxes.map((box) => card.choice(box).props.accessibilityState.checked)).toEqual([
      false,
      false,
      false
    ])

    tap(card.choice('step-3 · Write it down'))
    tap(card.choice('step-1 · Add a test'))
    type(card.input('Changes, or another answer'), 'Keep it short')
    tap(card.button('Send this choice'))

    expect(asks.map(({ reply }) => reply)).toEqual([
      {
        viewId: 'view-1',
        expectedVersion: 3,
        actionId: 'submit',
        values: { choice: ['step-1', 'step-3'], note: 'Keep it short' }
      }
    ])
  })

  it('says what is missing beside each field and sends nothing', () => {
    const { asks, connected } = decisionHost()
    const card = drawDecision({ item: decisionItem(EVERY_FIELD_VIEW), host: connected })
    type(card.input('Days to bake?'), 'soon')
    expect(card.words()).not.toContain('Choose an answer.')

    tap(card.button('Use this plan'))

    expect(asks).toHaveLength(0)
    expect(card.words()).toEqual(
      expect.arrayContaining([
        'Choose an answer.',
        'Enter a whole number from 0 to 30.',
        'Nothing was sent. Check the marked answers.'
      ])
    )
    expect(card.input('Days to bake?').props.accessibilityHint).toBe(
      'Enter a whole number from 0 to 30.'
    )
    expect(announced).toHaveBeenLastCalledWith('Nothing was sent. Check the marked answers.')
  })

  it('sends the first of two rapid presses, then locks to the answer', async () => {
    const { asks, connected } = decisionHost()
    const card = drawDecision({ item: decisionItem(ACTION), host: connected })
    const { onPress } = card.button('Lazy-load zxcvbn').props
    act(() => {
      onPress()
      onPress()
    })
    tap(card.button('Keep it'))
    expect(asks).toHaveLength(1)
    expect(card.button('Lazy-load zxcvbn').props.accessibilityState).toEqual({
      disabled: true,
      busy: true
    })

    const reply = acceptedReply(asks[0]!, 'Lazy-load zxcvbn')
    await asks[0]!.settle({ ok: true, reply, delivery: 'sent', replayed: false })

    expect(card.controls()).toEqual([])
    expect(card.words()).toEqual(
      expect.arrayContaining(['Keep it', 'Answered: Lazy-load zxcvbn', 'The agent has it.'])
    )
    expect(
      hostNodes(card.root, 'View').flatMap(({ props }) =>
        props.accessible ? [props.accessibilityLabel] : []
      )
    ).toEqual(['Lazy-load zxcvbn, chosen', 'Keep it'])
  })

  it('asks for a look at a card that changed under its edits, keeping the ones that still fit', async () => {
    const { asks, connected } = decisionHost()
    const card = drawDecision({ item: decisionItem(FORM), host: connected })
    tap(card.choice('Beta'))
    type(card.input('Days to bake?'), '7')
    const narrowed: ViewSpec = JSON.parse(
      JSON.stringify(FORM).replace('{"value":"beta","label":"Beta"},', '')
    )
    await card.show({ item: decisionItem(narrowed, { version: 4 }) })

    expect(card.words()).toContain(
      'This card changed since you started. Check it before you answer.'
    )
    tap(card.button('Use these settings'))
    expect(asks).toHaveLength(0)
    tap(card.button('Continue with my answers'))
    expect(card.input('Days to bake?').props.value).toBe('7')
    tap(card.choice('Stable'))
    tap(card.button('Use these settings'))
    expect(asks[0]?.reply).toMatchObject({
      expectedVersion: 4,
      values: { channel: 'stable', 'bake-days': 7 }
    })
  })

  it('grows with the text size and keeps every control large enough to touch', () => {
    const { connected } = decisionHost()
    const sizes = (fontScale: number) => {
      const card = drawDecision({
        item: decisionItem(EVERY_FIELD_VIEW),
        host: connected,
        fontScale
      })
      const flat = (style: unknown): Record<string, number>[] =>
        Array.isArray(style) ? style.flatMap(flat) : style ? [Object.assign({}, style)] : []
      const last = (style: unknown, key: string) =>
        flat(style).findLast((each) => each[key] !== undefined)?.[key]
      const heights = card.controls().map(({ props }) => last(props.style, 'minHeight'))
      expect(heights.every((height) => height === 44)).toBe(true)
      return ['Which channel?', 'Beta channel'].map((words) => {
        const text = hostNodes(card.root, 'Text').find(({ children }) => children[0] === words)
        return last(text?.props.style, 'fontSize') ?? 0
      })
    }
    const normal = sizes(1)
    expect(sizes(2)).toEqual(normal.map((size) => size * 2))
  })
})

describe('one answer from every client', () => {
  it('shows the answer another client gave first, and says this one was not sent', async () => {
    const { asks, connected } = decisionHost()
    const card = drawDecision({ item: decisionItem(FORM), host: connected })
    tap(card.choice('Beta'))
    const { interaction } = decisionItem(FORM).body
    const reply = {
      viewVersion: 3,
      messageId: 'desktop-message',
      actionId: 'submit',
      actionLabel: 'Use these settings',
      fields: [
        { id: 'channel', question: 'Which channel?', value: 'stable', optionLabels: ['Stable'] }
      ]
    }
    await card.show({ item: decisionItem(FORM, { interaction: { ...interaction!, reply } }) })

    expect(card.controls()).toEqual([])
    expect(card.words()).toEqual(
      expect.arrayContaining([
        'Stable',
        'Answered',
        "This answer was accepted first, so what you had here wasn't sent."
      ])
    )
    expect(asks).toHaveLength(0)
  })

  it('reconciles an answer cut off before its receipt with the one the desktop gave', async () => {
    const { asks, connected, away } = decisionHost()
    const card = drawDecision({ item: decisionItem(ACTION), host: connected })
    tap(card.button('Keep it'))
    await asks[0]!.settle(null)
    await card.show({ host: away })
    expect(card.button('Try again').props.disabled).toBe(true)

    await card.show({ host: connected })
    // coming back online sends nothing by itself
    expect(asks).toHaveLength(1)
    expect(card.button('Try again').props.disabled).toBe(false)

    const { interaction } = decisionItem(ACTION).body
    const reply = acceptedReply(
      { reply: { ...asks[0]!.reply, actionId: 'lazy-load' }, operationId: 'desktop-message' },
      'Lazy-load zxcvbn'
    )
    await card.show({ item: decisionItem(ACTION, { interaction: { ...interaction!, reply } }) })

    expect(asks).toHaveLength(1)
    expect(card.controls()).toEqual([])
    expect(card.words()).toEqual(
      expect.arrayContaining([
        'Answered: Lazy-load zxcvbn',
        "This answer was accepted first, so what you had here wasn't sent."
      ])
    )
  })

  it('tries an unconfirmed answer again only under its own id', async () => {
    const { asks, connected } = decisionHost()
    const card = drawDecision({ item: decisionItem(ACTION), host: connected })
    tap(card.button('Keep it'))
    await asks[0]!.settle(null)
    tap(card.button('Lazy-load zxcvbn'))
    expect(asks).toHaveLength(1)

    tap(card.button('Try again'))
    expect(asks).toHaveLength(2)
    expect(asks[1]).toMatchObject({ reply: asks[0]!.reply, operationId: asks[0]!.operationId })
  })

  it('keeps a draft with its host when another host has a chat and card with the same ids', async () => {
    const asks: ReturnType<typeof decisionHost>['asks'] = []
    const a = decisionHost('host-a', asks)
    const b = decisionHost('host-b', asks)
    const card = drawDecision({ item: decisionItem(FORM), host: a.connected })
    type(card.input('Days to bake?'), '9')

    await card.show({ host: b.connected })
    expect(card.input('Days to bake?').props.value).toBe('2')
    tap(card.choice('Stable'))
    tap(card.button('Use these settings'))
    expect(asks.map(({ host, reply }) => [host, reply.values['bake-days']])).toEqual([
      ['host-b', 2]
    ])

    await card.show({ host: a.connected })
    expect(card.input('Days to bake?').props.value).toBe('9')
    expect(card.button('Use these settings').props.disabled).toBe(false)
  })
})

describe('a decision this phone cannot answer', () => {
  it.each([
    ['the summary a host sends a client without the controls', undefined],
    ['content a newer host wrote', 'hologram']
  ])('reads %s with its title, question and choices, and draws no control', (_label, wrapper) => {
    const { connected } = decisionHost()
    const { interaction, spec } = decisionItem(ACTION).body
    const content = JSON.parse(spec.head)
    const shown = wrapper
      ? { ...content, root: { type: wrapper, children: [content.root] } }
      : readOnlyViewSummary({ content, interaction: interaction! })
    const head = JSON.stringify(shown)
    const card = drawDecision({
      item: decisionItem(ACTION, { spec: { ...spec, head, byteLength: head.length } }),
      host: connected
    })

    expect(card.controls()).toEqual([])
    expect(card.words()).toEqual(
      expect.arrayContaining([
        ACTION.title,
        ACTION.interaction!.text,
        'Lazy-load zxcvbn / Keep it',
        'Answer in a message. This card cannot take an answer here.'
      ])
    )
  })

  it('leaves a way of asking it does not know to the text line, question included', () => {
    const { connected } = decisionHost()
    const interaction = JSON.parse('{"version":2,"mode":"vote","text":"Which one first?"}')
    const card = drawDecision({ item: decisionItem(ACTION, { interaction }), host: connected })
    expect(card.controls()).toEqual([])
    expect(card.words().join('\n')).toContain('Which one first?')
  })

  it('disables the choices on a host that shows decisions but takes no answer', () => {
    const { asks, connected } = decisionHost()
    const card = drawDecision({
      item: decisionItem(ACTION),
      host: { ...connected, surface: { ...connected.surface, support: 'unsupported' } }
    })
    tap(card.button('Keep it'))
    expect(asks).toHaveLength(0)
    expect(card.button('Keep it').props.disabled).toBe(true)
    expect(card.words()).toContain(
      "This chat's host isn't taking answers from cards: they're turned off there, or Quirky on it or on your computer needs an update. Reply in a message."
    )
  })
})

describe('a decision sent shortened', () => {
  function shortened(spec: ViewSpec) {
    const whole = decisionItem(spec)
    const cut = { ...whole.body.spec, head: whole.body.spec.head.slice(0, 40), truncated: true }
    return { whole, item: decisionItem(spec, { spec: cut }, { shortened: true }) }
  }

  function readingClient(read: () => Promise<AgentJournalRenderItem | null>) {
    const sendRequest = vi.fn(async (_method: string, _params: unknown) => ({
      id: 'request',
      ok: true,
      result: { item: await read() },
      _meta: { runtimeId: 'runtime' }
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a whole-item read reaches only `sendRequest`.
    return { sendRequest, client: { sendRequest } as unknown as RpcClient }
  }

  it('draws its controls only once the whole card has been read', async () => {
    const { connected } = decisionHost()
    const { whole, item } = shortened(ACTION)
    let deliver: (value: AgentJournalRenderItem) => void = () => {}
    const { sendRequest, client } = readingClient(
      () =>
        new Promise((resolve) => {
          deliver = resolve
        })
    )
    const card = drawDecision({ item, host: connected, client })
    expect(sendRequest).toHaveBeenCalledWith(
      'agentSession.item',
      { sessionId: 's1', itemId: 'item-1' },
      expect.anything()
    )
    expect(card.controls()).toEqual([])
    expect(card.words()).toEqual(
      expect.arrayContaining([ACTION.title, ACTION.interaction!.text, 'Loading the whole card…'])
    )

    await act(async () => deliver(whole))
    expect(card.controls()).toHaveLength(2)
  })

  it('takes no answer to a card it could not read whole, and reads again when the host is back', async () => {
    const { connected, away } = decisionHost()
    const { whole, item } = shortened(ACTION)
    let fails = true
    const { client } = readingClient(async () => {
      if (fails) {
        throw new Error('gone')
      }
      return whole
    })
    const card = drawDecision({ item, host: connected, client })
    await card.show({})
    expect(card.words()).toContain(
      "This card isn't all here, so it can't take an answer. Reply in a message."
    )
    expect(card.controls()).toEqual([])

    fails = false
    await card.show({ host: away })
    await card.show({ host: connected })
    expect(card.controls()).toHaveLength(2)
  })
})
