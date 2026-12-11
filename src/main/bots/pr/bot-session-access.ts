import {
  AVATAR_MESSAGE_HEADER,
  type AgentTarget
} from '../../../shared/avatar/avatar-agent-contract'
import { sanitizePRText } from '../../../shared/bots/bot-pr-events'
import type { RuntimeWorktreeAgentRow } from '../../../shared/runtime-worktree-contracts'
import { parsePaneKey } from '../../../shared/stable-pane-id'
import { structuredAgentSessionTabId } from '../../../shared/structured-agent-session-projection'
import type { ResolvedBotPR } from './bot-pr-resolve'

export type BotOwnerAgentRow = Pick<
  RuntimeWorktreeAgentRow,
  | 'paneKey'
  | 'parentPaneKey'
  | 'state'
  | 'agentType'
  | 'displayName'
  | 'taskTitle'
  | 'toolName'
  | 'stateStartedAt'
  | 'updatedAt'
  | 'lastAssistantMessage'
  | 'chatProvider'
>

/** The owning session as Quirky resolved it; the target never leaves main. */
export type BotOwner = {
  kind: 'chat' | 'terminal'
  /** Null for a terminal whose pane has no live handle; such an owner can't be messaged. */
  target: Extract<AgentTarget, { kind: 'chat' | 'terminal' }> | null
  /** `chat:<sessionId>` or `terminal:<worktreeId>:<paneKey>`, the key of the message rate floor. */
  targetKey: string
  label: string
  worktreeId: string
  state: RuntimeWorktreeAgentRow['state']
  stateSince: number
  lastActivityAt: number
  toolName: string | null
  live: boolean
  lastAssistantMessage: string | null
}

/** What a bot learns about an owning session: status and timing, never an address. */
export type BotOwningSession = {
  owner: null | {
    kind: 'chat' | 'terminal'
    label: string
    worktreeId: string
    state: RuntimeWorktreeAgentRow['state']
    stateSince: number
    lastActivityAt: number
    toolName: string | null
    live: boolean
    lastPersonInputAt: number | null
    lastBotMessage: { at: number; botName: string } | null
  }
}

export type BotSessionTurn = {
  role: 'user' | 'assistant'
  from: 'person' | 'avatar' | 'bot' | 'agent'
  at: number
  text: string
}

export type BotSessionTurns = BotOwningSession & {
  kind: 'chat' | 'terminal' | null
  turns?: BotSessionTurn[]
  output?: string
  untrusted: true
}

export type BotSessionAccessDeps = {
  /** This host's worktrees and their agent rows, as `worktree.ps` lists them. */
  agentRows(): Promise<{ worktreeId: string; agents: BotOwnerAgentRow[] }[]>
  terminalHandle(paneKey: string): string | null
  chatRunning(sessionId: string): boolean
  /** The avatar's and every bot's chats. */
  isGatedSession(sessionId: string): boolean
  /** The avatar's and every bot's home workspaces. */
  isGatedWorkspace(worktreeId: string): boolean
  lastPersonInputAt(target: AgentTarget): Promise<number | null>
  lastSessionMessage(targetKey: string): { botId: string; at: number } | null
  botName(botId: string): string
  readChat(sessionId: string, limit: number): Promise<BotSessionTurn[]>
  readTerminal(handle: string, lines: number): Promise<string>
}

const CHAT_TAB_PREFIX = structuredAgentSessionTabId('')
const BOT_HEADER_PREFIX = 'From your bot '

function messageText(blocks: unknown): string {
  return Array.isArray(blocks)
    ? blocks
        .flatMap((block: unknown) =>
          typeof block === 'object' &&
          block !== null &&
          Reflect.get(block, 'type') === 'text' &&
          typeof Reflect.get(block, 'text') === 'string'
            ? [String(Reflect.get(block, 'text'))]
            : []
        )
        .join('\n')
    : ''
}

/**
 * A chat's newest `limit` message turns from its journal items, oldest first. A user turn with no
 * sender is yours; one headed by the avatar or a bot is theirs; any other sender is an agent.
 */
export function chatTurnsFromItems(
  items: readonly { body: unknown; observedAt: number }[],
  limit: number
): BotSessionTurn[] {
  const turns = items.flatMap((item): BotSessionTurn[] => {
    const { body } = item
    if (typeof body !== 'object' || body === null || Reflect.get(body, 'kind') !== 'message') {
      return []
    }
    const role = Reflect.get(body, 'role')
    const text = messageText(Reflect.get(body, 'blocks'))
    if ((role !== 'user' && role !== 'assistant') || text.length === 0) {
      return []
    }
    const from: BotSessionTurn['from'] =
      role === 'assistant'
        ? 'agent'
        : Reflect.get(body, 'from') === undefined
          ? 'person'
          : text.startsWith(AVATAR_MESSAGE_HEADER)
            ? 'avatar'
            : text.startsWith(BOT_HEADER_PREFIX)
              ? 'bot'
              : 'agent'
    return [{ role, from, at: item.observedAt, text }]
  })
  return turns.slice(-limit)
}

