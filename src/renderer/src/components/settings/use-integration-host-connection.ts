import { useCallback, useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import { defaultScopeHost } from '@/lib/default-creation-host'
import { getRuntimeTargetHostId } from '@/runtime/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'

export function useIntegrationHostConnection<Status>(
  target: RuntimeClientTarget | undefined,
  readStatus: (target: RuntimeClientTarget) => Promise<Status>
) {
  const environmentId = target?.kind === 'environment' ? target.environmentId : null
  const revision = useAppStore((state) => {
    const runtime = environmentId ? state.runtimeStatusByEnvironmentId?.get(environmentId) : null
    return `${runtime?.connectionGeneration ?? 0}:${runtime?.hostContactEpoch ?? 0}`
  })
  const [nonce, setNonce] = useState(0)
  const owner = target && `${getRuntimeTargetHostId(target)}:${revision}:${nonce}`
  const [state, setState] = useState<{ owner: string; status: Status | null } | null>(null)
  useEffect(() => {
    if (!target || !owner) {
      return
    }
    let stale = false
    void readStatus(target).then(
      (status) => {
        if (!stale) {
          setState({ owner, status })
        }
      },
      () => {
        if (!stale) {
          setState({ owner, status: null })
        }
      }
    )
    return () => {
      stale = true
    }
  }, [owner, readStatus, target])
  const refresh = useCallback(() => setNonce((value) => value + 1), [])
  const settled = state?.owner === owner ? state : null
  return {
    status: settled?.status ?? null,
    loading: !settled,
    failed: settled?.status === null,
    refresh
  }
}

export function isDefaultIntegrationHost(target: RuntimeClientTarget): boolean {
  return (
    getRuntimeTargetHostId(target) ===
    getRuntimeTargetHostId(defaultScopeHost(useAppStore.getState().settings))
  )
}
