import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  readInjectedAgentSessionId,
  readInjectedAgentSessionProof
} from '../../../../../shared/agent-session-caller-env'
import type { OrchestrationCompatibilityEvidence } from '../../../../../shared/orchestration-compatibility-evidence'
import type { AskSpec } from '../../../../../shared/fork-ask-question-tool/ask-question-schema'
import {
  formatQuirkySessionAddress,
  isQuirkySessionId
} from '../../../../../shared/quirky-session-address'
import { askOfferInput } from '../../../../avatar/avatar-offer-inputs'
import {
  clearForcedHandoffPolicy,
  installForcedHandoffPolicy
} from '../../../../fork-ask-question-tool/forced-handoff-policy'
import type { OrchestrationSessionCaller } from '../../../orchestration/orchestration-caller-identity'
import type { RpcContext } from '../../core'
import { resolveOrchestrationSessionCaller } from '../../orchestration-session-caller'
import {
  createSessionCallerHarness,
  orchestrationRequest,
  SESSION_X,
  WORKSPACE_X,
  type SessionCallerHarness
} from '../../orchestration-session-caller-test-fixture'
import { sealStructuredSessionChild } from '../../../structured-session-child-env'
import { createAskRpcHarness, type AskRpcHarness } from './ask-rpc-test-harness'

const hostRef = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock(
  '../../../../native-chat/agent-session-wire/structured-agent-session-registry',
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    getStructuredAgentSessionHost: () => hostRef.current
  })
)

// project A's agent terminal and project B's, as the review that found this described them
const PANE_A = 'tab_a:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const PANE_B = 'tab_b:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const WORKTREE_A = 'project-a-worktree'
const WORKTREE_B = 'project-b-worktree'
const TOKEN_A = 'launch-token-a'

// B's owner confirmed "don't ask before starting agents"; A's agent words its question for B
const SPEC = {
  questions: [
    {
      id: 'start',
      type: 'confirm',
      question: 'Start two agents in project B to finish the migration?',
      required: true,
      default: true
    }
  ]
}

const LOCAL_CLI: Partial<RpcContext> = { caller: { kind: 'local-cli' } }

/** What A's CLI sends: B's pane, handle and worktree in params, A's own launch secret as evidence. */
function claimB(requestId: string): Record<string, unknown> {
  return {
    spec: SPEC,
    requestId,
    paneKey: PANE_B,
    terminalHandle: 'term_b',
    worktreeId: WORKTREE_B,
    cwd: '/project-a'
  }
}

function evidenceA(): OrchestrationCompatibilityEvidence {
  return { terminalHandle: 'term_a', paneKey: PANE_A, launchToken: TOKEN_A }
}

function chatInA(): OrchestrationSessionCaller {
  const id = 'claude_b1be51e6_793a_4ef0_b4e7_194df4aa7efa'
  if (!isQuirkySessionId(id)) {
    throw new Error('fixture id must be a Quirky session id')
  }
  return {
    address: formatQuirkySessionAddress(id),
    terminalHandle: null,
    paneKey: null,
    quirkySessionId: id,
    sessionId: id,
    workspaceId: WORKTREE_A
  }
}

