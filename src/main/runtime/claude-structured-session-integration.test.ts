import './rpc/unused-default-rpc-methods.test-fixture'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session-mutation-envelope'
import type { AgentJournalRenderItem } from '../../shared/agent-session-journal-types'
import type { AgentSessionSubscribeEvent } from '../../shared/agent-session-wire'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from '../../shared/agent-session-current-requests-capability'
import { ChatRequestsPieceSchema } from '../../shared/public-rpc/public-methods/chat'
import { isAdmissibleAgentJournalRenderItem } from '../../shared/agent-session-journal-schemas'
import { folderWorkspaceKey, worktreeWorkspaceKey } from '../../shared/workspace-scope'
import { featureDefinition } from '../fork-workstreams/pipeline-test-fixtures'
import { createPipelineRunRecord } from '../fork-workstreams/pipeline-stage-helpers'
import { WorkstreamService } from '../fork-workstreams/workstream-service'
import { WorkstreamStore } from '../fork-workstreams/workstream-store'
import { baseWorkstream } from '../fork-workstreams/workstream-supervisor.test-fixture'
import { bindWorkstreamService } from './rpc/methods/fork-workstreams/workstream-rpc-caller'
import { DESKTOP_RPC_CALLER } from './rpc/rpc-caller-identity'
import type { RpcDispatchStreamingOptions } from './rpc/dispatcher-stream-options'
import {
  AGENT_SESSION_TURN_ITEM_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '../../shared/protocol-version'
import { fakeClaude } from './claude-structured-fake-connection-test-fixture'
import { claudeSessionIdForQuirkySession } from '../claude/claude-structured-launch-resolution'
import { QUIRKY_AGENT_SESSION_SPAWN_TOKEN_ENV } from '../../shared/agent-session-caller-env'
import { attachFingerprintFields } from '../native-chat/agent-session-wire/structured-agent-session-attach'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { StructuredAgentSessionStatusSink } from '../native-chat/agent-session-wire/structured-agent-session-status-feed'
import { AgentHookServer, _internals } from '../agent-hooks/server'
import type { QuirkyRuntimeService } from './quirky-runtime'
import type { RpcRequest, RpcResponse } from './rpc/core'
import type { ClaudeStructuredAuthPolicy } from '../claude-accounts/claude-structured-auth-policy'
import { RpcDispatcher } from './rpc/dispatcher'
import type { NativeChatShellEnvironmentPolicy } from '../../shared/native-chat-shell-environment'
import { STRUCTURED_AGENT_SESSION_METHODS } from './rpc/methods/structured-agent-session'
import {
  ensureStructuredAgentSessionHost,
  stopStructuredAgentSessionRuntime,
  waitForStructuredAgentSessionRecovery
} from './structured-agent-session-runtime'
import { createStructuredAgentSessionLogger } from '../native-chat/agent-session-wire/structured-agent-session-logger'
import { claudeProviderHandle } from '../../shared/agent-session-provider-handle-encoding'

const SESSION = 'claude-integration-1'
const PROVIDER_SESSION = claudeSessionIdForQuirkySession(SESSION)
const WORKSPACE = 'workspace-claude'
// Why 'runtime': this file exercises the Claude structured integration over agentSession.*, not the
// mobile surface — nothing here asserts anything mobile-specific, and its sibling integration
// suites use 'runtime' too. Mobile additionally requires the experimental structured-chat setting,
// which structured-agent-session.test.ts pins in both its satisfied and refused states.
const CLIENT = {
  clientKind: 'runtime' as const,
  clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
}

const { resolveSessionFilePath } = vi.hoisted(() => ({
  resolveSessionFilePath: vi.fn()
}))

vi.mock('../native-chat/session-file-resolver', () => ({
  resolveSessionFilePath
}))

let operations = 0
// Keep IDs unique without making each assertion depend on a wall-clock tick.
const TEST_OPERATION_TIMESTAMP = Date.now().toString()

function operationId(): string {
  operations += 1
  return `${TEST_OPERATION_TIMESTAMP}-${operations.toString(16).padStart(32, '0')}`
}

function envelope(method: string, fields: Record<string, unknown>, fence: number | null) {
  return {
    sessionId: SESSION,
    clientOperationId: operationId(),
    expectedRuntimeFence: fence,
    payloadFingerprint: computeAgentSessionPayloadFingerprint({
      method,
      sessionId: SESSION,
      fields
    })
  }
}

function createIntentParams() {
  const worktree = `id:${WORKSPACE}`
  const fields = { worktree, agent: 'claude' }
  return { envelope: envelope('agentSession.create', fields, null), ...fields }
}

function ensureParams(fence: number) {
  const params = {
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: WORKSPACE,
      workspaceKind
    },
    provider: 'claude' as const,
    agent: 'claude',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR' as const, path: recordAccountHomePath },
    runtimeKind: 'native' as const,
    providerHandle: {
      kind: 'claude' as const,
      sessionId: PROVIDER_SESSION,
      leafUuid: 'assistant-leaf'
    }
  }
  const base = {
    sessionId: SESSION,
    clientOperationId: operationId(),
    expectedRuntimeFence: fence,
    payloadFingerprint: ''
  }
  return {
    ...params,
    envelope: {
      ...base,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.attach',
        sessionId: SESSION,
        fields: attachFingerprintFields({ ...params, envelope: base } as never)
      })
    }
  }
}

function leaseOf(sessionId: string): {
  claimStatus: string
  runtimeFence: number
  handoffStage: string | null
  deathEvidence: { kind: string; detail: string } | null
} {
  const host = getStructuredAgentSessionHost() as unknown as {
    deps: { store: { getRecord: (id: string) => { lease: ReturnType<typeof leaseOf> } } }
  }
  return host.deps.store.getRecord(sessionId).lease
}

