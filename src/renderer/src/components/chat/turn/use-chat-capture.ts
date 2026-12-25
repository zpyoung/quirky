import { useMemo } from 'react'
import { useWorkspaceCaptureReviewers, type CaptureReviewer } from '@/lib/plugin-capture-offer'
import { executionHostIdForStructuredTarget } from '@/runtime/structured-agent-session-owner'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host'
import type { CaptureOffer, ChatPart } from '../../../../../shared/plugins/capture-draft'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'

export type ChatCapture = {
  reviewers: readonly CaptureReviewer[]
  /** `title` names the part. Without one the chat's own name is used, never its text. */
  offerOf: (part: ChatPart, text: string, title?: string) => CaptureOffer
}

/** Saving a part of this chat, or undefined where no plugin can take it. */
export function useChatCapture({
  sessionId,
  target,
  worktreeId,
  chatName
}: {
  sessionId: string
  target: RuntimeClientTarget
  worktreeId: string | null | undefined
  chatName: string | undefined
}): ChatCapture | undefined {
  const local = executionHostIdForStructuredTarget(target) === LOCAL_EXECUTION_HOST_ID
  const reviewers = useWorkspaceCaptureReviewers(local ? worktreeId : null)
  return useMemo(
    () =>
      reviewers.length === 0
        ? undefined
        : {
            reviewers,
            offerOf: (part, text, title) => ({
              title: title ?? chatName ?? '',
              source: { kind: 'chat', sessionId, part },
              text
            })
          },
    [chatName, reviewers, sessionId]
  )
}

/** What the user selected inside `row`, or an empty string when they selected nothing there. */
export function selectedTextIn(row: Element | null): string {
  const selection = window.getSelection()
  return selection &&
    !selection.isCollapsed &&
    row?.contains(selection.anchorNode) &&
    row.contains(selection.focusNode)
    ? selection.toString().trim()
    : ''
}
