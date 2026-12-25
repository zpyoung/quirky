import { z } from 'zod'
import type { SessionListResult } from '../../shared/plugins/session-operations'
import { formatAgentTypeLabel } from '../../shared/agent-type-label'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../shared/constants'
import { basename } from 'node:path'
import type { Store } from '../persistence'
import { isLaunchedChatLive, type FoundLaunch } from './plugin-session-launches'
import type { PluginSessionRuntime } from './plugin-session-runtime'
import {
  pluginFolderPath,
  rawWorkspaceId,
  sessionWorkspace,
  type ProjectWorkspaces
} from './plugin-session-workspaces'

type ListRow = SessionListResult['sessions'][number]

/** A listed session with what sending to it needs; `address` is null when nothing can be sent. */
export type OpenSession = {
  row: ListRow
  address: string | null
  offline: boolean
  /** Where the app shows it. Null for a terminal without a pane. */
  pane: 'chat' | { tabId: string; leafId: string } | null
}

const terminal = z.object({
  handle: z.string(),
  tabId: z.string().optional(),
  leafId: z.string().optional(),
  ptyId: z.string().nullable().optional(),
  quirkySessionId: z.string().optional(),
  worktreeId: z.string(),
  worktreePath: z.string(),
  title: z.string().nullable(),
  paneTitle: z.string().optional(),
  writable: z.boolean(),
  agentIdentity: z.string().optional(),
  exitCause: z.unknown().optional(),
  verdict: z.string().optional()
})
export type SessionTerminal = z.infer<typeof terminal>

const terminalList = z.object({ terminals: z.array(terminal) })
const agentStatus = z.object({
  agentStatus: z.object({
    isRunningAgent: z.boolean(),
    status: z.enum(['working', 'permission', 'idle']).nullable()
  })
})

export async function readTerminals(
  host: PluginSessionRuntime,
  options: { requireFreshPtyLiveness?: boolean } = {}
): Promise<SessionTerminal[]> {
  const response = await host.call('terminal.list', {
    ...options,
    limit: 1000,
    includePreview: false,
    includeVisualLayouts: false
  })
  if (!response.ok) {
    throw new Error(response.message)
  }
  return terminalList.parse(response.result).terminals
}

const FRESH_LISTING_ATTEMPTS = 3

/** Terminals from a process listing that was just read; throws without one. */
export async function readFreshTerminals(host: PluginSessionRuntime): Promise<SessionTerminal[]> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await readTerminals(host, { requireFreshPtyLiveness: true })
    } catch (error) {
      // a newer listing overtaking this one reads the same as an unreadable one, so ask again.
      if (attempt === FRESH_LISTING_ATTEMPTS) {
        throw error
      }
    }
  }
}

/** Null when the terminal is gone by the time it is asked. */
export async function readTerminalAgent(host: PluginSessionRuntime, handle: string) {
  const response = await host.call('terminal.agentStatus', { terminal: handle })
  return response.ok ? agentStatus.parse(response.result).agentStatus : null
}

/** The terminal a launched session runs in now; its handle can change, its pane does not. */
export function launchedTerminal(
  host: PluginSessionRuntime,
  session: { sessionId: string; handle: string; paneKey: string | null },
  terminals: SessionTerminal[]
): SessionTerminal | undefined {
  const paneHandle = session.paneKey ? host.paneHandle(session.paneKey) : null
  return (
    terminals.find((t) => t.quirkySessionId === session.sessionId) ??
    terminals.find((t) => t.handle === paneHandle || t.handle === session.handle)
  )
}

/** Whether opening its pane resumes the session. Only counts while nothing runs there. */
export function isAsleep(
  host: PluginSessionRuntime,
  { paneKey }: { paneKey: string | null },
  workspaceId: string
): boolean {
  return paneKey !== null && host.isAsleep(workspaceId, paneKey)
}

function workspaceName(store: Store, workspaceId: string, worktreePath?: string): string {
  const folder = store.getFolderWorkspaces().find((f) => f.id === workspaceId)
  if (folder) {
    return folder.name
  }
  const path = worktreePath ?? workspaceId.slice(workspaceId.indexOf('::') + 2)
  return store.getAllWorktreeMeta()[workspaceId]?.displayName || basename(path)
}

// Why: a shell's default title is its directory, which plugins must not see.
export function safeTitle(title: string | null | undefined, agent: string | null): string {
  const text = title && !title.includes('/') ? title : formatAgentTypeLabel(agent)
  return text.slice(0, 300)
}

/**
 * Open agent chats and terminals in the project's workspaces, plus those this plugin launched in
 * its own folders. Never carries prompts, transcripts or paths.
 */
