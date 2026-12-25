import { act } from 'react-test-renderer'
import { afterEach, describe, expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../../../src/shared/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../src/shared/agent-session-journal-types'
import { formatRulesUpdate } from '../../../src/shared/avatar/avatar-visible-rules'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { setMobileUiLocale } from '../i18n/mobile-i18n'
import { journalSnapshot, structuredSessionHost } from './mobile-structured-session.test-fixture'

// the envelopes the avatar pane drew as the user's words, cut to what a reader needs
const REPORT =
  '<inbox-batch id="abat_01MAGFDZBYHX98DMDXWQSS30M1">{"items":[{"id":"itm_01MAGFDZBXE7CZVB2BMTAZRJ8W","kind":"ask","source":{"kind":"ask","id":"ask_8a83c356"},"floor":null,"blocked":true,"originalText":"PR #26 is merged: ShopScout now says which source failed and why."}],"userActions":[]}</inbox-batch>'
const REPORT_LINE =
  'Passed to the avatar: PR #26 is merged: ShopScout now says which source failed and why.'
const ANSWER =
  '<inbox-batch id="abat_01MAGEJ41KG861B15SVJPFBRXM">{"items":[],"userActions":[{"method":"avatar.answer","answerLabel":"Update now, I\'ll approve it","target":null,"at":1797995958322}]}</inbox-batch>'
const RULES = formatRulesUpdate([
  {
    id: 'arule_01MAGFCE4N7ZPGGDMY7SANJK7X',
    text: 'Whenever something I asked for is merged, tell me in one line what changed.',
    kind: 'judgment',
    action: null,
    scope: { kind: 'global', id: null },
    coversKinds: null,
    source: 'avatar',
    state: 'active',
    inForce: true,
    confirmed: true
  }
])

const HOST_SENT: Partial<AgentJournalSubmission> = { origin: 'host' }

function sent(text: string): AgentJournalRenderItem {
  return {
    itemId: agentJournalSubmissionKey('op-1'),
    sequence: 1,
    revision: 1,
    observedAt: 1000,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
  }
}

function mountSent(text: string, submission: Partial<AgentJournalSubmission>) {
  return structuredSessionHost().mount(
    { avatarThread: true },
    journalSnapshot([sent(text)], 1, [
      {
        clientMessageId: 'op-1',
        fence: 3,
        payloadFingerprint: 'fingerprint',
        dispatchState: 'accepted',
        providerItemId: null,
        reason: null,
        submittedAt: 1000,
        resolvedAt: 1000,
        ...submission
      }
    ])
  )
}

function lines(messages: readonly NativeChatMessage[]): (string | undefined)[][] {
  return messages.flatMap((message) =>
    message.blocks.flatMap((block) =>
      block.type === 'text' ? [[message.role, block.presentation, block.text]] : []
    )
  )
}

describe("Quirky's notes in the avatar thread", () => {
  afterEach(() => {
    act(() => setMobileUiLocale('en'))
  })

  it.each([
    ['an inbox batch', REPORT, [REPORT_LINE]],
    ['a button press', ANSWER, ["You answered: Update now, I'll approve it"]],
    ['a rules update', RULES, ['The avatar was given your current rules']],
    [
      'a rules update with a batch',
      `${RULES}\n\n${REPORT}`,
      [REPORT_LINE, 'The avatar was given your current rules']
    ]
  ])('reads %s as quiet lines that still open their turn', async (_case, text, shown) => {
    const hook = await mountSent(text, HOST_SENT)
    expect(lines(hook.current.session.messages)).toEqual(
      shown.map((line) => ['user', 'avatar-host-note', line])
    )
  })

  it.each<[string, string, Partial<AgentJournalSubmission>]>([
    ['you pasted an envelope', REPORT, { origin: 'client' }],
    ['you asked about an envelope', `${REPORT}\nwhy do I see this?`, { origin: 'client' }],
    ['Quirky sent a card you queued', REPORT, { origin: 'host', queuedMessageId: 'card-1' }],
    ['Quirky sent a message for you', REPORT, { origin: 'host', source: { kind: 'user' } }],
    ['Quirky sent words beside an envelope', `${REPORT}\nMerge ShopScout #26.`, HOST_SENT],
    ['an older host names no origin', REPORT, {}]
  ])('keeps the whole message when %s', async (_case, text, submission) => {
    const hook = await mountSent(text, submission)
    expect(lines(hook.current.session.messages)).toEqual([['user', undefined, text]])
  })

  it('follows the phone’s language', async () => {
    const hook = await mountSent(RULES, HOST_SENT)
    act(() => setMobileUiLocale('es'))
    expect(lines(hook.current.session.messages)).toEqual([
      ['user', 'avatar-host-note', 'El avatar recibió tus reglas actuales']
    ])
  })
})
