import { realpath } from 'node:fs/promises'
import {
  readAgentSessionLaunchBounds,
  type AgentSessionLaunchBounds
} from '../../shared/agent-session-launch-bounds'
import { createStructuredAgentSessionId } from '../../shared/structured-agent-session-create'
import { isSlashCommandDraft } from '../../shared/native-chat-slash-commands'
import {
  agentSessionSendBodyFingerprint,
  structuredAgentSessionSendBody
} from '../../shared/structured-agent-session-send-mutation'
import { SendBody } from '../../shared/rpc-contract/structured-agent-session-message-params'
import type { SessionStartChatResult } from '../../shared/plugins/session-chats'
import type { SessionLaunchParams } from '../../shared/plugins/session-operations'
import { TUI_AGENT_DISPLAY_NAMES } from '../../shared/tui-agent-display-names'
import { isTuiAgent } from '../../shared/tui-agent-config'
import { registeredStructuredAgents } from '../agent-launch/agent-launch-mode'
import { normalizeModelForPricing } from '../claude-usage/claude-model-pricing'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import { mintAgentSessionOperationId } from '../runtime/orchestration/structured-pointer-operation-id'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { createStructuredAgentSessionForWorktree } from '../runtime/rpc/methods/structured-agent-session-create'
import { chatAccessProblem, restrictedChatProblem } from './plugin-chat-isolation'
import type { operationFile } from './plugin-operation-file'
import { launchPrompt, type SessionLaunchRequest } from './plugin-session-launch-request'
import {
  chatLaunchMessageId,
  isChatLaunch,
  mintChatLaunchId,
  type LaunchRow,
  type StartedSession
} from './plugin-session-launches'
import { requireChatHost, type PluginSessionRuntime } from './plugin-session-runtime'
import type { ChatStart, SessionChatBounds } from './plugin-sessions'

type Refusal = Extract<SessionStartChatResult, { status: 'refused' }>

const OTHER_SETTINGS = 'This operation already started a session with different settings.'

export type ChatLaunch = {
  key: string
  pluginKey: string
  params: SessionLaunchParams & SessionChatBounds
  custodyProjectKey: string
}

function refused(code: Refusal['code'], reason: string): Refusal {
  return { status: 'refused', code, reason: reason.slice(0, 1000) }
}

function startedResult(session: StartedSession, isUndelivered: boolean): SessionStartChatResult {
  const { sessionId, agent, model, startedAt } = session
  return {
    status: 'started',
    sessionId,
    agent,
    model,
    startedAt,
    ...(isUndelivered ? { promptDelivered: false as const } : {})
  }
}

/** Whether the host gave the first prompt up, as it does when it restarts before handing it over. */
async function isPromptUndelivered(
  host: StructuredAgentSessionHost,
  sessionId: string,
  messageId: string
): Promise<boolean> {
  const journal = await host.conversationJournal(sessionId)
  return journal.submission(messageId)?.dispatchState === 'rejected'
}

/** A chat that only reads runs without the person's own settings and keys too. */
function isIsolatedChat({ isolation, access }: SessionChatBounds): boolean {
  return isolation !== undefined || access !== undefined
}

/** A plugin's disposable write chat: only what explicitly asked for `access: 'restricted'`. */
function isRestrictedChat({ access }: SessionChatBounds): boolean {
  return access === 'restricted'
}

function launchBounds(
  params: ChatLaunch['params'],
  requestedAt: number,
  disposablePath?: string
): AgentSessionLaunchBounds {
  const { limits, access } = params
  return {
    v: 1,
    ...limits,
    ...(limits?.activeMs ? { deadlineAt: requestedAt + limits.activeMs } : {}),
    ...(isIsolatedChat(params) ? { isIsolated: true as const } : {}),
    ...(access ? { access } : {}),
    ...(access === 'restricted' && disposablePath ? { disposablePath } : {})
  }
}

function hasBounds(
  record: Parameters<typeof readAgentSessionLaunchBounds>[0],
  params: ChatLaunch['params']
): boolean {
  const { limits, access } = params
  const bounds = readAgentSessionLaunchBounds(record)
  return (
    bounds !== 'unreadable' &&
    (bounds?.askedCostMicros ?? bounds?.costMicros) === limits?.costMicros &&
    bounds?.activeMs === limits?.activeMs &&
    (bounds?.isIsolated === true) === isIsolatedChat(params) &&
    bounds?.access === access
  )
}

/** Whether the chat's saved first message is this one. A chat that no longer has it can't tell. */
async function hasPrompt(
  host: StructuredAgentSessionHost,
  sessionId: string,
  row: LaunchRow,
  params: ChatLaunch['params']
): Promise<boolean> {
  const journal = await host.conversationJournal(sessionId)
  const first = journal.submission(chatLaunchMessageId(row))
  const body = structuredAgentSessionSendBody(launchPrompt(params), [])
  return !first || first.payloadFingerprint === agentSessionSendBodyFingerprint(sessionId, body)
}

