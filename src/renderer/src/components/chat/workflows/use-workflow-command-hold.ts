import { useEffect, useMemo, useState } from 'react'
import { createWorkflowCommandHold } from '../../../../../shared/plugins/workflow-command-hold'
import type { ComposerSubmit, ComposerSubmitResult } from '../composer/composer-types'

export type WorkflowCommandHold = {
  /** The chat does not know its workflows yet, or cannot start one yet. */
  pending: boolean
  track: (send: ComposerSubmit | null) => void
  hold: ComposerSubmit
}

/** Lives with the chat, not its composer, which mounts again once the chat's history loads. */
export function useWorkflowCommandHold(pending: boolean, sessionId: string): WorkflowCommandHold {
  const [held] = useState(() =>
    createWorkflowCommandHold<Parameters<ComposerSubmit>, ComposerSubmitResult>()
  )
  useEffect(() => {
    if (!pending) {
      held.release(true)
    }
  }, [held, pending])
  useEffect(() => () => held.release(false), [held, sessionId])
  return useMemo(() => ({ pending, track: held.track, hold: held.hold }), [held, pending])
}

/** `send`, with a `/` message kept back while the chat's hold is pending. */
export function useHeldWorkflowCommands(
  hold: WorkflowCommandHold | undefined,
  send: ComposerSubmit
): ComposerSubmit {
  const track = hold?.track
  useEffect(() => {
    track?.(send)
    return () => track?.(null)
  }, [track, send])
  return (text, attachments, options) =>
    hold?.pending && attachments.length === 0 && text.startsWith('/')
      ? hold.hold(text, attachments, options)
      : send(text, attachments, options)
}
