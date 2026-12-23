import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { AgentStatusIpcPayload } from '../../shared/agent-status-ipc-payload'
import {
  AGENT_DONE_QUIET_MS,
  hookRowAgentPhase,
  type AgentPhase
} from '../../shared/agent-transitions'
import { AVATAR_BATCH_WINDOW_MS, type InboxBatch } from '../../shared/avatar/avatar-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { countNeedsYou, needsYouItemView } from '../../shared/needs-you/needs-you-types'
import { WorktreeCreate } from '../../shared/rpc-contract/worktree-create-params'
import { NeedsYouLedger, setNeedsYouLedger } from '../needs-you/needs-you-ledger'
import { buildManagedWorktreeCreateArgs } from '../runtime/rpc/methods/worktree-create-args'
import {
  avatarTerminalReportKey,
  endAvatarChatReportWait,
  pendingAvatarChatReport,
  pendingAvatarChatReports,
  type AvatarChatReportWait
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
let phase: AgentPhase
let processIncarnation: string
let personInputAt: number | null
let handleAvailable: boolean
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
  phase = 'rest'
  processIncarnation = 'startup-process'
  personInputAt = null
  handleAvailable = true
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
    getHandle: (pane) => (pane === paneKey && handleAvailable ? HANDLE : null),
    getProcessIncarnation: () => processIncarnation,
    personInputAt: () => personInputAt,
    setTimer: (run, ms) => {
      const timer = setTimeout(run, ms)
      return { cancel: () => clearTimeout(timer) }
    }
  })
})

