import type { ChatBlock, ChatTurn, RenderItemOf } from '@/components/chat/chat-turns'
import type { ChatTurnEnv } from '@/components/chat/turn/chat-turn-env'
import type { AgentJournalItemBody } from '../../../src/shared/agent-session-journal-types'
import type { VerificationChecklist } from '../../../src/shared/verification-checklist'

export const chatTime = Date.UTC(2026, 2, 12, 14)
export const promptText = 'Check the keyboard navigation in the workspace picker.'
export const replyText = 'The picker now returns focus to the opener when it closes.'
export const partialReply = 'I found two paths that leave focus behind.'

export function journalItem<K extends AgentJournalItemBody['kind']>(
  itemId: string,
  body: RenderItemOf<K>['body'],
  sequence = 1
): RenderItemOf<K> {
  return { itemId, body, sequence, observedAt: chatTime + sequence * 1000, revision: 1 }
}

export function chatTurn({
  key = 'picker',
  text = promptText,
  blocks = [prose(replyText)],
  end = { state: 'done', durationMs: 4200 },
  startedAt = chatTime
}: {
  key?: string
  text?: string
  blocks?: ChatBlock[]
  end?: ChatTurn['end']
  startedAt?: number
} = {}): ChatTurn {
  return {
    key,
    at: startedAt,
    startedAt,
    user: journalItem<'message'>(`${key}-message`, {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text }]
    }),
    blocks,
    end,
    agent: 'codex',
    beforeSwitch: false,
    switched: false,
    laterTurns: 0,
    recordRunning: end === null,
    turnId: `${key}-turn`
  }
}

export function prose(text: string, streaming = false): ChatBlock {
  return { type: 'prose', itemId: 'answer', text, streaming }
}

export const chatTurnEnvironment: ChatTurnEnv = {
  sessionId: 'storybook-chat',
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
  hostServesV1ChatMethods: false
}

export function verificationChecklist(
  state: 'passed' | 'failed' | 'pending' | 'empty' | 'superseded'
): VerificationChecklist {
  return {
    version: 1,
    revision: 'picker-1',
    input: { kind: 'turn', id: 'picker-turn' },
    checkedAt: chatTime,
    impact: 'known',
    requirements: { coverage: 'none', revision: null },
    items:
      state === 'empty'
        ? []
        : [
            {
              id: 'types',
              title: 'Type diagnostics',
              kind: 'diagnostics',
              status: 'passed',
              reason: null,
              evidence: []
            },
            {
              id: 'keyboard',
              title: 'Keyboard navigation',
              kind: 'tests',
              status: state === 'superseded' ? 'failed' : state,
              reason: null,
              evidence: []
            }
          ],
    omitted: 0,
    openCount: state === 'passed' || state === 'empty' ? 0 : 1,
    ...(state === 'superseded' ? { superseded: true } : {})
  }
}

export function peerCard(state: 'running' | 'replied' | 'failed'): RenderItemOf<'peer-card'> {
  return journalItem<'peer-card'>('keyboard-peer', {
    kind: 'peer-card',
    consultId: 'picker-consult',
    peerSessionId: 'peer-session',
    peerKey: 'reviewer',
    peer: {
      name: 'Accessibility reviewer',
      agent: 'claude',
      model: 'claude-sonnet',
      effort: null,
      color: 'peer-1',
      harnessVersion: null
    },
    askedBy: 'owner',
    brief: 'Review focus restoration in the picker.',
    debate: null,
    state,
    activity: state === 'running' ? 'Reading the keyboard handler' : null,
    reply:
      state === 'replied' ? 'Restore focus before removing the picker from the document.' : null,
    failure:
      state === 'failed'
        ? { reason: 'timed-out', detail: 'The reviewer did not answer in time.', resetsAt: null }
        : null,
    usage: null,
    modelChangedFrom: null,
    startedAt: chatTime,
    finishedAt: state === 'running' ? null : chatTime + 1800
  })
}

export function pickerImage(background: string, accent: string): string {
  const image = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="210" viewBox="0 0 360 210"><rect width="360" height="210" rx="12" fill="${background}"/><rect x="36" y="32" width="288" height="146" rx="8" fill="#f7f7fa"/><path d="M62 61h110M62 138h84" stroke="#677182" stroke-width="7" stroke-linecap="round"/><rect x="54" y="83" width="252" height="38" rx="6" fill="none" stroke="${accent}" stroke-width="4"/></svg>`
  return `data:image/svg+xml,${encodeURIComponent(image)}`
}
