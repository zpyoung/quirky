import { useCallback, useEffect, useState } from 'react'
import {
  readNativeChatComposerDraft,
  structuredAgentSessionDraftScopeKey,
  subscribeToNativeChatComposerDraft
} from '@/components/native-chat/native-chat-composer-draft-store'
import { createWorkflowCommandHold } from '../../../../../shared/plugins/workflow-command-hold'
import type { ComposerSubmit, ComposerSubmitResult } from '../composer/composer-types'

export type WorkflowCommandHold = {
  /** The chat cannot tell yet whether `text` starts a workflow, or cannot start it yet. */
  waitsFor: (text: string) => boolean
  track: (send: ComposerSubmit | null, sendAsText?: ComposerSubmit) => void
  hold: ComposerSubmit
  /** Leaves the held command in its draft; absent while none is held. */
  cancel?: () => void
}

/** Lives with the chat, not its composer, which mounts again once the chat's history loads. */
export function useWorkflowCommandHold(
  waitsFor: (text: string) => boolean,
  sessionId: string
): WorkflowCommandHold {
  const [text, setText] = useState<string | null>(null)
  const [held] = useState(() =>
    createWorkflowCommandHold<Parameters<ComposerSubmit>, ComposerSubmitResult>((args) =>
      setText(args && args[0])
    )
  )
  const due = text !== null && !waitsFor(text)
  useEffect(() => {
    if (due) {
      held.release(true)
    }
  }, [held, due])
  useEffect(() => () => held.release(false), [held, sessionId])
  // The person changed their mind: a send made after this must not be followed by the old command.
  useEffect(() => {
    if (text === null) {
      return
    }
    const scope = structuredAgentSessionDraftScopeKey(sessionId)
    const draft = readNativeChatComposerDraft(scope).text
    return subscribeToNativeChatComposerDraft(scope, () => {
      if (readNativeChatComposerDraft(scope).text !== draft) {
        held.release(false)
      }
    })
  }, [held, sessionId, text])
  const cancel = useCallback(() => held.release(false), [held])
  return {
    waitsFor,
    track: held.track,
    hold: held.hold,
    ...(text === null ? {} : { cancel })
  }
}

/** `send`, with a `/` message kept back while the chat's hold waits for it. After the bound it goes
 *  out through `sendAsText`. */
export function useHeldWorkflowCommands(
  hold: WorkflowCommandHold | undefined,
  send: ComposerSubmit,
  sendAsText: ComposerSubmit
): ComposerSubmit {
  const track = hold?.track
  useEffect(() => {
    track?.(send, sendAsText)
    return () => track?.(null)
  }, [track, send, sendAsText])
  return (text, attachments, options) =>
    hold && attachments.length === 0 && text.startsWith('/') && hold.waitsFor(text)
      ? hold.hold(text, attachments, options)
      : send(text, attachments, options)
}
