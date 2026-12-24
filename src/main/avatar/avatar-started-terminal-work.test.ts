import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { isQuirkySessionId } from '../../shared/quirky-session-address'
import type { AgentStatusIpcPayload } from '../../shared/agent-status-ipc-payload'
import {
  AGENT_DONE_QUIET_MS,
  hookRowAgentPhase,
  type AgentPhase
} from '../../shared/agent-transitions'
import { countNeedsYou, needsYouItemView } from '../../shared/needs-you/needs-you-types'
import { AvatarTerminalFollowUp } from './avatar-terminal-follow-up'
import {
  recordedTerminalReportRows,
  recordedTerminalReportCases,
  terminalReportCommandParams
} from './avatar-terminal-report-rows.test-fixture'
import { readAvatarTerminalReport } from './avatar-terminal-report'
import { AgentTransitionDetector } from '../agent-hooks/agent-transition-detector'
import { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { buildRegistry, isStreamingMethod } from '../runtime/rpc/core'
import { AGENT_MENTION_METHODS } from '../runtime/rpc/methods/agent-mention'
import * as mentionRuntime from '../runtime/agent-mentions/agent-mention-runtime'
import { AgentMentionService } from '../runtime/agent-mentions/agent-mention-service'
import {
  chatRecord,
  mentionTestDirectory,
  mentionTestStore
} from '../runtime/agent-mentions/agent-mention-test-store.test-fixture'
import { AVATAR_AGENT_CAPABILITY } from '../../shared/avatar/avatar-capability'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import {
  AVATAR_BATCH_WINDOW_MS,
  AVATAR_DELIVERY_DEADLINE_MS
} from '../../shared/avatar/avatar-types'
import {
  avatarTerminalReportKey,
  endAvatarChatReportWait,
  pendingAvatarChatReport
} from './avatar-chat-follow-up'
import { AvatarPass } from './avatar-pass'
import { rootSubmission, runningTurn } from './avatar-runtime.test-fixture'
import {
  BILLING_WORKTREE,
  FOLDER_WORKTREE,
  REMOTE_HOST,
  createGateHarness,
  SESSION_ID,
  userTurn
} from './avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { NOW, WORKSPACE, rig } from './avatar-started-work.test-fixture'

describe('avatar follow-up from terminal agents', () => {
  const handle = 'term-report'
  let paneKey: string
  let row: AgentStatusIpcPayload | null
  let phase: AgentPhase
  let processIncarnation: string
  let personInputAt: number | null
  let handleAvailable: boolean
  let followUp: AvatarTerminalFollowUp
  let harness: ReturnType<typeof createGateHarness>

  beforeEach(() => {
    paneKey = 'terminal-report:11111111-1111-4111-8111-111111111111'
    row = null
    phase = 'rest'
    processIncarnation = 'process-one'
    personInputAt = null
    handleAvailable = true
    followUp = new AvatarTerminalFollowUp({
      readHookRow: (pane) => (pane === paneKey ? row : null),
      getHandle: (pane) => (pane === paneKey && handleAvailable ? handle : null),
      getProcessIncarnation: () => processIncarnation,
      personInputAt: () => personInputAt,
      setTimer: (run, ms) => {
        const timer = setTimeout(run, ms)
        return { cancel: () => clearTimeout(timer) }
      }
    })
    harness = createGateHarness(userTurn('Fix the import.', { screenWorktreeId: FOLDER_WORKTREE }))
    harness.agent.now = NOW
  })

  afterEach(() => {
    followUp.dispose()
    vi.restoreAllMocks()
    harness.stores.database.close()
    for (const address of [handle, paneKey]) {
      const wait = pendingAvatarChatReport(avatarTerminalReportKey(address))
      if (wait !== null) {
        endAvatarChatReportWait(wait)
      }
    }
  })

  function move(next: AgentStatusIpcPayload, workspaceId = WORKSPACE): void {
    row = next
    const to = hookRowAgentPhase(next)
    const workspace = { worktreeId: workspaceId, sshHostId: null }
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

  function start(overrides: Partial<AgentStatusIpcPayload> = {}, workspaceId = WORKSPACE): void {
    move(
      {
        paneKey,
        connectionId: null,
        agentType: 'claude',
        prompt: 'Fix the import and report back.',
        state: 'working',
        stateStartedAt: NOW,
        receivedAt: Date.now(),
        turnStartedAt: NOW,
        ...overrides
      },
      workspaceId
    )
  }

  function finish(overrides: Partial<AgentStatusIpcPayload> = {}, workspaceId = WORKSPACE): void {
    if (row === null) {
      throw new Error('start the terminal turn before finishing it')
    }
    move(
      {
        ...row,
        state: 'done',
        stateStartedAt: NOW + 100,
        receivedAt: Date.now(),
        lastAssistantMessage: 'The import is fixed. Open Products and try the import again.',
        ...overrides
      },
      workspaceId
    )
  }

  async function message(host?: string): Promise<void> {
    await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.message',
      args: { target: { kind: 'terminal', handle }, text: 'Fix the import and report back.' },
      ...(host === undefined ? {} : { host })
    })
  }

  function terminalItems() {
    return rig.stores.inbox
      .listByState(['held', 'resolved'])
      .filter((item) => item.source.kind === 'terminal')
  }

  it('wakes on the report without an ask, is not counted or notified, and resolves when read', async () => {
    await message()
    start()
    finish()
    await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + AVATAR_BATCH_WINDOW_MS)

    expect(rig.woken).toHaveLength(1)
    const report = terminalItems()[0]!
    expect(report).toMatchObject({
      kind: 'finished',
      state: 'held',
      blocked: false,
      directNotice: null,
      source: { kind: 'terminal', id: handle, worktreeId: WORKSPACE }
    })
    expect(report.originalText).toContain('The import is fixed.')
    expect(report.title).toBe(
      'Claude: The import is fixed. Open Products and try the import again.'
    )
    expect(report.context).toBe('The import is fixed. Open Products and try the import again.')
    expect(countNeedsYou(terminalItems().map(needsYouItemView))).toBe(0)
    const notify = vi.fn(async () => true)
    const pass = new AvatarPass({ stores: rig.stores, hold: rig.hold, notify, dismiss: () => {} })
    await expect(pass.pass({ itemIds: [report.id] })).rejects.toMatchObject({
      code: 'avatar_verb_refused'
    })
    expect(notify).not.toHaveBeenCalled()
    expect(rig.delivered).toEqual([])

    const sent = rig.avatar.host.sent.at(-1)!
    rig.avatar.host.journal.submissions = [
      rootSubmission('avatar-prompt', {
        clientMessageId: sent.clientMessageId,
        origin: 'host',
        source: undefined
      })
    ]
    rig.avatar.host.journal.items = [
      runningTurn('avatar-follow-up', agentJournalSubmissionKey(sent.clientMessageId), 2)
    ]
    rig.avatar.host.journal.working = true
    rig.avatar.host.working('avatar-1')
    await vi.advanceTimersByTimeAsync(AVATAR_DELIVERY_DEADLINE_MS)
    expect(terminalItems()[0]?.state).toBe('resolved')
    expect(rig.delivered).toEqual([])
    expect(rig.state()).toMatchObject({ needsYou: 0, items: [] })
  })

  it.each([BILLING_WORKTREE, FOLDER_WORKTREE])(
    'hears a launch in %s even when the report beats the launch reply',
    async (workspaceId) => {
      harness.session.turn = userTurn('Start an agent.', { screenWorktreeId: workspaceId })
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'agent.launch', async (params) => {
        paneKey = z.object({ paneKey: z.string() }).parse(params).paneKey
        expect(pendingAvatarChatReport(avatarTerminalReportKey(paneKey))).not.toBeNull()
        start({}, workspaceId)
        finish({}, workspaceId)
        await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS)
        return {
          outcome: { kind: 'terminal', handle, paneKey },
          worktreeId: workspaceId,
          receipt: {
            mode: 'terminal',
            preferred: 'terminal',
            reason: 'requested',
            detail: 'Terminal'
          },
          prompt: { outcome: 'handed-to-terminal', delivery: 'submit' }
        }
      })
      await harness.gate.invoke(SESSION_ID, {
        verb: 'agent.launch',
        args: { worktree: workspaceId, agent: 'claude', prompt: 'Fix the import.' }
      })
      await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
      expect(rig.woken).toHaveLength(1)
      expect(terminalItems()[0]?.source.worktreeId).toBe(workspaceId)
      expect(rig.delivered).toEqual([])
    }
  )

  it.each(recordedTerminalReportCases)(
    'accepts a $agent $delivery report against recorded hook rows without a witnessed opening',
    async ({ agent, delivery, recorded }) => {
      const result = recorded.lastAssistantMessage ?? 'Review round 1 of 2, PR #38: no blockers.'
      const sendReport = async (): Promise<void> => {
        row = { ...recorded, paneKey }
        const detector = new AgentTransitionDetector({
          resolveTabWorktreeId: () => WORKSPACE,
          subscribeToPtyExit: () => () => {},
          now: Date.now
        })
        detector.subscribe((change) => followUp.observe(change))
        const detach = detector.attach({
          getStatusSnapshot: () => (row === null ? [] : [row]),
          getStatusSnapshotForPane: () => (row === null ? [] : [row]),
          subscribeStatusRowMutations: () => () => {}
        })
        const wait = pendingAvatarChatReport(
          avatarTerminalReportKey(delivery === 'launch' ? paneKey : handle)
        )
        if (wait === null) {
          throw new Error('the send must arm its report before delivery')
        }
        const report = readAvatarTerminalReport(
          `[avatar-terminal-report:${wait.messageId}] ${result}`
        )
        if (report === null) {
          throw new Error('the report must carry its request header')
        }
        expect(followUp.receiveReport({ paneKey, handle, workspaceId: WORKSPACE, ...report })).toBe(
          true
        )
        expect(followUp.receiveReport({ paneKey, handle, workspaceId: WORKSPACE, ...report })).toBe(
          false
        )
        detach()
      }
      if (delivery === 'launch') {
        harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'agent.launch', async (params) => {
          const launch = z
            .object({
              paneKey: z.string(),
              prompt: z.object({ text: z.string(), delivery: z.literal('submit') })
            })
            .parse(params)
          paneKey = launch.paneKey
          const wait = pendingAvatarChatReport(avatarTerminalReportKey(paneKey))
          expect(launch.prompt.text).toContain(`[avatar-terminal-report:${wait?.messageId}]`)
          await sendReport()
          return {
            outcome: { kind: 'terminal', handle, paneKey },
            worktreeId: WORKSPACE,
            receipt: {
              mode: 'terminal',
              preferred: 'terminal',
              reason: 'requested',
              detail: 'Terminal'
            },
            prompt: { outcome: 'handed-to-terminal', delivery: 'submit' }
          }
        })
        await harness.gate.invoke(SESSION_ID, {
          verb: 'agent.launch',
          args: { worktree: FOLDER_WORKTREE, agent, prompt: 'Review this work.' }
        })
      } else {
        await message()
        const send = harness.rpc.calls.find((call) => call.method === 'terminal.send')
        const prompt = z.object({ text: z.string() }).parse(send?.params).text
        expect(prompt).toContain(
          `[avatar-terminal-report:${pendingAvatarChatReport(avatarTerminalReportKey(handle))?.messageId}]`
        )
        await sendReport()
      }
      await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + AVATAR_BATCH_WINDOW_MS)
      expect(rig.woken).toHaveLength(1)
      expect(terminalItems()).toEqual([
        expect.objectContaining({
          kind: 'finished',
          blocked: false,
          directNotice: null,
          source: { kind: 'terminal', id: handle, worktreeId: WORKSPACE }
        })
      ])
      expect(terminalItems()[0]?.originalText).toContain(result)
      expect(countNeedsYou(terminalItems().map(needsYouItemView))).toBe(0)
      expect(rig.delivered).toEqual([])
    }
  )

  it('routes the terminal report RPC to the avatar inbox rather than a direct chat turn', async () => {
    await message()
    const wait = pendingAvatarChatReport(avatarTerminalReportKey(handle))
    const avatarId = rig.avatar.runtime.currentSessionId()
    if (wait === null || avatarId === null) {
      throw new Error('the avatar and its pending report must exist')
    }
    const reporter = 'claude_reporter_1'
    if (!isQuirkySessionId(reporter)) {
      throw new Error('the reporting chat must have a Quirky session ID')
    }
    const store = mentionTestStore(
      [
        chatRecord(avatarId, { mentionHandle: 'avatar-chat' }),
        chatRecord(reporter, { mentionHandle: 'reporter' })
      ],
      () => []
    )
    const host = mentionRuntime.createAgentMentionHostPort()
    const sendTurn = vi.spyOn(host, 'sendTurn')
    const directory = mentionTestDirectory(store, {
      list: () => [{ terminalHandle: handle, agent: 'claude', name: null, workspaceId: WORKSPACE }],
      deliver: async () => 'accepted'
    })
    expect(await directory.resolve(`quirky_session_id:${avatarId}`)).toMatchObject({ ok: false })
    vi.spyOn(mentionRuntime, 'agentMentionServiceFor').mockReturnValue(
      new AgentMentionService({ directory, host })
    )
    const runtime = new QuirkyRuntimeService()
    vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
    vi.spyOn(runtime, 'getTerminalPaneKey').mockReturnValue(paneKey)
    vi.spyOn(runtime, 'getTerminalWorktreeIdForPaneKey').mockReturnValue(WORKSPACE)
    vi.spyOn(runtime, 'getTerminalHandleForPaneKey').mockReturnValue(handle)
    vi.spyOn(runtime, 'getTerminalProcessIncarnation').mockReturnValue(processIncarnation)
    const method = buildRegistry(AGENT_MENTION_METHODS).get('agentMention.send')
    if (method === undefined || method.params === null || isStreamingMethod(method)) {
      throw new Error('the ping RPC must be registered')
    }
    const send = harness.rpc.calls.find((call) => call.method === 'terminal.send')
    const prompt = z.object({ text: z.string() }).parse(send?.params).text
    const params = {
      fromTerminal: handle,
      ...terminalReportCommandParams(prompt, 'Review clean; start the next step.')
    }
    const parsedParams = method.params.parse(params)
    await expect(
      method.handler(method.params.parse({ ...params, text: 'Ordinary ping.' }), {
        runtime,
        caller: { kind: 'local-cli' }
      })
    ).rejects.toMatchObject({ code: 'mention_target_unreachable' })
    await expect(
      method.handler(parsedParams, {
        runtime,
        caller: { kind: 'local-cli' },
        orchestrationCaller: {
          sessionId: reporter,
          quirkySessionId: reporter,
          address: `quirky_session_id:${reporter}`,
          terminalHandle: null,
          paneKey: null,
          workspaceId: WORKSPACE
        }
      })
    ).rejects.toMatchObject({ code: 'mention_target_unreachable' })
    expect(pendingAvatarChatReport(avatarTerminalReportKey(handle))).toBe(wait)
    expect(terminalItems()).toEqual([])
    await expect(
      method.handler(parsedParams, { runtime, caller: { kind: 'local-cli' } })
    ).resolves.toMatchObject({ delivery: 'accepted' })
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
    expect(rig.woken).toHaveLength(1)
    expect(terminalItems()[0]?.originalText).toContain('Review clean; start the next step.')
    expect(sendTurn).not.toHaveBeenCalled()
    await expect(
      method.handler(parsedParams, { runtime, caller: { kind: 'local-cli' } })
    ).rejects.toMatchObject({ code: 'mention_reply_unknown' })
    expect(rig.woken).toHaveLength(1)
  })

  it('keeps the explicit report available when a late hook changes the turn clock', async () => {
    await message()
    const wait = pendingAvatarChatReport(avatarTerminalReportKey(handle))
    if (wait === null) {
      throw new Error('the terminal message must arm a report')
    }
    start()
    start({ turnStartedAt: NOW + 2 })
    finish()
    await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + AVATAR_BATCH_WINDOW_MS)
    expect(terminalItems()).toEqual([])
    expect(pendingAvatarChatReport(avatarTerminalReportKey(handle))).toBe(wait)
    expect(
      followUp.receiveReport({
        paneKey,
        handle,
        workspaceId: WORKSPACE,
        messageId: wait.messageId,
        result: 'Finished after the delayed prompt hook.'
      })
    ).toBe(true)
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
    expect(rig.woken).toHaveLength(1)
    expect(terminalItems()[0]?.originalText).toContain('Finished after the delayed prompt hook.')
  })

  it('rejects explicit and hook reports from a replacement process without a dated opening', async () => {
    await message()
    const wait = pendingAvatarChatReport(avatarTerminalReportKey(handle))
    if (wait === null) {
      throw new Error('the terminal message must arm a report')
    }
    row = { ...recordedTerminalReportRows.claude, paneKey }
    followUp.observe({
      kind: 'seeded',
      paneKey,
      workspace: { worktreeId: WORKSPACE, sshHostId: null },
      phase: 'done',
      at: row.stateStartedAt
    })
    processIncarnation = 'replacement-process'
    expect(
      followUp.receiveReport({
        paneKey,
        handle,
        workspaceId: WORKSPACE,
        messageId: wait.messageId,
        result: 'Not the awaited process.'
      })
    ).toBe(false)
    start({ turnStartedAt: NOW + 2 })
    expect(pendingAvatarChatReport(avatarTerminalReportKey(handle))).toBeNull()
    finish()
    await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + AVATAR_BATCH_WINDOW_MS)
    expect(rig.woken).toEqual([])
    expect(terminalItems()).toEqual([])
  })

  it.each(['person takeover', 'new process', 'unknown request', 'different handle'] as const)(
    'rejects an explicit report after %s and logs the reason',
    async (reason) => {
      await message()
      const wait = pendingAvatarChatReport(avatarTerminalReportKey(handle))
      if (wait === null) {
        throw new Error('the terminal message must arm a report')
      }
      start()
      if (reason === 'person takeover') {
        personInputAt = NOW + 1
      } else if (reason === 'new process') {
        processIncarnation = 'process-two'
      } else if (reason === 'unknown request') {
        harness.agent.now += 1
        await message()
      }
      const log = vi.spyOn(console, 'info').mockImplementation(() => {})
      expect(
        followUp.receiveReport({
          paneKey,
          handle: reason === 'different handle' ? 'other-terminal' : handle,
          workspaceId: WORKSPACE,
          messageId: reason === 'unknown request' ? 'never-sent' : wait.messageId,
          result: 'Finished.'
        })
      ).toBe(false)
      const expectedReason =
        reason === 'unknown request'
          ? 'report is not awaited'
          : reason === 'different handle'
            ? 'handle changed'
            : reason === 'new process'
              ? 'process changed'
              : 'person takeover'
      expect(log).toHaveBeenCalledWith(expect.stringContaining(`"reason":"${expectedReason}"`))
      await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
      expect(rig.woken).toEqual([])
      expect(terminalItems()).toEqual([])
    }
  )

  it.each([
    'person takeover',
    'new process',
    'replay',
    'structured row',
    'older turn',
    'unseen opening',
    'waiting on user',
    'cancelled'
  ] as const)('does not turn %s into a completion report', async (reason) => {
    await message()
    if (reason === 'replay') {
      start({ isReplay: true })
    } else if (reason === 'structured row') {
      start({ structuredHost: 'owned' })
    } else if (reason === 'older turn') {
      start({ turnStartedAt: NOW - 1 })
    } else if (reason === 'unseen opening') {
      start({ turnStartedAt: undefined })
    } else {
      start()
    }
    if (reason === 'person takeover') {
      personInputAt = NOW + 1
    }
    if (reason === 'new process') {
      processIncarnation = 'process-two'
    }
    finish(
      reason === 'waiting on user'
        ? { state: 'waiting' }
        : reason === 'cancelled'
          ? { interrupted: true }
          : {}
    )
    await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + AVATAR_BATCH_WINDOW_MS)
    expect(terminalItems()).toEqual([])
    expect(rig.woken).toEqual([])
    expect(rig.delivered).toEqual([])
  })

  it.each([undefined, NOW + 101])(
    'waits out a milestone resumed with clock %s and reports only the final all-clear',
    async (turnStartedAt) => {
      await message()
      start()
      finish()
      await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS - 1)
      start({ turnStartedAt, stateStartedAt: NOW + 101 })
      await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS)
      expect(terminalItems()).toEqual([])
      finish({ stateStartedAt: NOW + 200 })
      await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + AVATAR_BATCH_WINDOW_MS)
      finish({ stateStartedAt: NOW + 200 })
      await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + AVATAR_BATCH_WINDOW_MS)
      expect(rig.woken).toHaveLength(1)
      expect(terminalItems()).toHaveLength(1)
    }
  )

  it.each(['valid opening', 'unseen opening', 'replaced wait'] as const)(
    'ends a wait with %s when teardown removes the handle before resting the pane',
    async (opening) => {
      await message()
      start(opening === 'unseen opening' ? { turnStartedAt: undefined } : {})
      if (opening === 'replaced wait') {
        harness.agent.now = NOW + 1
        await message()
        start()
      }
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
      expect(pendingAvatarChatReport(avatarTerminalReportKey(handle))).toBeNull()
      expect(terminalItems()).toEqual([])
    }
  )

  it('cancels an observed wait on disposal even without a valid opening', async () => {
    await message()
    start({ turnStartedAt: undefined })
    followUp.dispose()
    expect(pendingAvatarChatReport(avatarTerminalReportKey(handle))).toBeNull()
    expect(terminalItems()).toEqual([])
  })

  it('drops a refused send and does not arm a local wait for a paired host', async () => {
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'terminal.send', () => ({ send: { accepted: false } }))
    await expect(message()).rejects.toMatchObject({ code: 'avatar_state_changed' })
    expect(pendingAvatarChatReport(avatarTerminalReportKey(handle))).toBeNull()
    harness.rpc.on(REMOTE_HOST, 'status.get', () => ({ capabilities: [AVATAR_AGENT_CAPABILITY] }))
    harness.rpc.on(REMOTE_HOST, 'avatarAgent.presence', () => ({
      lastPersonInputAt: null,
      focused: false
    }))
    await message(REMOTE_HOST)
    expect(pendingAvatarChatReport(avatarTerminalReportKey(handle))).toBeNull()
    start()
    finish()
    await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + AVATAR_BATCH_WINDOW_MS)
    expect(rig.woken).toEqual([])
  })
})
