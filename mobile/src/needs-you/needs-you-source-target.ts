import type { InboxItem } from '../../../src/shared/avatar/avatar-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../src/shared/execution-host'

/** The owning screen for an item; a watcher without a workspace opens its own Needs you row. */
export type NeedsYouSourceTarget =
  | {
      kind: 'workspace'
      hostId: string
      worktreeId: string
      paneKey?: string
      executionHost?: ExecutionHostId
    }
  | { kind: 'workstream'; hostId: string; workstreamId: string; name?: string }
  | { kind: 'item'; hostId: string; itemId: string }

/** Kinds whose answer only the owning host takes, so the phone can at most open them there. */
const SOURCE_ANSWERED_KINDS: ReadonlySet<InboxItem['kind']> = new Set([
  'workstream-decision',
  'workstream-escalation',
  'heimdall-approval',
  'heimdall-escalation'
])

/**
 * An item mirrored from another paired owner names a workstream or watcher that this phone's host
 * does not hold, so opening it by id there could land on a different item with the same id.
 */
function livesOnPairedHost(item: Pick<InboxItem, 'hostId'>): boolean {
  return item.hostId === LOCAL_EXECUTION_HOST_ID
}

export const SOURCE_UNAVAILABLE_HINT =
  "This phone can't open it from here. Open it on the host it came from."

/** True when the item can only be opened on its source and this phone has no route that proves it. */
export function needsYouSourceUnavailable(
  row: { hostId: string; item: Pick<InboxItem, 'id' | 'kind' | 'hostId' | 'origin' | 'source'> },
  allowItemFallback = false
): boolean {
  return (
    SOURCE_ANSWERED_KINDS.has(row.item.kind) &&
    needsYouSourceTarget(row, allowItemFallback) === null
  )
}

export function needsYouSourceTarget(
  row: { hostId: string; item: Pick<InboxItem, 'id' | 'kind' | 'hostId' | 'origin' | 'source'> },
  allowItemFallback = false
): NeedsYouSourceTarget | null {
  const { hostId, item } = row
  if (
    (item.kind === 'workstream-decision' || item.kind === 'workstream-escalation') &&
    item.source.workstreamId &&
    livesOnPairedHost(item)
  ) {
    const name = item.origin?.workstreamLabel
    return {
      kind: 'workstream',
      hostId,
      workstreamId: item.source.workstreamId,
      ...(name ? { name } : {})
    }
  }
  const worktreeId = item.origin?.worktreeId ?? item.source.worktreeId
  if (!worktreeId) {
    return allowItemFallback &&
      livesOnPairedHost(item) &&
      (item.kind === 'heimdall-approval' || item.kind === 'heimdall-escalation')
      ? { kind: 'item', hostId, itemId: item.id }
      : null
  }
  const executionHost = parseExecutionHostId(item.hostId)
  const paneKey = item.origin?.paneKey
  return {
    kind: 'workspace',
    hostId,
    worktreeId,
    ...(paneKey ? { paneKey } : {}),
    ...(executionHost?.kind === 'runtime' ? { executionHost: executionHost.id } : {})
  }
}

/** The session screen's path, for a screen that opens routes by string. */
export function needsYouSourceHref(target: NeedsYouSourceTarget): string {
  const host = encodeURIComponent(target.hostId)
  if (target.kind === 'item') {
    return `/needs-you?hostId=${host}&itemId=${encodeURIComponent(target.itemId)}`
  }
  if (target.kind === 'workstream') {
    const name = target.name === undefined ? '' : `?name=${encodeURIComponent(target.name)}`
    return `/h/${host}/workstream/${encodeURIComponent(target.workstreamId)}${name}`
  }
  const query = [
    ...(target.paneKey ? [`paneKey=${encodeURIComponent(target.paneKey)}`] : []),
    ...(target.executionHost ? [`executionHost=${encodeURIComponent(target.executionHost)}`] : [])
  ]
  const suffix = query.length > 0 ? `?${query.join('&')}` : ''
  return `/h/${host}/session/${encodeURIComponent(target.worktreeId)}${suffix}`
}
