import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { isAgentLaunchResult } from '../../shared/agent-launch-intent'
import { AgentSendResultSchema } from '../../shared/agent-send-wait-contract'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../shared/constants'
import { describeUnconfirmedAgentStop } from '../../shared/pty-liveness-verdict'
import { TUI_AGENT_DISPLAY_NAMES } from '../../shared/tui-agent-display-names'
import { isTuiAgent } from '../../shared/tui-agent-config'
import { isTuiAgentEnabled, pickTuiAgent } from '../../shared/tui-agent-selection'
import type {
  SessionInspectResult,
  SessionLaunchParams,
  SessionLaunchResult
} from '../../shared/plugins/session-operations'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { operationFile, operationKey } from './plugin-operation-file'
import {
  launchedTerminal,
  openSessions,
  readTerminalAgent,
  readFreshTerminals,
  readTerminals
} from './plugin-session-inventory'
import { PluginSessionReceipts } from './plugin-session-receipt'
import {
  launchRow,
  type LaunchRow,
  type SessionAddress,
  type StartedSession
} from './plugin-session-launches'
import { installPluginSessionCloseGuard } from './plugin-session-close-guard'
import { pluginSessionRuntime, type PluginSessionRuntime } from './plugin-session-runtime'
import { agentStarts, reviewedPermissionOption, startsAsReviewed } from './plugin-session-starts'
import {
  pluginFolderPath,
  sessionWorkspace,
  type ProjectWorkspaces
} from './plugin-session-workspaces'
import type { SessionsPort } from './plugin-sessions'
import { childSessions } from './plugin-child-sessions'
import { pluginSessionEvidence, type PluginSessionEvidence } from './plugin-session-evidence'

const LAUNCH_GRACE_MS = 60_000
const OUTCOME_UNKNOWN = /agent_session_operation_(unknown|conflict|expired)/

const terminalCloseReceipt = z.object({
  close: z.object({
    ptyKilled: z.boolean(),
    ptyStopVerdict: z.enum(['live', 'unverifiable']).optional(),
    ptyStopReason: z.string().optional()
  })
})

type Refusal = Extract<SessionLaunchResult, { status: 'refused' }>