/** Why this chat can't be held to its cost limit, or null when it can. */
function costLimitRefusal({
  agent,
  model,
  limits
}: ChatLaunch['params']): Pick<Refusal, 'code' | 'reason'> | null {
  if (limits?.costMicros === undefined) {
    return null
  }
  if (agent !== 'claude') {
    const name = isTuiAgent(agent) ? TUI_AGENT_DISPLAY_NAMES[agent] : agent
    return {
      code: 'limit_unsupported',
      reason: `Quirky can't limit what ${name} spends. It can only limit the time.`
    }
  }
  return model && normalizeModelForPricing(model)
    ? null
    : {
        code: 'model_unpriced',
        reason: model
          ? `Quirky doesn't know the price of ${model}, so it can't limit the cost.`
          : 'A cost limit needs a model to be named.'
      }
}

/**
 * Starts chats that have no tab. The chat and its prompt are saved in one write under ids taken
 * from the launch row, so after a crash there is either the whole chat or none.
 */
export function chatSessionLauncher(
  runtime: QuirkyRuntimeService,
  sessions: PluginSessionRuntime,
  launches: ReturnType<typeof operationFile<LaunchRow>>,
  prepare: (
    pluginKey: string,
    params: SessionLaunchParams
  ) => Promise<SessionLaunchRequest | Refusal>,
  recordLaunch: (key: string, row: LaunchRow) => Promise<void>
) {
  const starting = new Map<string, Promise<ChatStart>>()

  const settle = async (
    { key, params }: ChatLaunch,
    row: LaunchRow,
    host: StructuredAgentSessionHost,
    sessionId: string,
    agent: string
  ) => {
    const messageId = chatLaunchMessageId(row)
    const isUndelivered = await isPromptUndelivered(host, sessionId, messageId)
    const session: StartedSession = {
      sessionId,
      surface: 'chat',
      agent,
      model: params.model ?? null,
      startedAt: new Date(
        host.deps.store.getRecord(sessionId)?.createdAt ?? Date.now()
      ).toISOString(),
      handle: sessionId,
      paneKey: null
    }
    await launches.set(key, { ...row, session })
    if (params.title) {
      await sessions.renameChat(sessionId, params.title).catch((error: unknown) => {
        console.warn('[plugin-sessions] could not title a started chat', error)
      })
    }
    return startedResult(session, isUndelivered)
  }

  /** The chat an earlier attempt of this launch founded, whichever agent it asked for. */
  const founded = (host: StructuredAgentSessionHost, row: LaunchRow) => {
    for (const agent of registeredStructuredAgents()) {
      const sessionId = chatSessionId(agent, row)
      if (host.deps.store.isSessionUnreadable(sessionId)) {
        throw new Error('Launch outcome unknown: the chat it may have started cannot be read.')
      }
      if (host.deps.store.getRecord(sessionId)) {
        return { sessionId, agent }
      }
    }
    return null
  }

  /** A repeat answers the first chat, which keeps the prompt and bounds it was started with. */
  const refuseOtherStart = async (
    { key, params }: ChatLaunch,
    result: SessionStartChatResult
  ): Promise<SessionStartChatResult> => {
    const host = result.status === 'started' ? getStructuredAgentSessionHost() : null
    const row = host ? await launches.get(key) : undefined
    if (result.status !== 'started' || !host || !row) {
      return result
    }
    const record = host.deps.store.getRecord(result.sessionId)
    return !record ||
      (hasBounds(record, params) && (await hasPrompt(host, result.sessionId, row, params)))
      ? result
      : refused('operation_reused', OTHER_SETTINGS)
  }

  /** What an earlier attempt of this launch came to, or null when it founded no chat. */
  const startedEarlier = async (
    launch: ChatLaunch,
    recorded: LaunchRow
  ): Promise<SessionStartChatResult | null> => {
    if (!isChatLaunch(recorded)) {
      return refused('operation_reused', OTHER_SETTINGS)
    }
    const host = await requireChatHost(runtime)
    if (recorded.session) {
      const { session } = recorded
      return startedResult(
        session,
        host.deps.store.getRecord(session.sessionId) !== null &&
          (await isPromptUndelivered(host, session.sessionId, chatLaunchMessageId(recorded)))
      )
    }
    const chat = founded(host, recorded)
    return chat ? settle(launch, recorded, host, chat.sessionId, chat.agent) : null
  }

  const begin = async (
    launch: ChatLaunch,
    recorded: LaunchRow | undefined,
    requestedAt: number
  ): Promise<SessionStartChatResult> => {
    const { key, pluginKey, params, custodyProjectKey } = launch
    // Nothing was founded, so from here a refusal is the whole truth, also for a repeat.
    const refuse = async (code: Refusal['code'], reason: string) => {
      await launches.delete(key)
      return refused(code, reason)
    }
    const request = await prepare(pluginKey, params)
    if (request.status === 'refused') {
      return refuse(request.code, request.reason)
    }
    const { agent } = params
    const unsupported = `Quirky can't run ${isTuiAgent(agent) ? TUI_AGENT_DISPLAY_NAMES[agent] : agent} as a chat here.`
    if (!registeredStructuredAgents().includes(agent)) {
      return refuse('chat_unsupported', unsupported)
    }
    const unlimited = costLimitRefusal(params)
    if (unlimited) {
      return refuse(unlimited.code, unlimited.reason)
    }
    const workspacePath = isIsolatedChat(params)
      ? (request.wire.cwd ??
        (await runtime.resolveStructuredAgentSessionLocalWorkspacePath(
          request.wire.target.worktree
        )))
      : null
    if (isIsolatedChat(params) && !workspacePath) {
      return refuse(
        'access_unsupported',
        'This chat starts only in a workspace Quirky could resolve.'
      )
    }
    const exposed = workspacePath
      ? await chatAccessProblem(
          runtime,
          { agent, isReadOnly: params.access === 'read-only' },
          workspacePath
        )
      : null
    if (exposed) {
      return refuse('access_unsupported', exposed)
    }
    if (isRestrictedChat(params)) {
      const restricted = await restrictedChatProblem({
        hostId: params.hostId,
        workspaceKind: request.workspaceKind,
        costMicros: params.limits?.costMicros,
        workspacePath
      })
      if (restricted) {
        return refuse(restricted.code, restricted.reason)
      }
      // The folder approved above must still be the folder about to be dispatched to.
      const approvedPath = request.canonicalWorkspacePath
      const currentPath = workspacePath ? await realpath(workspacePath).catch(() => null) : null
      if (!approvedPath || currentPath !== approvedPath) {
        return refuse(
          'access_unsupported',
          'This chat starts only in the disposable folder it was approved for.'
        )
      }
    }
    const prompt = launchPrompt(params)
    const body = SendBody.safeParse(structuredAgentSessionSendBody(prompt, []))
    if (!body.success) {
      return refuse('launch_failed', 'The prompt is empty or too large for a chat.')
    }
    // Claude runs its own commands without a tool call, so no permission or limit holds them.
    if (isSlashCommandDraft(prompt)) {
      return refuse('launch_failed', "A prompt can't start with a slash.")
    }
    const row: LaunchRow = recorded ?? {
      pluginKey,
      projectKey: custodyProjectKey,
      workspaceId: params.workspaceId,
      hostId: params.hostId ?? 'local',
      launchId: mintChatLaunchId(key)
    }
    if (!recorded) {
      await recordLaunch(key, row)
    }
    const sessionId = chatSessionId(agent, row)
    const created = await createStructuredAgentSessionForWorktree({
      runtime,
      ensureHost: () => requireChatHost(runtime),
      caller: { callerKey: `plugin-chat:${pluginKey}` },
      envelope: {
        sessionId,
        // The session id is what a repeat is known by; the host refuses an operation id this old.
        clientOperationId: mintAgentSessionOperationId(Date.now()),
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      },
      worktree: request.wire.target.worktree,
      agent,
      activate: false,
      atRest: true,
      publishTab: false,
      firstMessage: { clientMessageId: chatLaunchMessageId(row), body: body.data },
      // The permission mode comes from the person's settings, but for a chat that only reads: an older
      // Quirky doesn't know its bounds, and then at least asks before each change.
      ...(params.limits || isIsolatedChat(params)
        ? {
            foundingSeed: {
              launchBounds: launchBounds(params, requestedAt, request.canonicalWorkspacePath),
              ...(params.access === 'read-only' ? { permissionMode: 'ask' } : {})
            }
          }
        : {}),
      ...(request.wire.sessionOptions ? { options: request.wire.sessionOptions } : {}),
      ...(request.wire.cwd ? { hostLaunchDirectory: request.wire.cwd } : {})
    })
    const host = getStructuredAgentSessionHost()
    const chat = host && (created.ok ? { sessionId, agent } : founded(host, row))
    if (host && chat) {
      return settle(launch, row, host, chat.sessionId, chat.agent)
    }
    if (created.ok) {
      throw new Error('Launch outcome unknown: the chat host stopped.')
    }
    const { code, details, message } = created.refusal
    if (code === 'agent_session_operation_unknown') {
      throw new Error(`Launch outcome unknown: ${message}`)
    }
    return details?.reason === 'hostUnsupported'
      ? refuse('chat_unsupported', unsupported)
      : refuse('launch_failed', message)
  }

  const run = async (launch: ChatLaunch, requestedAt: number): Promise<ChatStart> => {
    const recorded = await launches.get(launch.key)
    const earlier = recorded ? await startedEarlier(launch, recorded) : null
    return earlier
      ? { result: earlier, isRepeat: true }
      : { result: await begin(launch, recorded, requestedAt), isRepeat: false }
  }

  return {
    isStarting: (key: string) => starting.has(key),
    /** Settles once no chat is starting under this operation. */
    settled: async (key: string) => {
      await starting.get(key)?.catch(() => {})
    },
    async start(launch: ChatLaunch): Promise<ChatStart> {
      const active =
        starting.get(launch.key) ??
        run(launch, Date.now()).finally(() => starting.delete(launch.key))
      starting.set(launch.key, active)
      const { result, isRepeat } = await active
      return { result: await refuseOtherStart(launch, result), isRepeat }
    }
  }
}

function chatSessionId(agent: string, row: LaunchRow): string {
  return createStructuredAgentSessionId(agent, () => chatLaunchMessageId(row))
}
