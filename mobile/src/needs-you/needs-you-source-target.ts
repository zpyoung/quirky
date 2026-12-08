import type { InboxItem } from '../../../src/shared/avatar/avatar-types'
import { parseExecutionHostId, type ExecutionHostId } from '../../../src/shared/execution-host'

/** The workspace an item came from, as the session screen is opened on it. */
export type NeedsYouSourceTarget = {
  hostId: string
  worktreeId: string
  paneKey?: string
  /** The server a `runtime:` workspace runs on; absent for the paired desktop's own workspaces. */
  executionHost?: ExecutionHostId
}

/** Where Go to leads for this item, or null when it names no workspace. */
export function needsYouSourceTarget(row: {
  hostId: string
  item: Pick<InboxItem, 'hostId' | 'origin' | 'source'>
}): NeedsYouSourceTarget | null {
  const { item } = row
  const worktreeId = item.origin?.worktreeId ?? item.source.worktreeId
  if (!worktreeId) {
    return null
  }
  const executionHost = parseExecutionHostId(item.hostId)
  const paneKey = item.origin?.paneKey
  return {
    hostId: row.hostId,
    worktreeId,
    ...(paneKey ? { paneKey } : {}),
    ...(executionHost?.kind === 'runtime' ? { executionHost: executionHost.id } : {})
  }
}

/** The session screen's path, for a screen that opens routes by string. */
export function needsYouSourceHref(target: NeedsYouSourceTarget): string {
  const query = [
    ...(target.paneKey ? [`paneKey=${encodeURIComponent(target.paneKey)}`] : []),
    ...(target.executionHost ? [`executionHost=${encodeURIComponent(target.executionHost)}`] : [])
  ]
  const suffix = query.length > 0 ? `?${query.join('&')}` : ''
  return `/h/${encodeURIComponent(target.hostId)}/session/${encodeURIComponent(target.worktreeId)}${suffix}`
}
