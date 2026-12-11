// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../shared/agent-session-journal-types'
import { useSpokenNativeChatReplies } from './use-spoken-native-chat-replies'

class Utterance {
  voice: SpeechSynthesisVoice | null = null
  lang = ''
  onend: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(readonly text: string) {}
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const accepted = (clientMessageId: string): AgentJournalSubmission => ({
  clientMessageId,
  fence: 1,
  payloadFingerprint: clientMessageId,
  dispatchState: 'accepted',
  providerItemId: null,
  reason: null,
  submittedAt: 1,
  resolvedAt: 2
})

function session(
  voiceItem: 'running' | 'completed' | 'interrupted',
  outcome?: 'success' | 'failure'
) {
  const turn: AgentJournalRenderItem = {
    sequence: 1,
    itemId: 'voice-turn',
    observedAt: 1,
    revision: 1,
    body: {
      kind: 'turn',
      turnId: 'voice-turn',
      userItemId: agentJournalSubmissionKey('voice-send'),
      state: voiceItem,
      outcome
    }
  }
  const reply = (itemId: string, text: string, sequence: number): AgentJournalRenderItem => ({
    sequence,
    itemId,
    observedAt: sequence,
    revision: 1,
    turnScope: { kind: 'turn', turnItemId: turn.itemId },
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
  })
  return [
    turn,
    reply('progress', 'I am checking.', 2),
    reply('final', 'It is ready.', 3),
    { ...reply('child', 'Subagent notes', 4), agentId: 'child-agent' },
    {
      ...reply('other', 'Reply to a typed message', 5),
      turnScope: { kind: 'turn', turnItemId: 'typed-turn' }
    }
  ] satisfies AgentJournalRenderItem[]
}

function fixture(localService = true, enabled = true) {
  const uttered: Utterance[] = []
  const cancel = vi.fn()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
  vi.stubGlobal('speechSynthesis', {
    getVoices: () => [{ lang: 'en-US', localService }],
    speak: (utterance: Utterance) => uttered.push(utterance),
    cancel
  })
  const props = {
    enabled,
    dictating: false,
    scope: 'current chat',
    items: session('running'),
    submissions: [accepted('voice-send'), accepted('typed-send')]
  }
  const view = renderHook(useSpokenNativeChatReplies, { initialProps: props })
  const trackVoiceTurn = () => {
    view.result.current.track({
      clientMessageId: 'voice-send',
      outcome: Promise.resolve('recorded')
    })
  }
  return { ...view, props, uttered, cancel, trackVoiceTurn }
}

it('speaks only the final matching assistant reply, once across transcript updates', () => {
  const { props, rerender, uttered, trackVoiceTurn, result, cancel } = fixture()
  trackVoiceTurn()
  rerender({ ...props, items: session('running') })
  expect(uttered).toEqual([])
  rerender({ ...props, items: session('completed', 'success') })
  rerender({ ...props, items: session('completed', 'success') })
  expect(uttered.map(({ text }) => text)).toEqual(['It is ready.'])
  expect(result.current.speaking).toBe(true)

  act(() => result.current.cancel())
  expect(cancel).toHaveBeenCalledOnce()
  expect(result.current.speaking).toBe(false)
  rerender({ ...props, items: session('completed', 'success') })
  expect(uttered.map(({ text }) => text)).toEqual(['It is ready.'])
})

it('does not carry an in-flight voice reply across a blur or navigation', () => {
  const { props, rerender, uttered, trackVoiceTurn } = fixture()
  trackVoiceTurn()
  act(() => window.dispatchEvent(new Event('blur')))
  rerender({ ...props, items: session('completed', 'success') })
  expect(uttered).toEqual([])

  trackVoiceTurn()
  rerender({ ...props, scope: 'another chat', items: session('completed', 'success') })
  expect(uttered).toEqual([])
})

it.each([
  { localService: false, enabled: true, state: 'completed', outcome: 'success' },
  { localService: true, enabled: false, state: 'completed', outcome: 'success' },
  { localService: true, enabled: true, state: 'completed', outcome: 'failure' },
  { localService: true, enabled: true, state: 'interrupted', outcome: undefined }
] as const)(
  'does not speak without local playback and a successful opted-in turn ($state, $outcome)',
  ({ localService, enabled, state, outcome }) => {
    const { props, rerender, uttered, trackVoiceTurn } = fixture(localService, enabled)
    trackVoiceTurn()
    rerender({ ...props, items: session(state, outcome) })
    expect(uttered).toEqual([])
  }
)
