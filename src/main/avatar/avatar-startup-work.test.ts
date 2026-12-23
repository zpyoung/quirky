import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { AgentStatusIpcPayload } from '../../shared/agent-status-ipc-payload'
import { AGENT_DONE_QUIET_MS } from '../../shared/agent-transitions'
import { AVATAR_BATCH_WINDOW_MS, type InboxBatch } from '../../shared/avatar/avatar-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { countNeedsYou, needsYouItemView } from '../../shared/needs-you/needs-you-types'
import { WorktreeCreate } from '../../shared/rpc-contract/worktree-create-params'
import { NeedsYouLedger, setNeedsYouLedger } from '../needs-you/needs-you-ledger'
import { buildManagedWorktreeCreateArgs } from '../runtime/rpc/methods/worktree-create-args'
import {
  avatarTerminalReportKey,
  endAvatarChatReportWait,
  pendingAvatarChatReport
} from './avatar-chat-follow-up'
import { createGateHarness, REMOTE_HOST, SESSION_ID, userTurn } from './avatar-gate.test-fixture'
import { AvatarHold, setAvatarHold } from './avatar-hold'
import { createInboxStoreHoldPersistence } from './avatar-hold-persistence'
import { AvatarInbox } from './avatar-inbox'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { running } from './avatar-runtime.test-fixture'
import { setAvatarSessionIdProvider } from './avatar-session-identity'
import { AvatarTerminalFollowUp } from './avatar-terminal-follow-up'
import { readAvatarTerminalReport } from './avatar-terminal-report'
import {
  recordedTerminalReportRows,
  terminalReportCommandParams
} from './avatar-terminal-report-rows.test-fixture'

const NOW = Date.UTC(2026, 11, 22, 12)
const WORKSPACE = 'repo-billing::/work/billing-plan'
const HANDLE = 'term-startup-report'
let paneKey: string
let row: AgentStatusIpcPayload | null
let avatar: Awaited<ReturnType<typeof running>>
let harness: ReturnType<typeof createGateHarness>
let followUp: AvatarTerminalFollowUp
let hold: AvatarHold
let ledger: NeedsYouLedger
let inbox: AvatarInbox
let woken: InboxBatch[]
const deliver = vi.fn(async () => true)

beforeEach(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  paneKey = 'startup:11111111-1111-4111-8111-111111111111'
  row = null
  woken = []
  deliver.mockClear()
  avatar = await running({ now: Date.now })
  harness = createGateHarness(userTurn('Plan the billing change.'))
  harness.agent.now = NOW
  const persistence = createInboxStoreHoldPersistence(avatar.stores.inbox)
  hold = new AvatarHold({
    hostId: LOCAL_EXECUTION_HOST_ID,
    persistence,
    deliver,
    hasReceipt: () => false
  })
  ledger = new NeedsYouLedger({ hold, persistence, hostId: LOCAL_EXECUTION_HOST_ID })
  inbox = new AvatarInbox({
    stores: avatar.stores,
    wake: (batch) => {
      woken.push(batch)
      return avatar.runtime.wake(batch)
    }
  })
  hold.onItem((item) => inbox.add(item))
  setAvatarHold(hold)
  setNeedsYouLedger(ledger)
  setAvatarSessionIdProvider(() => avatar.runtime.currentSessionId())
  hold.setPresence({ avatarHostId: 'avatar-host', expiresAt: NOW + 900_000 })
  followUp = new AvatarTerminalFollowUp({
    readHookRow: (pane) => (pane === paneKey ? row : null),
    getHandle: (pane) => (pane === paneKey ? HANDLE : null),
    getProcessIncarnation: () => 'startup-process',
    personInputAt: () => null,
    setTimer: (run, ms) => {
      const timer = setTimeout(run, ms)
      return { cancel: () => clearTimeout(timer) }
    }
  })
})

afterEach(() => {
  followUp.dispose()
  for (const address of [HANDLE, paneKey]) {
    const wait = pendingAvatarChatReport(avatarTerminalReportKey(address))
    if (wait !== null) {
      endAvatarChatReportWait(wait)
    }
  }
  setAvatarSessionIdProvider(null)
  setNeedsYouLedger(null)
  setAvatarHold(null)
  inbox.dispose()
  ledger.dispose()
  hold.dispose()
  avatar.runtime.dispose()
  avatar.stores.database.close()
  harness.stores.database.close()
  vi.useRealTimers()
})

