import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import {
  agentSessionRewindFields,
  isAgentSessionRewindTarget,
  type AgentSessionRewindResult
} from '../../../src/shared/agent-session-rewind'
import { readAgentJournalTurn } from '../../../src/shared/agent-session-turn-record'
import { parseScreenContextEnvelope } from '../../../src/shared/avatar/avatar-envelopes'
import { appendReturnedDraftText } from '../../../src/shared/returned-draft-text'
import type { StructuredAgentSessionState } from '../../../src/shared/structured-agent-session-reducer'
import { editMobileNativeChatDraft } from './mobile-native-chat-draft-store'
import { readMobileNativeChatItem } from './mobile-native-chat-item-read'
import type { MobileNativeChatVisualSource } from './mobile-native-chat-visual-read'
import { nativeChatTextWithFileReferences } from './mobile-native-chat-file-attachment'
import type { MobileStructuredAgentMutate } from './use-mobile-structured-agent-mutation'

const CATCH_UP_TIMEOUT_MS = 120_000

export type MobileChatRewind = {
  targets: ReadonlySet<string>
  unavailable: string | null
  run: (itemId: string) => Promise<void>
}

function rewindTargets(items: readonly AgentJournalRenderItem[]): Set<string> {
  const openers = new Map<string, string>()
  for (const item of items) {
    const opener = readAgentJournalTurn(item.body)?.userItemId
    if (opener) {
      openers.set(item.itemId, opener)
    }
  }
  const targets = new Set<string>()
  for (const item of items) {
    if (isAgentSessionRewindTarget(item, (id) => openers.get(id))) {
      targets.add(item.itemId)
    }
  }
  return targets
}

function rewindDraft(item: AgentJournalRenderItem): string | null {
  if (item.body.kind !== 'message') {
    return null
  }
  const text: string[] = []
  const files: { path: string }[] = []
  for (const block of item.body.blocks) {
    if (block.type === 'text') {
      text.push(block.text)
    } else if (block.type === 'image-ref') {
      if (!block.path) {
        return null
      }
      files.push({ path: block.path })
    }
  }
  return nativeChatTextWithFileReferences(parseScreenContextEnvelope(text.join('\n\n')).rest, files)
}

export function useMobileChatRewind(input: {
  draftKey: string | null
  sessionKey: string
  supported: boolean | null
  connected: boolean
  busy: boolean
  state: StructuredAgentSessionState
  items: readonly AgentJournalRenderItem[]
  itemSource?: MobileNativeChatVisualSource
  mutate: MobileStructuredAgentMutate
  refresh: () => void
  reportError: (message: string) => void
  onAccepted?: () => void
}): { action?: MobileChatRewind; blocksSend: () => boolean } {
  const { draftKey, sessionKey, items, supported, connected, busy, state } = input
  const targets = useMemo(
    () => (draftKey ? rewindTargets(items) : new Set<string>()),
    [draftKey, items]
  )
  const latest = useRef(input)
  useLayoutEffect(() => {
    latest.current = input
  }, [input])
  const flight = useRef<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [reset, setReset] = useState<{ key: string; epoch: string; sequence?: number } | null>(null)
  const awaitingReset =
    reset !== null &&
    reset.key === sessionKey &&
    reset.epoch === state.epoch &&
    (reset.sequence === undefined || (state.cursor?.sequence ?? 0) < reset.sequence)
  useEffect(() => {
    if (!awaitingReset) {
      return
    }
    const timer = setTimeout(() => setReset(null), CATCH_UP_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [awaitingReset])
  const blocksSend = useCallback(
    () => flight.current === sessionKey || awaitingReset,
    [awaitingReset, sessionKey]
  )
  const unavailable =
    supported === false
      ? 'Update the host to rewind chats from your phone.'
      : pending === sessionKey || awaitingReset || busy
        ? 'Wait for the current chat action to finish.'
        : !supported ||
            !connected ||
            !state.epoch ||
            state.fence === null ||
            state.status !== 'ready'
          ? 'Rewind is not ready yet.'
          : null
  const action: MobileChatRewind | undefined = draftKey
    ? {
        targets,
        unavailable,
        run: async (itemId) => {
          const captured = latest.current
          const epoch = state.epoch
          const target = items.find((item) => item.itemId === itemId)
          if (
            unavailable ||
            !epoch ||
            !target ||
            !targets.has(itemId) ||
            flight.current !== null ||
            captured.sessionKey !== sessionKey ||
            captured.draftKey !== draftKey ||
            !captured.connected ||
            !captured.supported ||
            captured.busy ||
            captured.state.epoch !== epoch ||
            captured.state.fence !== state.fence ||
            captured.state.cursor?.sequence !== state.cursor?.sequence
          ) {
            if (captured.draftKey === draftKey) {
              captured.reportError('The chat changed. Open the message actions and try again.')
            }
            return
          }
          flight.current = sessionKey
          setPending(sessionKey)
          const stillHere = () => latest.current.sessionKey === sessionKey
          const stillMatches = () =>
            stillHere() &&
            latest.current.connected &&
            latest.current.supported &&
            !latest.current.busy &&
            latest.current.state.epoch === epoch &&
            latest.current.state.fence === state.fence &&
            latest.current.state.cursor?.sequence === state.cursor?.sequence
          try {
            const whole = target.shortened
              ? captured.itemSource
                ? await readMobileNativeChatItem(captured.itemSource, itemId).catch(() => null)
                : null
              : target
            if (whole?.itemId !== itemId || whole.revision !== target.revision || whole.shortened) {
              if (stillHere()) {
                captured.reportError(
                  'The full message could not be read. The chat was not rewound.'
                )
              }
              return
            }
            if (!stillMatches()) {
              if (stillHere()) {
                captured.reportError('The chat changed. Open the message actions and try again.')
              }
              return
            }
            const text = rewindDraft(whole)
            if (text === null) {
              captured.reportError(
                'This phone cannot restore the whole draft. Rewind from the computer running this chat.'
              )
              return
            }
            const result = await captured.mutate<AgentSessionRewindResult>(
              'agentSession.rewind',
              'agentSession.rewind',
              agentSessionRewindFields({ itemId, expectedEpoch: epoch }),
              stillHere
            )
            if (result.status === 'rejected') {
              return
            }
            // Keep the prompt in its original draft even if the phone changed tabs while waiting.
            editMobileNativeChatDraft(draftKey, (draft) => appendReturnedDraftText(draft, text))
            if (!stillHere()) {
              return
            }
            if (result.status === 'accepted') {
              setReset({
                key: sessionKey,
                epoch,
                ...(result.value.sequence === undefined ? {} : { sequence: result.value.sequence })
              })
              captured.onAccepted?.()
            } else {
              captured.reportError(
                'Rewind could not be confirmed. The message is back in your draft.'
              )
            }
            captured.refresh()
          } finally {
            flight.current = null
            setPending(null)
          }
        }
      }
    : undefined
  return { ...(action ? { action } : {}), blocksSend }
}
