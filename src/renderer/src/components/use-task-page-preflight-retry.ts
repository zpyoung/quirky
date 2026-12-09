import { useEffect, useEffectEvent } from 'react'
import { installWindowVisibilityTimeoutPoller } from '@/lib/window-visibility-timeout-poller'
import { parseExecutionHostId } from '../../../shared/execution-host'
import type { TaskSourceHostAvailability } from '@/components/task-source-context-summary'

const RETRY_MS = 30_000

/**
 * Re-asks the hosts whose gh/glab was missing while Tasks is visible, so a CLI installed after the
 * first check is picked up without restarting. Runtime hosts are retried passively, one per host.
 */
export function useTaskPagePreflightRetry(
  availability: readonly TaskSourceHostAvailability[],
  runtimeHostIds: readonly TaskSourceHostAvailability['hostId'][],
  desktopPreflightPending: boolean,
  refreshDesktop: () => Promise<void>,
  refreshRuntime: (hostId: `runtime:${string}`) => Promise<void>
): void {
  const activeRuntimeHosts = new Set(runtimeHostIds)
  const missingRuntimeHosts = new Set<`runtime:${string}`>()
  let missingDesktopCli = false
  for (const { hostId, reason } of availability) {
    if (reason !== 'unavailable-source-tool') {
      continue
    }
    const host = parseExecutionHostId(hostId)
    if (host?.kind === 'local') {
      missingDesktopCli = true
    } else if (host?.kind === 'runtime' && activeRuntimeHosts.has(host.id)) {
      missingRuntimeHosts.add(host.id)
    }
  }
  const retryDesktop = missingDesktopCli && !desktopPreflightPending
  const shouldRetry = retryDesktop || missingRuntimeHosts.size > 0
  const retry = useEffectEvent(async () => {
    const pending = [...missingRuntimeHosts].map(refreshRuntime)
    if (retryDesktop) {
      pending.push(refreshDesktop())
    }
    await Promise.all(pending)
  })
  useEffect(() => {
    if (!shouldRetry) {
      return
    }
    // the poller runs once on install; the first check already ran, so give its host cache time to expire
    let installing = true
    const stop = installWindowVisibilityTimeoutPoller({
      run: () => (installing ? undefined : retry()),
      getDelayMs: () => RETRY_MS,
      cooldownMs: RETRY_MS
    })
    installing = false
    return stop
  }, [shouldRetry])
}
