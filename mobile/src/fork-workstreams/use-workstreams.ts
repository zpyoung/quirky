import { useEffect, useRef, useState } from 'react'
import { WORKSTREAMS_RUNTIME_CAPABILITY } from '../../../src/shared/fork-workstreams/capability'
import { WORKSTREAM_LIAISON_RUNTIME_CAPABILITY } from '../../../src/shared/fork-workstreams/liaison-capability'
import {
  workstreamDecisionAnswerResult,
  workstreamGetResult,
  workstreamListResult,
  workstreamReadDocResult
} from '../../../src/shared/fork-workstreams/workstream-rpc-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host'
import type { WorkspaceKey } from '../../../src/shared/folder-workspace-types'
import type {
  Decision,
  StandingRule,
  WorkstreamLiaison
} from '../../../src/shared/fork-workstreams/workstream-decision-types'
import type {
  Member,
  Todo,
  WorkstreamDecisionAnswerParams,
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

const workstreamDecisionAnswerRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'workstream.decisionAnswer-or-skip',
    method: 'workstream.decisionAnswer',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('workstream-decision', workstreamDecisionAnswerResult)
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

/**
 * An active workstream. The record fields hold their empty values (no members, todos, decisions or
 * rules, no liaison, liaison off) when its record could not be read this round.
 */
export type WorkstreamEntry = {
  summary: WorkstreamSummary
  members: readonly Member[]
  todos: readonly Todo[]
  decisions: readonly Decision[]
  rules: readonly StandingRule[]
  liaison: WorkstreamLiaison | null
  liaisonEnabled: boolean
  /** The host advertises `workstream-liaison.v1`. */
  liaisonCapable: boolean
}

export type WorkstreamDecisionAnswerRead =
  | { kind: 'answered'; decision: Decision }
  | { kind: 'unavailable' }
  | { kind: 'failed' }

export type WorkstreamDocRead =
  | { kind: 'answered'; text: string }
  | { kind: 'unavailable' }
  | { kind: 'failed' }

const NO_ENTRIES: readonly WorkstreamEntry[] = []

export function hostSupportsWorkstreams(hostCapabilities: readonly string[]): boolean {
  return hostCapabilities.includes(WORKSTREAMS_RUNTIME_CAPABILITY)
}

export function hostSupportsWorkstreamLiaison(hostCapabilities: readonly string[]): boolean {
  return hostCapabilities.includes(WORKSTREAM_LIAISON_RUNTIME_CAPABILITY)
}

/** Whether a list row opens the liaison dashboard instead of the workstream's home session. */
export function opensLiaisonDashboard(entry: WorkstreamEntry): boolean {
  return entry.liaisonCapable && entry.liaisonEnabled
}

async function readEntries(
  client: RpcClient,
  liaisonCapable: boolean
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
      if (record.kind !== 'answered') {
        return {
          summary,
          members: [],
          todos: [],
          decisions: [],
          rules: [],
          liaison: null,
          liaisonEnabled: false,
          liaisonCapable
        }
      }
      const { workstream } = record.value
      return {
        summary,
        members: workstream.members,
        todos: workstream.todos,
        decisions: workstream.decisions ?? [],
        rules: workstream.rules ?? [],
        liaison: workstream.liaison ?? null,
        liaisonEnabled: workstream.settings.liaisonEnabled ?? false,
        liaisonCapable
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
  const liaisonCapable = hostSupportsWorkstreamLiaison(hostCapabilities)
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
      const read = await readEntries(client, liaisonCapable).catch(() => ({
        kind: 'failed' as const
      }))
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
  }, [client, connState, supported, liaisonCapable])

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

/** Settles a decision waiting on you; the host settles its ask and signals the orchestrator. */
export async function answerWorkstreamDecision(
  client: RpcClient,
  params: WorkstreamDecisionAnswerParams
): Promise<WorkstreamDecisionAnswerRead> {
  try {
    const reply = readHostMethodReply(
      await workstreamDecisionAnswerRun.request(client, params),
      workstreamDecisionAnswerRun.interpret
    )
    return reply.kind === 'answered' ? { kind: 'answered', decision: reply.value.decision } : reply
  } catch {
    return { kind: 'failed' }
  }
}

/** The id a session route carries for a workspace: a worktree's bare id, a folder's full key. */
export function worktreeIdOfWorkspaceKey(workspaceKey: WorkspaceKey): string {
  return workspaceKey.startsWith('worktree:')
    ? workspaceKey.slice('worktree:'.length)
    : workspaceKey
}

/** The session route for a workstream's workspace, on the host the workspace runs on. */
export function workstreamSessionHref(args: {
  hostId: string
  workspaceKey: WorkspaceKey
  executionHostId: string
  name: string
}): string {
  const { hostId, workspaceKey, executionHostId, name } = args
  const worktreeId = worktreeIdOfWorkspaceKey(workspaceKey)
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
