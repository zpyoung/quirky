import type { InboxItem } from '../../../src/shared/avatar/avatar-types'
import { parseExecutionHostId, type ExecutionHostId } from '../../../src/shared/execution-host'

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

export function needsYouSourceTarget(
  row: { hostId: string; item: Pick<InboxItem, 'id' | 'kind' | 'hostId' | 'origin' | 'source'> },
  allowItemFallback = false
): NeedsYouSourceTarget | null {
  const { hostId, item } = row
  if (
    (item.kind === 'workstream-decision' || item.kind === 'workstream-escalation') &&
    item.source.workstreamId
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
