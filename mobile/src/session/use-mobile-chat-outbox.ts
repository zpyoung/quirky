import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { isSlashCommandDraft } from '../../../src/shared/native-chat-slash-commands'
import {
  clearMobileNativeChatDraftForSend,
  editChatOutbox,
  flushChatDraft,
  readChatOutbox,
  readMobileNativeChatDraftEditGeneration,
  useChatOutbox
} from './mobile-native-chat-draft-store'
import { newChatOutboxMessage, type MobileChatOutboxMessage } from './mobile-native-chat-outbox'
import { normalizedUserText, normalizeReconcileText } from './mobile-native-chat-draft-reconcile'
import type { MobileNativeChatSendOutcome } from './mobile-native-chat-send'
import type { StructuredMobileSendAttachment } from './use-mobile-structured-send-with-outcome'
import type { MobileChatFollowUpIntent } from './mobile-native-chat-follow-up-preference'

type Send = (
  text: string,
  images?: string[],
  deadline?: number,
  attachments?: readonly StructuredMobileSendAttachment[],
  sentAt?: number,
  intent?: MobileChatFollowUpIntent
) => Promise<MobileNativeChatSendOutcome>

type Args = {
  key: string | null
  offline: boolean
  canDrain: boolean
  sessionId: string | null
  messages: readonly NativeChatMessage[]
  send: Send
  replay: (entry: MobileChatOutboxMessage) => Promise<MobileNativeChatSendOutcome>
  appendDraft: (text: string) => boolean
  onSendError: (message: string) => void
}

const carrying = new Set<string>()
const liveSends = new Set<string>()
const idleActions = new Set<string>()

export type MobileChatOutboxControls = {
  send: Send
  runWhenIdle: (action: () => Promise<void>) => Promise<void>
  idle: boolean
  cards: readonly MobileChatOutboxMessage[]
  offline: boolean
  sessionId: string | null
  resume: (id: string) => void
  discard: (id: string) => void
  edit: (entry: MobileChatOutboxMessage) => void
}

