import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { agentSessionLeaseAdmitsWriter } from '../../shared/agent-session-lease-adjudication'
import { defaultAgentChatLabel } from '../../shared/agent-session-chat-label'
import type { AiVaultListResult } from '../../shared/ai-vault-types'
import { historyRowShowsChatName } from '../../shared/structured-chat-row-name'
import type { AiVaultSearchResponse } from '../../shared/ai-vault-search-types'
import type { AiVaultPrepareSessionResumeArgs } from '../../shared/ai-vault-resume-preparation'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import { ensureStructuredAgentSessionHostUnlessRefused } from '../runtime/structured-agent-session-host-refusal'
import {
  listStructuredProviderSessionOwnership,
  type StructuredProviderSessionOwnership
} from '../native-chat/agent-session-wire/structured-provider-session-ownership'
import type { StructuredAgentId } from '../../shared/agent-session-provider-handle'
import {
  sessionHistoryBinaryNames,
  type StructuredAgentResumeInvocation,
  type StructuredAgentSessionHistory
} from '../native-chat/structured-agent-cli-conversations'
import {
  structuredAgentRoster,
  structuredAgentSessionHistory
} from '../runtime/structured-agent-roster'
import { commandName, commandProgramIndex, shellCommands } from './shell-command-words'

/** Whether the client a projection answers opens a chat of this agent from its history row. A row
 *  owned by a chat it cannot open is hidden from it: resuming that row in a terminal is refused. */
export type StructuredChatOpener = (agent: StructuredAgentId) => boolean

export const OPENS_EVERY_STRUCTURED_CHAT: StructuredChatOpener = () => true

export function projectStructuredAiVaultSessions(
  result: AiVaultListResult,
  opensChat: StructuredChatOpener
): AiVaultListResult {
  const owner = ownershipLookup()
  if (!owner) {
    return result
  }
  const sessions = result.sessions.flatMap((session) => {
    const ownership = session.executionHostId === LOCAL_EXECUTION_HOST_ID ? owner(session) : null
    if (!ownership) {
      return [session]
    }
    if (!opensChat(ownership.provider)) {
      return []
    }
    return [{ ...session, ...ownedRow(session.agent, ownership) }]
  })
  return sessions.length === result.sessions.length &&
    sessions.every((row, index) => row === result.sessions[index])
    ? result
    : { ...result, sessions }
}

/** Indexed hits name and own a native chat exactly as list rows do; only this host's index can.
 *  An owned hit opens its chat, so it carries no terminal resume command. */
export function projectStructuredAiVaultSearchResponse(
  response: AiVaultSearchResponse,
  opensChat: StructuredChatOpener
): AiVaultSearchResponse {
  const owner = response.kind === 'results' ? ownershipLookup() : null
  if (!owner || response.kind !== 'results') {
    return response
  }
  return {
    ...response,
    hits: response.hits.flatMap((hit) => {
      const ownership = owner(hit)
      if (!ownership) {
        return [hit]
      }
      if (!opensChat(ownership.provider)) {
        return []
      }
      const { resumeCommand: _resumeCommand, ...owned } = hit
      return [{ ...owned, ...ownedRow(hit.agent, ownership) }]
    })
  }
}

/** The hits once the chat host is installed; plain hits if it will not install, since owning and
 *  naming them must never cost the user the search. */
export async function searchWithStructuredOwners(
  search: Promise<AiVaultSearchResponse>,
  options: {
    ensureHost?: (() => Promise<unknown>) | undefined
    opensChat: StructuredChatOpener
  }
): Promise<AiVaultSearchResponse> {
  const { ensureHost } = options
  const hostReady = ensureHost
    ? ensureStructuredAgentSessionHostUnlessRefused(ensureHost).then(
        () => true,
        (error: unknown) => {
          console.warn('[ai-vault-search] returning hits without native chat owners', error)
          return false
        }
      )
    : true
  const response = await search
  return (await hostReady)
    ? projectStructuredAiVaultSearchResponse(response, options.opensChat)
    : response
}

function ownedRow(rowAgent: string, ownership: StructuredProviderSessionOwnership) {
  const structuredSession = {
    sessionId: ownership.sessionId,
    workspaceId: ownership.workspaceId,
    ...(ownership.provider === 'antigravity' ? { antigravityTerminalCopy: true as const } : {}),
    ...(ownership.isReadOnly ? { isReadOnly: true as const } : {})
  }
  return historyRowShowsChatName(rowAgent)
    ? {
        title: ownership.conversationName ?? defaultAgentChatLabel(ownership.provider),
        structuredSession
      }
    : { structuredSession }
}

/** One index per projection: a list holds hundreds of rows, each once searched every record. */
function ownershipLookup():
  | ((row: { agent: string; sessionId: string }) => StructuredProviderSessionOwnership | null)
  | null {
  if (!getStructuredAgentSessionHost()) {
    return null
  }
  const byProviderSession = new Map<string, StructuredProviderSessionOwnership>()
  const listed = listOwnership()
  const historyRowOwners = indexHistoryRowOwners(listed)
  for (const ownership of listed) {
    const key = `${ownership.provider}\0${ownership.providerSessionId}`
    if (!byProviderSession.has(key)) {
      byProviderSession.set(key, ownership)
    }
  }
  return (row) => {
    for (const owner of historyRowOwners(row.agent)) {
      const ownership = byProviderSession.get(`${owner}\0${row.sessionId}`)
      if (ownership) {
        return ownership
      }
    }
    return null
  }
}

/** The agents whose chats own history rows listed under each row agent: one CLI can run as
 *  several. A stored chat of an agent no longer run keeps its rows owned. */
