import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import type { AgentLaunchIntent } from '../../shared/agent-launch-intent'
import { isAgentLaunchResult } from '../../shared/agent-launch-intent'
import type {
  AgentJournalMessageItem,
  AgentJournalToolCallItem
} from '../../shared/agent-session-journal-types'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session-mutation-envelope'
import { readAgentJournalTurn } from '../../shared/agent-session-turn-record'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { parseExecutionHostId } from '../../shared/execution-host'
import {
  nativeChatSkillEngineFor,
  type SharedSkillEngineHomes,
  type SharedSkillInventory
} from '../../shared/native-chat-shared-skills'
import { resolveNativeChatSessionOptionDefaults } from '../../shared/native-chat-session-option-defaults'
import { isQuirkySessionId } from '../../shared/quirky-session-address'
import { isTerminalHandle } from '../../shared/terminal-handle-prefix'
import { createStructuredAgentSessionId } from '../../shared/structured-agent-session-create'
import { createStructuredAgentSessionOperationId } from '../../shared/structured-agent-session-mutation'
import { projectStructuredAgentSessionStatus } from '../../shared/structured-agent-session-projection'
import { structuredAgentSessionMessageSendMutation } from '../../shared/structured-agent-session-send-mutation'
import { ALL_TUI_AGENTS } from '../../shared/tui-agent-display-names'
import { normalizeDisabledTuiAgents } from '../../shared/tui-agent-selection'
import {
  folderWorkspaceKey,
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../shared/workspace-scope'
import { executeAgentLaunch } from '../agent-launch/agent-launch-executor'
import { REGISTERED_STRUCTURED_AGENTS } from '../agent-launch/agent-launch-mode'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import {
  sharedSkillEngineHomes,
  sharedSkillEngineView,
  staticSharedSkillChannel
} from '../native-chat/shared-skills/shared-skill-engine-view'
import { buildSharedSkillInventory } from '../native-chat/shared-skills/shared-skill-inventory'
import type { Store } from '../persistence'
import { readAgentSessionRecordStore } from '../runtime/orchestration/structured-session-lineage'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { RpcContext } from '../runtime/rpc/core'
import { agentLaunchSurfaceFactory } from '../runtime/rpc/methods/agent-launch-surfaces'
import { agentLaunchWorkspaceFactory } from '../runtime/rpc/methods/agent-launch-worktree-creation'
import type { ObservedStageSession, PendingPromptInfo } from './pipeline-monitor'
import { createTerminalSessionObserver, rememberRemoteSession } from './remote-session-liveness'
import { readAgentRows } from './workstream-agent-rows'
import type { WorkstreamAuthorship } from './workstream-authorship'
import { callPeer } from './workstream-host-reads'
import type { WorkstreamPipelinesDeps } from './workstream-pipelines'

const PIPELINE_HOST_CALLER = { callerKey: 'host:workstream-pipelines' } as const

export function selectorFor(workspaceKey: WorkspaceKey): string {
  const scope = parseWorkspaceKey(workspaceKey)
  if (!scope) {
    throw new Error(`Not a workspace key: ${workspaceKey}`)
  }
  // a folder workspace is addressed by its key; a bare folder id resolves as a worktree id and fails
  return scope.type === 'worktree' ? `id:${scope.worktreeId}` : `id:${workspaceKey}`
}

/** The key for a session's workspace, whether its record spells a folder id bare or as a key. */
export function workspaceKeyForSession(location: {
  workspaceKind: string
  workspaceId: string
}): WorkspaceKey {
  if (location.workspaceKind !== 'folder') {
    return worktreeWorkspaceKey(location.workspaceId)
  }
  const scope = parseWorkspaceKey(location.workspaceId)
  return folderWorkspaceKey(
    scope?.type === 'folder' ? scope.folderWorkspaceId : location.workspaceId
  )
}

export function createEnabledAgentsReader(store: Store): WorkstreamPipelinesDeps['enabledAgents'] {
  const structuredSet = new Set(REGISTERED_STRUCTURED_AGENTS)
  return () => {
    const settings = store.getSettings()
    const disabled = normalizeDisabledTuiAgents(settings.disabledTuiAgents)
    return ALL_TUI_AGENTS.filter((agent) => !disabled.includes(agent)).map((agent) => {
      const defaults = resolveNativeChatSessionOptionDefaults(
        settings.nativeChatSessionOptions,
        agent
      )
      return {
        agent,
        defaultModel: typeof defaults?.model === 'string' ? defaults.model : null,
        isStructuredNativeChat: structuredSet.has(agent)
      }
    })
  }
}

type UnsharedSkillSettings = {
  getSettings(): { nativeChatUnsharedSkills?: readonly string[] }
}

async function buildPipelineSkillInventory(
  store: UnsharedSkillSettings,
  workspacePath: string
): Promise<{ inventory: SharedSkillInventory; homes: SharedSkillEngineHomes; home: string }> {
  const home = homedir()
  const homes = sharedSkillEngineHomes({ homeDir: home })
  const inventory = await buildSharedSkillInventory({
    homeDir: home,
    workspacePath,
    homes,
    unsharedSkillPaths: store.getSettings().nativeChatUnsharedSkills ?? [],
    quirkySkillsRoot: null
  })
  return { inventory, homes, home }
}

/**
 * Names a pipeline stage can name for its skill, as the launch check matches them: plugin skills
 * as `<plugin>:<name>`. Pipelines are global, so plugins are those enabled for the user's home;
 * a project-scoped plugin still resolves at launch when typed by hand.
 */
export function createPipelineStageSkillLister(
  store: UnsharedSkillSettings
): () => Promise<string[]> {
  return async () => {
    const { inventory } = await buildPipelineSkillInventory(store, homedir())
    return [...new Set(inventory.skills.map((skill) => skill.displayName))].sort((a, b) =>
      a.localeCompare(b)
    )
  }
}

export function createSkillAvailabilityChecker(
  store: UnsharedSkillSettings
): WorkstreamPipelinesDeps['skillAvailability'] {
  const structuredSet = new Set(REGISTERED_STRUCTURED_AGENTS)
  return async ({ skill, homePath, memberPath }) => {
    const targetDir = memberPath ?? homePath
    const { inventory, homes, home } = await buildPipelineSkillInventory(store, targetDir)
    const existsOnHost = inventory.skills.some(
      (entry) =>
        entry.displayName === skill || entry.frontmatterName === skill || entry.key === skill
    )
    return {
      existsOnHost,
      forAgent: (agent) => {
        const engine = nativeChatSkillEngineFor(agent)
        const isStructured = structuredSet.has(agent)
        const channel = isStructured ? staticSharedSkillChannel(engine) : 'none'
        const view = sharedSkillEngineView(inventory, engine, channel, homes, targetDir, home)
        const match = view.entries.find(
          (entry) =>
            entry.skill.displayName === skill ||
            entry.skill.frontmatterName === skill ||
            entry.skill.key === skill
        )
        if (!match) {
          return { canLoad: false, reason: `Skill "${skill}" is not available for ${agent}.` }
        }
        if (!isStructured && match.state !== 'native') {
          return {
            canLoad: false,
            reason: `${agent} has no structured session and "${skill}" is not native to it.`
          }
        }
        if (match.state === 'pickToUse' && !match.skill.shared) {
          return {
            canLoad: false,
            reason: `Skill "${skill}" is neither shared nor native to ${engine}.`
          }
        }
        return { canLoad: true }
      }
    }
  }
}

export function createStageWorkerLauncher(
  runtime: QuirkyRuntimeService,
  authorship: WorkstreamAuthorship
): WorkstreamPipelinesDeps['launchWorker'] {
  return async (args) => {
    const targetKey = args.member ? args.member.workspaceKey : args.workstream.home.workspaceKey
    if (args.member && parseExecutionHostId(args.member.hostId)?.kind === 'runtime') {
      const host = parseExecutionHostId(args.member.hostId)!
      if (host.kind !== 'runtime') {
        throw new Error(`Unsupported remote host: ${args.member.hostId}`)
      }
      const raw = await callPeer(runtime, host.environmentId, 'agent.launch', {
        agent: args.agent,
        target: { kind: 'existing', worktree: selectorFor(args.member.workspaceKey) },
        prompt: { text: args.brief, delivery: 'submit' },
        ...(args.model || args.effort
          ? {
              sessionOptions: {
                ...(args.model ? { model: args.model } : {}),
                ...(args.effort ? { effort: args.effort } : {})
              }
            }
          : {}),
        // a scoped worker's task worktree is not the member workspace; only a terminal can start there
        ...(args.memberPath ? { cwd: args.memberPath } : {}),
        surface: 'terminal'
      })
      if (!isAgentLaunchResult(raw) || raw.outcome.kind !== 'terminal') {
        throw new Error('Remote stage session did not launch a terminal worker.')
      }
      await authorship.recordTerminalWorker({
        workstreamId: args.workstream.id,
        memberKey: args.member.workspaceKey,
        sessionId: raw.outcome.handle,
        agent: args.agent,
        model: args.model
      })
      rememberRemoteSession(raw.outcome.handle, host.environmentId)
      return { sessionId: raw.outcome.handle, surface: 'terminal' }
    }

    const scope = await runtime.showTerminalWorkspaceLaunchScope(selectorFor(targetKey))
    const sessionOptions = {
      ...(args.model ? { model: args.model } : {}),
      ...(args.effort ? { effort: args.effort } : {}),
      ...(args.readOnly ? { permissionMode: 'ask' } : {})
    }
    const sessionId =
      args.surface === 'chat' ? createStructuredAgentSessionId(args.agent, randomUUID) : undefined
    // a scoped worker's task worktree is not the member workspace; the launch downgrades to a terminal
    const cwd = args.memberPath && args.memberPath !== scope.path ? args.memberPath : undefined
    const intent: AgentLaunchIntent = {
      agent: args.agent,
      target: {
        kind: 'existing',
        worktree: scope.id,
        workspacePath: scope.path,
        connectionId: scope.connectionId
      },
      prompt: { text: args.brief, delivery: 'submit' },
      ...(Object.keys(sessionOptions).length > 0 ? { sessionOptions } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(cwd ? { cwd } : {}),
      surface: args.surface
    }
    const context: RpcContext = { runtime }
    const result = await executeAgentLaunch({
      runtime,
      intent,
      surfaces: agentLaunchSurfaceFactory(context, undefined, undefined, false, undefined, {
        early: null,
        presentation: 'background'
      }),
      workspaces: agentLaunchWorkspaceFactory(context, args.agent)
    })
    if (result.outcome.kind === 'structured') {
      const storeHost = getStructuredAgentSessionHost()?.deps.store
      await storeHost
        ?.setConversationName(
          result.outcome.sessionId,
          `${args.workstream.name} · ${args.stage.name}`
        )
        .catch(() => undefined)
      return { sessionId: result.outcome.sessionId, surface: 'chat' }
    }
    await authorship.recordTerminalWorker({
      workstreamId: args.workstream.id,
      memberKey: targetKey,
      sessionId: result.outcome.handle,
      agent: args.agent,
      model: args.model
    })
    return { sessionId: result.outcome.handle, surface: 'terminal' }
  }
}

function promptOptions(
  options: readonly { id: string; label: string; description?: string | null }[]
): { id: string; label: string; description?: string }[] {
  return options.map((option) => ({
    id: option.id,
    label: option.label,
    ...(option.description ? { description: option.description } : {})
  }))
}

export function createPipelineSessionPorts(runtime: QuirkyRuntimeService) {
  const terminals = createTerminalSessionObserver(runtime)
  const sendStructuredTurn = async (sessionId: string, text: string): Promise<{ ok: boolean }> => {
    const host = getStructuredAgentSessionHost()
    if (!host) {
      return { ok: false }
    }
    const body: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text }]
    }
    const mutation = structuredAgentSessionMessageSendMutation({
      sessionId,
      clientOperationId: createStructuredAgentSessionOperationId(randomUUID, Date.now()),
      expectedRuntimeFence: host.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? 1,
      body
    })
    const result = await host.send(PIPELINE_HOST_CALLER, mutation)
    return { ok: result.ok }
  }

  const cancelStructuredTurn = async (sessionId: string, turnId?: string): Promise<unknown> => {
    const host = getStructuredAgentSessionHost()
    if (!host) {
      return { ok: false }
    }
    const fields = turnId !== undefined ? { turnId } : {}
    const envelope = {
      sessionId,
      clientOperationId: createStructuredAgentSessionOperationId(randomUUID, Date.now()),
      expectedRuntimeFence: host.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? 1,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.cancel',
        sessionId,
        fields
      })
    }
    return host.cancel(PIPELINE_HOST_CALLER, {
      envelope,
      ...(turnId !== undefined ? { turnId } : {})
    })
  }

  const stopSession = async (sessionId: string): Promise<void> => {
    if (isQuirkySessionId(sessionId)) {
      await getStructuredAgentSessionHost()?.close(sessionId, 'user-close')
      return
    }
    await runtime.closeTerminal(sessionId).catch(() => undefined)
  }

  const isSessionAlive = async (sessionId: string): Promise<boolean> => {
    const remote = await terminals.isRemoteSessionAlive(sessionId)
    if (remote !== null) {
      return remote
    }
    if (isQuirkySessionId(sessionId)) {
      const record =
        getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId) ??
        readAgentSessionRecordStore()?.getRecord(sessionId)
      return Boolean(record && !record.lease.deathEvidence)
    }
    return (runtime.getAgentStatusSnapshotFn?.() ?? []).some(
      (row) => row.paneKey === sessionId || row.terminalHandle === sessionId
    )
  }

  const forwardWorkerAnswer: NonNullable<WorkstreamPipelinesDeps['forwardWorkerAnswer']> = async (
    sessionId,
    answer
  ) => {
    if (isQuirkySessionId(sessionId)) {
      const host = getStructuredAgentSessionHost()
      if (host) {
        const snapshot = await host.journalSnapshot(sessionId).catch(() => null)
        const pending = snapshot
          ? snapshot.items
              .toReversed()
              .find(
                (item) =>
                  (item.body.kind === 'approval' || item.body.kind === 'question') &&
                  item.body.resolution.state === 'pending'
              )
          : undefined
        if (pending && (pending.body.kind === 'approval' || pending.body.kind === 'question')) {
          const optionId = answer.optionId ?? (answer.text ? undefined : answer.label)
          const fields = {
            itemId: pending.itemId,
            expectedRevision: pending.revision,
            kind: pending.body.kind,
            ...(optionId !== undefined ? { optionId } : {})
          }
          const envelope = {
            sessionId,
            clientOperationId: createStructuredAgentSessionOperationId(randomUUID, Date.now()),
            expectedRuntimeFence: host.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? 1,
            payloadFingerprint: computeAgentSessionPayloadFingerprint({
              method:
                pending.body.kind === 'approval'
                  ? 'agentSession.respondToApproval'
                  : 'agentSession.respondToQuestion',
              sessionId,
              fields
            })
          }
          await host.respondToPrompt(PIPELINE_HOST_CALLER, { ...fields, envelope })
          return
        }
      }
      await sendStructuredTurn(sessionId, answer.text ?? answer.label)
      return
    }
    await runtime.sendTerminal(
      sessionId,
      { text: answer.text ?? answer.label, enter: true },
      { inputKind: 'driving' }
    )
  }

  const observeSession = async (binding: {
    surface: 'chat' | 'terminal'
    sessionId: string
    hostId?: string
  }): Promise<ObservedStageSession> => {
    const remote = await terminals.observeRemote(binding)
    if (remote) {
      return remote
    }
    if (binding.surface !== 'chat') {
      return terminals.observeLocal(binding.sessionId, readAgentRows(runtime))
    }
    const host = getStructuredAgentSessionHost()
    const record = host
      ? host.deps.store.getRecord(binding.sessionId)
      : readAgentSessionRecordStore()?.getRecord(binding.sessionId)
    // a scoped worker launched in its task worktree is a terminal even though its binding says chat
    if (!record && isTerminalHandle(binding.sessionId)) {
      return terminals.observeLocal(binding.sessionId, readAgentRows(runtime))
    }
    if (!host) {
      return { alive: Boolean(record && !record.lease.deathEvidence), status: 'idle' }
    }
    if (!record || record.lease.deathEvidence) {
      return { alive: false, status: 'idle' }
    }
    const snapshot = await host.journalSnapshot(binding.sessionId).catch(() => null)
    if (!snapshot) {
      return { alive: true, status: 'idle' }
    }
    const status = projectStructuredAgentSessionStatus(
      snapshot.items,
      snapshot.submissions,
      record.lease.runtimeFence
    )
    const toolCalls: AgentJournalToolCallItem[] = []
    let lastActivityAt: number | null = null
    let latestTurnId: string | null = null
    let hasCompletedTurn = false
    for (const item of snapshot.items) {
      if (item.observedAt > (lastActivityAt ?? 0)) {
        lastActivityAt = item.observedAt
      }
      if (item.body.kind === 'tool-call') {
        toolCalls.push(item.body)
      }
      const turn = readAgentJournalTurn(item.body)
      if (turn) {
        latestTurnId = turn.turnId
        if (turn.state !== 'running') {
          hasCompletedTurn = true
        }
      }
    }
    return {
      alive: true,
      status,
      lastActivityAt,
      turnId: latestTurnId,
      hasCompletedTurn,
      toolCalls
    }
  }

  const readPendingPrompt = async (sessionId: string): Promise<PendingPromptInfo | null> => {
    if (!isQuirkySessionId(sessionId)) {
      return null
    }
    const host = getStructuredAgentSessionHost()
    const snapshot = await host?.journalSnapshot(sessionId).catch(() => null)
    if (!snapshot) {
      return null
    }
    for (let i = snapshot.items.length - 1; i >= 0; i -= 1) {
      const body = snapshot.items[i]?.body
      const pending =
        (body?.kind === 'approval' || body?.kind === 'question') &&
        body.resolution.state === 'pending'
      if (body?.kind === 'approval' && pending) {
        return {
          question: body.title || body.detail || 'Approval requested',
          options: promptOptions(body.options)
        }
      }
      if (body?.kind === 'question' && pending) {
        return { question: body.question, options: promptOptions(body.options) }
      }
    }
    return null
  }

  return {
    sendStructuredTurn,
    cancelStructuredTurn,
    stopSession,
    isSessionAlive,
    forwardWorkerAnswer,
    observeSession,
    readPendingPrompt
  }
}
