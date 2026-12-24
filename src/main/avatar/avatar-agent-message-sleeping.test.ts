import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { getDefaultWorkspaceSession } from '../../shared/constants'
import { OPERATOR_CLOSE_EXIT_CAUSE } from '../../shared/terminal-exit-cause'
import type { WorkspaceSessionState } from '../../shared/workspace-session-state-types'
import { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { AvatarAgentMessenger, type AvatarAgentPort } from './avatar-agent-message'
import { withAvatarAgentList } from './avatar-agent-list'
import { AvatarGateError } from './avatar-gate-contract'
import { AVATAR_LOCAL_HOST_ID, type AvatarRpcPort } from './avatar-rpc-port'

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
  let statusReads = 0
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
    liveHandle: (handle) => runtime.liveTerminalHandleInPaneOf(handle),
    liveHandleForPane: (paneKey) => runtime.liveTerminalHandleForPaneKey(paneKey)
  }
  const call = vi.fn(async (_hostId: string, method: string, params: unknown) => {
    const { terminal, text } = TERMINAL_CALL.parse(params)
    if (terminal !== (await listedHandle(runtime))) {
      throw new Error('terminal_handle_stale')
    }
    if (method === 'terminal.agentStatus') {
      // claude --resume takes a moment before it shows its prompt again
      statusReads += 1
      return {
        agentStatus: { isRunningAgent: true, status: statusReads > 1 ? 'idle' : 'working' }
      }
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
      paneKey: PANE_KEY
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
