import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AgentJournalSubmission } from '../../../src/shared/agent-session-journal-types'
import type {
  AgentSessionQueuedMessage,
  AgentSessionQueuedMessageUpdateResult
} from '../../../src/shared/agent-session-wire'
import { agentSessionSendBodyFingerprint } from '../../../src/shared/structured-agent-session-send-mutation'
import {
  queuedEditTextWithContext,
  queuedEditWords,
  queuedMessageWithEdit
} from '../../../src/shared/queued-message-edit'
import { queuedEditStanding } from '../../../src/shared/queued-message-edit-standing'
import type { RpcClient } from '../transport/rpc-client'
import {
  startMobileQueuedEditLease,
  type MobileQueuedEditLease
} from './mobile-queued-message-edit-lease'
import type { MobileStructuredAgentMutate } from './use-mobile-structured-agent-mutation'
import type { MobileQueuedMessageCard } from './mobile-structured-queued-message-cards'

export type MobileQueuedMessageInlineEditor = {
  messageId: string
  text: string
  saving: boolean
  canSave: boolean
  change: (text: string) => void
  save: () => Promise<boolean>
  cancel: () => void
}

type Edit = {
  scope: string
  messageId: string
  body: AgentSessionQueuedMessage['body']
  text: string
  fingerprint: string
  saving: boolean
  /** The card left the list while Save was out: a `gone` answer still hands the typing over. */
  leftWhileSaving?: true
  lease: MobileQueuedEditLease
}