afterEach(() => {
  followUp.dispose()
  for (const address of [HANDLE, paneKey]) {
    for (const wait of pendingAvatarChatReports(avatarTerminalReportKey(address))) {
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
  start()
  finish()
}

function move(next: AgentStatusIpcPayload): void {
  row = next
  const to = hookRowAgentPhase(next)
  const workspace = { worktreeId: WORKSPACE, sshHostId: null }
  followUp.observe({ kind: 'observed', paneKey, workspace, phase: to, at: Date.now() })
  if (to !== phase) {
    followUp.observe({
      kind: 'moved',
      paneKey,
      workspace,
      from: phase,
      to,
      at: Date.now(),
      transition: to === 'working' ? 'prompt-submitted' : to === 'done' ? 'turn-finished' : null
    })
  }
  phase = to
}

function start(overrides: Partial<AgentStatusIpcPayload> = {}): void {
  move({
    paneKey,
    connectionId: null,
    agentType: 'claude',
    prompt: 'Check the work.',
    state: 'working',
    stateStartedAt: NOW,
    receivedAt: Date.now(),
    turnStartedAt: NOW,
    ...overrides
  })
}

function finish(overrides: Partial<AgentStatusIpcPayload> = {}): void {
  if (row === null) {
    throw new Error('start the terminal turn before finishing it')
  }
  move({ ...row, state: 'done', stateStartedAt: NOW + 100, receivedAt: Date.now(), ...overrides })
}

async function message(): Promise<void> {
  await harness.gate.invoke(SESSION_ID, {
    verb: 'agent.message',
    args: { target: { kind: 'terminal', handle: HANDLE }, text: 'How is the job going?' }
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

  it('follows a hook finish, then retains a new launch through a progress reply', async () => {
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
        result: 'Still working; carry on.'
      })
    ).toBe(true)
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
    expect(woken).toHaveLength(2)
    expect(terminalItems()).toHaveLength(2)
    expect(terminalItems()[1]?.originalText).toContain('Still working; carry on.')
    const report = {
      paneKey,
      handle: HANDLE,
      workspaceId: WORKSPACE,
      messageId: launchWait.messageId,
      result: 'The original job is now finished.'
    }
    expect(followUp.receiveReport(report)).toBe(true)
    expect(followUp.receiveReport(report)).toBe(false)
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
    expect(woken).toHaveLength(3)
    expect(terminalItems()).toHaveLength(3)
    expect(terminalItems()[2]?.originalText).toContain('The original job is now finished.')
  })

  it.each(['oldest first', 'newest first'] as const)(
    'delivers every outstanding message once with multiple progress questions, %s',
    async (order) => {
      const waits: AvatarChatReportWait[] = []
      for (let index = 0; index < 3; index += 1) {
        harness.agent.now = NOW + index
        await message()
        const wait = pendingAvatarChatReport(avatarTerminalReportKey(HANDLE))
        if (wait === null) {
          throw new Error('each message must carry its own report ID')
        }
        waits.push(wait)
        start({ turnStartedAt: NOW + index })
      }
      const reports = waits.map((wait, index) => ({
        paneKey,
        handle: HANDLE,
        workspaceId: WORKSPACE,
        messageId: wait.messageId,
        result: index === 0 ? 'Original job merged.' : `Progress answer ${index}.`
      }))
      if (order === 'newest first') {
        reports.reverse()
      }
      for (const report of reports) {
        expect(followUp.receiveReport(report)).toBe(true)
        expect(followUp.receiveReport(report)).toBe(false)
        await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
      }
      finish()
      await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + AVATAR_BATCH_WINDOW_MS)
      expect(woken).toHaveLength(3)
      expect(terminalItems()).toHaveLength(3)
      for (const report of reports) {
        expect(terminalItems().some((item) => item.originalText.includes(report.result))).toBe(true)
      }
      expect(pendingAvatarChatReports(avatarTerminalReportKey(HANDLE))).toEqual([])
      expect(deliver).not.toHaveBeenCalled()
    }
  )

  it('does not consume the job through a deferred hook after its progress reply', async () => {
    await message()
    start()
    const job = pendingAvatarChatReport(avatarTerminalReportKey(HANDLE))
    finish()
    harness.agent.now += 1
    await message()
    const progress = pendingAvatarChatReport(avatarTerminalReportKey(HANDLE))
    if (job === null || progress === null) {
      throw new Error('both messages must have report IDs')
    }
    expect(
      followUp.receiveReport({
        paneKey,
        handle: HANDLE,
        workspaceId: WORKSPACE,
        messageId: progress.messageId,
        result: '57 of 60 jobs done; not stuck.'
      })
    ).toBe(true)
    await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + AVATAR_BATCH_WINDOW_MS)
    expect(terminalItems()).toHaveLength(1)
    expect(pendingAvatarChatReport(job.agentKey, job.messageId)).toBe(job)
    start({ turnStartedAt: NOW + 2 })
    finish({ stateStartedAt: NOW + 200 })
    await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + AVATAR_BATCH_WINDOW_MS)
    expect(terminalItems()).toHaveLength(1)
    expect(
      followUp.receiveReport({
        paneKey,
        handle: HANDLE,
        workspaceId: WORKSPACE,
        messageId: job.messageId,
        result: 'All 60 jobs finished; merged.'
      })
    ).toBe(true)
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
    expect(woken).toHaveLength(2)
    expect(terminalItems()[1]?.originalText).toContain('All 60 jobs finished; merged.')
  })

  it('keeps a newer hook report queued when the older job reports first', async () => {
    await message()
    start()
    const job = pendingAvatarChatReport(avatarTerminalReportKey(HANDLE))
    if (job === null) {
      throw new Error('the job must have a report ID')
    }
    harness.agent.now += 1
    await message()
    start({ turnStartedAt: NOW + 1 })
    finish({ lastAssistantMessage: 'The progress question is answered.' })
    expect(
      followUp.receiveReport({
        paneKey,
        handle: HANDLE,
        workspaceId: WORKSPACE,
        messageId: job.messageId,
        result: 'The original job is merged.'
      })
    ).toBe(true)
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
    await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + AVATAR_BATCH_WINDOW_MS)
    expect(terminalItems()).toHaveLength(2)
    expect(terminalItems()[0]?.originalText).toContain('The original job is merged.')
    expect(terminalItems()[1]?.originalText).toContain('The progress question is answered.')
    expect(pendingAvatarChatReports(avatarTerminalReportKey(HANDLE))).toEqual([])
  })

  it('keeps the original job when a later send is refused', async () => {
    await message()
    start()
    const job = pendingAvatarChatReport(avatarTerminalReportKey(HANDLE))
    if (job === null) {
      throw new Error('the job must have a report ID')
    }
    harness.agent.now += 1
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'terminal.send', () => ({ send: { accepted: false } }))
    await expect(message()).rejects.toMatchObject({ code: 'avatar_state_changed' })
    expect(pendingAvatarChatReports(avatarTerminalReportKey(HANDLE))).toEqual([job])
    expect(
      followUp.receiveReport({
        paneKey,
        handle: HANDLE,
        workspaceId: WORKSPACE,
        messageId: job.messageId,
        result: 'Original job finished despite the refused nudge.'
      })
    ).toBe(true)
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
    expect(terminalItems()[0]?.originalText).toContain(
      'Original job finished despite the refused nudge.'
    )
  })

  it.each(['person takeover', 'new process', 'rest', 'dispose'] as const)(
    'invalidates all outstanding jobs after %s',
    async (reason) => {
      await message()
      start({ turnStartedAt: undefined })
      harness.agent.now += 1
      await message()
      start({ turnStartedAt: undefined })
      const waits = pendingAvatarChatReports(avatarTerminalReportKey(HANDLE))
      expect(waits).toHaveLength(2)
      if (reason === 'dispose') {
        followUp.dispose()
      } else if (reason === 'rest') {
        handleAvailable = false
        row = null
        followUp.observe({
          kind: 'moved',
          paneKey,
          workspace: { worktreeId: WORKSPACE, sshHostId: null },
          from: 'working',
          to: 'rest',
          at: NOW + 2,
          transition: null
        })
      } else {
        if (reason === 'person takeover') {
          personInputAt = NOW + 2
        } else {
          processIncarnation = 'replacement-process'
        }
        start({ turnStartedAt: undefined })
      }
      expect(pendingAvatarChatReports(avatarTerminalReportKey(HANDLE))).toEqual([])
      for (const wait of waits) {
        expect(
          followUp.receiveReport({
            paneKey,
            handle: HANDLE,
            workspaceId: WORKSPACE,
            messageId: wait.messageId,
            result: 'No longer owned by the avatar.'
          })
        ).toBe(false)
      }
      await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + AVATAR_BATCH_WINDOW_MS)
      expect(terminalItems()).toEqual([])
      expect(woken).toEqual([])
    }
  )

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