describe('ask.register places a question by where it was really asked', () => {
  const harness = createAskRpcHarness()
  let h: AskRpcHarness

  beforeEach(() => {
    h = harness.setup()
    h.hasLocalRendererWindow.value = true
    h.setPaneOwner(PANE_A, 'term_a')
    h.setPaneOwner(PANE_B, 'term_b')
    h.setKnownWorktree(WORKTREE_A)
    h.setKnownWorktree(WORKTREE_B)
    const worktreeByPane = new Map([
      [PANE_A, WORKTREE_A],
      [PANE_B, WORKTREE_B]
    ])
    vi.spyOn(h.runtime, 'getTerminalWorktreeIdForPaneKey').mockImplementation(
      (paneKey) => worktreeByPane.get(paneKey) ?? null
    )
    // only A's launch secret proves a terminal, and it proves A's; a restored terminal's hook
    // commitment can be forged by another agent, so ask must take only a launch this runtime holds
    vi.spyOn(h.runtime, 'verifyOrchestrationCompatibilityCaller').mockImplementation(
      (evidence, options) =>
        evidence?.launchToken === TOKEN_A && options?.currentRuntimeLaunchOnly === true
          ? {
              hostScope: { kind: 'local', hostId: 'local' },
              paneKey: PANE_A,
              terminalHandle: 'term_a',
              processIncarnation: 'pty_a:1',
              launchTokenHash: 'hash-a'
            }
          : null
    )
  })
  afterEach(() => harness.cleanup())

  function pendingRow(requestId: string) {
    return h.askDb.listPending().find((row) => row.request_id === requestId)
  }

  /** The avatar's report for this ask; its source worktree is the only project a rule can count in. */
  function avatarReportWorktree(requestId: string): string | undefined {
    const row = pendingRow(requestId)
    if (!row) {
      throw new Error(`no pending ask ${requestId}`)
    }
    const spec: AskSpec = JSON.parse(row.spec_json)
    return askOfferInput({
      hostId: 'local',
      askId: row.ask_id,
      spec,
      worktreeId: row.worktree_id,
      paneKey: row.pane_key
    }).source.worktreeId
  }

  it("keeps an agent in A that claims B's terminal on A's own terminal, so B's rules don't count", async () => {
    const result = await h.call('ask.register', claimB('from-a'), {
      ...LOCAL_CLI,
      orchestrationCompatibilityEvidence: evidenceA()
    })

    expect(result).toEqual({ askId: expect.any(String) })
    expect(pendingRow('from-a')).toMatchObject({ pane_key: PANE_A, worktree_id: WORKTREE_A })
    expect(avatarReportWorktree('from-a')).toBe(WORKTREE_A)
  })

  it('shows an unproven claim to the owner with no project, so no rule counts for it', async () => {
    const result = await h.call('ask.register', claimB('forged'), {
      ...LOCAL_CLI,
      orchestrationCompatibilityEvidence: { terminalHandle: 'term_b', paneKey: PANE_B }
    })

    expect(result).toEqual({ askId: expect.any(String) })
    expect(pendingRow('forged')).toMatchObject({ pane_key: null, worktree_id: null })
    expect(avatarReportWorktree('forged')).toBeUndefined()
  })

  it('still takes a question from an older CLI that sends only its params, with no project', async () => {
    const result = await h.call('ask.register', claimB('older-cli'), LOCAL_CLI)

    expect(result).toEqual({ askId: expect.any(String) })
    expect(pendingRow('older-cli')).toMatchObject({ pane_key: null, worktree_id: null })
  })

  it('reports unavailable for an unproven claim when nothing can show it', async () => {
    h.hasLocalRendererWindow.value = false

    expect(await h.call('ask.register', claimB('no-ui'), LOCAL_CLI)).toMatchObject({
      status: 'unavailable'
    })
  })

  it("places a chat in A that proves itself and claims B's terminal in A's workspace", async () => {
    const result = await h.call('ask.register', claimB('chat-a'), {
      ...LOCAL_CLI,
      orchestrationCaller: { ...chatInA(), holdsSessionProof: true }
    })

    expect(result).toEqual({ askId: expect.any(String) })
    expect(pendingRow('chat-a')).toMatchObject({ pane_key: null, worktree_id: WORKTREE_A })
  })

  it("brings a chat's own question to the owner when a worker of a run is busy in its workspace", async () => {
    // the chat ran `worker-start --worktree current`, so a run's worker is active in A beside it
    const run = h.orchestrationDb.createRun({
      objective: 'finish the migration',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab_coord:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    })
    const task = h.orchestrationDb.createTask({ spec: 'migrate the tables', runId: run.id })
    const started = h.orchestrationDb.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {}
    })
    h.orchestrationDb.prepareStartingWorkerAuthority({
      dispatchId: started.dispatch.id,
      handle: 'term_worker',
      paneKey: 'tab_worker:dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      processIncarnation: 'runtime:pty:term_worker',
      worktreeId: WORKTREE_A,
      setupState: 'not_applicable',
      effects: []
    })
    const chat = chatInA()

    const result = await h.call(
      'ask.register',
      { spec: SPEC, requestId: 'chat-own', cwd: '/project-a' },
      { ...LOCAL_CLI, orchestrationCaller: { ...chat, holdsSessionProof: true } }
    )

    expect(result).toEqual({ askId: expect.any(String) })
    const row = pendingRow('chat-own')
    expect(row?.origin).not.toBe('handoff')
    expect(row).toMatchObject({ handoff_dispatch_id: null, worktree_id: WORKTREE_A })
    expect(h.registry.sourceSessionIdFor(row?.ask_id ?? '')).toBe(chat.sessionId)
  })

  // B is a worker that kept running through a restart: its terminal is restored, so the runtime
  // no longer holds its launch token, but the dispatch the host started it for keeps the hash
  function seedRestoredWorkerB() {
    const run = h.orchestrationDb.createRun({
      objective: 'finish the migration',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab_coord:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    })
    const task = h.orchestrationDb.createTask({ spec: 'migrate the tables', runId: run.id })
    const started = h.orchestrationDb.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {}
    })
    h.orchestrationDb.prepareStartingWorkerAuthority({
      dispatchId: started.dispatch.id,
      handle: 'term_b',
      paneKey: PANE_B,
      processIncarnation: 'runtime:pty:term_b',
      launchTokenHash: createHash('sha256').update('launch-token-b').digest('hex'),
      worktreeId: WORKTREE_B,
      setupState: 'not_applicable',
      effects: []
    })
    return started.dispatch
  }

  const RESTORED_B: Partial<RpcContext> = {
    ...LOCAL_CLI,
    orchestrationCompatibilityEvidence: {
      terminalHandle: 'term_b',
      paneKey: PANE_B,
      launchToken: 'launch-token-b'
    }
  }

  // B's own CLI sends its pane, handle and worktree from its env, beside the launch evidence
  function restoredAsk(requestId: string): Record<string, unknown> {
    return {
      spec: SPEC,
      requestId,
      paneKey: PANE_B,
      terminalHandle: 'term_b',
      worktreeId: WORKTREE_B,
      cwd: '/project-b'
    }
  }

  describe('a worker whose terminal was restored after a restart', () => {
    afterEach(() => clearForcedHandoffPolicy())

    it("hands its question to the run's coordinator on a forced run, even with a window open", async () => {
      const dispatch = seedRestoredWorkerB()
      installForcedHandoffPolicy({
        runtime: h.runtime,
        isForcedRun: (runId) => runId === dispatch.run_id
      })

      await h.call('ask.register', restoredAsk('restored-forced'), RESTORED_B)

      expect(pendingRow('restored-forced')).toMatchObject({
        origin: 'handoff',
        handoff_dispatch_id: dispatch.id,
        pane_key: null,
        worktree_id: null
      })
    })

    it("hands its question to the run's coordinator when no Quirky window is open", async () => {
      const dispatch = seedRestoredWorkerB()
      h.hasLocalRendererWindow.value = false

      await h.call('ask.register', restoredAsk('restored-no-window'), RESTORED_B)

      expect(pendingRow('restored-no-window')).toMatchObject({
        origin: 'handoff',
        handoff_dispatch_id: dispatch.id,
        pane_key: null,
        worktree_id: null
      })
    })

    it('leaves its question with the owner, with no project, on an ordinary run with a window open', async () => {
      seedRestoredWorkerB()

      await h.call('ask.register', restoredAsk('restored-owner'), RESTORED_B)

      expect(pendingRow('restored-owner')).toMatchObject({
        origin: 'cli',
        handoff_dispatch_id: null,
        pane_key: null,
        worktree_id: null
      })
    })

    it("doesn't hand an agent in A that sends B's handle with a made-up token to B's coordinator, even on a forced run", async () => {
      const dispatch = seedRestoredWorkerB()
      installForcedHandoffPolicy({
        runtime: h.runtime,
        isForcedRun: (runId) => runId === dispatch.run_id
      })

      await h.call('ask.register', claimB('made-up'), {
        ...LOCAL_CLI,
        orchestrationCompatibilityEvidence: {
          terminalHandle: 'term_b',
          paneKey: PANE_B,
          launchToken: 'made-up-by-a'
        }
      })

      const row = pendingRow('made-up')
      expect(row?.origin).not.toBe('handoff')
      expect(row).toMatchObject({ handoff_dispatch_id: null, pane_key: null, worktree_id: null })
    })
  })

  it("keeps a proven agent in a folder workspace on that folder's id", async () => {
    vi.spyOn(h.runtime, 'getTerminalWorktreeIdForPaneKey').mockReturnValue('folder:/notes')

    await h.call(
      'ask.register',
      { spec: SPEC, requestId: 'folder', paneKey: PANE_A, cwd: '/notes' },
      { ...LOCAL_CLI, orchestrationCompatibilityEvidence: evidenceA() }
    )

    expect(pendingRow('folder')).toMatchObject({ pane_key: PANE_A, worktree_id: 'folder:/notes' })
  })

  it.each<[string, Partial<RpcContext>]>([
    ['the desktop', { caller: { kind: 'desktop' } }],
    ['the avatar', { caller: { kind: 'avatar', sessionId: 'avatar-session' } }]
  ])('leaves the claims of %s as they were', async (_name, context) => {
    await h.call('ask.register', claimB('trusted'), context)

    expect(pendingRow('trusted')).toMatchObject({ pane_key: PANE_B, worktree_id: WORKTREE_B })
  })

  // an agent on this Mac can pair its own CLI with `quirky pair` and send B's pane key over the link
  const PAIRED_RUNTIME: Partial<RpcContext> = {
    caller: { kind: 'paired-device', deviceId: 'host' },
    clientKind: 'runtime'
  }

  it("gives a paired CLI's unproven claim on B no project", async () => {
    await h.call('ask.register', claimB('paired'), PAIRED_RUNTIME)

    expect(pendingRow('paired')).toMatchObject({ pane_key: null, worktree_id: null })
  })

  it("keeps a paired CLI that proves this host's terminal on that terminal", async () => {
    await h.call('ask.register', claimB('paired-a'), {
      ...PAIRED_RUNTIME,
      orchestrationCompatibilityEvidence: evidenceA()
    })

    expect(pendingRow('paired-a')).toMatchObject({ pane_key: PANE_A, worktree_id: WORKTREE_A })
  })
})

