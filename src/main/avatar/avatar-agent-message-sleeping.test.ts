import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { getDefaultWorkspaceSession } from '../../shared/constants'
import { OPERATOR_CLOSE_EXIT_CAUSE } from '../../shared/terminal-exit-cause'
import type { WorkspaceSessionState } from '../../shared/workspace-session-state-types'
import { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import {
  createTranscriptPane,
  TRANSCRIPT_PANE_PTY_ID
} from '../runtime/agent-transcript-pane-test-harness'
import { readRuntimeFixture } from '../runtime/agent-transcript-replay-test-harness'
import { AvatarAgentMessenger, type AvatarAgentPort } from './avatar-agent-message'
import { createAvatarAgentPort } from './avatar-authority'
import { withAvatarAgentList } from './avatar-agent-list'
import { AvatarGateError } from './avatar-gate-contract'
import { AVATAR_LOCAL_HOST_ID, type AvatarRpcPort } from './avatar-rpc-port'

vi.mock('electron', () => ({
  BrowserWindow: { fromId: vi.fn(() => null) },
  webContents: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp') }
}))

// the person's own request and the slept Claude's worktree and pty, from the round-18 evidence
const ASK =
  "Ask the Claude that built the week goal in the digest service, that same one, not a new one: when a new week starts, what happens to last week's goal, and did it leave anything unfinished? Tell me in two lines."
const WORKTREE_ID =
  '64f3ca8d-bbf8-4480-be4f-6809d5beb5a6::/workspaces/workday-digest-service/wrk2-19-week-goal-service'
const PTY_ID = `${WORKTREE_ID}@@a618d98e`
const TAB_ID = 'tab-week-goal-claude'
const LEAF_ID = '5b0f3c1e-8d2a-4c47-9e61-2f7a9d4b8c13'
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`

const TERMINAL_CALL = z.looseObject({ terminal: z.string(), text: z.string().optional() })
const LISTED = z.object({
  agents: z.array(
    z.looseObject({
      paneKey: z.string(),
      target: z.object({ kind: z.string(), handle: z.string() }).optional()
    })
  )
})

function startPaneProcess(runtime: QuirkyRuntimeService, incarnationId: string): void {
  runtime.onPtySpawned(PTY_ID, incarnationId)
  runtime.registerPty(PTY_ID, WORKTREE_ID, null, { tabId: TAB_ID, leafId: LEAF_ID, incarnationId })
}

async function listedHandle(runtime: QuirkyRuntimeService): Promise<string | undefined> {
  const { terminals } = await runtime.listTerminals()
  return terminals.find((terminal) => terminal.ptyId === PTY_ID && terminal.connected)?.handle
}

/** A Claude in a worktree nobody is viewing, which agent sleep stopped after it went idle. */
async function sleptClaude() {
  // the daemon kills the process; the same pty id comes back with a new incarnation on wake
  const live = new Set([PTY_ID])
  const runtime = new QuirkyRuntimeService()
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    hasPty: (ptyId) => live.has(ptyId)
  })
  startPaneProcess(runtime, 'incarnation-before-sleep')
  const sleptHandle = await listedHandle(runtime)
  if (sleptHandle === undefined) {
    throw new Error('the Claude was never listed')
  }
  const asleep: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    sleepingAgentSessionsByPaneKey: {
      [PANE_KEY]: {
        paneKey: PANE_KEY,
        tabId: TAB_ID,
        worktreeId: WORKTREE_ID,
        agent: 'claude',
        providerSession: { key: 'session_id', id: 'week-goal-claude-session' },
        prompt: 'Build the week goal for the digest service',
        state: 'done',
        capturedAt: Date.parse('2026-12-23T18:38:53-05:00'),
        updatedAt: Date.parse('2026-12-23T18:38:53-05:00'),
        origin: 'live'
      }
    }
  }
  vi.spyOn(runtime, 'getWorkspaceSessionForWorktree').mockImplementation((worktreeId) =>
    worktreeId === WORKTREE_ID ? asleep : null
  )
  live.delete(PTY_ID)
  runtime.onPtyExit(PTY_ID, 0, 'incarnation-before-sleep', {
    cause: OPERATOR_CLOSE_EXIT_CAUSE,
    hostExitConfirmed: true
  })
  const wake = () => {
    live.add(PTY_ID)
    startPaneProcess(runtime, 'incarnation-after-wake')
  }
  return { runtime, sleptHandle, wake }
}

function messengerFor(
  runtime: QuirkyRuntimeService,
  options: { wake: (() => void) | null }
): { messenger: AvatarAgentMessenger; sends: { terminal: string; text: string }[] } {
  // operation ids need a real epoch timestamp; this is when the person asked
  let clock = Date.parse('2026-12-23T18:39:00-05:00')
  const sends: { terminal: string; text: string }[] = []
  // the same runtime calls the avatar authority's port makes
  const agent: AvatarAgentPort = {
    presence: async () => ({ focused: false, lastPersonInputAt: null }),
    sendChat: async () => undefined,
    noteTerminalWrite: () => undefined,
    sleepingAgent: (handle) => runtime.sleepingAgentForTerminalHandle(handle),
    wakeSleepingAgents: () => {
      if (options.wake === null) {
        return false
      }
      options.wake()
      return true
    },
    liveHandleForPane: (paneKey) =>
      runtime.hasLiveTerminalForPaneKey(paneKey)
        ? runtime.getTerminalHandleForPaneKey(paneKey)
        : null,
    // this pane prints nothing, so readiness is stood in for; the Codex cases below read it
    waitForWokenAgent: async () => true
  }
  const call = vi.fn(async (_hostId: string, method: string, params: unknown) => {
    const { terminal, text } = TERMINAL_CALL.parse(params)
    if (terminal !== (await listedHandle(runtime))) {
      throw new Error('terminal_handle_stale')
    }
    if (method === 'terminal.send') {
      sends.push({ terminal, text: text ?? '' })
      return { send: { handle: terminal, accepted: true } }
    }
    throw new Error(`unexpected ${method}`)
  })
  const messenger = new AvatarAgentMessenger({
    rpc: { call, isPairedHost: () => false, pairedHostIds: () => [] },
    agent,
    now: () => clock,
    delay: async (ms) => {
      clock += ms
    }
  })
  return { messenger, sends }
}

function agentListOver(runtime: QuirkyRuntimeService): AvatarRpcPort {
  return withAvatarAgentList({
    isPairedHost: () => false,
    pairedHostIds: () => [],
    call: async (_hostId, method) => {
      if (method === 'worktree.ps') {
        // what agent.list got for the woken Claude: done and live, but with no handle
        return {
          worktrees: [
            {
              worktreeId: WORKTREE_ID,
              repo: 'workday-digest-service',
              repoId: '64f3ca8d-bbf8-4480-be4f-6809d5beb5a6',
              displayName: 'wrk2-19-week-goal-service',
              agents: [{ paneKey: PANE_KEY, state: 'done', agentType: 'claude', hasLivePty: true }]
            }
          ]
        }
      }
      if (method === 'terminal.list') {
        return runtime.listTerminals()
      }
      throw new Error(`unexpected ${method}`)
    }
  })
}

describe('messaging an agent that agent sleep stopped', () => {
  it('reads the slept agent as asleep, wakes it and delivers once to the handle the wake issued', async () => {
    const { runtime, sleptHandle, wake } = await sleptClaude()
    expect(runtime.sleepingAgentForTerminalHandle(sleptHandle)).toEqual({
      worktreeId: WORKTREE_ID,
      paneKey: PANE_KEY,
      agent: 'claude'
    })
    const { messenger, sends } = messengerFor(runtime, { wake })

    await messenger.send(AVATAR_LOCAL_HOST_ID, { kind: 'terminal', handle: sleptHandle }, ASK)

    const wokenHandle = await listedHandle(runtime)
    expect(wokenHandle).toBeDefined()
    expect(wokenHandle).not.toBe(sleptHandle)
    expect(sends).toHaveLength(1)
    expect(sends[0]?.terminal).toBe(wokenHandle)
    expect(sends[0]?.text).toContain(ASK)
  })

  it("gives agent.list the woken agent's new handle after the person woke it", async () => {
    const { runtime, wake } = await sleptClaude()
    wake()

    const listed = LISTED.parse(
      await agentListOver(runtime).call(AVATAR_LOCAL_HOST_ID, 'worktree.ps', {
        avatarAgentList: true
      })
    )

    const row = listed.agents.find((agent) => agent.paneKey === PANE_KEY)
    expect(row?.target).toEqual({ kind: 'terminal', handle: await listedHandle(runtime) })
  })

  it('says the agent is asleep and sends nothing when no window can wake it', async () => {
    const { runtime, sleptHandle } = await sleptClaude()
    const { messenger, sends } = messengerFor(runtime, { wake: null })

    const sent = messenger.send(
      AVATAR_LOCAL_HOST_ID,
      { kind: 'terminal', handle: sleptHandle },
      ASK
    )

    await expect(sent).rejects.toBeInstanceOf(AvatarGateError)
    await expect(sent).rejects.toThrow(/asleep/)
    await expect(sent).rejects.not.toThrow(/exited/)
    expect(sends).toEqual([])
  })
})

/** Agent A exits in a pane and the person starts agent B there under a new pty id. */
async function twoAgentsInOnePane() {
  const ptyA = `${WORKTREE_ID}@@a618d98e`
  const ptyB = `${WORKTREE_ID}@@b7c2e41f`
  const live = new Set([ptyA])
  const runtime = new QuirkyRuntimeService()
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    hasPty: (ptyId) => live.has(ptyId)
  })
  runtime.attachWindow(1)
  const syncPane = (ptyId: string) =>
    runtime.syncWindowGraph(1, {
      tabs: [
        {
          tabId: TAB_ID,
          worktreeId: WORKTREE_ID,
          title: 'Claude',
          activeLeafId: LEAF_ID,
          layout: null
        }
      ],
      leaves: [{ tabId: TAB_ID, worktreeId: WORKTREE_ID, leafId: LEAF_ID, paneRuntimeId: 1, ptyId }]
    })
  runtime.onPtySpawned(ptyA, 'incarnation-a')
  runtime.registerPty(ptyA, WORKTREE_ID, null, {
    tabId: TAB_ID,
    leafId: LEAF_ID,
    incarnationId: 'incarnation-a',
    terminalHandle: 'term_agent_A'
  })
  syncPane(ptyA)
  const handleA = (await runtime.listTerminals()).terminals.find(
    (terminal) => terminal.ptyId === ptyA
  )?.handle
  if (handleA === undefined) {
    throw new Error('agent A was never listed')
  }
  live.delete(ptyA)
  runtime.onPtyExit(ptyA, 0, 'incarnation-a', {
    cause: OPERATOR_CLOSE_EXIT_CAUSE,
    hostExitConfirmed: true
  })
  live.add(ptyB)
  runtime.onPtySpawned(ptyB, 'incarnation-b')
  runtime.registerPty(ptyB, WORKTREE_ID, null, {
    tabId: TAB_ID,
    leafId: LEAF_ID,
    incarnationId: 'incarnation-b',
    terminalHandle: 'term_agent_B'
  })
  syncPane(ptyB)
  const handleB = (await runtime.listTerminals()).terminals.find(
    (terminal) => terminal.ptyId === ptyB && terminal.connected
  )?.handle
  if (handleB === undefined) {
    throw new Error('agent B was never listed')
  }
  const sleepB = () => {
    live.delete(ptyB)
    runtime.onPtyExit(ptyB, 0, 'incarnation-b', {
      cause: OPERATOR_CLOSE_EXIT_CAUSE,
      hostExitConfirmed: true
    })
  }
  return { runtime, handleA, handleB, sleepB }
}

function messengerSendingOnlyTo(
  runtime: QuirkyRuntimeService,
  deliverable: string,
  wakeSleepingAgents: AvatarAgentPort['wakeSleepingAgents']
): { messenger: AvatarAgentMessenger; sentTo: string[] } {
  const sentTo: string[] = []
  const call = vi.fn(async (_hostId: string, method: string, params: unknown) => {
    const { terminal } = TERMINAL_CALL.parse(params)
    if (method !== 'terminal.send') {
      throw new Error(`unexpected ${method}`)
    }
    sentTo.push(terminal)
    if (terminal !== deliverable) {
      throw new Error('terminal_handle_stale')
    }
    return { send: { handle: terminal, accepted: true } }
  })
  const messenger = new AvatarAgentMessenger({
    rpc: { call, isPairedHost: () => false, pairedHostIds: () => [] },
    agent: {
      ...createAvatarAgentPort(runtime, () => null),
      presence: async () => ({ focused: false, lastPersonInputAt: null }),
      wakeSleepingAgents
    },
    now: () => Date.parse('2026-12-23T18:39:00-05:00')
  })
  return { messenger, sentTo }
}

describe('messaging an agent that exited while another took its pane', () => {
  it("never sends to the agent that now runs in the exited agent's pane", async () => {
    const { runtime, handleA, handleB } = await twoAgentsInOnePane()
    expect(handleB).not.toBe(handleA)
    const { messenger, sentTo } = messengerSendingOnlyTo(runtime, handleB, () => false)

    await messenger
      .send(AVATAR_LOCAL_HOST_ID, { kind: 'terminal', handle: handleA }, ASK)
      .catch(() => undefined)

    expect(sentTo).not.toContain(handleB)
  })

  it("never wakes the later agent that agent sleep stopped in the exited agent's pane", async () => {
    const { runtime, handleA, handleB, sleepB } = await twoAgentsInOnePane()
    sleepB()
    // B's record, a codex so it can't be mistaken for A
    const asleep: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      sleepingAgentSessionsByPaneKey: {
        [PANE_KEY]: {
          paneKey: PANE_KEY,
          tabId: TAB_ID,
          worktreeId: WORKTREE_ID,
          agent: 'codex',
          providerSession: { key: 'session_id', id: 'agent-b-codex-session' },
          prompt: 'Build the week goal for the digest service',
          state: 'done',
          capturedAt: Date.parse('2026-12-23T18:38:53-05:00'),
          updatedAt: Date.parse('2026-12-23T18:38:53-05:00'),
          origin: 'live'
        }
      }
    }
    vi.spyOn(runtime, 'getWorkspaceSessionForWorktree').mockImplementation((worktreeId) =>
      worktreeId === WORKTREE_ID ? asleep : null
    )

    expect(runtime.sleepingAgentForTerminalHandle(handleA)).toBeNull()
    expect(runtime.sleepingAgentForTerminalHandle(handleB)).toEqual({
      worktreeId: WORKTREE_ID,
      paneKey: PANE_KEY,
      agent: 'codex'
    })

    const wakeSleepingAgents = vi.fn(() => true)
    const { messenger, sentTo } = messengerSendingOnlyTo(runtime, handleB, wakeSleepingAgents)
    await messenger
      .send(AVATAR_LOCAL_HOST_ID, { kind: 'terminal', handle: handleA }, ASK)
      .catch(() => undefined)

    expect(wakeSleepingAgents).not.toHaveBeenCalled()
    expect(sentTo).not.toContain(handleB)
  })
})

// the transcript pane's ids, named by the harness
const CODEX_WORKTREE_ID = 'wt-1'
const CODEX_PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
// codex-cli 0.157 on a fresh home holds its provisional `model: loading` header while it starts
const CODEX_BOOT = readRuntimeFixture('codex-0157-fresh-home-daemon-install')
const CODEX_LOADING = CODEX_BOOT.slice(
  0,
  CODEX_BOOT.indexOf('\n', CODEX_BOOT.indexOf('Installing daemon')) + 1
)
const CODEX_READY_REST = CODEX_BOOT.slice(CODEX_LOADING.length)

async function livePaneHandle(runtime: QuirkyRuntimeService): Promise<string | undefined> {
  const { terminals } = await runtime.listTerminals()
  return terminals.find(
    (terminal) => terminal.ptyId === TRANSCRIPT_PANE_PTY_ID && terminal.connected
  )?.handle
}

/**
 * A Codex agent sleep stopped. Its idle title is the folder name, and on resume it reports only
 * its identity row, so nothing but its screen says when it can take input.
 */
async function sleptCodex() {
  const { runtime, handle: sleptHandle } = await createTranscriptPane({
    paneTitle: 'wrk2-19-week-goal-service',
    foregroundProcess: 'codex',
    launchAgent: 'codex',
    data: '',
    size: { cols: 120, rows: 40 }
  })
  const asleep: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    sleepingAgentSessionsByPaneKey: {
      [CODEX_PANE_KEY]: {
        paneKey: CODEX_PANE_KEY,
        tabId: 'tab-1',
        worktreeId: CODEX_WORKTREE_ID,
        agent: 'codex',
        providerSession: { key: 'session_id', id: '019b4f1e-week-goal-codex' },
        prompt: 'Build the week goal for the digest service',
        state: 'done',
        capturedAt: Date.parse('2026-12-23T18:38:53-05:00'),
        updatedAt: Date.parse('2026-12-23T18:38:53-05:00'),
        origin: 'live'
      }
    }
  }
  vi.spyOn(runtime, 'getWorkspaceSessionForWorktree').mockImplementation((worktreeId) =>
    worktreeId === CODEX_WORKTREE_ID ? asleep : null
  )
  runtime.onPtyExit(TRANSCRIPT_PANE_PTY_ID, 0, 'inc-1', {
    cause: OPERATOR_CLOSE_EXIT_CAUSE,
    hostExitConfirmed: true
  })
  let personTypedAt: number | null = null
  const sends: { terminal: string; text: string }[] = []
  // the avatar authority's own port; only the window's wake and the typing log are this test's
  const agent: AvatarAgentPort = {
    ...createAvatarAgentPort(runtime, () => null),
    presence: async () => ({ focused: true, lastPersonInputAt: personTypedAt }),
    wakeSleepingAgents: () => {
      runtime.onPtySpawned(TRANSCRIPT_PANE_PTY_ID, 'inc-2')
      runtime.registerPty(TRANSCRIPT_PANE_PTY_ID, CODEX_WORKTREE_ID, null, {
        tabId: 'tab-1',
        leafId: '11111111-1111-4111-8111-111111111111',
        incarnationId: 'inc-2'
      })
      return true
    }
  }
  const call = vi.fn(async (_hostId: string, method: string, params: unknown) => {
    const { terminal, text } = TERMINAL_CALL.parse(params)
    if (terminal !== (await livePaneHandle(runtime))) {
      throw new Error('terminal_handle_stale')
    }
    if (method === 'terminal.send') {
      sends.push({ terminal, text: text ?? '' })
      return { send: { handle: terminal, accepted: true } }
    }
    throw new Error(`unexpected ${method}`)
  })
  const messenger = new AvatarAgentMessenger({
    rpc: { call, isPairedHost: () => false, pairedHostIds: () => [] },
    agent,
    now: () => Date.now()
  })
  const typeInPane = () => {
    personTypedAt = Date.now()
  }
  return { runtime, sleptHandle, messenger, sends, typeInPane }
}

function streamPane(runtime: QuirkyRuntimeService, data: string): void {
  runtime.onPtyData(TRANSCRIPT_PANE_PTY_ID, data, Date.now())
}

describe('messaging a Codex that agent sleep stopped', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  // pane creation uses real timers; only the wake and readiness advance virtually
  function fakeClock(): void {
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
    })
  }

  it('sends nothing behind the loading header and once when its prompt is up', async () => {
    const { runtime, sleptHandle, messenger, sends } = await sleptCodex()
    // Presence precondition: the cut keeps the provisional header and stops before the live chat.
    expect(CODEX_LOADING).toMatch(/model:.*loading/)
    fakeClock()
    const sent = messenger.send(
      AVATAR_LOCAL_HOST_ID,
      { kind: 'terminal', handle: sleptHandle },
      ASK
    )
    void sent.catch(() => {})
    await vi.advanceTimersByTimeAsync(1)
    streamPane(runtime, CODEX_LOADING)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(sends).toEqual([])

    streamPane(runtime, CODEX_READY_REST)
    await vi.advanceTimersByTimeAsync(20_000)
    await sent

    expect(sends).toHaveLength(1)
    expect(sends[0]?.terminal).toBe(await livePaneHandle(runtime))
    expect(sends[0]?.terminal).not.toBe(sleptHandle)
    expect(sends[0]?.text).toContain(ASK)
  }, 30_000)

  it('sends nothing when the person typed in the woken pane while it started', async () => {
    const { runtime, sleptHandle, messenger, sends, typeInPane } = await sleptCodex()
    fakeClock()
    const sent = messenger.send(
      AVATAR_LOCAL_HOST_ID,
      { kind: 'terminal', handle: sleptHandle },
      ASK
    )
    void sent.catch(() => {})
    await vi.advanceTimersByTimeAsync(1)
    streamPane(runtime, CODEX_LOADING)
    await vi.advanceTimersByTimeAsync(2_000)
    typeInPane()
    streamPane(runtime, CODEX_READY_REST)
    await vi.advanceTimersByTimeAsync(20_000)

    await expect(sent).rejects.toThrow(/typed in its terminal/)
    expect(sends).toEqual([])
  }, 30_000)

  it('names the woken handle when a start-up dialog kept it from being ready in time', async () => {
    const { runtime, sleptHandle, messenger, sends } = await sleptCodex()
    // codex-cli 0.158 asking to update before it opens the chat
    const updateDialog = readRuntimeFixture('codex-0158-update-available-dialog')
    fakeClock()
    const sent = messenger.send(
      AVATAR_LOCAL_HOST_ID,
      { kind: 'terminal', handle: sleptHandle },
      ASK
    )
    void sent.catch(() => {})
    await vi.advanceTimersByTimeAsync(1)
    streamPane(runtime, updateDialog)
    await vi.advanceTimersByTimeAsync(62_000)

    const refusal = await sent.then(
      () => null,
      (error: unknown) => error
    )
    const wokenHandle = await livePaneHandle(runtime)
    expect(wokenHandle).toBeDefined()
    expect(wokenHandle).not.toBe(sleptHandle)
    expect(refusal).toBeInstanceOf(AvatarGateError)
    expect(refusal).toMatchObject({
      detail: { terminal: wokenHandle },
      message: expect.stringContaining(`terminal ${wokenHandle}`)
    })
    expect(sends).toEqual([])
  }, 30_000)
})
