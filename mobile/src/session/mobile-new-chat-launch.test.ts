import { describe, expect, it } from 'vitest'
import {
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY
} from '../../../src/shared/agent-launch-runtime-capability'
import {
  NEW_CHAT_HOST_UPDATE_MESSAGE,
  NEW_CHAT_NO_ENGINE_MESSAGE,
  NEW_CHAT_SSH_MESSAGE,
  attemptForSubmission,
  attemptHeldAfter,
  hostStartsChatFromPhone,
  newChatLaunch,
  newChatLaunchAttempt,
  newChatSubmissionKey,
  newChatStartHint,
  newChatUnavailableMessage
} from './mobile-new-chat-launch'
import type { MobileNewTabChatOption } from './mobile-new-tab-agent-options'

const CHAT_HOST = [
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY
]
const CLAUDE_CHAT: MobileNewTabChatOption = {
  kind: 'chat',
  label: 'Chat',
  engines: ['claude', 'codex'],
  engine: 'claude',
  model: 'opus'
}

describe('starting a chat from the phone', () => {
  it('needs a host that launches by surface', () => {
    expect(hostStartsChatFromPhone(CHAT_HOST)).toBe(true)
    expect(hostStartsChatFromPhone(CHAT_HOST.slice(0, 2))).toBe(false)
    expect(hostStartsChatFromPhone(null)).toBe(false)
  })

  it('names the blocker on the Chat entry', () => {
    expect(newChatUnavailableMessage(CLAUDE_CHAT, CHAT_HOST)).toBeNull()
    expect(newChatUnavailableMessage(CLAUDE_CHAT, [])).toBe(NEW_CHAT_HOST_UPDATE_MESSAGE)
    expect(
      newChatUnavailableMessage(
        { ...CLAUDE_CHAT, engine: null, unavailable: 'no-engine' },
        CHAT_HOST
      )
    ).toBe(NEW_CHAT_NO_ENGINE_MESSAGE)
    expect(
      newChatUnavailableMessage({ ...CLAUDE_CHAT, engine: null, unavailable: 'ssh' }, CHAT_HOST)
    ).toBe(NEW_CHAT_SSH_MESSAGE)
  })

  it('hints the engine and model a new chat starts on', () => {
    expect(newChatStartHint(CLAUDE_CHAT)).toBe('Claude · opus')
    expect(newChatStartHint({ ...CLAUDE_CHAT, model: undefined })).toBe('Claude')
    expect(newChatStartHint({ ...CLAUDE_CHAT, engine: null })).toBeUndefined()
  })

  it('carries the first message and only the picks the user made', () => {
    expect(newChatLaunch({ message: 'hi', model: 'opus', effort: 'high' })).toEqual({
      prompt: 'hi',
      sessionOptions: { model: 'opus', effort: 'high' }
    })
    expect(newChatLaunch({ message: 'hi' })).toEqual({ prompt: 'hi' })
  })
})

describe('retrying a chat whose launch outcome is unknown', () => {
  const submission = { engine: 'claude', message: 'hi', model: 'opus', effort: 'high' } as const

  it('reuses the held ids for the same engine, text, model and effort', () => {
    const key = newChatSubmissionKey(submission)
    const first = attemptForSubmission(null, key, 'claude')
    const held = attemptHeldAfter('unknown', key, first)

    expect(attemptForSubmission(held, newChatSubmissionKey(submission), 'claude')).toBe(first)
  })

  it.each([
    ['engine', { engine: 'codex' }],
    ['text', { message: 'hello' }],
    ['model', { model: 'sonnet' }],
    ['effort', { effort: 'low' }]
  ] as const)('mints new ids once the %s changes', (_name, change) => {
    const first = attemptForSubmission(null, newChatSubmissionKey(submission), 'claude')
    const held = attemptHeldAfter('unknown', newChatSubmissionKey(submission), first)
    const changed = { ...submission, ...change }

    const next = attemptForSubmission(held, newChatSubmissionKey(changed), changed.engine)

    expect(next).not.toBe(first)
    expect(next.operationId).not.toBe(first.operationId)
    expect(next.reservation.pane).not.toEqual(first.reservation.pane)
  })

  it.each(['accepted', 'reported-failure', undefined])(
    'holds nothing after a definite %s outcome',
    (outcome) => {
      const key = newChatSubmissionKey(submission)
      expect(attemptHeldAfter(outcome, key, newChatLaunchAttempt('claude'))).toBeNull()
    }
  )

  // busy/unavailable are decided on the phone before any request, so an earlier unknown launch
  // is still unsettled and the next unchanged send must replay under the same ids
  it.each(['busy', 'unavailable'])(
    'keeps an unknown attempt through a local %s refusal',
    (outcome) => {
      const key = newChatSubmissionKey(submission)
      const first = newChatLaunchAttempt('claude')
      const afterUnknown = attemptHeldAfter('unknown', key, first)
      const retry = attemptForSubmission(afterUnknown, key, 'claude')
      const afterRefusal = attemptHeldAfter(outcome, key, retry)

      expect(attemptForSubmission(afterRefusal, key, 'claude').operationId).toBe(first.operationId)
    }
  )

  it('names the operation and the reservation of a send in its launch', () => {
    const attempt = newChatLaunchAttempt('claude')

    expect(newChatLaunch({ message: 'hi', attempt })).toEqual({ prompt: 'hi', attempt })
    expect(attempt.reservation.sessionId).toEqual(expect.any(String))
  })
})