/** The chat session a structured row's pane key names, or null for a terminal row. */
export function chatSessionIdFromPaneKey(paneKey: string): string | null {
  const parsed = parsePaneKey(paneKey)
  if (parsed === null || !parsed.tabId.startsWith(CHAT_TAB_PREFIX)) {
    return null
  }
  const sessionId = parsed.tabId.slice(CHAT_TAB_PREFIX.length)
  return sessionId.length > 0 ? sessionId : null
}

function ownerFromRow(
  deps: BotSessionAccessDeps,
  worktreeId: string,
  row: BotOwnerAgentRow
): BotOwner | null {
  const base = {
    worktreeId,
    state: row.state,
    stateSince: row.stateStartedAt,
    lastActivityAt: row.updatedAt,
    toolName: row.toolName,
    lastAssistantMessage: row.lastAssistantMessage
  }
  const sessionId = chatSessionIdFromPaneKey(row.paneKey)
  if (sessionId !== null) {
    if (deps.isGatedSession(sessionId)) {
      return null
    }
    return {
      ...base,
      kind: 'chat',
      target: { kind: 'chat', sessionId },
      targetKey: `chat:${sessionId}`,
      label: row.displayName ?? row.taskTitle ?? 'chat',
      live: deps.chatRunning(sessionId)
    }
  }
  if (row.chatProvider === true) {
    return null
  }
  const handle = deps.terminalHandle(row.paneKey)
  return {
    ...base,
    kind: 'terminal',
    target: handle === null ? null : { kind: 'terminal', handle },
    targetKey: `terminal:${worktreeId}:${row.paneKey}`,
    label: row.agentType ?? 'terminal agent',
    live: handle !== null
  }
}

/**
 * The owning session of a PR: the most recently active agent, chat or terminal, across the PR's
 * local worktrees, leaving out the avatar's and bots' sessions and their homes. Ties go to the
 * chat, then the lowest pane key. Null when no such agent runs there.
 */
export async function findOwningSession(
  deps: BotSessionAccessDeps,
  pr: { worktrees: readonly Pick<ResolvedBotPR['worktrees'][number], 'id'>[] }
): Promise<BotOwner | null> {
  const ids = new Set(pr.worktrees.map(({ id }) => id))
  if (ids.size === 0) {
    return null
  }
  const owners = (await deps.agentRows()).flatMap(({ worktreeId, agents }) =>
    ids.has(worktreeId) && !deps.isGatedWorkspace(worktreeId)
      ? agents.flatMap((row) => {
          // a subagent works for its parent, which is the session that owns the PR
          const owner = row.parentPaneKey === null ? ownerFromRow(deps, worktreeId, row) : null
          return owner === null ? [] : [owner]
        })
      : []
  )
  return (
    owners.toSorted(
      (a, b) =>
        b.lastActivityAt - a.lastActivityAt ||
        (a.kind === b.kind ? 0 : a.kind === 'chat' ? -1 : 1) ||
        a.targetKey.localeCompare(b.targetKey)
    )[0] ?? null
  )
}

/** The owner as the bot reads it, with your last input and the last bot message it got. */
export async function describeOwner(
  deps: BotSessionAccessDeps,
  owner: BotOwner | null
): Promise<BotOwningSession> {
  if (owner === null) {
    return { owner: null }
  }
  const lastBot = deps.lastSessionMessage(owner.targetKey)
  return {
    owner: {
      kind: owner.kind,
      label: sanitizePRText(owner.label, 80),
      worktreeId: owner.worktreeId,
      state: owner.state,
      stateSince: owner.stateSince,
      lastActivityAt: owner.lastActivityAt,
      toolName: owner.toolName,
      live: owner.live,
      lastPersonInputAt:
        owner.target === null ? null : await deps.lastPersonInputAt(owner.target).catch(() => null),
      lastBotMessage:
        lastBot === null ? null : { at: lastBot.at, botName: deps.botName(lastBot.botId) }
    }
  }
}

/** The owning session's recent turns, or a terminal agent's recent output, marked as data. */
export async function readOwningSession(
  deps: BotSessionAccessDeps,
  owner: BotOwner | null,
  limit: number,
  terminalLines: number
): Promise<BotSessionTurns> {
  const described = await describeOwner(deps, owner)
  if (owner === null || owner.target === null) {
    return { ...described, kind: owner?.kind ?? null, untrusted: true }
  }
  if (owner.target.kind === 'chat') {
    const turns = await deps.readChat(owner.target.sessionId, limit)
    return { ...described, kind: 'chat', turns: turns.slice(-limit), untrusted: true }
  }
  return {
    ...described,
    kind: 'terminal',
    output: await deps.readTerminal(owner.target.handle, terminalLines),
    untrusted: true
  }
}

/** The item line a read of the owner leaves, such as `Owner: chat "Fix login", waiting for 11 min.` */
export function ownerReadLine(owner: BotOwner | null, now: number): string {
  if (owner === null) {
    return 'Owner: no agent session runs in this PR’s worktree.'
  }
  const minutes = Math.max(0, Math.floor((now - owner.stateSince) / 60_000))
  const last =
    owner.lastAssistantMessage === null
      ? ''
      : ` Last reply: "${sanitizePRText(owner.lastAssistantMessage, 80)}"`
  return `Owner: ${owner.kind} "${sanitizePRText(owner.label, 60)}", ${owner.state} for ${minutes} min.${last}`
}