let claude: ReturnType<typeof fakeClaude>
let root: string
let dispatcher: RpcDispatcher
let runtime: QuirkyRuntimeService
let workspaceKind: 'git-worktree' | 'folder'
let cleanups: Map<string, () => void>
let transcriptPath: string
/** The Claude home the durable record pins; the managed dir under `root` unless a test says otherwise. */
let recordAccountHomePath: string
/** Managed-account state and configured overlay this host installs, per test. */
let claudeAuthPolicy: ClaudeStructuredAuthPolicy
let claudeLaunchEnv: Record<string, string>
let shellEnv: NodeJS.ProcessEnv
let shellEnvironmentPolicy: NativeChatShellEnvironmentPolicy
/** What the host handed its status sink as child work. */
let childWork: Parameters<NonNullable<StructuredAgentSessionStatusSink['publishChildWork']>>[]
let hookServer: AgentHookServer

async function call(
  method: string,
  params: unknown,
  client: RpcDispatchStreamingOptions = CLIENT
): Promise<RpcResponse> {
  const replies: RpcResponse[] = []
  const request: RpcRequest = { id: `req-${operations}`, authToken: 'token', method, params }
  await dispatcher.dispatchStreaming(request, (raw) => replies.push(JSON.parse(raw)), client)
  if (!replies[0]) {
    throw new Error(`no reply for ${method}`)
  }
  return replies[0]
}

async function ok<T>(method: string, params: unknown): Promise<T> {
  const response = await call(method, params)
  expect(response, JSON.stringify(response)).toMatchObject({ ok: true })
  const result = (response as { result: { ok: boolean; value?: T } }).result
  expect(result).toMatchObject({ ok: true })
  return result.value as T
}

async function subscribe(
  client: { clientKind: 'runtime'; clientCapabilities: string[] } = CLIENT
): Promise<AgentSessionSubscribeEvent[]> {
  const frames: AgentSessionSubscribeEvent[] = []
  await dispatcher.dispatchStreaming(
    {
      id: 'subscribe-1',
      authToken: 'token',
      method: 'agentSession.subscribe',
      params: { sessionId: SESSION }
    },
    (raw) => {
      const response = JSON.parse(raw) as { ok: boolean; result?: AgentSessionSubscribeEvent }
      if (response.ok && response.result) {
        frames.push(response.result)
      }
    },
    client
  )
  return frames
}

function itemsOf(frames: AgentSessionSubscribeEvent[]): AgentJournalRenderItem[] {
  const items = new Map<string, AgentJournalRenderItem>()
  for (const frame of frames) {
    const rows =
      frame.type === 'snapshot' || frame.type === 'reset'
        ? frame.page.items
        : frame.type === 'batch'
          ? frame.batch.items
          : []
    for (const row of rows) {
      items.set(row.itemId, row)
    }
  }
  return [...items.values()]
}

function textOf(item: AgentJournalRenderItem): string {
  return item.body?.kind === 'message'
    ? item.body.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')
    : ''
}

beforeEach(async () => {
  operations = 0
  workspaceKind = 'git-worktree'
  claudeAuthPolicy = { account: 'system' }
  shellEnv = { PATH: '/shell/bin:/usr/bin' }
  shellEnvironmentPolicy = { inheritAll: true, names: [] }
  claudeLaunchEnv = {
    ANTHROPIC_AUTH_TOKEN: 'configured-token',
    ANTHROPIC_BASE_URL: 'https://gateway.example.test'
  }
  root = await mkdtemp(join(tmpdir(), 'quirky-claude-structured-integration-'))
  recordAccountHomePath = join(root, 'claude-home')
  transcriptPath = join(root, 'claude-home', 'projects', 'workspace', `${PROVIDER_SESSION}.jsonl`)
  await mkdir(join(root, 'claude-home', 'projects', 'workspace'), { recursive: true })
  resolveSessionFilePath.mockResolvedValue(transcriptPath)
  claude = fakeClaude(PROVIDER_SESSION)
  cleanups = new Map()
  childWork = []
  _internals.resetCachesForTests()
  hookServer = new AgentHookServer()
  const runtimePorts = {
    getRuntimeId: () => 'runtime-1',
    getClientSettings: () => ({}),
    getStructuredAgentSessionCreateSupport: async () => ({ supported: true }),
    structuredAgentSessionLaunchSeedOptions: () => undefined,
    resolveStructuredAgentSessionCreateIntent: async (input: { envelope: unknown }) => ({
      ...ensureParams(1),
      envelope: input.envelope,
      providerHandle: undefined
    }),
    publishStructuredAgentSessionTab: vi.fn(),
    ensureStructuredAgentSessionHost: () =>
      ensureStructuredAgentSessionHost({
        logger: createStructuredAgentSessionLogger(),
        stateDirectory: root,
        hostId: 'local',
        claimKeyId: 'key-1',
        resolveWorkspacePath: async (workspaceId) => `/repos/${workspaceId}`,
        resolveCodexCommand: () => '/usr/local/bin/codex',
        resolveClaudeCommand: () => '/usr/local/bin/claude',
        readProcessStartTime: async (pid: number) => pid * 10,
        resolveAgentLaunchEnv: (agent) => (agent === 'claude' ? claudeLaunchEnv : {}),
        // Hermetic: never the developer's real login shell.
        resolveEnvironment: async () => shellEnv,
        resolveShellEnvironmentPolicy: () => shellEnvironmentPolicy,
        resolveLaunchArgs: () => [],
        resolveClaudeAuthPolicy: () => claudeAuthPolicy,
        openClaudeConnection: claude.openConnection,
        claudeCliFlags: {
          supports: async (flag) => flag.option === '--thinking-display',
          prewarm: () => {},
          observeExit: () => {}
        },
        // Production's sink wiring onto a real hook server, whose records a Stop reaches.
        statusSink: {
          publish: (summary, subject) => hookServer.ingestStructuredStatus(summary, subject),
          forget: (subject) => hookServer.dropStructuredStatus(subject),
          publishChildWork: (...args) => {
            childWork.push(args)
            hookServer.ingestStructuredChildWork(...args)
          },
          readChildWork: (subject) => hookServer.getStructuredChildWorkViews(subject)
        }
      }).then(() => undefined),
    registerSubscriptionCleanup: (id: string, dispose: () => void) => cleanups.set(id, dispose),
    cleanupSubscription: (id: string) => cleanups.get(id)?.(),
    cleanupSubscriptionsByPrefix: () => {}
  }
  // SAFETY: the inert runtime supplies the host and subscription ports this dispatcher calls.
  runtime = runtimePorts as unknown as QuirkyRuntimeService
  dispatcher = new RpcDispatcher({
    runtime,
    methods: STRUCTURED_AGENT_SESSION_METHODS
  })
})