function terminalItems() {
  return avatar.stores.inbox
    .listByState(['held', 'resolved'])
    .filter((item) => item.source.kind === 'terminal')
}

function observeHookFinish(): void {
  row = {
    paneKey,
    connectionId: null,
    agentType: 'claude',
    prompt: 'Check the work.',
    state: 'working',
    stateStartedAt: NOW,
    receivedAt: NOW,
    turnStartedAt: NOW
  }
  const workspace = { worktreeId: WORKSPACE, sshHostId: null }
  followUp.observe({ kind: 'observed', paneKey, workspace, phase: 'working', at: NOW })
  row = { ...row, state: 'done', stateStartedAt: NOW + 100 }
  followUp.observe({
    kind: 'moved',
    paneKey,
    workspace,
    from: 'working',
    to: 'done',
    at: NOW + 100,
    transition: 'turn-finished'
  })
}

describe('avatar follow-up for startup agents in new worktrees', () => {
  it.each([
    { agent: 'claude', recorded: recordedTerminalReportRows.claude, beforeReply: true },
    { agent: 'codex', recorded: recordedTerminalReportRows.codex, beforeReply: true },
    { agent: 'claude', recorded: recordedTerminalReportRows.claude, beforeReply: false },
    { agent: 'codex', recorded: recordedTerminalReportRows.codex, beforeReply: false }
  ])(
    'hears a $agent report with recorded hook evidence, beforeReply=$beforeReply',
    async ({ agent, recorded, beforeReply }) => {
      let report: ReturnType<typeof readAvatarTerminalReport> = null
      const result = 'Plan ready; start Pi-Bolt next.'
      const receive = (): boolean => {
        if (report === null) {
          throw new Error('the startup prompt must carry a finish command')
        }
        row = { ...recorded, paneKey }
        return followUp.receiveReport({
          paneKey,
          handle: HANDLE,
          workspaceId: WORKSPACE,
          ...report
        })
      }
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.create', (params) => {
        const args = buildManagedWorktreeCreateArgs(WorktreeCreate.parse(params), {})
        if (args.startupPaneKey === undefined || args.startupPrompt === undefined) {
          throw new Error('the wire must preserve the startup pane and prompt')
        }
        paneKey = args.startupPaneKey
        expect(pendingAvatarChatReport(avatarTerminalReportKey(paneKey))).not.toBeNull()
        const command = terminalReportCommandParams(args.startupPrompt, result)
        report = readAvatarTerminalReport(z.string().parse(command.text))
        if (beforeReply) {
          expect(receive()).toBe(true)
        }
        return { startupTerminal: { spawned: true, handle: HANDLE, paneKey } }
      })
      await harness.gate.invoke(SESSION_ID, {
        verb: 'worktree.create',
        args: { repo: 'repo-billing', agent, prompt: 'Write the plan; do not build yet.' }
      })
      if (!beforeReply) {
        expect(receive()).toBe(true)
      }
      expect(receive()).toBe(false)
      await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
      expect(woken).toHaveLength(1)
      expect(avatar.host.sent.at(-1)?.text).toContain(result)
      expect(terminalItems()).toEqual([
        expect.objectContaining({
          kind: 'finished',
          blocked: false,
          directNotice: null,
          source: { kind: 'terminal', id: HANDLE, worktreeId: WORKSPACE }
        })
      ])
      expect(terminalItems()[0]?.originalText).toContain(result)
      expect(countNeedsYou(terminalItems().map(needsYouItemView))).toBe(0)
      expect(deliver).not.toHaveBeenCalled()
    }
  )

  it('follows a hook finish, then lets a later message replace its launch wait', async () => {
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.create', (params) => {
      const args = buildManagedWorktreeCreateArgs(WorktreeCreate.parse(params), {})
      if (args.startupPaneKey === undefined) {
        throw new Error('the wire must preserve the reserved pane')
      }
      paneKey = args.startupPaneKey
      return { startupTerminal: { spawned: true, handle: HANDLE, paneKey } }
    })
    const create = () =>
      harness.gate.invoke(SESSION_ID, {
        verb: 'worktree.create',
        args: { repo: 'repo-billing', agent: 'claude', prompt: 'Check the work.' }
      })
    await create()
    observeHookFinish()
    await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + AVATAR_BATCH_WINDOW_MS)
    expect(woken).toHaveLength(1)

    harness.agent.now = Date.now()
    await create()
    const launchWait = pendingAvatarChatReport(avatarTerminalReportKey(paneKey))
    if (launchWait === null) {
      throw new Error('the new launch must have an outstanding report')
    }
    harness.agent.now += 1
    await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.message',
      args: { target: { kind: 'terminal', handle: HANDLE }, text: 'Review the changes.' }
    })
    expect(
      followUp.receiveReport({
        paneKey,
        handle: HANDLE,
        workspaceId: WORKSPACE,
        messageId: launchWait.messageId,
        result: 'An older launch report.'
      })
    ).toBe(false)
    const messageWait = pendingAvatarChatReport(avatarTerminalReportKey(HANDLE))
    if (messageWait === null) {
      throw new Error('the later message must have its own report')
    }
    expect(
      followUp.receiveReport({
        paneKey,
        handle: HANDLE,
        workspaceId: WORKSPACE,
        messageId: messageWait.messageId,
        result: 'Review clean; carry on.'
      })
    ).toBe(true)
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
    expect(woken).toHaveLength(2)
    expect(terminalItems()).toHaveLength(2)
    expect(terminalItems()[1]?.originalText).toContain('Review clean; carry on.')
  })

  it.each(['missing terminal', 'spawn failed', 'different pane', 'RPC failed'] as const)(
    'ends the report wait after %s',
    async (failure) => {
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.create', (params) => {
        paneKey = z.object({ startupPaneKey: z.string() }).parse(params).startupPaneKey
        expect(pendingAvatarChatReport(avatarTerminalReportKey(paneKey))).not.toBeNull()
        if (failure === 'RPC failed') {
          throw new Error('creation failed')
        }
        return failure === 'missing terminal'
          ? { warning: 'No startup agent.' }
          : {
              startupTerminal: {
                spawned: failure !== 'spawn failed',
                handle: HANDLE,
                paneKey: failure === 'different pane' ? 'other-pane' : paneKey
              }
            }
      })
      const creation = harness.gate.invoke(SESSION_ID, {
        verb: 'worktree.create',
        args: { repo: 'repo-billing', agent: 'codex', prompt: 'Write a plan.' }
      })
      await (failure === 'RPC failed'
        ? expect(creation).rejects.toThrow('creation failed')
        : creation)
      expect(pendingAvatarChatReport(avatarTerminalReportKey(paneKey))).toBeNull()
      await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
      expect(woken).toEqual([])
    }
  )

  it.each([undefined, '   '])('leaves a startup prompt of %s alone', async (prompt) => {
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.create', (params) => {
      expect(params).not.toHaveProperty('startupPaneKey')
      expect(z.object({ startupPrompt: z.string().optional() }).parse(params).startupPrompt).toBe(
        prompt
      )
      return {}
    })
    await harness.gate.invoke(SESSION_ID, {
      verb: 'worktree.create',
      args: { repo: 'repo-billing', agent: 'claude', ...(prompt === undefined ? {} : { prompt }) }
    })
    expect(woken).toEqual([])
  })

  it('does not decorate a paired-host startup with a local report command', async () => {
    harness.rpc.on(REMOTE_HOST, 'worktree.create', (params) => {
      expect(params).not.toHaveProperty('startupPaneKey')
      expect(z.object({ startupPrompt: z.string() }).parse(params).startupPrompt).toBe(
        'Write a plan.'
      )
      return {}
    })
    await harness.gate.invoke(SESSION_ID, {
      verb: 'worktree.create',
      args: { repo: 'repo-billing', agent: 'claude', prompt: 'Write a plan.' },
      host: REMOTE_HOST
    })
    expect(woken).toEqual([])
  })
})