function indexHistoryRowOwners(
  listed: readonly StructuredProviderSessionOwnership[]
): (rowAgent: string) => readonly StructuredAgentId[] {
  const owners = new Map<string, StructuredAgentId[]>()
  const agents = new Set([
    ...structuredAgentRoster.metadata().map(({ definition }) => definition.agent),
    ...listed.map(({ provider }) => provider)
  ])
  for (const agent of agents) {
    for (const rowAgent of structuredAgentSessionHistory(agent)?.rowAgents ?? []) {
      owners.set(rowAgent, [...(owners.get(rowAgent) ?? []), agent])
    }
  }
  return (rowAgent) => owners.get(rowAgent) ?? []
}

/** A fork keeps the chat's `access`, and an agent in a terminal has every tool. */
export const READ_ONLY_CHAT_TERMINAL_REFUSAL =
  "This chat is read-only or held to its own folder, so it can't be opened in a terminal."

export function assertLegacyAiVaultResumeAllowed(args: AiVaultPrepareSessionResumeArgs): void {
  const ownership = findResumeOwnership(args)
  // A fork writes a new conversation, and preparing its home never writes this one.
  if (ownership && !args.fork) {
    refuseLegacyWriter(ownership)
  }
  if (ownership?.isReadOnly) {
    throw new Error(READ_ONLY_CHAT_TERMINAL_REFUSAL)
  }
}

export async function assertLegacyAiVaultResumeCommandAllowed(
  command: string,
  ensureHost: () => Promise<void>
): Promise<void> {
  const invocations = parseResumeInvocations(command)
  if (invocations.length === 0) {
    return
  }
  // A terminal command is not a chat: with chats refused here there is no ownership to check.
  await ensureStructuredAgentSessionHostUnlessRefused(ensureHost)
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return
  }
  for (const ownership of listOwnership()) {
    if (invocations.some((invocation) => resumesOwnedSession(invocation, ownership))) {
      refuseLegacyWriter(ownership)
    }
  }
}

/** The chat that owns the row a resume or fork names; null when none does. */
export function findResumeOwnership(
  args: Pick<AiVaultPrepareSessionResumeArgs, 'agent' | 'sessionId' | 'filePath'>
): StructuredProviderSessionOwnership | null {
  const listed = listOwnership()
  const owners = new Set(indexHistoryRowOwners(listed)(args.agent))
  const owned = listed.filter((ownership) => owners.has(ownership.provider))
  const fileName = args.filePath.split(/[\\/]/).at(-1) ?? ''
  return (
    (args.sessionId
      ? owned.find((ownership) => ownership.providerSessionId === args.sessionId)
      : undefined) ??
    owned.find((ownership) => fileName.includes(ownership.providerSessionId)) ??
    null
  )
}

function listOwnership(): StructuredProviderSessionOwnership[] {
  const host = getStructuredAgentSessionHost()
  return host ? listStructuredProviderSessionOwnership(host.deps.store.listRecords()) : []
}

function resumesOwnedSession(
  invocation: ResumeInvocation,
  ownership: StructuredProviderSessionOwnership
): boolean {
  // Agents that list under one row agent share its conversations, so any of their CLIs writes them.
  const shared = structuredAgentSessionHistory(ownership.provider)?.rowAgents
  if (
    invocation.provider !== ownership.provider &&
    !invocation.history.rowAgents.some((rowAgent) => shared?.includes(rowAgent))
  ) {
    return false
  }
  // A target-less resume (--last, --continue, or a bare --resume/-r) may pick
  // any provider session, so it cannot be admitted while one is structured.
  // Only an explicit target that names a different session is safe.
  if (invocation.target === null) {
    return true
  }
  const matches = invocation.history.resumeTargetMatches ?? sameIdInAnyCase
  return matches(invocation.target, ownership.providerSessionId)
}

function sameIdInAnyCase(target: string, rowSessionId: string): boolean {
  return target.toLowerCase() === rowSessionId.toLowerCase()
}

type ResumeInvocation = StructuredAgentResumeInvocation & {
  provider: StructuredAgentId
  history: StructuredAgentSessionHistory
}

function parseResumeInvocations(command: string): ResumeInvocation[] {
  // One binary can run the chats of several agents; a resume of it is checked against each.
  type Resumer = { agent: StructuredAgentId; history: StructuredAgentSessionHistory }
  const binaries = new Map<string, Resumer[]>()
  const resumers: Resumer[] = [
    ...structuredAgentRoster.metadata().map(({ definition, sessionHistory }) => ({
      agent: definition.agent,
      history: sessionHistory
    })),
    ...structuredAgentRoster.absentAgents().map(({ agent, sessionHistory }) => ({
      agent,
      history: sessionHistory
    }))
  ]
  for (const resumer of resumers) {
    for (const name of sessionHistoryBinaryNames(resumer.history)) {
      binaries.set(name, [...(binaries.get(name) ?? []), resumer])
    }
  }
  // Only a command's program can resume: a name elsewhere is an argument or prompt text
  // ("Fix the Pi --resume flag", `claude --model pi -r x`).
  const invocations: ResumeInvocation[] = []
  for (const words of shellCommands(command)) {
    const program = commandProgramIndex(words)
    for (const { agent, history } of binaries.get(commandName(words[program] ?? '')) ?? []) {
      const invocation = history.parseResumeArgs(words.slice(program + 1))
      if (invocation) {
        invocations.push({
          ...invocation,
          provider: agent,
          history
        })
      }
    }
  }
  return invocations
}

function refuseLegacyWriter(ownership: StructuredProviderSessionOwnership): never {
  throw new Error(
    agentSessionLeaseAdmitsWriter(ownership.lease)
      ? 'agent_session_conflict'
      : 'agent_session_ownership_unknown'
  )
}
