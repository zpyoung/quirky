import { setCachedWorktrees } from '../cache/worktree-cache'
import { saveScreenSnapshot } from '../cache/screen-snapshot'
import { WORKSPACE_SNAPSHOT_KEY } from '../cache/workspace-snapshot'
import { HOME_WORKTREE_INFO_KEY } from '../cache/home-screen-snapshot'
import type { RpcClient } from '../transport/rpc-client'
import { isLogicalClientCutoverError } from '../transport/stable-logical-rpc-client'
import { markHomeWorktreeCatalogUnavailable, type HostWorktreeInfo } from './home-worktree-info'
import { pickResumeWorktree } from './resume-worktree'
import { isWorktreeActive, type Worktree } from './workspace-list-sections'
import { WorktreeCatalogSnapshotClient } from './worktree-catalog-snapshot-client'

// Why: a relay↔direct cutover rejects in-flight reads without ever leaving 'connected', so the
// connect gate never re-arms. Re-issue on the replacement session; cap it so a migration loop
// can't spin. See runtime-capability-probe.ts for the same hazard on status.get.
const CUTOVER_RETRY_LIMIT = 2

type HomeCatalogState = {
  snapshots: WorktreeCatalogSnapshotClient
  inFlight: Promise<Worktree[] | null> | null
  trailing: Promise<Worktree[] | null> | null
}

const homeCatalogs = new WeakMap<RpcClient, Map<string, HomeCatalogState>>()

function readHomeCatalog(client: RpcClient, hostId: string): Promise<Worktree[] | null> {
  let byHost = homeCatalogs.get(client)
  if (!byHost) {
    byHost = new Map()
    homeCatalogs.set(client, byHost)
  }
  let state = byHost.get(hostId)
  if (!state) {
    state = {
      snapshots: new WorktreeCatalogSnapshotClient({ exactActivity: true }),
      inFlight: null,
      trailing: null
    }
    byHost.set(hostId, state)
  }
  const catalog = state
  const start = () => {
    const read = readHomeCatalogOnce(catalog.snapshots, client, hostId).finally(() => {
      catalog.inFlight = null
    })
    catalog.inFlight = read
    return read
  }
  if (!catalog.inFlight) {
    return start()
  }
  // A refresh joins one trailing read instead of settling with a reply to an older request.
  const settled = () => {
    catalog.trailing = null
    return start()
  }
  catalog.trailing ??= catalog.inFlight.then(settled, settled)
  return catalog.trailing
}

async function readHomeCatalogOnce(
  snapshots: WorktreeCatalogSnapshotClient,
  client: RpcClient,
  hostId: string
): Promise<Worktree[] | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const fetched = await snapshots.fetch(client, hostId)
    if (fetched.kind === 'request_failed') {
      return null
    }
    const rows = snapshots.admit(fetched.pending)
    if (rows !== null) {
      return rows
    }
    // Only a read based on a snapshot can recover by asking for a full catalog.
    if (fetched.pending.requestedSnapshotId === null) {
      return null
    }
  }
  return null
}

export type HostWorktreeInfoSetter = (
  updater: (prev: Record<string, HostWorktreeInfo>) => Record<string, HostWorktreeInfo>
) => void

/** Reads one host's worktree catalog for the Home card, preserving proven counts on failure. */
export function fetchHomeHostWorktreeInfo(
  client: RpcClient,
  hostId: string,
  setInfo: HostWorktreeInfoSetter,
  disposed: () => boolean
): Promise<void> {
  const markUnavailable = (): void => {
    setInfo((prev) => {
      const current = prev[hostId]
      const next = markHomeWorktreeCatalogUnavailable(current, hostId)
      return next === current ? prev : { ...prev, [hostId]: next }
    })
  }

  const attempt = (cutoverRetriesLeft: number): Promise<void> =>
    readHomeCatalog(client, hostId)
      .then((worktrees) => {
        if (disposed()) {
          return
        }
        if (worktrees === null) {
          markUnavailable()
          return
        }
        setCachedWorktrees(hostId, worktrees, { proven: true })
        saveScreenSnapshot(hostId, WORKSPACE_SNAPSHOT_KEY, worktrees)
        // Count what the list shows: archived rows are hidden, and active is the sleeping filter's rule.
        const listed = worktrees.filter((w) => w.isArchived !== true)
        // Mirror the desktop's focused workspace (see pickResumeWorktree).
        const lastActive = pickResumeWorktree(worktrees)
        const info: HostWorktreeInfo = {
          hostId,
          totalWorktrees: listed.length,
          activeCount: listed.filter(isWorktreeActive).length,
          unreadCount: listed.filter((row) => row.unread).length,
          lastActiveWorktree: lastActive,
          countsProvenAt: Date.now()
        }
        saveScreenSnapshot(hostId, HOME_WORKTREE_INFO_KEY, info)
        setInfo((prev) => ({ ...prev, [hostId]: info }))
      })
      .catch((error: unknown) => {
        if (disposed()) {
          return
        }
        // A cutover raises only after migrateTo installed an authenticated replacement, so the
        // read was interrupted, not answered — ask again instead of latching "Last known".
        if (cutoverRetriesLeft > 0 && isLogicalClientCutoverError(error)) {
          return attempt(cutoverRetriesLeft - 1)
        }
        // Any other rejection (socket died mid-request) is a failed refresh, not an empty host.
        markUnavailable()
      })

  return attempt(CUTOVER_RETRY_LIMIT)
}
