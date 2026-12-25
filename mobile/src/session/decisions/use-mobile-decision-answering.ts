import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import {
  viewAnswering,
  type ViewAnswering,
  type ViewAnswerSource
} from '../../../../src/shared/view-spec/view-answering'
import {
  readViewReplyProgress,
  settleViewReply,
  subscribeViewReplyProgress
} from '../../../../src/shared/view-spec/view-reply-progress'
import type { ViewSpec } from '../../../../src/shared/view-spec/view-spec-types'
import { structuredSessionOperationId } from '../structured-session-operation-id'

/** Answering one drawn decision, kept current with what this phone holds for it. */
export function useMobileDecisionAnswering(
  spec: ViewSpec,
  source: ViewAnswerSource
): ViewAnswering {
  const { replyKey, standing } = source
  const subscribe = useCallback(
    (listener: () => void) => subscribeViewReplyProgress(replyKey, listener),
    [replyKey]
  )
  const read = () => readViewReplyProgress(replyKey)
  const progress = useSyncExternalStore(subscribe, read, read)
  useEffect(() => {
    if (standing !== null) {
      settleViewReply(replyKey, standing)
    }
  }, [progress, replyKey, standing])
  return useMemo(
    () => viewAnswering({ spec, source, progress, newOperationId: structuredSessionOperationId }),
    [progress, source, spec]
  )
}
