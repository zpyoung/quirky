import { describe, expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../../src/shared/agent-session-failure'
import { agentSessionFailureWords } from '../../../src/shared/agent-session-failure-words'
import { DISPATCH_REJECTED_HOST_RESTARTED } from '../../../src/shared/structured-agent-session-dispatch-rejection'
import { QUEUED_MESSAGE_PAUSED_SEND_FAILED } from '../../../src/shared/agent-session-wire'
import type { AgentSessionQueuedMessage } from '../../../src/shared/agent-session-wire'
import { formatAgentMentionTurn } from '../../../src/shared/agent-mention-turn-text'
import {
  mobileQueueHasResumableCard,
  mobileQueuedMessageCards
} from './mobile-structured-queued-message-cards'

const COMPACT_BODY = {
  kind: 'message' as const,
  role: 'user' as const,
  blocks: [{ type: 'text' as const, text: '/compact' }],
  command: { name: 'compact' as const }
}
const SEND_FAILED = { paused: true as const, pausedReason: QUEUED_MESSAGE_PAUSED_SEND_FAILED }

/** The card for one returned draft, from the reason and fact the host sent. */
function returnedCard(returned: Partial<AgentSessionQueuedMessage>) {
  return mobileQueuedMessageCards(
    [draft({ messageId: 'a', state: 'returned', ...returned })],
    []
  )[0]
}

/** A returned card as the host publishes it: the refusal's sentence and its typed fact. */
function returnedAs(fact: Parameters<typeof agentSessionFailureWords>[0]) {
  const { reason, rejection } = agentSessionFailureWords(fact, { surface: 'rejection' })
  return { state: 'returned' as const, returnedReason: reason, returnedRejection: rejection }
}

function draft(overrides: Partial<AgentSessionQueuedMessage> & { messageId: string }) {
  return {
    position: 1,
    body: {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: `body of ${overrides.messageId}` }]
    },
    state: 'waiting' as const,
    ...overrides
  }
}

