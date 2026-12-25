import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { parseExecutionHostId } from '../../../src/shared/execution-host'
import { WORKTREE_TAGS_RUNTIME_CAPABILITY } from '../../../src/shared/worktree-runtime-capabilities'
import {
  normalizeTagName,
  sortTagNames,
  type WorktreeTagColor
} from '../../../src/shared/worktree-tags/worktree-tag-types'
import { parseWorkspaceKey } from '../../../src/shared/workspace-scope'
import { scopeRpcClientToExecutionHost } from '../transport/execution-host-scoped-rpc-client'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import {
  catalogWithPendingEdits,
  hostsForRecolor,
  mergeHostTagCatalogs,
  withSettledTagEdit,
  type CatalogTag,
  type HostTagCatalog,
  type TagColors
} from '../worktree/workspace-tag-catalog'
import type { TagHost } from '../worktree/workspace-tag-edit'
import { tagsWithPendingEdits, workspaceTagEditQueue } from '../worktree/workspace-tag-edit-queue'
import { hostTagsRead } from '../worktree/workspace-tag-operations'
import type { Worktree } from '../worktree/workspace-list-types'
import { getWorktreeRowIdentity } from '../worktree/worktree-host-row-identity'
import type { HostScreenState } from './use-host-screen-state'
import type { useHostWorktreeActions } from './use-host-worktree-actions'

async function readHostTags(client: RpcClient, host: TagHost): Promise<HostTagCatalog | null> {
  try {
    const owner = host ? scopeRpcClientToExecutionHost(client, host) : client
    const read = hostTagsRead.interpret(await hostTagsRead.request(owner))
    return read.accepted ? { host, tags: read.value.tags } : null
  } catch {
    return null
  }
}

