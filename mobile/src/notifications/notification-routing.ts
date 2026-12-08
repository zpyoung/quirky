import { parseExecutionHostId } from '../../../src/shared/execution-host'
import type { HostStackRouteTarget } from '../navigation/host-stack-navigation'
import { mobileSessionRouteTarget } from '../session/mobile-session-route'
import type { HostCredentialStatus } from '../transport/types'

export type NotificationNavigationOptions = {
  knownHostIds?: ReadonlySet<string>
  credentialStatusByHostId?: ReadonlyMap<string, HostCredentialStatus>
  /** Hosts that advertise `workstream-liaison.v1`, whose workstream dashboard a notice may open. */
  liaisonCapableHostIds?: ReadonlySet<string>
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

/** Where a tap should land. `sessionTarget` is null for a host-only notification, whose
 *  `/h/<id>` push is shallow enough to need no host-stack coordination. */
export type NotificationNavigationTarget = Readonly<{
  hostId: string
  sessionTarget: HostStackRouteTarget | null
  /** A blocking Needs you item the push is about; the tap opens the Needs you tab scrolled to it. */
  needsYouItemId?: string
  credentialRecovery?: 'retry' | 're-pair'
}>

export function notificationCredentialRecoveryRoute(
  target: NotificationNavigationTarget
): '/' | '/pair-scan' | null {
  if (target.credentialRecovery === 're-pair') {
    return '/pair-scan'
  }
  return target.credentialRecovery === 'retry' ? '/' : null
}

/**
 * Route data with the Needs you item the push names. A gateway push's route data is rebuilt from
 * a fixed set of fields, so the item id is read from the raw push data (flat for FCM, under
 * `quirky` for APNs) and added back; route data that names no host stays unrouted.
 */
export function withNeedsYouItemId(routeData: unknown, pushData: unknown): unknown {
  if (typeof routeData !== 'object' || routeData === null || typeof pushData !== 'object') {
    return routeData
  }
  const nested = pushData !== null && 'quirky' in pushData ? pushData.quirky : null
  const source = typeof nested === 'object' && nested !== null ? nested : pushData
  const needsYouItemId =
    source !== null && 'needsYouItemId' in source ? readNonEmptyString(source.needsYouItemId) : null
  return needsYouItemId === null ? routeData : { ...routeData, needsYouItemId }
}

export function getNotificationNavigationTarget(
  data: unknown,
  options: NotificationNavigationOptions = {}
): NotificationNavigationTarget | null {
  if (!data || typeof data !== 'object') {
    return null
  }

  const record = data as Record<string, unknown>
  const hostId = readNonEmptyString(record.hostId)
  if (!hostId) {
    return null
  }
  if (options.knownHostIds && !options.knownHostIds.has(hostId)) {
    return null
  }

  const worktreeId = readNonEmptyString(record.worktreeId)
  // Only a server the desktop relays to; anything else opens the desktop's own workspace, as before.
  const executionHost = parseExecutionHostId(readNonEmptyString(record.executionHost))
  const credentialStatus = options.credentialStatusByHostId?.get(hostId)
  const workstreamId = readNonEmptyString(record.workstreamId)
  const needsYouItemId = readNonEmptyString(record.needsYouItemId)
  const dashboardTarget: HostStackRouteTarget | null =
    workstreamId && options.liaisonCapableHostIds?.has(hostId)
      ? { name: '[hostId]/workstream/[workstreamId]', params: { hostId, workstreamId } }
      : null
  return {
    hostId,
    sessionTarget:
      dashboardTarget ??
      (worktreeId
        ? mobileSessionRouteTarget({
            hostId,
            worktreeId,
            paneKey: readNonEmptyString(record.paneKey) ?? undefined,
            ...(executionHost?.kind === 'runtime' ? { executionHost: executionHost.id } : {})
          })
        : null),
    ...(needsYouItemId ? { needsYouItemId } : {}),
    ...(credentialStatus === 'missing'
      ? { credentialRecovery: 're-pair' as const }
      : credentialStatus === 'temporarily-unavailable'
        ? { credentialRecovery: 'retry' as const }
        : {})
  }
}