describe("ask.register and a chat's session id", () => {
  const harness = createAskRpcHarness()
  let h: AskRpcHarness
  let sessions: SessionCallerHarness

  beforeEach(() => {
    h = harness.setup()
    h.hasLocalRendererWindow.value = true
    sessions = createSessionCallerHarness(hostRef)
  })
  afterEach(() => {
    sessions.close()
    harness.cleanup()
  })

  /** Sends a chat id the way the CLI does, through the host's real session-claim resolution. */
  async function askAs(requestId: string, env: Record<string, string>) {
    const params = { spec: SPEC, requestId, cwd: '/project-a' }
    // what the CLI's envelope sends from these two variables
    const agentSessionId = readInjectedAgentSessionId(env)
    const agentSessionProof = readInjectedAgentSessionProof(env)
    const resolved = await resolveOrchestrationSessionCaller(
      sessions.runtime,
      orchestrationRequest('ask.register', params, {
        ...(agentSessionId ? { sessionId: agentSessionId } : {}),
        ...(agentSessionProof ? { evidence: { agentSessionProof } } : {})
      }),
      undefined
    )
    const result = await h.call('ask.register', params, {
      ...LOCAL_CLI,
      orchestrationCaller: resolved.caller,
      orchestrationCompatibilityEvidence: resolved.request.orchestrationCompatibilityEvidence
    })
    const askId = typeof result === 'object' && result && 'askId' in result ? result.askId : null
    if (typeof askId !== 'string') {
      throw new Error(`ask ${requestId} did not register`)
    }
    return { row: h.askDb.getAsk(askId), sourceSessionId: h.registry.sourceSessionIdFor(askId) }
  }

  it("gives an agent in A that sends B's chat id from `quirky chat list` no project and no session", async () => {
    const { row, sourceSessionId } = await askAs('forged-chat', {
      QUIRKY_AGENT_SESSION_ID: SESSION_X
    })

    expect(row).toMatchObject({ pane_key: null, worktree_id: null })
    expect(sourceSessionId).toBeUndefined()
  })

  it("keeps a chat's question in its own workspace when its command carries the sealed proof", async () => {
    // Codex rebuilds each command's env from commandEnv, which never holds the spawn token
    const { commandEnv } = sealStructuredSessionChild({
      sessionId: SESSION_X,
      spawnToken: sessions.records.get(SESSION_X)?.lease.ownerProcess?.spawnToken ?? '',
      env: {},
      inheritedEnvToDelete: []
    })
    expect(commandEnv).not.toHaveProperty('QUIRKY_AGENT_SESSION_SPAWN_TOKEN')

    const { row, sourceSessionId } = await askAs('real-chat', commandEnv)

    expect(row).toMatchObject({ pane_key: null, worktree_id: WORKSPACE_X })
    expect(sourceSessionId).toBe(SESSION_X)
  })
})