function refused(code: Refusal['code'], reason: string): Refusal {
  return { status: 'refused', code, reason: reason.slice(0, 1000) }
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/** A stable request id in the UUID shape `agent.send` requires. */
function sendRequestId(key: string): string {
  const hex = digest(key)
  return [0, 8, 12, 16, 20].map((start, i) => hex.slice(start, [8, 12, 16, 20, 32][i])).join('-')
}

function startedResult(row: LaunchRow, session: StartedSession): SessionLaunchResult {
  const { sessionId, surface, agent, model, startedAt } = session
  return {
    status: 'started',
    sessionId,
    surface,
    agent,
    model,
    startedAt,
    ...(row.promptUndelivered ? { promptDelivered: false as const } : {})
  }
}

/**
 * Host-owned sessions@1 and sessions.directory@1: real agents, started and messaged through the
 * same RPC methods the app uses. Retrying an operation never starts or sends twice.
 */
export function sessionsOwner(
  store: Store,
  runtime: QuirkyRuntimeService,
  profileDirectory: string,
  host: PluginSessionRuntime = pluginSessionRuntime(runtime),
  evidence: PluginSessionEvidence = pluginSessionEvidence(runtime)
): SessionsPort & Required<Pick<SessionsPort, 'children'>> {
  const launches = operationFile(join(profileDirectory, 'plugin-sessions.json'), launchRow)
  const sends = operationFile(
    join(profileDirectory, 'plugin-session-sends.json'),
    z.enum(['pending', 'sent'])
  )
  const launching = new Map<string, Promise<SessionLaunchResult>>()
  const receipts = new PluginSessionReceipts(profileDirectory, launches, host)
  installPluginSessionCloseGuard(runtime, async () =>
    (await launches.entries()).map(([, row]) => row)
  )

  const launchedBy = async (pluginKey: string, projectKey: string) =>
    (await launches.entries())
      .map(([, row]) => row)
      .filter((row) => row.pluginKey === pluginKey && row.projectKey === projectKey)

  const findLaunched = async (pluginKey: string, projectKey: string, sessionId: string) =>
    receipts.find(await launchedBy(pluginKey, projectKey), sessionId)

  /** The `agent.launch` request for these params, or why it cannot be made. */
  const launchRequest = (pluginKey: string, params: SessionLaunchParams) => {
    if (params.continueSessionId) {
      return refused(
        'launch_failed',
        'Continuing an earlier session is not supported; launch without continueSessionId.'
      )
    }
    if (params.hostId?.startsWith('runtime:')) {
      return refused('peer_offline', 'Agents cannot be started on a paired host from here.')
    }
    if (!isTuiAgent(params.agent)) {
      return refused('agent_unavailable', `Unknown agent: ${params.agent}`)
    }
    // The dispatcher already checked the grant; this only tells the id's kind apart.
    const id = params.workspaceId.replace(/^(worktree|folder):/, '')
    const isFolder = store.getFolderWorkspaces().some((folder) => folder.id === id)
    const workspace = sessionWorkspace(pluginKey, params.workspaceId, {
      worktreeIds: isFolder ? [] : [id],
      folderIds: isFolder ? [id] : []
    })
    if (!workspace) {
      return refused('workspace_not_found', 'Workspace not found.')
    }
    const prompt = [params.systemPrompt, params.prompt].filter(Boolean).join('\n\n')
    const sessionOptions = {
      ...(params.model ? { model: params.model } : {}),
      ...(params.effort ? { effort: params.effort } : {}),
      ...(params.reviewed ? reviewedPermissionOption(params.agent, params.reviewed) : {})
    }
    const surface = params.reviewed?.surface ?? (params.interactive ? 'terminal' : undefined)
    let cwd: string | undefined
    let selector: string
    if (workspace.kind === 'plugin-folder') {
      cwd = pluginFolderPath(profileDirectory, pluginKey, workspace.name)
      if (!existsSync(cwd)) {
        return refused('workspace_not_found', 'Plugin folder not found.')
      }
      // Why floating: a plugin folder is no registered workspace, only a directory to start in.
      selector = `id:${FLOATING_TERMINAL_WORKTREE_ID}`
    } else {
      selector = workspace.kind === 'folder' ? `id:folder:${workspace.id}` : `id:${workspace.id}`
    }
    return {
      status: 'ready' as const,
      workspaceKey:
        workspace.kind === 'plugin-folder'
          ? null
          : workspace.kind === 'folder'
            ? `folder:${workspace.id}`
            : workspace.id,
      wire: {
        agent: params.agent,
        target: { kind: 'existing' as const, worktree: selector },
        presentation: 'background' as const,
        ...(prompt ? { prompt: { text: prompt, delivery: 'submit' as const } } : {}),
        ...(Object.keys(sessionOptions).length > 0 ? { sessionOptions } : {}),
        ...(surface ? { surface } : {}),
        ...(cwd ? { cwd } : {})
      }
    }
  }

  const rename = async (session: SessionAddress, handle: string, title: string) => {
    if (session.surface === 'chat') {
      await host.renameChat(session.sessionId, title)
      return
    }
    const response = await host.call('terminal.rename', { terminal: handle, title })
    if (!response.ok) {
      throw new Error(response.message)
    }
  }

  const runLaunch = async (
    key: string,
    pluginKey: string,
    params: SessionLaunchParams,
    custodyProjectKey: string
  ): Promise<SessionLaunchResult> => {
    const recorded = await launches.get(key)
    if (recorded?.session) {
      return startedResult(recorded, recorded.session)
    }
    const request = launchRequest(pluginKey, params)
    if (request.status === 'refused') {
      if (recorded) {
        // An earlier attempt may have started it, so this cannot claim nothing did.
        throw new Error(`Launch outcome unknown: ${request.reason}`)
      }
      return request
    }
    if (!recorded && isTuiAgent(params.agent)) {
      const settings = store.getSettings()
      if (!isTuiAgentEnabled(params.agent, settings.disabledTuiAgents)) {
        return refused('agent_unavailable', `${params.agent} is turned off in Settings.`)
      }
      if (params.reviewed && !startsAsReviewed(params.agent, params.reviewed, settings)) {
        return refused(
          'agent_unavailable',
          'The permissions this agent starts with changed after they were reviewed.'
        )
      }
    }
    const unserved =
      !recorded && request.workspaceKey ? await host.unservedReason(request.workspaceKey) : null
    if (unserved) {
      return refused('peer_offline', unserved)
    }
    const row: LaunchRow = recorded ?? {
      pluginKey,
      // the requesting workstream retains custody; workspace grants are checked against its actual project.
      projectKey: custodyProjectKey,
      workspaceId: params.workspaceId,
      hostId: params.hostId ?? 'local',
      launchId: `${Date.now()}-${digest(key).slice(0, 32)}`
    }
    if (!recorded) {
      await receipts.clearStop(key)
      await launches.set(key, row)
    }
    const response = await host.call('agent.launchReplay', {
      ...request.wire,
      operationId: row.launchId
    })
    if (!response.ok) {
      const failure = `${response.code}: ${response.message}`
      if (OUTCOME_UNKNOWN.test(failure)) {
        throw new Error(`Launch outcome unknown: ${failure}`)
      }
      await launches.delete(key)
      return refused(/\bssh\b/i.test(failure) ? 'peer_offline' : 'launch_failed', response.message)
    }
    const result = response.result
    if (!isAgentLaunchResult(result)) {
      throw new Error('Launch outcome unknown: unreadable launch result.')
    }
    const { outcome } = result
    let sessionId = outcome.kind === 'structured' ? outcome.sessionId : outcome.handle
    if (outcome.kind === 'terminal') {
      // The agent already runs, so a failed listing only costs the stabler id.
      const terminals = await readTerminals(host).catch(() => [])
      sessionId =
        terminals.find((t) => t.handle === outcome.handle)?.quirkySessionId ?? outcome.handle
    }
    const session: StartedSession = {
      sessionId,
      surface: outcome.kind === 'structured' ? 'chat' : 'terminal',
      agent: params.agent,
      model: params.model ?? null,
      startedAt: new Date().toISOString(),
      handle: outcome.handle,
      paneKey: outcome.kind === 'terminal' ? (outcome.paneKey ?? null) : null
    }
    const settled: LaunchRow = {
      ...row,
      session,
      ...(result.prompt?.outcome === 'not-delivered' ? { promptUndelivered: true as const } : {})
    }
    await launches.set(key, settled)
    if (params.title) {
      await rename(session, outcome.handle, params.title).catch((error: unknown) => {
        console.warn('[plugin-sessions] could not title a launched session', error)
      })
    }
    return startedResult(settled, session)
  }

  const inspectLaunched = async (
    session: SessionAddress,
    workspaceId: string
  ): Promise<Pick<SessionInspectResult, 'state' | 'waitingReason' | 'asleep'>> => {
    const of = (state: SessionInspectResult['state'], waitingReason: string | null = null) => ({
      state,
      waitingReason
    })
    const stopped = () => ({
      ...of('ended'),
      ...(session.paneKey && host.isAsleep(workspaceId, session.paneKey)
        ? { asleep: true as const }
        : {})
    })
    if (session.surface === 'chat') {
      const chat = (await host.chats()).find((c) => c.sessionId === session.sessionId)
      if (!chat?.open) {
        return of('ended')
      }
      return of(chat.state, chat.state === 'waiting' ? 'Waiting for an answer.' : null)
    }
    // absent only counts from a fresh process listing; this throws without one.
    const match =
      launchedTerminal(host, session, await readTerminals(host)) ??
      launchedTerminal(host, session, await readFreshTerminals(host))
    if (!match || match.exitCause || match.verdict === 'exited') {
      return stopped()
    }
    if (match.verdict === 'unverifiable') {
      throw new Error('peer_offline: the host running this session cannot be reached.')
    }
    const status = await readTerminalAgent(host, match.handle)
    if (!status) {
      return stopped()
    }
    if (status.status === 'permission') {
      return of('waiting', 'Waiting for permission.')
    }
    if (status.status === 'working') {
      return of('active')
    }
    if (status.isRunningAgent) {
      return of('idle')
    }
    // A starting agent is not yet detected in its shell.
    return of(Date.now() - Date.parse(session.startedAt) < LAUNCH_GRACE_MS ? 'active' : 'ended')
  }

  const open = async (pluginKey: string, projectKey: string, scope: ProjectWorkspaces) =>
    openSessions(host, store, scope, await launchedBy(pluginKey, projectKey), profileDirectory)

  return {
    receipts,
    children: childSessions(host, evidence, async (key) => ({
      starting: launching.has(key),
      launch: await launches.get(key)
    })),

    async recordedLaunch(pluginKey, params, custodyProjectKey) {
      const row = await launches.get(operationKey(pluginKey, custodyProjectKey, params.operationId))
      const session = row?.session
      if (!row || !session) {
        return 'none'
      }
      return row.workspaceId === params.workspaceId &&
        row.hostId === (params.hostId ?? 'local') &&
        session.agent === params.agent &&
        session.model === (params.model ?? null)
        ? 'session'
        : 'mismatch'
    },

    async forgetLaunch(pluginKey, operationId, custodyProjectKey) {
      await launches.delete(operationKey(pluginKey, custodyProjectKey, operationId))
    },

    launch(pluginKey, params, custodyProjectKey = params.projectKey) {
      const key = operationKey(pluginKey, custodyProjectKey, params.operationId)
      const active = launching.get(key)
      if (active) {
        return active
      }
      const promise = runLaunch(key, pluginKey, params, custodyProjectKey).finally(() =>
        launching.delete(key)
      )
      launching.set(key, promise)
      return promise
    },

    async stop(pluginKey, params) {
      const session = (await findLaunched(pluginKey, params.projectKey, params.sessionId))?.session
      if (!session) {
        return { status: 'not_found' }
      }
      if (session.surface === 'chat') {
        // a hidden tab is no proof: a close hides it before the process has exited.
        if ((await host.chats()).some((c) => c.sessionId === session.sessionId)) {
          await host.stopChat(session.sessionId)
        }
        return { status: 'stopped' }
      }
      // absent only counts from a fresh process listing; this throws without one.
      const running = async () => launchedTerminal(host, session, await readFreshTerminals(host))
      const match = launchedTerminal(host, session, await readTerminals(host)) ?? (await running())
      if (match) {
        const response = await host.call('terminal.close', { terminal: match.handle })
        if (!response.ok) {
          throw new Error(response.message)
        }
        const close = terminalCloseReceipt.safeParse(response.result).data?.close
        // a close also answers when the tab is gone but its process could not be ended.
        if (!close?.ptyKilled && (await running())) {
          throw new Error(describeUnconfirmedAgentStop(close ?? {}))
        }
      }
      return { status: 'stopped' }
    },

    async inspect(pluginKey, params) {
      const found = await findLaunched(pluginKey, params.projectKey, params.sessionId)
      if (!found) {
        return {
          found: false,
          state: 'missing',
          workspaceId: null,
          hostId: null,
          waitingReason: null
        }
      }
      const { row, session } = found
      return {
        found: true,
        ...(await inspectLaunched(session, row.workspaceId)),
        workspaceId: row.workspaceId,
        hostId: row.hostId
      }
    },

    async setTitle(pluginKey, params) {
      const session = (await findLaunched(pluginKey, params.projectKey, params.sessionId))?.session
      if (!session) {
        throw new Error('scope_denied')
      }
      const handle =
        session.surface === 'terminal'
          ? (launchedTerminal(host, session, await readTerminals(host))?.handle ?? session.handle)
          : session.handle
      await rename(session, handle, params.title)
      return { ok: true }
    },

    async agents(_pluginKey, params, scope, withStarts) {
      const requested = params.workspaceId?.replace(/^(worktree|folder):/, '')
      const candidates = [
        ...scope.worktreeIds.map((id) => ({ id, key: id })),
        ...scope.folderIds.map((id) => ({ id, key: `folder:${id}` }))
      ].filter((candidate) => !requested || candidate.id === requested)
      // A project can span hosts, so without a named workspace any served one answers.
      let workspace: string | undefined
      let unserved: string | null = null
      for (const candidate of candidates) {
        const reason = await host.unservedReason(candidate.key)
        if (!reason) {
          workspace = candidate.key
          break
        }
        unserved ??= reason
      }
      if (!workspace && unserved) {
        throw new Error(unserved)
      }
      const response = await host.call(
        'preflight.detectAgents',
        workspace ? { worktreeId: workspace } : {}
      )
      if (!response.ok) {
        throw new Error(response.message)
      }
      const settings = store.getSettings()
      const detected = z
        .array(z.string())
        .parse(response.result)
        .filter(isTuiAgent)
        .filter((agent) => isTuiAgentEnabled(agent, settings.disabledTuiAgents))
      const preferred = pickTuiAgent(settings.defaultTuiAgent, detected, settings.disabledTuiAgents)
      const agents = detected.slice(0, 100).map((id) => ({
        id,
        label: TUI_AGENT_DISPLAY_NAMES[id],
        isDefault: id === preferred
      }))
      return {
        agents: withStarts
          ? await Promise.all(
              agents.map(async (row) => ({
                ...row,
                starts: await agentStarts(host, row.id, workspace, settings)
              }))
            )
          : agents
      }
    },

    async list(pluginKey, params, scope) {
      const sessions = await open(pluginKey, params.projectKey, scope)
      return { sessions: sessions.map((session) => session.row) }
    },

    async send(pluginKey, params, scope) {
      const key = operationKey(pluginKey, params.projectKey, params.operationId)
      const recorded = await sends.get(key)
      if (recorded === 'sent') {
        return { status: 'sent' }
      }
      const target = (await open(pluginKey, params.projectKey, scope)).find(
        (session) => session.row.sessionId === params.sessionId
      )
      if (!target) {
        if (recorded) {
          throw new Error('Send outcome unknown: the session is no longer open.')
        }
        return { status: 'refused', code: 'not_found', reason: 'No such open session.' }
      }
      // Why skipped on retry: the first attempt may be why the agent is busy now.
      if (!recorded && target.row.unavailable) {
        return {
          status: 'refused',
          code: target.offline ? 'peer_offline' : 'not_ready',
          reason: target.row.unavailable
        }
      }
      if (!target.address) {
        throw new Error('Send outcome unknown: the agent in this session was replaced.')
      }
      await sends.set(key, 'pending')
      const response = await host.call(
        'agent.send',
        { id: target.address, text: params.prompt },
        sendRequestId(key)
      )
      if (!response.ok) {
        if (response.code === 'operation_unknown') {
          throw new Error(`Send outcome unknown: ${response.message}`)
        }
        await sends.delete(key)
        return {
          status: 'refused',
          code: response.code === 'agent_unavailable' ? 'not_ready' : 'send_failed',
          reason: response.message.slice(0, 1000)
        }
      }
      const result = AgentSendResultSchema.parse(response.result)
      if (result.status === 'refused') {
        await sends.delete(key)
        return { status: 'refused', code: 'not_ready', reason: result.message.slice(0, 1000) }
      }
      await sends.set(key, 'sent')
      return { status: 'sent' }
    }
  }
}
