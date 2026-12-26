// A plugin with chats of its own over a real host, store and journal, with a scripted agent.

import { afterEach, beforeEach, expect, vi } from 'vitest'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session-journal-types'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../shared/agent-session-journal-item-key'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session-mutation-envelope'
import { claudeProviderHandle } from '../../shared/agent-session-provider-handle-encoding'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import {
  sessionReadChatResult,
  sessionReadReplyResult,
  sessionStartChatResult,
  type SessionReadChatResult
} from '../../shared/plugins/session-chats'
import {
  HOST_TEST_NOW,
  hostTestMessage,
  hostTestOperationId
} from '../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import {
  getStructuredAgentSessionHost,
  setStructuredAgentSessionHost
} from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { StructuredAgentSessionHostDeps } from '../native-chat/agent-session-wire/structured-agent-session-host-types'
import {
  createRestTestRig,
  IDLE_MS,
  REST_TEST_CALLER,
  sweepOnce,
  type RestTestRig
} from '../native-chat/agent-session-wire/structured-agent-session-rest-test-rig'
import { rotateStructuredAgentSessionHostInstanceForTests } from '../native-chat/agent-session-wire/structured-agent-session-queued-pause'
import { AgentSessionRecoveryCapsule } from '../runtime/agent-session-recovery-capsule'
import { createLimitedChatEndings } from '../runtime/limited-chat-ending'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import { pluginSessionRuntime } from './plugin-session-runtime'
import { dispatchScopedSessionOperation, type SessionOperationMethod } from './plugin-sessions'
import { sessionsOwner } from './plugin-sessions-owner'
import { authorizeSource } from './plugin-source-identity'

export const WORKTREE = 'repo-a::/work/a'
export const MODEL = 'claude-opus-4-5'
export const CLAUDE_SESSION = '5348c19f-6a54-4c2e-9c68-9c2b1a3d4e5f'

/** Lists none of the chat contracts it uses unless `contracts` names them. */
export function plugin(
  contracts: readonly string[] = [],
  pluginId = 'evaluations'
): ValidDiscoveredPlugin {
  const pluginKey = `lab.${pluginId}`
  const authorized = authorizeSource(
    {
      pluginKey,
      manifest: pluginManifestSchema.parse({
        manifestVersion: 1,
        pluginApi: 2,
        publisher: 'lab',
        id: pluginId,
        name: pluginId,
        version: '1.0.0',
        engines: { quirky: '>=1.0.0' },
        main: 'worker.mjs',
        requires: {
          commands: 1,
          invocation: 1,
          projects: 1,
          sessions: 1,
          ...Object.fromEntries(contracts.map((contract) => [contract, 1]))
        },
        capabilities: [{ kind: 'projects:read' }, { kind: 'sessions:manage' }],
        contributes: { commands: [{ id: 'run', title: 'Run' }] }
      }),
      rootDir: '/tmp/lab',
      generation: 'gen-1',
      contentHash: null,
      consentFingerprint: '',
      isDev: false
    },
    'installed',
    { projectId: 'project:a', projectGrants: { [pluginKey]: ['project:a'] } }
  )
  if ('error' in authorized) {
    throw new Error(authorized.error)
  }
  return authorized
}