export async function openSessions(
  host: PluginSessionRuntime,
  store: Store,
  scope: ProjectWorkspaces,
  launched: FoundLaunch[],
  profileDirectory?: string
): Promise<OpenSession[]> {
  const granted = new Set([...scope.worktreeIds, ...scope.folderIds])
  const uncertainFolders = new Map<string, FoundLaunch>()
  for (const row of launched) {
    if (!row.session && profileDirectory) {
      const workspace = sessionWorkspace(row.pluginKey, row.workspaceId, scope)
      if (workspace?.kind === 'plugin-folder') {
        uncertainFolders.set(pluginFolderPath(profileDirectory, row.pluginKey, workspace.name), row)
      }
    }
  }
  // an unconfirmed launch must not read as gone from a stale listing; this throws without a fresh one.
  const fresh = uncertainFolders.size > 0 ? await readFreshTerminals(host) : []
  const listed = await readTerminals(host)
  const known = new Set(listed.map((t) => t.handle))
  const terminals = [...listed, ...fresh.filter((t) => !known.has(t.handle))]
  const own = new Map<string, FoundLaunch>()
  for (const row of launched) {
    const match =
      row.session?.surface === 'terminal'
        ? launchedTerminal(host, row.session, terminals)
        : undefined
    if (match) {
      own.set(match.handle, row)
    }
  }
  const found: OpenSession[] = []
  for (const t of terminals) {
    if (t.exitCause) {
      continue
    }
    const confirmedLaunch = own.get(t.handle)
    let startupPath = t.worktreePath
    if (
      !confirmedLaunch &&
      uncertainFolders.size > 0 &&
      t.worktreeId === FLOATING_TERMINAL_WORKTREE_ID
    ) {
      const saved = store
        .getWorkspaceSession()
        .tabsByWorktree[t.worktreeId]?.find(
          (tab) => tab.id === t.tabId || (t.ptyId != null && tab.ptyId === t.ptyId)
        )
      if (!saved) {
        throw new Error(
          'A terminal from an unconfirmed launch could not be checked. Check Agent sessions before restarting.'
        )
      }
      startupPath = saved.startupCwd ?? t.worktreePath
    }
    const uncertainLaunch = confirmedLaunch ? undefined : uncertainFolders.get(startupPath)
    const launch = confirmedLaunch ?? uncertainLaunch
    const workspaceId = rawWorkspaceId(t.worktreeId)
    const inScope =
      granted.has(workspaceId) || launch?.workspaceId.startsWith(`${launch.pluginKey}:`)
    if (!inScope || (!t.agentIdentity && !t.quirkySessionId && !uncertainLaunch)) {
      continue
    }
    const offline = t.verdict === 'unverifiable'
    // An unreachable host cannot say whether the agent runs, so its session stays listed.
    const status = offline
      ? { isRunningAgent: true, status: null }
      : await readTerminalAgent(host, t.handle)
    if (!status?.isRunningAgent && !uncertainLaunch) {
      continue
    }
    const unavailable = uncertainLaunch
      ? 'An earlier agent launch in this workspace has not been confirmed.'
      : offline
        ? 'The host running this terminal is offline.'
        : !t.quirkySessionId
          ? 'Quirky did not start this agent, so it cannot be sent a prompt.'
          : status?.status === 'permission'
            ? 'The agent is waiting for permission.'
            : t.writable
              ? null
              : 'The terminal cannot take input right now.'
    const agent = t.agentIdentity ?? launch?.session?.agent ?? null
    found.push({
      address: t.quirkySessionId ?? null,
      offline,
      pane: t.tabId && t.leafId ? { tabId: t.tabId, leafId: t.leafId } : null,
      row: {
        sessionId: launch?.session?.sessionId ?? t.quirkySessionId ?? t.handle,
        workspaceId: launch?.workspaceId.startsWith(`${launch.pluginKey}:`)
          ? launch.workspaceId
          : workspaceId,
        workspaceName: workspaceName(store, workspaceId, t.worktreePath).slice(0, 300),
        agent,
        title: safeTitle(t.paneTitle ?? t.title, agent),
        state:
          status?.status === 'permission'
            ? 'waiting'
            : status?.status === 'working'
              ? 'active'
              : 'idle',
        unavailable
      }
    })
  }
  const ownChats = new Map(
    launched.flatMap((row) =>
      row.session?.surface === 'chat' ? [[row.session.sessionId, row] as const] : []
    )
  )
  for (const chat of await host.chats()) {
    const workspaceId = rawWorkspaceId(chat.workspaceId)
    const own = ownChats.get(chat.sessionId)
    const inScope = granted.has(workspaceId) || own?.workspaceId.startsWith(`${own.pluginKey}:`)
    // Another caller's chat without a tab, such as a consult's peer, stays out.
    if (!(own ? isLaunchedChatLive(own, chat) : chat.open) || !inScope) {
      continue
    }
    found.push({
      address: chat.sessionId,
      offline: false,
      pane: 'chat',
      row: {
        sessionId: chat.sessionId,
        workspaceId: own?.workspaceId.startsWith(`${own.pluginKey}:`)
          ? own.workspaceId
          : workspaceId,
        workspaceName: workspaceName(store, workspaceId).slice(0, 300),
        agent: chat.agent,
        title: safeTitle(chat.name, chat.agent),
        state: chat.state,
        unavailable: chat.state === 'waiting' ? 'The agent is waiting for an answer.' : null
      }
    })
  }
  return found.slice(0, 200)
}