export function useMobileChatOutbox(args: Args): MobileChatOutboxControls {
  const { key, sessionId, canDrain, messages } = args
  const active = useRef(args)
  useLayoutEffect(() => {
    active.current = args
  })
  useLayoutEffect(
    () => () => {
      active.current = { ...active.current, key: null }
    },
    []
  )
  const entries = useChatOutbox(key)
  const first = entries.find((entry) => entry.state !== 'uncertain')

  useEffect(() => {
    if (
      !key ||
      !canDrain ||
      !first ||
      first.state !== 'waiting' ||
      carrying.has(key) ||
      !readChatOutbox(key).some((entry) => entry.id === first.id && entry.state === 'waiting')
    ) {
      return
    }
    if (first.sessionId !== null && first.sessionId !== sessionId) {
      editChatOutbox(key, (entries) =>
        entries.map((entry) => (entry.id === first.id ? { ...entry, state: 'paused' } : entry))
      )
      return
    }
    carrying.add(key)
    liveSends.add(first.id)
    void (async () => {
      const tail = active.current.messages.at(-1)?.id ?? null
      editChatOutbox(key, (entries) =>
        entries.map((entry) =>
          entry.id === first.id ? { ...entry, state: 'uncertain', tail, sessionId } : entry
        )
      )
      await flushChatDraft(key)
      let outcome: MobileNativeChatSendOutcome = 'rejected'
      const current = active.current
      if (
        current.key === key &&
        current.canDrain &&
        current.sessionId === sessionId &&
        readChatOutbox(key).some((entry) => entry.id === first.id)
      ) {
        outcome = await current.replay(first).catch(() => 'unknown' as const)
      }
      carrying.delete(key)
      liveSends.delete(first.id)
      if (outcome !== 'unknown') {
        editChatOutbox(key, (entries) =>
          outcome === 'accepted'
            ? entries.filter((entry) => entry.id !== first.id)
            : entries.map((entry) =>
                entry.id === first.id ? { ...entry, state: 'paused' } : entry
              )
        )
      } else {
        editChatOutbox(key, (entries) => [...entries])
      }
      void flushChatDraft(key)
    })()
  }, [canDrain, first, key, sessionId])

  useEffect(() => {
    if (
      !key ||
      !canDrain ||
      carrying.has(key) ||
      !entries.some((entry) => entry.state === 'uncertain')
    ) {
      return
    }
    const confirmed = entries.filter((entry) => {
      if (
        entry.state !== 'uncertain' ||
        liveSends.has(entry.id) ||
        !entry.tail ||
        entry.sessionId !== sessionId ||
        !entry.text.trim()
      ) {
        return false
      }
      const at = messages.findIndex((message) => message.id === entry.tail)
      return (
        at !== -1 &&
        messages
          .slice(at + 1)
          .some((message) => normalizedUserText(message) === normalizeReconcileText(entry.text))
      )
    })
    if (confirmed.length) {
      editChatOutbox(key, (entries) => entries.filter((entry) => !confirmed.includes(entry)))
    }
  }, [canDrain, entries, key, messages, sessionId])

  const send: Send = useCallback(
    async (text, images, deadline, attachments, sentAt, intent) => {
      const current = active.current
      if (current.key !== key || (key !== null && idleActions.has(key))) {
        return 'rejected'
      }
      if (intent && (current.offline || (key && readChatOutbox(key).length > 0))) {
        current.onSendError('Wait for the phone outbox before choosing how to send this draft.')
        return 'rejected'
      }
      if (!key) {
        return current.send(text, images, deadline, attachments, sentAt)
      }
      if (current.offline && (isSlashCommandDraft(text) || (!attachments && images?.length))) {
        current.onSendError('Reconnect to send this message')
        return 'rejected'
      }
      if (!text.trim() && !attachments?.length && !images?.length) {
        return current.send(text, images, deadline, attachments, sentAt)
      }
      const queued =
        current.offline ||
        (!isSlashCommandDraft(text) &&
          (!images?.length || attachments) &&
          readChatOutbox(key).some((entry) => entry.state !== 'uncertain'))
      const entry = newChatOutboxMessage({
        text,
        state: queued ? 'waiting' : 'uncertain',
        sessionId: current.sessionId,
        tail: current.messages.at(-1)?.id ?? null,
        ...(attachments ? { attachments: [...attachments] } : {})
      })
      if (!queued) {
        liveSends.add(entry.id)
      }
      editChatOutbox(key, (entries) => [...entries, entry])
      if (queued) {
        clearMobileNativeChatDraftForSend(key, readMobileNativeChatDraftEditGeneration(key), text)
        await flushChatDraft(key)
        return 'accepted'
      }
      void flushChatDraft(key)
      const outcome = await current
        .send(text, images, deadline, attachments, sentAt, ...(intent ? ([intent] as const) : []))
        .catch(() => 'unknown' as const)
      liveSends.delete(entry.id)
      editChatOutbox(key, (entries) =>
        outcome === 'unknown' ? [...entries] : entries.filter((item) => item.id !== entry.id)
      )
      void flushChatDraft(key)
      return outcome
    },
    [key]
  )

  return {
    send,
    idle: entries.length === 0,
    runWhenIdle: async (action) => {
      if (
        !key ||
        active.current.key !== key ||
        active.current.offline ||
        idleActions.has(key) ||
        carrying.has(key) ||
        readChatOutbox(key).length > 0
      ) {
        return
      }
      idleActions.add(key)
      try {
        await action()
      } finally {
        idleActions.delete(key)
      }
    },
    offline: args.offline,
    sessionId,
    cards: liveSends.size > 0 ? entries.filter((entry) => !liveSends.has(entry.id)) : entries,
    resume: (id: string) => {
      if (key) {
        editChatOutbox(key, (entries) =>
          entries.map((entry) =>
            entry.id === id &&
            entry.state === 'paused' &&
            (entry.sessionId === null || entry.sessionId === sessionId)
              ? { ...entry, state: 'waiting' }
              : entry
          )
        )
      }
    },
    discard: (id: string) => {
      if (key && !carrying.has(key)) {
        editChatOutbox(key, (entries) => entries.filter((entry) => entry.id !== id))
        void flushChatDraft(key)
      }
    },
    edit: (entry: MobileChatOutboxMessage) => {
      if (key && !carrying.has(key) && active.current.appendDraft(entry.text)) {
        editChatOutbox(key, (entries) => entries.filter((item) => item.id !== entry.id))
        void flushChatDraft(key)
      }
    }
  }
}
