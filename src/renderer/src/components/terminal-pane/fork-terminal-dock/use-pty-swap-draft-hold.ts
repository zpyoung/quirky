import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft
} from '../../native-chat/native-chat-composer-draft-store'

function hasDraft(paneKey: string): boolean {
  const draft = readNativeChatComposerDraft(paneKey)
  return draft.text.trim() !== '' || draft.images.length > 0
}

/**
 * Holds the first send of a dock draft written before the pane's PTY was swapped for another, by
 * any path: a rebind, a handle rotation, or a remount that inferred a replacement. The new PTY may
 * run a bare shell rather than the agent the message was written for. Nothing typed is dropped:
 * the draft stays, and the next send goes out. A draft started or emptied after the swap is not held.
 *
 * Returns the submit-time check: true when this send is the held one.
 */
export function usePtySwapDraftHold(paneKey: string, targetPtyId: string | null): () => boolean {
  const bound = useRef({ paneKey, ptyId: targetPtyId })
  const held = useRef(false)

  useLayoutEffect(() => {
    const previous = bound.current
    if (previous.paneKey !== paneKey) {
      bound.current = { paneKey, ptyId: targetPtyId }
      held.current = false
      return
    }
    if (targetPtyId === null) {
      return
    }
    if (previous.ptyId !== null && previous.ptyId !== targetPtyId && hasDraft(paneKey)) {
      held.current = true
    }
    bound.current = { paneKey, ptyId: targetPtyId }
  }, [paneKey, targetPtyId])

  useEffect(
    () =>
      subscribeToNativeChatComposerDraft(paneKey, () => {
        if (!hasDraft(paneKey)) {
          held.current = false
        }
      }),
    [paneKey]
  )

  return useCallback(() => {
    if (!held.current) {
      return false
    }
    held.current = false
    toast.info(
      translate(
        'terminal.dockDraftHeldAfterPtySwap',
        'This terminal was replaced after you wrote the message, so it was not sent. Check what is running there, then send it again.'
      ),
      { id: `terminal-dock-draft-held:${paneKey}` }
    )
    return true
  }, [paneKey])
}
