import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../shared/agent-session-journal-types'
import { spokenNativeChatReply } from '../../../../../shared/speech/spoken-native-chat-reply'
import { useAppStore } from '@/store'
import { isWebClientLocation } from '@/lib/web-client-location'
import type { StructuredAgentSessionSent } from '../../native-chat/structured-agent-session-send-runtime'

function inForeground(): boolean {
  return document.visibilityState === 'visible' && document.hasFocus()
}

function localVoice(): SpeechSynthesisVoice | undefined {
  const voices = window.speechSynthesis?.getVoices()
  if (!voices || typeof window.SpeechSynthesisUtterance !== 'function') {
    return undefined
  }
  const language = navigator.language.toLowerCase()
  const primaryLanguage = language.split('-')[0]
  let fallback: SpeechSynthesisVoice | undefined
  for (const voice of voices) {
    if (voice.localService !== true) {
      continue
    }
    if (voice.lang.toLowerCase() === language) {
      return voice
    }
    if (
      !fallback ||
      (voice.lang.toLowerCase().split('-')[0] === primaryLanguage &&
        fallback.lang.toLowerCase().split('-')[0] !== primaryLanguage)
    ) {
      fallback = voice
    }
  }
  return fallback
}

type SpokenReplyScope = {
  enabled: boolean
  scope: string
  items: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
}

export function useChatSessionSpokenReplies(input: SpokenReplyScope) {
  const enabled = useAppStore(
    (state) =>
      input.enabled &&
      state.settings?.voice?.enabled === true &&
      state.settings.voice.spokenNativeChatReplies === true
  )
  const dictating = useAppStore(
    (state) =>
      enabled &&
      (state.dictationState === 'starting' ||
        state.dictationState === 'listening' ||
        state.dictationState === 'stopping')
  )
  return useSpokenNativeChatReplies({
    ...input,
    enabled: enabled && !isWebClientLocation(),
    dictating
  })
}

export function useSpokenNativeChatReplies({
  enabled,
  scope,
  dictating,
  items,
  submissions
}: {
  enabled: boolean
  scope: string
  dictating: boolean
  items: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
}) {
  const active = useRef(false)
  const pending = useRef<Set<string> | null>(null)
  const utterances = useRef<Set<SpeechSynthesisUtterance> | null>(null)
  const [speaking, setSpeaking] = useState(false)
  const stopPlayback = useCallback(() => {
    if (utterances.current?.size) {
      utterances.current.clear()
      window.speechSynthesis.cancel()
      setSpeaking(false)
    }
  }, [])
  const cancel = useCallback(() => {
    pending.current?.clear()
    stopPlayback()
  }, [stopPlayback])

  useLayoutEffect(() => {
    active.current = enabled
    if (!enabled) {
      return
    }
    const onVisibility = () => {
      if (!inForeground()) {
        cancel()
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        cancel()
      }
    }
    window.addEventListener('blur', cancel)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      active.current = false
      cancel()
      window.removeEventListener('blur', cancel)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [cancel, enabled, scope])

  const track = useCallback(({ clientMessageId, outcome }: StructuredAgentSessionSent) => {
    if (!active.current || !inForeground()) {
      return
    }
    const waiting = (pending.current ??= new Set())
    waiting.add(clientMessageId)
    void outcome.then((result) => {
      if (result !== 'recorded') {
        waiting.delete(clientMessageId)
      }
    })
  }, [])

  useEffect(() => {
    if (dictating) {
      // Do not play through an open microphone.
      stopPlayback()
      return
    }
    if (!enabled || !inForeground() || !pending.current?.size) {
      return
    }
    for (const clientMessageId of pending.current) {
      const reply = spokenNativeChatReply(clientMessageId, items, submissions)
      if (reply === undefined) {
        continue
      }
      pending.current.delete(clientMessageId)
      if (!reply) {
        continue
      }
      const voice = localVoice()
      if (!voice) {
        continue
      }
      const utterance = new SpeechSynthesisUtterance(reply)
      utterance.voice = voice
      utterance.lang = voice.lang
      const owned = (utterances.current ??= new Set())
      owned.add(utterance)
      const finished = () => {
        if (owned.delete(utterance) && !owned.size) {
          setSpeaking(false)
        }
      }
      utterance.onend = finished
      utterance.onerror = finished
      try {
        setSpeaking(true)
        window.speechSynthesis.speak(utterance)
      } catch {
        finished()
      }
    }
  }, [dictating, enabled, items, stopPlayback, submissions])

  return { cancel, speaking, track }
}
