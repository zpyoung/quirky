import { z } from 'zod'
import type { AgentTarget } from '../../shared/avatar/avatar-agent-contract'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../shared/structured-agent-session-projection'
import type { AvatarRpcPort } from './avatar-rpc-port'

const Terminals = z.object({
  terminals: z.array(
    z.object({
      handle: z.string(),
      worktreeId: z.string(),
      tabId: z.string().optional(),
      leafId: z.string().optional(),
      recordedPaneKey: z.string().optional(),
      executionHostId: z.string().optional(),
      paneTitle: z.string().nullish(),
      title: z.string().nullish()
    })
  )
})
const Worktrees = z.object({
  worktrees: z.array(
    z.object({
      worktreeId: z.string(),
      hostId: z.string().optional(),
      displayName: z.string().nullish(),
      repo: z.string().nullish(),
      agents: z
        .array(
          z.object({
            paneKey: z.string(),
            terminalHandle: z.string().optional(),
            displayName: z.string().nullish(),
            taskTitle: z.string().nullish()
          })
        )
        .optional()
    })
  )
})
const Worktree = z.object({
  worktree: z.object({
    displayName: z.string().nullish(),
    branch: z.string().nullish(),
    repoId: z.string().optional()
  })
})
const Repos = z.object({ repos: z.array(z.object({ id: z.string(), displayName: z.string() })) })

function name(value: string | null | undefined): string | null {
  const text = value?.trim()
  return !text ||
    /^(?:(?:term|ask|task|run|worker-task)_[\w-]+|[\da-f]{8}-[\da-f-]{27,})(?:::.*)?$/i.test(text)
    ? null
    : text
}

/** Names a message destination from its owning host, never using its routing id as a name. */
export async function avatarAgentLabel(
  rpc: AvatarRpcPort,
  hostId: string,
  target: AgentTarget
): Promise<string> {
  const fallback =
    target.kind === 'chat'
      ? 'the chat agent'
      : target.kind === 'worker'
        ? 'the worker'
        : 'the terminal agent'
  if (target.kind === 'worker') {
    return fallback
  }
  try {
    const terminal =
      target.kind === 'terminal'
        ? Terminals.parse(
            await rpc.call(hostId, 'terminal.list', {
              handles: [target.handle],
              includePreview: false
            })
          ).terminals.filter((row) => row.handle === target.handle)
        : []
    if (target.kind === 'terminal' && terminal.length !== 1) {
      return fallback
    }
    const entry = terminal[0]
    const paneKey =
      target.kind === 'chat'
        ? structuredAgentSessionPaneKey(
            structuredAgentSessionTabId(target.sessionId),
            target.sessionId
          )
        : (entry.recordedPaneKey ?? `${entry.tabId}:${entry.leafId}`)
    const listing = await rpc
      .call(hostId, 'worktree.ps', {
        limit: 1000,
        supportsChatProviderIdentity: true
      })
      .then(
        (value) => Worktrees.safeParse(value),
        () => null
      )
    const workspace = listing?.success
      ? listing.data.worktrees.find((row) =>
          target.kind === 'terminal'
            ? row.worktreeId === entry.worktreeId &&
              (row.hostId ?? 'local') === (entry.executionHostId ?? 'local')
            : row.agents?.some((agent) => agent.paneKey === paneKey)
        )
      : undefined
    const agent = workspace?.agents?.find(
      (row) =>
        (target.kind === 'terminal' && row.terminalHandle === target.handle) ||
        row.paneKey === paneKey
    )
    const label =
      name(entry?.paneTitle) ??
      name(agent?.displayName) ??
      name(agent?.taskTitle) ??
      name(entry?.title)
    let place = name(workspace?.displayName)
    let project = name(workspace?.repo)
    const worktreeId = entry?.worktreeId ?? workspace?.worktreeId
    if (worktreeId !== undefined && (!place || !project)) {
      const shown = await rpc.call(hostId, 'worktree.show', { worktree: worktreeId }).then(
        (value) => Worktree.safeParse(value),
        () => null
      )
      if (shown?.success) {
        place ??= name(shown.data.worktree.displayName) ?? name(shown.data.worktree.branch)
        const repoId = shown.data.worktree.repoId
        if (!project && repoId !== undefined) {
          const repos = await rpc.call(hostId, 'repo.list', {}).then(
            (value) => Repos.safeParse(value),
            () => null
          )
          project = repos?.success
            ? name(repos.data.repos.find((row) => row.id === repoId)?.displayName)
            : null
        }
      }
    }
    return (
      [...new Set([label, place, project].filter((part) => part !== null))].join(' · ') || fallback
    )
  } catch {
    return fallback
  }
}