export function useMobileStructuredQueuedEdit(args: {
  sessionKey: string
  sessionId: string | null
  client: RpcClient | null
  chatActive: boolean
  enabled: boolean
  messages: readonly AgentSessionQueuedMessage[] | null
  cards: readonly MobileQueuedMessageCard[]
  submissions: readonly AgentJournalSubmission[]
  mutate: MobileStructuredAgentMutate
  appendComposerText: ((text: string) => boolean) | undefined
  onSendError: (text: string) => void
  onActionResolved?: () => void
}) {
  const { sessionKey, sessionId, client, enabled, mutate, onSendError, onActionResolved } = args
  const { messages, cards, submissions, appendComposerText } = args
  const clientRef = useRef({ sessionKey, client })
  useLayoutEffect(() => {
    clientRef.current = { sessionKey, client }
  }, [client, sessionKey])
  const latest = useRef({ messages, cards, submissions })
  useLayoutEffect(() => {
    latest.current = { messages, cards, submissions }
  }, [messages, cards, submissions])
  const active = useRef<Edit | null>(null)
  /** Save answered `changed`: the editor reopens on the newer text once the card shows it. */
  const reopen = useRef<{ scope: string; messageId: string; stale: string } | null>(null)
  const [shown, setShown] = useState<Edit | null>(null)
  const render = useCallback((edit: Edit | null) => {
    active.current = edit
    setShown(edit ? { ...edit } : null)
  }, [])
  const close = useCallback(() => {
    const edit = active.current
    render(null)
    edit?.lease.end()
  }, [render])
  /** The card left the queue under the editor: typing goes to the chat box, unless the card
   *  went out holding it, as after a Save whose answer was lost. */
  const gone = useCallback(
    (edit: Edit) => {
      const typed = queuedMessageWithEdit(edit.body, {
        text: queuedEditTextWithContext(edit.body, edit.text)
      })
      const desired =
        typed.ok && sessionId ? agentSessionSendBodyFingerprint(sessionId, typed.body) : null
      const sent =
        sessionId !== null &&
        queuedEditStanding(latest.current, sessionId, edit.messageId, desired) === 'sent'
      if (
        !sent &&
        edit.text.trim() !== '' &&
        edit.text !== queuedEditWords(edit.body) &&
        appendComposerText?.(edit.text)
      ) {
        onSendError('This message was already sent or removed. Your edit is in the chat box.')
      }
      if (isOpen(active, edit)) {
        close()
      }
    },
    [appendComposerText, close, onSendError, sessionId]
  )

  useEffect(() => {
    return () => {
      const edit = active.current
      active.current = null
      reopen.current = null
      setShown(null)
      edit?.lease.end()
    }
  }, [sessionKey, args.chatActive])

  const begin = useCallback(
    async (messageId: string): Promise<boolean> => {
      reopen.current = null
      if (active.current || !enabled || !client || !sessionId) {
        return false
      }
      const message = messages?.find((entry) => entry.messageId === messageId)
      const text = message ? queuedEditWords(message.body) : null
      if (!message || text === null) {
        return false
      }
      const fingerprint = agentSessionSendBodyFingerprint(sessionId, message.body)
      const edit: Edit = {
        scope: sessionKey,
        messageId,
        body: message.body,
        text,
        fingerprint,
        saving: false,
        lease: startMobileQueuedEditLease({
          getClient: () =>
            clientRef.current.sessionKey === sessionKey ? clientRef.current.client : client,
          sessionId,
          messageId,
          expectedBodyFingerprint: fingerprint
        })
      }
      render(edit)
      void edit.lease.acquired.then(
        (answer) => {
          if (!isOpen(active, edit) || edit.saving) {
            return
          }
          if (answer.status === 'gone') {
            gone(edit)
          } else if (answer.status === 'changed') {
            onSendError('This message changed while you were editing.')
          } else if (answer.status === 'not-editable') {
            onSendError("This message can't be edited.")
          }
        },
        () => undefined
      )
      return true
    },
    [client, enabled, gone, messages, onSendError, render, sessionId, sessionKey]
  )
  const change = useCallback(
    (text: string) => {
      const edit = active.current
      if (edit && !edit.saving) {
        edit.text = text
        render(edit)
      }
    },
    [render]
  )
  const save = useCallback(async (): Promise<boolean> => {
    const edit = active.current
    if (!edit || edit.saving || !sessionId) {
      return false
    }
    const text = queuedEditTextWithContext(edit.body, edit.text)
    if (!queuedMessageWithEdit(edit.body, { text }).ok) {
      return false
    }
    if (edit.text === queuedEditWords(edit.body)) {
      close()
      return true
    }
    edit.saving = true
    render(edit)
    const result = await mutate<AgentSessionQueuedMessageUpdateResult>(
      'agentSession.queuedMessageUpdate',
      'agentSession.queuedMessageUpdate',
      { messageId: edit.messageId, expectedBodyFingerprint: edit.fingerprint, text },
      () => isOpen(active, edit)
    )
    // A reply landing mid chat switch belongs to the chat being left.
    if (
      (!isOpen(active, edit) && !edit.leftWhileSaving) ||
      clientRef.current.sessionKey !== edit.scope
    ) {
      return false
    }
    if (result.status === 'accepted' && result.value.status === 'gone') {
      gone(edit)
      return false
    }
    if (edit.leftWhileSaving) {
      return false
    }
    edit.saving = false
    if (result.status === 'accepted') {
      if (result.value.status === 'updated' || result.value.status === 'unchanged') {
        close()
        onActionResolved?.()
        return true
      }
      // Someone else's edit landed first: the typing goes to the chat box, and the editor
      // opens again on the newer text.
      const typed = edit.text.trim() !== ''
      if (result.value.status === 'changed' && (!typed || appendComposerText?.(edit.text))) {
        onSendError(
          typed
            ? 'This message changed while you were editing. Your edit is in the chat box.'
            : 'This message changed while you were editing.'
        )
        reopen.current = { scope: edit.scope, messageId: edit.messageId, stale: edit.fingerprint }
        close()
        return false
      }
      onSendError(
        result.value.status === 'changed'
          ? 'This message changed while you were editing.'
          : "This message can't be edited."
      )
    }
    render(edit)
    return false
  }, [appendComposerText, close, gone, mutate, onActionResolved, onSendError, render, sessionId])

  useEffect(() => {
    const edit = active.current
    const listed = (messageId: string): boolean =>
      messages?.some((message) => message.messageId === messageId) === true &&
      cards.some((card) => card.messageId === messageId)
    if (edit && edit.scope === sessionKey && messages !== null && !listed(edit.messageId)) {
      if (edit.saving) {
        edit.leftWhileSaving = true
        close()
      } else {
        gone(edit)
      }
    }
    const pending = reopen.current
    if (!pending || active.current || messages === null || !sessionId) {
      return
    }
    const message = messages.find((entry) => entry.messageId === pending.messageId)
    if (pending.scope !== sessionKey || !message || !listed(pending.messageId)) {
      reopen.current = null
    } else if (agentSessionSendBodyFingerprint(sessionId, message.body) !== pending.stale) {
      void begin(pending.messageId)
    }
  }, [begin, cards, close, gone, messages, sessionId, sessionKey, shown])

  const editor: MobileQueuedMessageInlineEditor | undefined =
    shown?.scope === sessionKey
      ? {
          messageId: shown.messageId,
          text: shown.text,
          saving: shown.saving,
          canSave: queuedMessageWithEdit(shown.body, {
            text: queuedEditTextWithContext(shown.body, shown.text)
          }).ok,
          change,
          save,
          cancel: () => {
            if (!active.current?.saving) {
              close()
            }
          }
        }
      : undefined
  return { begin, editor }
}

function isOpen(active: { current: Edit | null }, edit: Edit): boolean {
  return active.current === edit
}
