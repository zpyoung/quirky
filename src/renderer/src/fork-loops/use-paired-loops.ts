import { useEffect, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { runtimeHostContactForEntry } from '../../../shared/runtime-host-contact'
import { LOOPS_CHANNELS } from '../../../shared/fork-loops/api'
import { LOOPS_RUNTIME_CAPABILITY } from '../../../shared/fork-loops/capability'
import type { LoopSnapshot } from '../../../shared/fork-loops/loop-types'

const INTERVAL_MS = 5000
const EMPTY_LISTS: ReadonlyMap<string, readonly LoopSnapshot[] | null> = new Map()

export function usePairedLoops(visible: boolean) {
  const hostIds = useAppStore(
    useShallow((state) =>
      state.runtimeEnvironments.flatMap(({ id }) => {
        const contact = runtimeHostContactForEntry(state.runtimeStatusByEnvironmentId.get(id))
        return contact.verdict === 'live' &&
          contact.status.capabilities?.includes(LOOPS_RUNTIME_CAPABILITY)
          ? [id]
          : []
      })
    )
  )
  const [lists, setLists] = useState(EMPTY_LISTS)

  useEffect(() => {
    if (!visible || hostIds.length === 0) {
      return
    }
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = async (): Promise<void> => {
      const results = await Promise.allSettled(
        hostIds.map((environmentId) =>
          callRuntimeRpc<LoopSnapshot[]>(
            { kind: 'environment', environmentId },
            LOOPS_CHANNELS.list,
            {},
            {
              signal: controller.signal,
              timeoutMs: INTERVAL_MS,
              reuseRecentCompatibilityFailure: true
            }
          )
        )
      )
      if (controller.signal.aborted) {
        return
      }
      const next = new Map<string, readonly LoopSnapshot[] | null>()
      for (const [index, result] of results.entries()) {
        const hostId = hostIds[index]
        if (hostId) {
          next.set(hostId, result.status === 'fulfilled' ? result.value : null)
        }
      }
      setLists(next)
      timer = setTimeout(() => void refresh(), INTERVAL_MS)
    }
    void refresh()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [hostIds, visible])

  return { hostIds, lists }
}
