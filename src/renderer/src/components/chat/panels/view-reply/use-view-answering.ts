import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { structuredSessionOperationId } from '@/components/native-chat/structured-agent-session-operation-id'
import {
  viewAnswering,
  type ViewAnswering,
  type ViewAnswerSource
} from '../../../../../../shared/view-spec/view-answering'
import {
  NO_VIEW_REPLY_PROGRESS,
  readViewReplyProgress,
  settleViewReply,
  subscribeViewReplyProgress
} from '../../../../../../shared/view-spec/view-reply-progress'
import type { ViewSpec } from '../../../../../../shared/view-spec/view-spec-types'

/** The attributes of an inert control: a held one keeps the focus that a disabled one would lose. */
export function inertControlProps(controls: ViewAnswering['controls']): {
  disabled?: true
  'aria-disabled'?: true
} {
  switch (controls) {
    case 'live':
      return {}
    case 'held':
      return { 'aria-disabled': true }
    case 'off':
      return { disabled: true }
  }
}

/** Answering one drawn view, kept current with what this window holds for it. */
export function useViewAnswering(
  spec: ViewSpec,
  source: ViewAnswerSource | undefined
): ViewAnswering {
  const key = source?.replyKey ?? null
  const standing = source?.standing ?? null
  const subscribe = useCallback(
    (listener: () => void) => (key === null ? () => {} : subscribeViewReplyProgress(key, listener)),
    [key]
  )
  const progress = useSyncExternalStore(subscribe, () =>
    key === null ? NO_VIEW_REPLY_PROGRESS : readViewReplyProgress(key)
  )
  useEffect(() => {
    if (key !== null && standing !== null) {
      settleViewReply(key, standing)
    }
  }, [key, progress, standing])
  return useMemo(
    () => viewAnswering({ spec, source, progress, newOperationId: structuredSessionOperationId }),
    [progress, source, spec]
  )
}
