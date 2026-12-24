import { z } from 'zod'
import { AvatarAgentListRequest } from '../../shared/avatar/avatar-agent-list'
import type { AgentTarget } from '../../shared/avatar/avatar-agent-contract'
import { AVATAR_LOCAL_HOST_ID, type AvatarRpcPort } from './avatar-rpc-port'

const SOURCE_LIMIT = 1000
const TEXT_LIMIT = 160
const DEFAULT_PAGE_SIZE = 20

const Agent = z.object({
  paneKey: z.string(),
  terminalHandle: z.string().optional(),
  parentPaneKey: z.string().nullable().optional(),
  state: z.enum(['working', 'blocked', 'waiting', 'done']),
  agentType: z.string().nullable().optional(),
  chatProvider: z.boolean().optional(),
  engine: z.string().optional(),
  displayName: z.string().nullable().optional(),
  taskTitle: z.string().nullable().optional(),
  prompt: z.string().optional(),
  lastAssistantMessage: z.string().nullable().optional(),
  toolName: z.string().nullable().optional(),
  interrupted: z.boolean().optional(),
  mainAgent: z
    .object({
      state: z.string(),
      outcome: z.string().optional(),
      stopping: z.boolean().optional(),
      stateStartedAt: z.number()
    })
    .optional(),
  stateStartedAt: z.number().optional(),
  updatedAt: z.number().optional(),
  restoredUnconfirmed: z.boolean().optional(),
  structuredHostOwned: z.boolean().optional(),
  hasLivePty: z.boolean().optional()
})
const Listing = z.object({
  worktrees: z.array(
    z.object({
      worktreeId: z.string(),
      repo: z.string(),
      repoId: z.string(),
      hostId: z.string().optional(),
      displayName: z.string(),
      agents: z.array(Agent)
    })
  ),
  totalCount: z.number().optional(),
  truncated: z.boolean().optional(),
  hostScope: z
    .object({ hostIds: z.array(z.string()), omittedHostIds: z.array(z.string()) })
    .optional()
})
const HostScope = z.object({ hostIds: z.array(z.string()), omittedHostIds: z.array(z.string()) })
const Terminals = z.object({
  terminals: z.array(
    z.object({
      handle: z.string(),
      quirkySessionId: z.string().optional(),
      agentIdentity: z.string().optional(),
      worktreeId: z.string(),
      tabId: z.string(),
      leafId: z.string(),
      recordedPaneKey: z.string().optional(),
      executionHostId: z.string().optional(),
      title: z.string().nullable(),
      paneTitle: z.string().optional(),
      connected: z.boolean(),
      verdict: z.enum(['live', 'exited', 'unverifiable']).optional(),
      exitCause: z.unknown().optional()
    })
  ),
  totalCount: z.number().optional(),
  truncated: z.boolean().optional(),
  hostScope: HostScope.optional()
})
const TerminalStatus = z.object({
  agentStatus: z.object({
    isRunningAgent: z.boolean(),
    status: z.enum(['working', 'permission', 'idle']).nullable()
  })
})
type ListedTerminal = z.infer<typeof Terminals>['terminals'][number]
type ListedAgent = Omit<z.infer<typeof Agent>, 'state'> & {
  host: string
  worktreeId: string
  state: z.infer<typeof Agent>['state'] | 'unconfirmed'
  repoId?: string
  repo?: string
  worktree?: string
  executionHostId?: string
  quirkySessionId?: string
  verdict?: ListedTerminal['verdict']
  target?: AgentTarget
}

const Worktree = z.object({
  worktree: z.object({ id: z.string(), hostId: z.string().optional() })
})

function terminalPaneKey(terminal: ListedTerminal): string {
  return terminal.recordedPaneKey ?? `${terminal.tabId}:${terminal.leafId}`
}