export const catalog = async () => ({
  projects: [{ id: 'a', displayName: 'a', sourceRepoIds: ['repo-a'] }],
  groups: [],
  folders: [],
  worktrees: [{ id: WORKTREE, repoId: 'repo-a', projectId: 'a' }],
  repos: [{ id: 'repo-a', projectGroupId: null }]
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the owner reads only these store members on the paths under test.
const store = {
  getSettings: () => ({ disabledTuiAgents: [] }),
  getFolderWorkspaces: () => [],
  getAllWorktreeMeta: () => ({})
} as never

export let rig: RestTestRig
export let owner: ReturnType<typeof sessionsOwner>
/** What stands for the app around the chat host. */
export let runtime: QuirkyRuntimeService
export let detachForRestart: ReturnType<typeof vi.fn<() => Promise<boolean>>>

function hostDeps() {
  return {
    chatLimits: createLimitedChatEndings(getStructuredAgentSessionHost),
    recoveryCapsule: new AgentSessionRecoveryCapsule(rig.root)
  }
}

function startOwner(): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a chat's start and read use only these runtime members.
  runtime = {
    requireStore: () => store,
    subscribeStructuredAgentAvailability: () => () => {},
    verifiedTerminalAgent: () => null,
    publishStructuredAgentSessionTab: async () => {},
    ensureStructuredAgentSessionHost: async () => {},
    resolveAgentDetectionHost: async () => ({ kind: 'local' }),
    resolveStructuredAgentSessionCreateIntent: async (input: {
      envelope: object
      worktree: string
      agent: string
      options?: object
      hostLaunchDirectory?: string
    }) => ({
      envelope: input.envelope,
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: input.worktree.replace(/^id:/, ''),
        workspaceKind: 'git-worktree'
      },
      provider: input.agent,
      agent: input.agent,
      accountHome:
        input.agent === 'claude'
          ? { variable: 'CLAUDE_CONFIG_DIR', path: join(rig.root, 'claude-home') }
          : { variable: 'CODEX_HOME', path: '/host/.codex' },
      options: { ...input.options },
      runtimeKind: 'native',
      ...(input.hostLaunchDirectory ? { hostLaunchDirectory: input.hostLaunchDirectory } : {})
    }),
    resolveStructuredAgentSessionLocalWorkspacePath: async () => join(rig.root, 'workspace'),
    resolveStructuredAgentAccountHome: async () => ({
      variable: 'CLAUDE_CONFIG_DIR',
      path: join(rig.root, 'claude-home')
    }),
    refreshStructuredConversationTabTitle: () => {},
    forgetStructuredSessionMail: () => {},
    retireStructuredAgentSessionTabFromSnapshot: () => {}
  } as never
  owner = sessionsOwner(store, runtime, rig.root, pluginSessionRuntime(runtime))
}

export async function install(deps: Partial<StructuredAgentSessionHostDeps> = {}): Promise<void> {
  setStructuredAgentSessionHost(await rig.restart({ ...hostDeps(), ...deps }))
  Object.assign(rig.host.deps.adapter, {
    detachForRestart,
    rewindSupport: () => ({ supported: true })
  })
  startOwner()
}

/** A new app over what the old one left. `quit: false` is a crash: the old one saved nothing more. */
export async function restart({
  quit = true,
  ...deps
}: { quit?: boolean } & Partial<StructuredAgentSessionHostDeps> = {}): Promise<void> {
  if (!quit) {
    vi.spyOn(rig.host, 'flushAllStreamedEvents').mockResolvedValue()
  }
  rotateStructuredAgentSessionHostInstanceForTests()
  await install(deps)
}

/** Sets up `rig` for each test of the file. */
export function installPluginChatRig(): void {
  beforeEach(async () => {
    vi.useFakeTimers({ now: HOST_TEST_NOW, toFake: ['Date'] })
    detachForRestart = vi.fn(async () => true)
    rig = await createRestTestRig({ idleSweep: { intervalMs: 3_600_000 } })
    const { acquire } = rig.adapter
    const codex = acquire.getMockImplementation()
    acquire.mockImplementation(async (input) => {
      const acquired = await codex!(input)
      return input.identity.agent === 'claude' && acquired.link
        ? {
            ...acquired,
            link: {
              ...acquired.link,
              handle: claudeProviderHandle(CLAUDE_SESSION, null),
              origin: rig.store.getRecord(input.identity.sessionId)?.providerHandleChain.length
                ? ('resumed' as const)
                : ('created' as const)
            }
          }
        : acquired
    })
    await install()
  })

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })
}

type DispatchChecks = Parameters<typeof dispatchScopedSessionOperation>

export function dispatch(
  method: SessionOperationMethod,
  input: object,
  who = plugin(),
  checks: {
    leases?: DispatchChecks[5]
    check?: () => void
    grants?: DispatchChecks[8]
    childTasks?: DispatchChecks[9]
  } = {}
) {
  return dispatchScopedSessionOperation(
    who,
    method,
    input,
    catalog,
    owner,
    checks.leases ?? new PluginExecutionLeaseRegistry(),
    checks.check ?? (() => {}),
    undefined,
    checks.grants,
    checks.childTasks
  )
}

export const CHAT = {
  operationId: 'trial-1',
  projectKey: 'project:a',
  workspaceId: WORKTREE,
  agent: 'claude',
  model: MODEL,
  prompt: 'Fix it'
}

export async function start(overrides: object) {
  return sessionStartChatResult.parse(
    await dispatch('sessions.startChat', { ...CHAT, ...overrides })
  )
}