afterEach(async () => {
  vi.unstubAllEnvs()
  claude.setSelfExit(null)
  await stopStructuredAgentSessionRuntime()
  await rm(root, { recursive: true, force: true })
})

const REQUESTS_CLIENT = {
  ...CLIENT,
  clientCapabilities: [
    ...CLIENT.clientCapabilities,
    AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY
  ]
}
const OWNER = { ...REQUESTS_CLIENT, caller: DESKTOP_RPC_CALLER }
const PHONE_OWNER = {
  ...REQUESTS_CLIENT,
  clientKind: 'mobile' as const,
  caller: { kind: 'paired-device' as const, deviceId: 'fixture-phone' }
}
const LOCAL_CLI = { ...REQUESTS_CLIENT, caller: { kind: 'local-cli' as const } }
const REMOTE_CLI = {
  ...REQUESTS_CLIENT,
  caller: { kind: 'paired-device' as const, deviceId: 'fixture-runtime-peer' }
}

async function checkWorkstream() {
  const record = baseWorkstream()
  record.id = 'ws_Preview'
  const memberKey =
    workspaceKind === 'folder' ? folderWorkspaceKey(WORKSPACE) : worktreeWorkspaceKey(WORKSPACE)
  record.members = record.members.map((member) => ({ ...member, workspaceKey: memberKey }))
  record.pipelineRun = createPipelineRunRecord({
    runId: 'prun_preview',
    definition: featureDefinition(),
    startStageId: 'tech-spec',
    oldRun: null,
    at: record.createdAt,
    isSwitch: false
  })
  const state = record.pipelineRun.stages['tech-spec']
  if (!state) {
    throw new Error('Tech spec stage missing')
  }
  state.status = 'in-round'
  state.round = 1
  state.sessions.push({
    sessionId: SESSION,
    role: 'check',
    memberKey,
    hostId: 'local',
    surface: 'chat',
    agent: 'claude',
    model: null,
    family: 'claude',
    castReason: 'fixture',
    round: 1,
    relaunchOf: null,
    taintedAsAuthor: false,
    startedAt: record.createdAt,
    endedAt: null
  })
  const store = new WorkstreamStore(join(root, 'workstreams'))
  await store.save(record)
  const unused = (): never => {
    throw new Error('The request must not launch an agent, execute a command, or touch a workspace')
  }
  const service = new WorkstreamService({
    store,
    ports: {
      workspaceDir: () => root,
      branchPrefix: unused,
      fetchTracker: unused,
      ensureProjectGroup: unused,
      createFolderWorkspace: unused,
      removeFolderWorkspace: unused,
      mintOrchestratorSessionId: unused,
      createRun: unused,
      launchOrchestrator: unused,
      stopOrchestrator: unused,
      removeMember: unused,
      memberExists: unused,
      repoIdentity: unused,
      sessionWorkspace: unused,
      attachDestination: unused,
      readMemberEvidence: unused,
      liveWorkerCount: () => 0
    }
  })
  bindWorkstreamService(runtime, service)
  return { service, id: record.id }
}

async function pendingRequests(client: RpcDispatchStreamingOptions = OWNER) {
  const pageFor = async (version: string) => {
    const response = await call(
      'agentSession.currentRequests',
      { sessionId: SESSION, version },
      client
    )
    if (!response.ok) {
      throw new Error(JSON.stringify(response))
    }
    return ChatRequestsPieceSchema.parse(response.result)
  }
  const initial = await pageFor(randomUUID())
  const page = await pageFor(initial.marker.version)
  expect(page.nextCursor).toBeNull()
  const items: unknown = JSON.parse(page.json)
  if (!Array.isArray(items) || !items.every(isAdmissibleAgentJournalRenderItem)) {
    throw new Error('Invalid current request items')
  }
  return items
}

function requestBash(requestId: string, input: Record<string, unknown>) {
  const controller = new AbortController()
  const permission = claude.live().handlers.canUseTool
  if (!permission) {
    throw new Error('No connected Claude tool callback')
  }
  const answer = permission('Bash', input, {
    requestId,
    toolUseID: `tool-${requestId}`,
    signal: controller.signal
  })
  return { answer, withdraw: () => controller.abort() }
}

