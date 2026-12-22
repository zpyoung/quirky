import { act } from 'react-test-renderer'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { mountHookAsync } from '../test-support/mounted-react'
import { useMobileNativeChatDrafts } from './use-mobile-native-chat-drafts'

type DraftArgs = Parameters<typeof useMobileNativeChatDrafts>[0]
type Origin = NonNullable<
  ReturnType<ReturnType<typeof useMobileNativeChatDrafts>['captureSendOrigin']>
>

function textMessage(
  role: 'user' | 'assistant',
  id: string,
  text: string,
  timestamp: number | null
): NativeChatMessage {
  return { id, role, blocks: [{ type: 'text', text }], timestamp, source: 'transcript' }
}

export const userTurn = (id: string, text: string, timestamp: number | null = null) =>
  textMessage('user', id, text, timestamp)

export const assistantTurn = (id: string, text: string, timestamp: number | null = null) =>
  textMessage('assistant', id, text, timestamp)

/** Each render states its whole scope; what it omits falls back to a settled, empty tab `a`. */
function draftArgs({
  tabId = 'a',
  sessionId = `session-${tabId}`,
  messages = [],
  transcriptLoading = false,
  transcriptSettled = !transcriptLoading,
  ...rest
}: Partial<DraftArgs>): DraftArgs {
  return {
    ...rest,
    hostId: 'host',
    worktreeId: 'worktree',
    tabId,
    sessionId,
    messages,
    transcriptLoading,
    transcriptSettled
  }
}

export async function mountDrafts(initial: Partial<DraftArgs> = {}) {
  const hook = await mountHookAsync(useMobileNativeChatDrafts, draftArgs(initial))
  const capture = (text: string): Origin => {
    const origin = hook.current.captureSendOrigin(text)
    if (!origin) {
      throw new Error('No send origin for this scope')
    }
    return origin
  }
  return {
    get state() {
      return hook.current
    },
    capture,
    show: (props: Partial<DraftArgs>) => hook.rerenderAsync(draftArgs(props)),
    unmount: () => hook.unmount(),
    type: (text: string) => act(() => hook.current.setComposerText(text)),
    accept: (origin: Origin, text: string, images?: string[]) =>
      act(() => hook.current.acceptSend(origin, text, images)),
    clear: (origin: Origin, text: string) =>
      act(() => hook.current.clearDraftForSend(origin, text)),
    restore: (origin: Origin, text: string) =>
      act(() => hook.current.restoreRejectedDraft(origin, text)),
    hold: (origin: Origin, text: string, onUnconfirmed: () => void) =>
      act(() => hook.current.holdUnconfirmedSend(origin, text, onUnconfirmed)),
    /** Accepts each text as a composer send, in order, before any echo lands. */
    send: (...texts: string[]) =>
      act(() => {
        for (const text of texts) {
          hook.current.acceptSend(capture(text), text)
        }
      }),
    pendingTexts: () => hook.current.pending.map((pending) => pending.text),
    pendingImages: () => hook.current.pending.map((pending) => pending.images)
  }
}