describe('mobileQueuedMessageCards', () => {
  it.each([
    ['Claude', 'claude auth login'],
    ['Codex', 'codex login'],
    ['Grok', 'grok login'],
    ['OpenCode', 'opencode auth login'],
    ['Pi', '/login'],
    ['OMP', 'Sign in to OMP.']
  ])('keeps %s identity and its sign-in action on returned cards', (agentName, guidance) => {
    const [card] = mobileQueuedMessageCards(
      [draft({ messageId: 'auth', ...returnedAs(agentSessionFailureFact('notSignedIn')) })],
      [],
      { agentName }
    )
    expect(card?.caption).toContain(agentName)
    expect(card?.caption).toContain(guidance)
    expect(card?.caption).not.toContain('send your message again')
    expect(card?.needsAttention).toBe(true)
  })

  it.each(['Claude', 'Codex'])(
    'keeps %s managed guidance unless a row already explains it',
    (agentName) => {
      const fact = agentSessionFailureFact('notSignedIn', { account: 'managed' })
      const drafts = [draft({ messageId: 'auth', ...returnedAs(fact) })]
      const [card] = mobileQueuedMessageCards(drafts, [], { agentName })
      expect(card?.caption).toBe(
        `This ${agentName} account isn't signed in. Sign in again in ${agentName} Accounts settings.`
      )
      const [stated] = mobileQueuedMessageCards(drafts, [], {
        agentName,
        statedFailures: [fact]
      })
      expect(stated?.caption).toBe('Your message was not sent.')
    }
  )

  it("marks a decision's accepted answer, which takes no edit", () => {
    const answer = draft({
      messageId: 'v',
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Ship it' }],
        answersView: { viewId: 'release' }
      }
    })
    expect(mobileQueuedMessageCards([answer], [])[0]).toMatchObject({ answersView: true })
  })

  it('marks a /compact card as a command, its text as typed', () => {
    const compact = draft({ messageId: 'c', body: COMPACT_BODY })
    const [card] = mobileQueuedMessageCards([compact], [])
    expect(card).toMatchObject({ text: '/compact', command: true, caption: null })
    expect(card).not.toHaveProperty('waitsForAgent')
    expect(mobileQueuedMessageCards([draft({ messageId: 'a' })], [])[0]).not.toHaveProperty(
      'command'
    )
    expect(mobileQueuedMessageCards([compact], [], { agentWorking: true })[0]).toMatchObject({
      command: true,
      waitsForAgent: true
    })
  })

  it("a send-failed command card's caption names Send only when Send is there", () => {
    const failed = draft({ messageId: 'c', ...SEND_FAILED, body: COMPACT_BODY })
    expect(mobileQueuedMessageCards([failed], [], { agentWorking: true })[0]?.caption).toBe(
      "Couldn't send — tap Send to retry once the agent finishes"
    )
    expect(mobileQueuedMessageCards([failed], [])[0]?.caption).toBe(
      "Couldn't send — tap Send to retry"
    )
  })

  it('renders nothing without a published list', () => {
    expect(mobileQueuedMessageCards(null, [])).toEqual([])
    expect(mobileQueuedMessageCards([], [])).toEqual([])
  })

  // The card knows no open question or paused queue: the question and the pause row say why.
  it('captions nothing on a plain waiting draft, as the desktop row', () => {
    const [card] = mobileQueuedMessageCards([draft({ messageId: 'a' })], [])
    expect(card).toEqual({
      messageId: 'a',
      text: 'body of a',
      state: 'waiting',
      paused: false,
      needsAttention: false,
      caption: null,
      attribution: null
    })
  })

  it("keeps a card's own failed send beside a plainly queued one", () => {
    const cards = mobileQueuedMessageCards(
      [draft({ messageId: 'a', ...SEND_FAILED }), draft({ messageId: 'b', position: 2 })],
      []
    )
    expect(cards.map((card) => card.caption)).toEqual(["Couldn't send — tap Send to retry", null])
    expect(cards[0]?.paused).toBe(true)
  })

  it('finds something for Resume to send only in a waiting card with no hold, ahead of a returned one', () => {
    const resumable = (drafts: AgentSessionQueuedMessage[]) =>
      mobileQueueHasResumableCard(mobileQueuedMessageCards(drafts, []))
    const returned = draft({
      messageId: 'r',
      ...returnedAs(agentSessionFailureFact('hostRestarted'))
    })
    const failed = draft({
      messageId: 'f',
      paused: true,
      pausedReason: QUEUED_MESSAGE_PAUSED_SEND_FAILED
    })
    const waiting = draft({ messageId: 'w', position: 2 })
    expect(resumable([returned])).toBe(false)
    expect(resumable([returned, waiting])).toBe(false)
    expect(resumable([failed])).toBe(false)
    expect(resumable([failed, waiting])).toBe(true)
    expect(resumable([waiting, { ...returned, position: 3 }])).toBe(true)
  })

  it('captions a reasonless pause as a plain pause, promising no release rule', () => {
    const [card] = mobileQueuedMessageCards([draft({ messageId: 'a', paused: true })], [])
    expect(card?.caption).toBe('Paused')
  })

  it("shows a returned card with the provider's own words and holds drafts behind it", () => {
    const refused = agentSessionFailureFact('providerRejected', {
      detail: { text: 'Steering is unavailable', audience: 'person' }
    })
    const cards = mobileQueuedMessageCards(
      [draft({ messageId: 'a', ...returnedAs(refused) }), draft({ messageId: 'b', position: 2 })],
      []
    )
    expect(cards[0]?.caption).toContain('Steering is unavailable')
    expect(cards[0]?.state).toBe('returned')
    expect(cards[0]?.needsAttention).toBe(true)
    expect(cards[1]?.caption).toBe('Waiting — a message ahead needs attention')
    expect(cards[1]?.needsAttention).toBe(false)
  })

  it('hides a waiting card once its hand-off arrived, never a returned one', () => {
    const cards = mobileQueuedMessageCards(
      [
        draft({ messageId: 'returned', ...returnedAs(agentSessionFailureFact('hostRestarted')) }),
        draft({ messageId: 'drained', position: 2 }),
        draft({ messageId: 'waiting', position: 3 })
      ],
      [
        { queuedMessageId: 'returned', dispatchState: 'rejected' },
        { queuedMessageId: 'drained', dispatchState: 'pending' }
      ]
    )
    expect(cards.map((card) => card.messageId)).toEqual(['returned', 'waiting'])
    expect(cards[1]?.caption).toBe('Waiting — a message ahead needs attention')
  })

  it('shows a draft a Stop requeued beside its rejected hand-off', () => {
    // The requeued draft keeps its id; its withdrawn hand-off stays in the journal as rejected and
    // the transcript hides it, so hiding the card too would leave the text unreachable.
    const cards = mobileQueuedMessageCards(
      [
        draft({ messageId: 'requeued' }),
        draft({ messageId: 'sending', position: 2 }),
        draft({ messageId: 'sent', position: 3 })
      ],
      [
        { queuedMessageId: 'requeued', dispatchState: 'rejected' },
        { queuedMessageId: 'sending', dispatchState: 'pending' },
        { queuedMessageId: 'sent', dispatchState: 'accepted' }
      ]
    )
    expect(cards.map((card) => card.messageId)).toEqual(['requeued'])
  })

  // As a newer host sends it: a known code with a reason this build doesn't know.
  const newerStartFailure = {
    kind: 'startFailed',
    refusal: { code: 'agent_session_conflict', details: { reason: 'newerReason' } }
  }
  const START_FAILED_WORDS = "Claude couldn't start. Start a new chat to continue."

  it.each([
    [
      'maps a Stop-withdrawn returned card to its own English copy',
      returnedAs(agentSessionFailureFact('cancelled')),
      'Stopped before it was sent'
    ],
    [
      'reads a Stop withdrawal from the fact, whatever sentence rides beside it',
      {
        returnedReason: 'This message was withdrawn before the agent started it.',
        returnedRejection: { kind: 'cancelled' }
      },
      'Stopped before it was sent'
    ],
    [
      'words a host-restart returned card from its fact, as a rejected send',
      returnedAs(agentSessionFailureFact('hostRestarted')),
      'Quirky restarted before this message was sent.'
    ],
    [
      "words a fact kind this build cannot place with the host's sentence",
      {
        returnedReason: 'Words for a kind a newer host added.',
        returnedRejection: { kind: 'laterKind' }
      },
      'Words for a kind a newer host added.'
    ],
    [
      "shows the host's sentence for a fact this build cannot read all of, as the desktop card",
      { returnedReason: START_FAILED_WORDS, returnedRejection: newerStartFailure },
      START_FAILED_WORDS
    ],
    [
      'never shows an internal rejection reason verbatim, even from a host that wrote no fact',
      { returnedReason: DISPATCH_REJECTED_HOST_RESTARTED },
      'Your message was not sent.'
    ]
  ])('%s', (_name, returned, caption) => {
    expect(returnedCard(returned)?.caption).toBe(caption)
  })

  it("keeps a provider's log-only detail off the card", () => {
    const logOnly = returnedAs(
      agentSessionFailureFact('providerRejected', {
        detail: { text: 'stack trace for the log', audience: 'log' }
      })
    )
    expect(returnedCard(logOnly)?.caption).not.toContain('stack trace')
  })

  it('maps the send-failed pause marker to English and an unknown marker to a plain pause', () => {
    const cards = mobileQueuedMessageCards(
      [
        draft({ messageId: 'a', ...SEND_FAILED }),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulates a marker from a newer host than this build's union.
        draft({ messageId: 'b', position: 2, paused: true, pausedReason: 'later_marker' as never })
      ],
      []
    )
    expect(cards.map((card) => card.caption)).toEqual([
      "Couldn't send — tap Send to retry",
      'Paused'
    ])
    // Only a failed send alerts; a plain pause is not the card's fault.
    expect(cards.map((card) => card.needsAttention)).toEqual([true, false])
  })
})

describe('a queued ping card on mobile', () => {
  it('names the sender by handle, shows only their words, and takes no edit', () => {
    const text = formatAgentMentionTurn({
      sender: { handle: 'alpha', agent: 'claude', name: 'Fix login', kind: 'structured' },
      origin: 'agent',
      pingId: 'ping_abcdefgh',
      replyTo: null,
      text: 'check the failing test'
    })
    const [card] = mobileQueuedMessageCards(
      [
        draft({
          messageId: 'ping',
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text }],
            from: {
              kind: 'agent',
              senders: [],
              orchestration: {
                message: 'ping',
                pingId: 'ping_abcdefgh',
                replyTo: null,
                hop: 1,
                origin: 'agent',
                handle: 'alpha'
              }
            }
          }
        })
      ],
      []
    )
    expect(card).toMatchObject({
      text: 'check the failing test',
      attribution: 'Ping from @@alpha',
      ping: true
    })
  })

  it('leaves a person draft without a ping flag', () => {
    const [card] = mobileQueuedMessageCards([draft({ messageId: 'mine' })], [])
    expect(card?.ping).toBeUndefined()
    expect(card?.text).toBe('body of mine')
  })
})