/** A limited chat whose agent has taken its prompt. */
export async function running(limits: object | undefined, overrides = {}): Promise<string> {
  const result = await start({ limits, ...overrides })
  if (result.status !== 'started') {
    throw new Error(result.reason)
  }
  await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalled())
  return result.sessionId
}

export async function read(
  sessionId: string
): Promise<Extract<SessionReadChatResult, { found: true }>> {
  const result = sessionReadChatResult.parse(
    await dispatch('sessions.readChat', { projectKey: 'project:a', sessionId })
  )
  if (!result.found) {
    throw new Error('Expected the chat to be found')
  }
  return result
}

export async function readReply(sessionId: string, projectKey = 'project:a', who = plugin()) {
  return sessionReadReplyResult.parse(
    await dispatch('sessions.readReply', { projectKey, sessionId }, who)
  )
}

export const events = () => rig.adapter.acquire.mock.calls.at(-1)?.[0].events
export const budgets = () => rig.adapter.acquire.mock.calls.map(([input]) => input.maxBudgetUsd)

export async function turn(sessionId: string, turnId: string, facts: object = {}): Promise<void> {
  events()?.appendItem(
    { provider: 'claude', sessionId: CLAUDE_SESSION, uuid: turnId },
    { kind: 'turn', turnId, state: 'completed', startedAt: 1, completedAt: 2, ...facts },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await rig.host.flushStreamedEvents(sessionId)
}

export const costs = (usd: number) => ({
  contextUsage: { sessionCost: { usd, capturedAt: 2, quality: 'estimated' } }
})

export const DONE = { outcome: 'success', completedAt: HOST_TEST_NOW, ...costs(0.4) }

export async function openTurn(sessionId: string, turnId: string): Promise<{ userItemId: string }> {
  const { submissions } = await rig.host.journalSnapshot(sessionId)
  const userItemId = agentJournalSubmissionKey(submissions.at(-1)!.clientMessageId)
  await turn(sessionId, turnId, { state: 'running', completedAt: undefined, userItemId })
  return { userItemId }
}

/** The agent answers the newest message. */
export async function answer(sessionId: string, turnId: string, text: string, end: object = DONE) {
  const opened = await openTurn(sessionId, turnId)
  events()?.appendItem(
    { provider: 'claude', sessionId: CLAUDE_SESSION, uuid: `${turnId}-reply` },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
    {
      turnScope: {
        kind: 'turn',
        turnItemId: agentJournalItemKey({
          provider: 'claude',
          sessionId: CLAUDE_SESSION,
          uuid: turnId
        })
      }
    }
  )
  await turn(sessionId, turnId, { ...opened, ...end })
}

export function envelope(sessionId: string, method: string, fields: object) {
  return {
    sessionId,
    clientOperationId: hostTestOperationId(),
    expectedRuntimeFence: rig.store.getRecord(sessionId)?.lease.runtimeFence ?? null,
    payloadFingerprint: computeAgentSessionPayloadFingerprint({
      method,
      sessionId,
      fields: { ...fields }
    })
  }
}

/** A person writes in the chat. */
export function write(sessionId: string, text: string, options?: Record<string, string>) {
  const body = hostTestMessage(text)
  const fields = { body, ...(options ? { options } : {}) }
  return rig.host.send(REST_TEST_CALLER, {
    ...fields,
    envelope: envelope(sessionId, 'agentSession.send', fields)
  })
}

export async function rest(sessionId: string): Promise<void> {
  rig.clock.now += IDLE_MS + 1
  await sweepOnce(rig.host)
  await vi.waitFor(async () => expect((await read(sessionId)).state).toBe('ended'))
}

/** The message was given up for the limit, and no agent was started for it. */
export async function expectRefusedStart(sessionId: string, text: string): Promise<void> {
  const starts = rig.adapter.acquire.mock.calls.length
  await write(sessionId, text)
  await vi.waitFor(async () => {
    const { submissions } = await rig.host.journalSnapshot(sessionId)
    expect(submissions.at(-1)).toMatchObject({
      dispatchState: 'rejected',
      rejection: { kind: 'chatLimitReached' }
    })
  })
  expect(rig.adapter.acquire).toHaveBeenCalledTimes(starts)
}

/** Where Claude keeps the conversation of the chat, without which it can't go on after a rest. */
export const transcript = () =>
  join(rig.root, 'claude-home', 'projects', '-work-a', `${CLAUDE_SESSION}.jsonl`)

export function saveConversation(): void {
  mkdirSync(join(transcript(), '..'), { recursive: true })
  writeFileSync(transcript(), '{}\n')
}