it.each(['git-worktree', 'folder'] as const)(
  'shows the exact pending verifier command on the verified owner’s %s approval',
  async (kind) => {
    workspaceKind = kind
    const { service, id } = await checkWorkstream()
    const created = await ok<{ fence: number }>('agentSession.create', createIntentParams())
    const body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Review spec' }] }
    await ok('agentSession.send', {
      envelope: envelope('agentSession.send', { body }, created.fence),
      body
    })
    const host = getStructuredAgentSessionHost()
    if (!host) {
      throw new Error('Structured host unavailable')
    }
    claude.live().handlers.onMessage?.({
      type: 'assistant',
      session_id: PROVIDER_SESSION,
      uuid: 'verifier-turn',
      parent_tool_use_id: null,
      message: { role: 'assistant', content: [{ type: 'text', text: 'Reviewing the spec.' }] }
    })
    await host.flushStreamedEvents(SESSION)

    const command = "sed -n '1,60p' tech.md | wc -l"
    const first = requestBash('first', { command, description: 'Untrusted presentation text' })
    await host.flushStreamedEvents(SESSION)
    const [approval] = await pendingRequests()
    expect(approval?.body).toMatchObject({
      kind: 'approval',
      title: 'Allow Bash?',
      detail: command,
      resolution: { state: 'pending' },
      options: [{ id: 'allow' }, { id: 'deny' }]
    })
    expect(JSON.stringify(approval)).not.toContain('Untrusted presentation text')
    expect((await pendingRequests(PHONE_OWNER))[0]).toEqual(approval)
    for (const client of [LOCAL_CLI, REMOTE_CLI]) {
      const [hidden] = await pendingRequests(client)
      expect(hidden).toMatchObject({
        itemId: approval?.itemId,
        revision: approval?.revision,
        body: { detail: null }
      })
    }
    await service.mutate(id, (draft) => {
      const state = draft.pipelineRun?.stages['tech-spec']
      if (!state) {
        throw new Error('Tech spec stage missing')
      }
      state.round = 2
    })
    expect((await pendingRequests())[0]?.body).toMatchObject({ detail: null })
    await service.mutate(id, (draft) => {
      const state = draft.pipelineRun?.stages['tech-spec']
      if (!state) {
        throw new Error('Tech spec stage missing')
      }
      state.round = 1
    })
    const memberKey =
      kind === 'folder' ? folderWorkspaceKey(WORKSPACE) : worktreeWorkspaceKey(WORKSPACE)
    await service.mutate(id, (draft) => {
      draft.members = draft.members.map((member) => ({ ...member, hostId: 'runtime:other-host' }))
    })
    expect((await pendingRequests())[0]?.body).toMatchObject({ detail: null })
    await service.mutate(id, (draft) => {
      draft.members = draft.members.map((member) => ({
        ...member,
        hostId: 'local',
        workspaceKey: memberKey
      }))
    })
    if (!approval) {
      throw new Error('Expected a current approval')
    }
    const fields = {
      itemId: approval.itemId,
      expectedRevision: approval.revision,
      optionId: 'allow'
    }
    expect(host.readCurrentApproval(SESSION, approval.itemId)?.body.resolution.state).toBe(
      'pending'
    )
    expect(
      await call(
        'agentSession.respondToApproval',
        {
          ...fields,
          envelope: envelope('agentSession.respondTo:approval', fields, created.fence)
        },
        OWNER
      )
    ).toMatchObject({ ok: true, result: { ok: true } })
    await expect(first.answer).resolves.toMatchObject({
      behavior: 'allow',
      toolUseID: 'tool-first',
      updatedInput: { command }
    })
    expect(await pendingRequests()).toEqual([])

    for (const input of [
      { command: '' },
      { command: `cat ${'x'.repeat(1_001)}` },
      { command: `cat dcap_${'a'.repeat(24)}` },
      { command: 'printf --password fixture' },
      { command: 'cat tech.md\nwc -l tech.md' },
      { command: 'cat tech.md\u202e' },
      { command: 'cat tech.md', dangerouslyDisableSandbox: true },
      { command: 'cat tech.md', unrecognizedEffect: true }
    ]) {
      const pending = requestBash(operationId(), input)
      await host.flushStreamedEvents(SESSION)
      const [refused] = await pendingRequests()
      expect(refused?.body).toMatchObject({
        detail: null,
        description: expect.stringContaining('Command preview unavailable')
      })
      pending.withdraw()
      await expect(pending.answer).resolves.toBeNull()
      await host.flushStreamedEvents(SESSION)
      expect(await pendingRequests()).toEqual([])
    }
  }
)

