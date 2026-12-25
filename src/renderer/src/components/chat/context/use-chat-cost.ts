import { useCallback, useEffect, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/runtime-rpc-error-code'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { TRACE_COST_METHOD, type TraceCostAnswer } from '../../../../../shared/trace-cost'

type ChatCost = TraceCostAnswer | { status: 'older-host' } | { status: 'failed' }

/** What a chat's host can say about its cost, read again whenever `turn` changes. */
export function useChatCost(
  target: RuntimeClientTarget,
  sessionId: string,
  turn: string
): { cost: ChatCost | null; reload: () => void } {
  const [cost, setCost] = useState<ChatCost | null>(null)
  const [reads, setReads] = useState(0)
  useEffect(() => {
    const read = new AbortController()
    const show = (next: ChatCost) => {
      if (!read.signal.aborted) {
        setCost(next)
      }
    }
    void callRuntimeRpc<TraceCostAnswer>(
      target,
      TRACE_COST_METHOD,
      { session: sessionId },
      { signal: read.signal }
    )
      .then(show)
      .catch((error: unknown) =>
        show({
          status: hasRuntimeRpcErrorCode(error, 'method_not_found') ? 'older-host' : 'failed'
        })
      )
    return () => read.abort()
  }, [reads, sessionId, target, turn])
  return { cost, reload: useCallback(() => setReads((count) => count + 1), []) }
}
