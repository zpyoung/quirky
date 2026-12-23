import { z } from 'zod'
import { AvatarAgentListRequest } from '../../shared/avatar/avatar-agent-list'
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
const Worktree = z.object({
  worktree: z.object({ id: z.string(), hostId: z.string().optional() })
})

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
  const agents = worktrees.flatMap((worktree) =>
    worktree.agents.map((agent) => {
      const { prompt, lastAssistantMessage, displayName, taskTitle, ...facts } = agent
      const state = agent.restoredUnconfirmed === true ? 'unconfirmed' : agent.state
      counts[state] += 1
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
      ...(selected === undefined ? {} : { selectedWorktreeListed: worktrees.length > 0 })
    }
  }
}

/** Keeps agent.list readable for every avatar engine, using the same RPCs older paired hosts serve. */
export function withAvatarAgentList(rpc: AvatarRpcPort): AvatarRpcPort {
  return {
    ...rpc,
    call: (hostId, method, params) => {
      if (method === 'worktree.ps') {
        const request = AvatarAgentListRequest.safeParse(params)
        if (request.success) {
          return listAgents(rpc, hostId, request.data)
        }
      }
      return rpc.call(hostId, method, params)
    }
  }
}