describe('a structured Claude session over agentSession.*', () => {
  it("hands its subagents to the status sink under the session's own address", async () => {
    const created = await ok<{ fence: number }>('agentSession.create', createIntentParams())
    const body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Audit it' }] }
    await ok('agentSession.send', {
      envelope: envelope('agentSession.send', { body }, created.fence),
      body
    })
    claude.live().handlers.onMessage?.({
      type: 'system',
      subtype: 'task_started',
      session_id: PROVIDER_SESSION,
      uuid: 'task-start',
      task_id: 'agent-1',
      tool_use_id: 'toolu_1',
      task_type: 'local_agent',
      description: 'Audit the build',
      is_backgrounded: true
    })
    expect(childWork).toContainEqual([
      expect.objectContaining({ kind: 'structured-session', sessionId: SESSION }),
      [
        expect.objectContaining({
          type: 'live',
          child: expect.objectContaining({
            handle: { idKind: 'task_id', id: 'agent-1', runId: 'toolu_1' },
            description: 'Audit the build'
          })
        })
      ],
      'claude'
    ])
  })

  it("keeps the shell's Anthropic auth with its proxy address once a managed account is pinned", async () => {
    claudeAuthPolicy = { account: 'managed' }
    claudeLaunchEnv = { ANTHROPIC_BASE_URL: 'https://gateway.example.test' }
    shellEnv = {
      ...shellEnv,
      ANTHROPIC_API_KEY: 'sk-ant-SHELL-LEAK',
      ANTHROPIC_AUTH_TOKEN: 'tok-SHELL-LEAK',
      CLAUDE_CONFIG_DIR: '/shell/claude'
    }

    await ok<{ fence: number }>('agentSession.create', createIntentParams())

    const env = claude.live().launch.env
    expect(env).toMatchObject({
      ANTHROPIC_API_KEY: 'sk-ant-SHELL-LEAK',
      ANTHROPIC_BASE_URL: 'https://gateway.example.test',
      CLAUDE_CONFIG_DIR: join(root, 'claude-home')
    })
  })

  // The runtime builds each agent's adapter from a registration; this one must reach Claude's.
  it('asks the Claude CLI for readable thinking when the runtime knows it takes the flag', async () => {
    await ok<{ fence: number }>('agentSession.create', createIntentParams())

    expect(claude.live().launch.options.extraArgs).toMatchObject({
      'thinking-display': 'summarized'
    })
  })

  it('passes shell exports straight to the child, as a terminal would', async () => {
    shellEnv = {
      ...shellEnv,
      CODEX_LB_API_KEY: 'shell-exported',
      ANTHROPIC_API_KEY: 'sk-ant-SHELL-ONLY'
    }

    await ok<{ fence: number }>('agentSession.create', createIntentParams())

    expect(claude.live().launch.env).toMatchObject({
      CODEX_LB_API_KEY: 'shell-exported',
      ANTHROPIC_API_KEY: 'sk-ant-SHELL-ONLY'
    })
  })

  it('ignores a shell-exported CLAUDE_CONFIG_DIR: the pinned account chooses the Claude home', async () => {
    // System auth on the CLI's own default home: an explicit pin to it would move the CLI off its
    // default Keychain item, so the child must carry no CLAUDE_CONFIG_DIR at all.
    recordAccountHomePath = join(homedir(), '.claude')
    shellEnv = { ...shellEnv, CLAUDE_CONFIG_DIR: '/shell/claude', SHELL_ONLY_MARKER: 'from-shell' }

    await ok<{ fence: number }>('agentSession.create', createIntentParams())

    const env = claude.live().launch.env
    expect(env).not.toHaveProperty('CLAUDE_CONFIG_DIR')
    expect(env?.SHELL_ONLY_MARKER).toBe('from-shell')
  })

  it('leaves unlisted shell exports out when inheritance is off', async () => {
    vi.stubEnv('CODEX_LB_API_KEY', undefined)
    shellEnv = { ...shellEnv, CODEX_LB_API_KEY: 'shell-exported', LISTED_ONLY: 'yes' }
    shellEnvironmentPolicy = { inheritAll: false, names: ['LISTED_ONLY'] }

    await ok<{ fence: number }>('agentSession.create', createIntentParams())

    const env = claude.live().launch.env
    expect(env?.LISTED_ONLY).toBe('yes')
    expect(env).not.toHaveProperty('CODEX_LB_API_KEY')
  })

  it('publishes, then ends the session with sign-in guidance when initialization has no credentials', async () => {
    claude.setInitializeAccount({ apiProvider: 'firstParty', tokenSource: 'none' })

    // The create answers once the child is spawned; the missing credentials arrive after.
    await ok<{ fence: number }>('agentSession.create', createIntentParams())
    await waitForStructuredAgentSessionRecovery()

    const guidance = itemsOf(await subscribe()).find((item) => item.body?.kind === 'status')
    // The adapter typed the refusal, so the row names the situation rather than quoting Quirky.
    expect(guidance?.body).toMatchObject({
      kind: 'status',
      text: "Claude isn't signed in. Run `claude auth login`, or choose an account in Claude Accounts settings.",
      failure: { kind: 'notSignedIn', account: 'system' }
    })
    await vi.waitFor(() =>
      expect(leaseOf(SESSION)).toMatchObject({ claimStatus: 'released', handoffStage: null })
    )
    // A failed start is not auto-resumed into the same failure.
    expect(claude.connections).toHaveLength(1)
  })

  // The root's death is first-hand. Its descendants were never snapshottable, or one was seen
  // alive; either way the lease follows the root, so the reservation goes with it.
  it.each(['unverifiable', 'live'] as const)(
    'releases a session whose CLI self-exited after spawn with its tree %s, with a readable failure',
    async (tree) => {
      claude.setSelfExit({
        message: 'claude stream-json exited (code 1): claude: not signed in',
        exitVerdict: { root: 'exited', tree }
      })

      const failed = await call('agentSession.create', createIntentParams())

      expect(failed).toMatchObject({ ok: true, result: { ok: true } })
      await vi.waitFor(() => expect(leaseOf(SESSION).claimStatus).toBe('released'))
      const failure = itemsOf(await subscribe()).find((item) => item.body?.kind === 'status')
      expect(failure?.body).toMatchObject({
        kind: 'status',
        text: 'Claude stopped before it finished starting. Send your message to try again.',
        failure: { kind: 'providerStartFailed' }
      })
      const lease = leaseOf(SESSION)
      // Latching here would refuse every later attach with agent_session_ownership_unknown,
      // wedging a user who only needs to sign in.
      expect(lease).toMatchObject({ claimStatus: 'released', handoffStage: null })
      expect(lease.deathEvidence).toMatchObject({
        kind: 'exit-observed',
        detail: 'claude stream-json exited (code 1): claude: not signed in'
      })

      claude.setSelfExit(null)
      // Signing in and reopening the chat works: the reservation was not latched.
      await ok<{ fence: number }>('agentSession.ensure', ensureParams(lease.runtimeFence))
    }
  )

  it('releases a spawned child whose whole CLI tree exited', async () => {
    claude.setSelfExit({
      message: 'claude stream-json exited (code 1): claude: not signed in',
      // The common case: the close ladder proves the root and every descendant gone.
      exitVerdict: { root: 'exited', tree: 'exited' }
    })

    const failed = await call('agentSession.create', createIntentParams())

    expect(failed).toMatchObject({ ok: true, result: { ok: true } })
    await vi.waitFor(() =>
      expect(leaseOf(SESSION)).toMatchObject({ claimStatus: 'released', handoffStage: null })
    )
    expect(leaseOf(SESSION).deathEvidence).toMatchObject({ kind: 'exit-observed' })
    claude.setSelfExit(null)
  })

  it('keeps the owner when a published child failure has no proof of exit', async () => {
    claude.setSelfExit({
      message: 'claude stream-json exited (code 1): claude: not signed in',
      // The root was never seen to exit, so nothing proves this start's process gone.
      exitVerdict: { root: 'live', tree: 'unverifiable' }
    })

    await call('agentSession.create', createIntentParams())
    await vi.waitFor(() => expect(claude.live().closed).toBe(true))

    // Losing stdio is not proof that a published owner exited.
    expect(leaseOf(SESSION)).toMatchObject({
      claimStatus: 'live',
      handoffStage: null,
      deathEvidence: null
    })
    expect(claude.connections).toHaveLength(1)
    claude.setSelfExit(null)
  })

  it.each(['unverifiable', 'live'] as const)(
    'restarts a chat whose stop saw the Claude root exit with its tree %s',
    async (tree) => {
      await ok('agentSession.create', createIntentParams())
      const first = claude.live()
      first.exitVerdict = { root: 'exited', tree }
      first.close = async () => {
        first.closed = true
        return false
      }
      const host = getStructuredAgentSessionHost()
      // The lease follows the root, so the host lets go.
      await host?.close(SESSION, 'evict')
      expect(host?.hasSession(SESSION)).toBe(false)

      // The user comes back and sends: that send is what starts Claude again.
      const body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'back' }] }
      await ok('agentSession.send', {
        envelope: envelope('agentSession.send', { body }, leaseOf(SESSION).runtimeFence),
        body
      })

      await vi.waitFor(() => expect(claude.connections).toHaveLength(2))
      await vi.waitFor(() => expect(claude.live().sent).toHaveLength(1))
      expect(host?.hasSession(SESSION)).toBe(true)
    }
  )

  it('routes a published Claude first-hand exit through fenced host reconciliation', async () => {
    await ok<{ fence: number }>('agentSession.create', createIntentParams())
    const connection = claude.live()
    connection.exitVerdict = { root: 'exited', tree: 'unverifiable' }
    connection.handlers.onExit?.(new Error('claude stream-json exited (code 1): crashed'))

    // Claude publishes an exit only after its close ladder and transcript write,
    // so the recovery barrier — not a wall-clock poll — is what says it landed.
    await waitForStructuredAgentSessionRecovery()
    expect(leaseOf(SESSION)).toMatchObject({ claimStatus: 'released', handoffStage: null })
  })

  // A descendant seen alive is one that survived the close ladder, such as an MCP server that
  // ignores SIGTERM; it no longer holds the chat.
  it.each(['unverifiable', 'live'] as const)(
    'restarts a chat on its next send after a Claude crash whose tree was %s',
    async (tree) => {
      const created = await ok<{ fence: number }>('agentSession.create', createIntentParams())
      const connection = claude.live()
      connection.exitVerdict = { root: 'exited', tree }
      connection.close = async () => {
        connection.closed = true
        return false
      }
      // Claude takes the message but crashes before echoing it.
      connection.send = async (message, beforeDispatch) => {
        await beforeDispatch?.()
        connection.sent.push(message)
      }
      const body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'in flight' }] }
      const inFlight = ok<{ submission: { dispatchState: string; reason: string | null } }>(
        'agentSession.send',
        { envelope: envelope('agentSession.send', { body }, created.fence), body }
      )
      await vi.waitFor(() => expect(connection.sent).toHaveLength(1))
      connection.handlers.onExit?.(new Error('claude stream-json exited (code 1): crashed'))

      expect((await inFlight).submission).toMatchObject({
        dispatchState: 'unknown',
        reason: 'provider_exited_before_acknowledgement'
      })
      // The crash releases the lease; nothing restarts Claude until the chat has work for it.
      await waitForStructuredAgentSessionRecovery()
      expect(claude.connections).toHaveLength(1)
      expect(leaseOf(SESSION)).toMatchObject({ claimStatus: 'released', handoffStage: null })
      const next = { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'after' }] }
      await ok('agentSession.send', {
        envelope: envelope('agentSession.send', { body: next }, leaseOf(SESSION).runtimeFence),
        body: next
      })
      await vi.waitFor(() => expect(claude.connections).toHaveLength(2))
      expect(claude.live().launch.options).toMatchObject({ resume: PROVIDER_SESSION })
      await vi.waitFor(() => expect(claude.live().sent).toHaveLength(1))
      expect(leaseOf(SESSION)).toMatchObject({ claimStatus: 'live', handoffStage: null })
    }
  )

  it('creates, sends, streams, approves, interrupts, and resumes from the chain head', async () => {
    shellEnv = { ...shellEnv, ANTHROPIC_API_KEY: 'sk-ant-SHELL-LEAK' }
    const created = await ok<{ fence: number }>('agentSession.create', createIntentParams())
    expect(claude.live().launch.options).toMatchObject({ sessionId: PROVIDER_SESSION })
    expect(claude.live().launch.options.resume).toBeUndefined()
    expect(claude.live().launch.env).toMatchObject({
      ANTHROPIC_AUTH_TOKEN: 'configured-token',
      ANTHROPIC_BASE_URL: 'https://gateway.example.test',
      CLAUDE_CONFIG_DIR: join(root, 'claude-home'),
      [QUIRKY_AGENT_SESSION_SPAWN_TOKEN_ENV]: expect.any(String)
    })
    // System auth: the user's own shell key is their sign-in, exactly as on the
    // terminal path, and the configured overlay still wins over it.
    expect(claude.live().launch.env).toMatchObject({ ANTHROPIC_API_KEY: 'sk-ant-SHELL-LEAK' })
    expect(claude.live().launch.env?.PATH ?? claude.live().launch.env?.Path).toBeTruthy()
    const history = await call('agentSession.history', {
      sessionId: SESSION,
      direction: 'tail',
      limit: 1
    })
    expect(history).toMatchObject({
      ok: true,
      result: { providerSession: { key: 'session_id', id: PROVIDER_SESSION } }
    })
    const stream = await subscribe()

    const body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'List files' }] }
    const sent = await ok<{
      submission: { dispatchState: string; providerItemId: string | null }
    }>('agentSession.send', {
      envelope: envelope('agentSession.send', { body }, created.fence),
      body
    })
    expect(sent.submission).toMatchObject({
      dispatchState: 'accepted',
      providerItemId: `claude:${PROVIDER_SESSION}:user-1`
    })

    claude.live().handlers.onMessage?.({
      type: 'stream_event',
      session_id: PROVIDER_SESSION,
      uuid: 'assistant-leaf',
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Two files.' } }
    })
    claude.live().handlers.onMessage?.({
      type: 'assistant',
      session_id: PROVIDER_SESSION,
      uuid: 'assistant-leaf',
      parent_tool_use_id: null,
      message: { role: 'assistant', content: [{ type: 'text', text: 'Two files.' }] }
    })
    claude.live().handlers.onMessage?.({
      type: 'result',
      subtype: 'success',
      session_id: PROVIDER_SESSION,
      uuid: 'result-frame-uuid'
    })
    claude.live().handlers.onMessage?.({
      type: 'stream_event',
      session_id: PROVIDER_SESSION,
      uuid: 'stream-event-frame-uuid',
      event: { type: 'message_stop' }
    })
    await getStructuredAgentSessionHost()?.flushStreamedEvents(SESSION)
    expect(itemsOf(stream).find((item) => textOf(item) === 'Two files.')?.itemId).toBe(
      `claude:${PROVIDER_SESSION}:assistant-leaf`
    )

    // A background task can wake Claude after the preceding dispatch settled.
    // This assistant frame opens the provider-owned turn without an Quirky send
    // echo; Stop must target that frame's id rather than the settled user row.
    claude.live().handlers.onMessage?.({
      type: 'assistant',
      session_id: PROVIDER_SESSION,
      uuid: 'provider-opened-assistant',
      parent_tool_use_id: null,
      message: { role: 'assistant', content: [{ type: 'text', text: 'Background task update.' }] }
    })
    await getStructuredAgentSessionHost()?.flushStreamedEvents(SESSION)

    for (const [taskId, taskType, description] of [
      ['task-one', 'local_agent', 'First task'],
      ['task-two', 'local_bash', 'Second task']
    ]) {
      claude.live().handlers.onMessage?.({
        type: 'system',
        subtype: 'task_started',
        session_id: PROVIDER_SESSION,
        uuid: `started-${taskId}`,
        task_id: taskId,
        task_type: taskType,
        description,
        is_backgrounded: true
      })
    }
    await getStructuredAgentSessionHost()?.flushStreamedEvents(SESSION)
    const itemsBeforeTaskStop = itemsOf(stream)
    const targetedStopFields = {
      turnId: 'background-tasks',
      scope: 'background-tasks',
      taskId: 'task-two'
    }
    await expect(
      ok('agentSession.cancel', {
        envelope: envelope('agentSession.cancel', targetedStopFields, created.fence),
        ...targetedStopFields
      })
    ).resolves.toMatchObject({ turnId: 'background-tasks', cancelled: true })
    expect(claude.live().calls.filter((entry) => entry.subtype === 'stop_task')).toEqual([
      { subtype: 'stop_task', params: { taskId: 'task-two' } }
    ])
    expect(itemsOf(stream)).toEqual(itemsBeforeTaskStop)
    // The acknowledged stop ends the record it reached, and only that one.
    const subject = childWork.at(-1)![0]
    expect(
      hookServer
        .getStructuredChildWorkViews(subject)
        .map((view) => [view.providerId, view.membership, view.outcome])
    ).toEqual([
      ['task-one', 'live', undefined],
      ['task-two', 'settled', 'cancelled']
    ])

    const staleStopFields = {
      turnId: 'background-tasks',
      scope: 'background-tasks',
      taskId: 'task-stale'
    }
    await expect(
      ok('agentSession.cancel', {
        envelope: envelope('agentSession.cancel', staleStopFields, created.fence),
        ...staleStopFields
      })
    ).resolves.toMatchObject({ turnId: 'background-tasks', cancelled: false })
    expect(claude.live().calls.filter((entry) => entry.subtype === 'stop_task')).toHaveLength(1)

    const answeredPermission = Promise.resolve(
      claude.live().handlers.canUseTool?.('Bash', { command: 'ls' }, {
        requestId: 'permission-1',
        toolUseID: 'tool-1',
        signal: new AbortController().signal
      } as never)
    )
    await getStructuredAgentSessionHost()?.flushStreamedEvents(SESSION)
    const approval = itemsOf(stream).find((item) => item.body?.kind === 'approval')
    expect(approval?.body).toMatchObject({
      title: 'Allow Bash?',
      detail: '{\n  "command": "ls"\n}'
    })
    await ok('agentSession.respondToApproval', {
      envelope: envelope(
        'agentSession.respondTo:approval',
        {
          itemId: approval?.itemId,
          expectedRevision: approval?.revision,
          optionId: 'allow'
        },
        created.fence
      ),
      itemId: approval?.itemId,
      expectedRevision: approval?.revision,
      optionId: 'allow'
    })
    // Answering resolves the SDK's own canUseTool callback with the allow decision.
    await expect(answeredPermission).resolves.toMatchObject({
      behavior: 'allow',
      toolUseID: 'tool-1'
    })

    await expect(
      ok('agentSession.cancel', {
        envelope: envelope(
          'agentSession.cancel',
          { turnId: 'provider-opened-assistant' },
          created.fence
        ),
        turnId: 'provider-opened-assistant'
      })
    ).resolves.toMatchObject({ turnId: 'provider-opened-assistant', cancelled: true })
    expect(claude.live().calls.at(-1)).toMatchObject({ subtype: 'interrupt' })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test-only view of the host's store; only `getRecord` is read.
    const host = getStructuredAgentSessionHost() as unknown as {
      deps: {
        store: {
          getRecord: (sessionId: string) => {
            providerHandleChain: { handle: { transport: string; resumeCursor?: string } }[]
          }
        }
      }
    }
    // A completed turn advances the durable resume point in place while the owner is live.
    expect(host.deps.store.getRecord(SESSION).providerHandleChain.at(-1)?.handle).toMatchObject({
      transport: 'claude-sdk',
      resumeCursor: 'assistant-leaf'
    })
    // A Claude Stop ends its child once Claude ends the stopped turn, so the chat rests; the next
    // open resumes the conversation.
    const old = claude.live()
    old.handlers.onMessage?.({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      session_id: PROVIDER_SESSION,
      uuid: 'interrupted-result'
    })
    await vi.waitFor(() => expect(leaseOf(SESSION).claimStatus).toBe('released'))
    expect(old.closed).toBe(true)
    const rested = leaseOf(SESSION)
    const resumed = await ok<{ fence: number }>(
      'agentSession.ensure',
      ensureParams(rested.runtimeFence)
    )
    expect(resumed.fence).toBe(rested.runtimeFence + 1)
    expect(claude.live()).not.toBe(old)
    // Claude owns where the conversation continues; the stored leaf is the stopped turn's, which
    // Claude ended with its own result.
    expect(claude.live().launch.options).toMatchObject({ resume: PROVIDER_SESSION })
    expect(claude.live().launch.options).not.toHaveProperty('resumeSessionAt')
    const lastCompletedTurn = {
      handle: claudeProviderHandle(PROVIDER_SESSION, 'provider-opened-assistant'),
      origin: 'resumed'
    }
    await vi.waitFor(() =>
      expect(host.deps.store.getRecord(SESSION).providerHandleChain.at(-1)).toMatchObject(
        lastCompletedTurn
      )
    )
    // Open, close, open with no turn in between keeps that leaf.
    const reopened = await ok<{ fence: number }>('agentSession.ensure', ensureParams(resumed.fence))
    expect(reopened.fence).toBe(resumed.fence + 1)
    await vi.waitFor(() =>
      expect(host.deps.store.getRecord(SESSION).providerHandleChain.at(-1)).toMatchObject(
        lastCompletedTurn
      )
    )
  })

  it('delivers the breakdown a settled turn asks for with no later frame to carry it', async () => {
    const answers: ((value: unknown) => void)[] = []
    claude.setContextUsage(() => new Promise((resolve) => answers.push(resolve)))
    const created = await ok<{ fence: number }>('agentSession.create', createIntentParams())
    const stream = await subscribe({
      ...CLIENT,
      clientCapabilities: [...CLIENT.clientCapabilities, AGENT_SESSION_TURN_ITEM_CAPABILITY]
    })
    const body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Hi' }] }
    await ok('agentSession.send', {
      envelope: envelope('agentSession.send', { body }, created.fence),
      body
    })
    claude.live().handlers.onMessage?.({
      type: 'result',
      subtype: 'success',
      session_id: PROVIDER_SESSION,
      uuid: 'result-frame-uuid'
    })
    await getStructuredAgentSessionHost()?.flushStreamedEvents(SESSION)
    const turnRow = () => itemsOf(stream).find((item) => item.body?.kind === 'turn')
    expect(turnRow()?.body).toMatchObject({ state: 'completed' })

    answers.at(-1)?.({
      model: 'claude-sonnet-5',
      totalTokens: 18_600,
      rawMaxTokens: 200_000,
      categories: [{ name: 'Messages', tokens: 12_000 }]
    })
    // The answer is the last event of the turn: only its own publication can reach the client.
    await vi.waitFor(async () => {
      await getStructuredAgentSessionHost()?.flushStreamedEvents(SESSION)
      const turn = turnRow()?.body
      expect(turn?.kind === 'turn' ? turn.contextUsage?.used : undefined).toMatchObject({
        kind: 'report',
        usedTokens: 18_600,
        categories: [{ name: 'Messages', tokens: 12_000 }]
      })
    })
  })
})