function preview(text: string | null | undefined): string | undefined {
  if (!text) {
    return undefined
  }
  return text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}…` : text
}

async function listAgents(
  rpc: AvatarRpcPort,
  hostId: string,
  args: z.infer<typeof AvatarAgentListRequest>
): Promise<unknown> {
  const selected =
    args.worktree === undefined
      ? undefined
      : Worktree.parse(await rpc.call(hostId, 'worktree.show', { worktree: args.worktree }))
          .worktree
  const source = Listing.parse(
    await rpc.call(hostId, 'worktree.ps', {
      limit: SOURCE_LIMIT,
      supportsChatProviderIdentity: true
    })
  )
  const worktrees = source.worktrees.filter(
    (row) =>
      selected === undefined ||
      (row.worktreeId === selected.id &&
        (row.hostId ?? AVATAR_LOCAL_HOST_ID) === (selected.hostId ?? AVATAR_LOCAL_HOST_ID))
  )
  const counts = { working: 0, blocked: 0, waiting: 0, done: 0, unconfirmed: 0 }
  const agents: ListedAgent[] = worktrees.flatMap((worktree) =>
    worktree.agents.map((agent) => {
      const { prompt, lastAssistantMessage, displayName, taskTitle, ...facts } = agent
      const state = agent.restoredUnconfirmed === true ? 'unconfirmed' : agent.state
      return {
        host: hostId,
        worktreeId: worktree.worktreeId,
        repoId: worktree.repoId,
        repo: preview(worktree.repo),
        worktree: preview(worktree.displayName),
        ...(worktree.hostId === undefined ? {} : { executionHostId: worktree.hostId }),
        ...facts,
        state,
        ...(agent.terminalHandle &&
        agent.restoredUnconfirmed !== true &&
        agent.chatProvider !== true &&
        agent.agentType !== 'chat'
          ? { target: { kind: 'terminal' as const, handle: agent.terminalHandle } }
          : {}),
        displayName: preview(displayName),
        taskTitle: preview(taskTitle),
        prompt: preview(prompt),
        lastAssistantMessage: preview(lastAssistantMessage)
      }
    })
  )
  let terminalCoverage: Record<string, unknown> = { available: false }
  try {
    const terminals = Terminals.parse(
      await rpc.call(hostId, 'terminal.list', {
        limit: SOURCE_LIMIT,
        includePreview: false,
        includeVisualLayouts: false
      })
    )
    const byHandle = new Map(agents.map((agent) => [agent.terminalHandle, agent]))
    const byPane = new Map(
      agents.map((agent) => [
        `${agent.executionHostId ?? AVATAR_LOCAL_HOST_ID}/${agent.paneKey}`,
        agent
      ])
    )
    const candidates = terminals.terminals.filter((terminal) => {
      if (
        !terminal.connected ||
        terminal.exitCause !== undefined ||
        terminal.verdict === 'exited'
      ) {
        return false
      }
      const existing =
        byHandle.get(terminal.handle) ??
        byPane.get(
          `${terminal.executionHostId ?? AVATAR_LOCAL_HOST_ID}/${terminalPaneKey(terminal)}`
        )
      if (existing !== undefined) {
        existing.terminalHandle = terminal.handle
        if (
          existing.restoredUnconfirmed !== true &&
          existing.chatProvider !== true &&
          existing.agentType !== 'chat'
        ) {
          existing.target = { kind: 'terminal', handle: terminal.handle }
        }
        existing.quirkySessionId = terminal.quirkySessionId
        existing.verdict = terminal.verdict
        if (terminal.verdict === 'unverifiable') {
          existing.state = 'unconfirmed'
        }
        return false
      }
      return (
        (terminal.agentIdentity !== undefined || terminal.quirkySessionId !== undefined) &&
        (selected === undefined ||
          (terminal.worktreeId === selected.id &&
            (terminal.executionHostId ?? AVATAR_LOCAL_HOST_ID) ===
              (selected.hostId ?? AVATAR_LOCAL_HOST_ID)))
      )
    })
    let unavailableStatuses = 0
    for (let start = 0; start < candidates.length; start += DEFAULT_PAGE_SIZE) {
      const additions = await Promise.all(
        candidates.slice(start, start + DEFAULT_PAGE_SIZE).map(async (terminal) => {
          let state: ListedAgent['state'] = 'unconfirmed'
          if (terminal.verdict === 'unverifiable') {
            unavailableStatuses += 1
          } else {
            try {
              const { agentStatus } = TerminalStatus.parse(
                await rpc.call(hostId, 'terminal.agentStatus', { terminal: terminal.handle })
              )
              if (!agentStatus.isRunningAgent) {
                return null
              }
              state =
                agentStatus.status === 'permission'
                  ? 'blocked'
                  : agentStatus.status === 'idle'
                    ? 'done'
                    : (agentStatus.status ?? 'unconfirmed')
            } catch {
              unavailableStatuses += 1
            }
          }
          return {
            host: hostId,
            worktreeId: terminal.worktreeId,
            paneKey: terminalPaneKey(terminal),
            terminalHandle: terminal.handle,
            quirkySessionId: terminal.quirkySessionId,
            executionHostId: terminal.executionHostId,
            verdict: terminal.verdict,
            agentType: terminal.agentIdentity,
            displayName: preview(terminal.paneTitle ?? terminal.title),
            state,
            target: { kind: 'terminal' as const, handle: terminal.handle }
          }
        })
      )
      for (const agent of additions) {
        if (agent !== null) {
          agents.push(agent)
        }
      }
    }
    terminalCoverage = {
      available: true,
      terminalsScanned: terminals.terminals.length,
      totalTerminals: terminals.totalCount ?? null,
      sourceTruncated: terminals.truncated ?? null,
      hostScope: terminals.hostScope ?? null,
      unavailableStatuses
    }
  } catch {
    terminalCoverage = { available: false }
  }
  for (const agent of agents) {
    counts[agent.state] += 1
  }
  agents.sort(
    (left, right) =>
      left.worktreeId.localeCompare(right.worktreeId) ||
      (left.executionHostId ?? '').localeCompare(right.executionHostId ?? '') ||
      left.paneKey.localeCompare(right.paneKey)
  )
  const matching =
    args.state === undefined ? agents : agents.filter((agent) => agent.state === args.state)
  const offset = args.offset ?? 0
  const limit = args.limit ?? DEFAULT_PAGE_SIZE
  const end = offset + limit
  return {
    host: hostId,
    counts,
    totalCount: matching.length,
    agents: matching.slice(offset, end),
    nextOffset: end < matching.length ? end : null,
    coverage: {
      worktreesScanned: source.worktrees.length,
      totalWorktrees: source.totalCount ?? null,
      sourceTruncated: source.truncated ?? null,
      hostScope: source.hostScope ?? null,
      terminals: terminalCoverage,
      ...(selected === undefined ? {} : { selectedWorktreeListed: worktrees.length > 0 })
    }
  }
}

/** Keeps agent.list readable for every avatar engine, using the same RPCs older paired hosts serve. */
export function withAvatarAgentList(rpc: AvatarRpcPort): AvatarRpcPort {
  return {
    ...rpc,
    call: (hostId, method, params, signal) => {
      if (method === 'worktree.ps') {
        const request = AvatarAgentListRequest.safeParse(params)
        if (request.success) {
          return listAgents(rpc, hostId, request.data)
        }
      }
      return signal === undefined
        ? rpc.call(hostId, method, params)
        : rpc.call(hostId, method, params, signal)
    }
  }
}
