import { useEffect, useRef, useState } from 'react'
import { WORKSTREAMS_RUNTIME_CAPABILITY } from '../../../src/shared/fork-workstreams/capability'
import {
  workstreamGetResult,
  workstreamListResult,
  workstreamReadDocResult
} from '../../../src/shared/fork-workstreams/workstream-rpc-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host'
import type { WorkspaceKey } from '../../../src/shared/folder-workspace-types'
import type {
  Member,
  WorkstreamDocKind,
  WorkstreamSummary
} from '../../../src/shared/fork-workstreams/workstream-types'
import { readHostMethodReply } from '../host-screen/host-sidebar-feed-operations'
import type { RpcClient } from '../transport/rpc-client'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import type { ConnectionState } from '../transport/types'
import { workspaceKeyOfRow } from '../worktree/workspace-list-sections'

const WORKSTREAMS_REFRESH_MS = 15_000

// A host that lacks these answers method_not_found, or forbidden from an older mobile allowlist;
// either means "no workstreams", never an error.
const workstreamListRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'workstream.list-or-skip',
    method: 'workstream.list',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('workstream-list', workstreamListResult)
  })
)

const workstreamGetRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'workstream.get-or-skip',
    method: 'workstream.get',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('workstream-get', workstreamGetResult)
  })
)

const workstreamDocRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'workstream.readDoc-or-skip',
    method: 'workstream.readDoc',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('workstream-doc', workstreamReadDocResult)
  })
)

/** An active workstream; `members` is empty when its record could not be read this round. */
export type WorkstreamEntry = {
  summary: WorkstreamSummary
  members: readonly Member[]
}

export type WorkstreamDocRead =
  | { kind: 'answered'; text: string }
  | { kind: 'unavailable' }
  | { kind: 'failed' }

const NO_ENTRIES: readonly WorkstreamEntry[] = []

export function hostSupportsWorkstreams(hostCapabilities: readonly string[]): boolean {
  return hostCapabilities.includes(WORKSTREAMS_RUNTIME_CAPABILITY)
}

async function readEntries(
  client: RpcClient
): Promise<{ kind: 'answered'; entries: WorkstreamEntry[] } | { kind: 'unavailable' | 'failed' }> {
  const listed = readHostMethodReply(
    await workstreamListRead.request(client, {}),
    workstreamListRead.interpret
  )
  if (listed.kind !== 'answered') {
    return { kind: listed.kind }
  }
  const active = listed.value.workstreams.filter((summary) => summary.archivedAt === null)
  const entries = await Promise.all(
    active.map(async (summary): Promise<WorkstreamEntry> => {
      const record = readHostMethodReply(
        await workstreamGetRead.request(client, { id: summary.id }),
        workstreamGetRead.interpret
      )
      return {
        summary,
        members: record.kind === 'answered' ? record.value.workstream.members : []
      }
    })
  )
  return { kind: 'answered', entries }
}

/**
 * The host's active workstreams. Empty while loading, on a host that does not advertise
 * `workstreams.v1`, on one that refuses the methods, and after a failed read of a list never read
 * (a later failure keeps the last list, so one dropped reply never un-hides a member).
 */
export function useWorkstreams(args: {
  client: RpcClient | null
  connState: ConnectionState
  hostCapabilities: readonly string[]
}): readonly WorkstreamEntry[] {
  const { client, connState, hostCapabilities } = args
  const supported = hostSupportsWorkstreams(hostCapabilities)
  const [entries, setEntries] = useState<readonly WorkstreamEntry[]>(NO_ENTRIES)
  const clientRef = useRef(client)
  clientRef.current = client

  useEffect(() => {
    setEntries(NO_ENTRIES)
    if (!client || connState !== 'connected' || !supported) {
      return
    }
    let stopped = false
    const refresh = async () => {
      const read = await readEntries(client).catch(() => ({ kind: 'failed' as const }))
      if (stopped || clientRef.current !== client) {
        return
      }
      if (read.kind === 'answered') {
        setEntries(read.entries)
      } else if (read.kind === 'unavailable') {
        setEntries(NO_ENTRIES)
      }
    }
    void refresh()
    const timer = setInterval(() => void refresh(), WORKSTREAMS_REFRESH_MS)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [client, connState, supported])

  return entries
}

/** One of a workstream's context documents, read-only. */
export async function readWorkstreamDoc(
  client: RpcClient,
  id: string,
  doc: WorkstreamDocKind
): Promise<WorkstreamDocRead> {
  try {
    const reply = readHostMethodReply(
      await workstreamDocRead.request(client, { id, doc }),
      workstreamDocRead.interpret
    )
    return reply.kind === 'answered' ? { kind: 'answered', text: reply.value.text } : reply
  } catch {
    return { kind: 'failed' }
  }
}

/** The session route for a workstream's workspace, on the host the workspace runs on. */
export function workstreamSessionHref(args: {
  hostId: string
  workspaceKey: WorkspaceKey
  executionHostId: string
  name: string
}): string {
  const { hostId, workspaceKey, executionHostId, name } = args
  const worktreeId = workspaceKey.startsWith('worktree:')
    ? workspaceKey.slice('worktree:'.length)
    : workspaceKey
  const executionHost =
    executionHostId === LOCAL_EXECUTION_HOST_ID
      ? ''
      : `&executionHost=${encodeURIComponent(executionHostId)}`
  return `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(worktreeId)}?name=${encodeURIComponent(name)}${executionHost}`
}

/** The active workstream that owns this workspace as its home or a member, if any. */
export function findWorkstreamOfWorkspace(
  entries: readonly WorkstreamEntry[],
  worktreeId: string,
  executionHostId: string
): WorkstreamEntry | null {
  const key = workspaceKeyOfRow(worktreeId)
  return (
    entries.find(({ summary, members }) =>
      [summary.home, ...members].some(
        (claim) => claim.hostId === executionHostId && claim.workspaceKey === key
      )
    ) ?? null
  )
}