/** The tags of a paired computer and its servers, and this phone's edits to them. */
export function useWorkspaceTags(args: {
  client: RpcClient | null
  connState: ConnectionState
  hostId: string | undefined
  hostCapabilities: readonly string[]
  state: HostScreenState
  ownerForRow: ReturnType<typeof useHostWorktreeActions>['ownerForRow']
  fetchWorktrees: (options: { queueIfInFlight: boolean }) => Promise<void>
}) {
  const { client, connState, hostId, hostCapabilities, state, ownerForRow, fetchWorktrees } = args
  const { clientRef, setLastKnownWorktrees, setWorktrees, worktrees } = state
  const connected = connState === 'connected'
  const supported = hostCapabilities.includes(WORKTREE_TAGS_RUNTIME_CAPABILITY)
  const queue = workspaceTagEditQueue(hostId ?? '')
  const status = useSyncExternalStore(queue.subscribe, queue.getStatus, queue.getStatus)
  const [loaded, setLoaded] = useState<{
    client: RpcClient
    catalogs: readonly HostTagCatalog[]
  } | null>(null)

  const serversKey = useMemo(() => {
    const servers = new Set<string>()
    for (const row of worktrees) {
      const { executionHost } = ownerForRow(row)
      if (executionHost) {
        servers.add(executionHost)
      }
    }
    return [...servers].sort().join('\0')
  }, [worktrees, ownerForRow])

  const readSeqRef = useRef(0)
  const refresh = useCallback(async () => {
    if (!client || !connected || !supported) {
      return
    }
    readSeqRef.current += 1
    const seq = readSeqRef.current
    // Only hosts that own a listed row, so an idle server isn't asked.
    const servers = serversKey.split('\0').flatMap((id) => parseExecutionHostId(id)?.id ?? [])
    const read = await Promise.all(
      [undefined, ...servers].map(async (host) => ({
        host,
        catalog: await readHostTags(client, host)
      }))
    )
    if (clientRef.current !== client || readSeqRef.current !== seq) {
      return
    }
    setLoaded((current) => {
      const known = current?.client === client ? current.catalogs : []
      return {
        client,
        // A host that didn't answer keeps what it last said.
        catalogs: read.flatMap(
          ({ host, catalog }) => catalog ?? known.find((entry) => entry.host === host) ?? []
        )
      }
    })
  }, [client, clientRef, connected, supported, serversKey])
  useEffect(() => void refresh(), [refresh])

  useEffect(() => {
    return connected && client ? queue.attach(client) : undefined
  }, [queue, client, connected])

  useEffect(
    () =>
      queue.onSettled((edit, outcome) => {
        if (outcome.kind === 'settled') {
          setLoaded(
            (current) =>
              current && { ...current, catalogs: withSettledTagEdit(current.catalogs, edit) }
          )
          const { tags } = outcome
          if (edit.kind === 'assign' && tags) {
            const settle = (rows: Worktree[]) =>
              rows.map((row) =>
                getWorktreeRowIdentity(row) === edit.rowIdentity ? { ...row, tags: [...tags] } : row
              )
            setWorktrees(settle)
            setLastKnownWorktrees(settle)
          }
        }
        void refresh()
        void fetchWorktrees({ queueIfInFlight: true })
      }),
    [queue, refresh, fetchWorktrees, setWorktrees, setLastKnownWorktrees]
  )

  const merged = useMemo(
    () => mergeHostTagCatalogs(loaded?.client === client ? (loaded?.catalogs ?? []) : []),
    [loaded, client]
  )
  const catalog = useMemo(
    () => catalogWithPendingEdits(merged, status.pending),
    [merged, status.pending]
  )
  const colors = useMemo<TagColors>(
    () => Object.fromEntries(catalog.map((tag) => [tag.key, tag.color])),
    [catalog]
  )

  const loadedOnce = loaded !== null
  const refreshRef = useRef(refresh)
  useEffect(() => {
    refreshRef.current = refresh
  }, [refresh])
  // A row can carry a tag made elsewhere since the last read; ask once for each such set.
  const unlistedKey = useMemo(() => {
    const listed = new Set(merged.map((tag) => tag.key))
    const names = worktrees.flatMap((row) => [...(row.tags ?? []), ...(row.inheritedTags ?? [])])
    return [...new Set(names.map(normalizeTagName))].filter((key) => !listed.has(key)).join('\0')
  }, [merged, worktrees])
  useEffect(() => {
    if (unlistedKey && loadedOnce) {
      void refreshRef.current()
    }
  }, [unlistedKey, loadedOnce])

  const tagsOf = useCallback(
    (row: Worktree) =>
      sortTagNames(
        tagsWithPendingEdits(row.tags ?? [], getWorktreeRowIdentity(row), status.pending)
      ),
    [status.pending]
  )

  /** `color` applies only when the workspace's host has to create the tag. */
  const setAssigned = useCallback(
    (
      row: Worktree,
      name: string,
      assigned: boolean,
      options: { canCreateColored: boolean; color: WorktreeTagColor | null }
    ) => {
      const { executionHost } = ownerForRow(row)
      if (executionHost === null) {
        return
      }
      const scope = parseWorkspaceKey(row.worktreeId)
      const owned = merged
        .find((tag) => tag.key === normalizeTagName(name))
        ?.hosts.includes(executionHost)
      queue.add({
        kind: 'assign',
        host: executionHost,
        rowIdentity: getWorktreeRowIdentity(row),
        target:
          scope?.type === 'folder'
            ? { folderWorkspaceId: scope.folderWorkspaceId }
            : { worktreeId: row.worktreeId },
        name,
        assigned,
        ...(assigned && !owned && options.canCreateColored && options.color
          ? { createColor: options.color }
          : {})
      })
    },
    [merged, ownerForRow, queue]
  )

  const recolor = useCallback(
    (tag: CatalogTag, color: WorktreeTagColor | null) => {
      for (const host of hostsForRecolor(tag, status.pending)) {
        queue.add({ kind: 'recolor', host, name: tag.name, color })
      }
    },
    [queue, status.pending]
  )

  const clearFailure = useCallback(() => queue.clearFailure(), [queue])

  return {
    catalog,
    clearFailure,
    colors,
    failure: status.failure,
    pending: status.pending,
    recolor,
    refresh,
    setAssigned,
    tagsOf
  }
}

export type WorkspaceTags = ReturnType<typeof useWorkspaceTags>
