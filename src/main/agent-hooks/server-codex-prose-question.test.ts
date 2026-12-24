import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ParsedAgentStatusPayload } from '../../shared/agent-status-types'
import { AgentTransitionDetector, agentPaneWorkspace } from './agent-transition-detector'
import { PermissionSource } from '../needs-you/sources/permission'
import { sourceTestLedger } from '../needs-you/sources/source-test-ledger.test-fixture'
import { AgentHookServer, _internals } from './server'
import { PANE } from './server.test-fixtures'
import {
  disposeHookRig,
  hookPoster,
  inferenceBaseline,
  paneRow,
  startHookServer,
  trackServer
} from './server-hook-rig.test-fixture'

const QUESTION = 'Can I proceed with two PRs?'
const REPLY = `The one-PR limit blocks this task.\n\n${QUESTION}`
const disposers: (() => void)[] = []

beforeEach(() => _internals.resetCachesForTests())
afterEach(() => {
  for (const dispose of disposers.splice(0)) {
    dispose()
  }
  disposeHookRig()
  vi.restoreAllMocks()
})

function followNeedsYou(server: AgentHookServer) {
  const { ledger, dispose } = sourceTestLedger()
  const detector = new AgentTransitionDetector({
    resolveTabWorktreeId: () => undefined,
    subscribeToPtyExit: () => () => {},
    now: Date.now
  })
  const source = new PermissionSource({
    ledger: () => ledger,
    readHookRow: (paneKey) => detector.latestRow(paneKey),
    workspaceOfRow: (row) =>
      row.worktreeId ? agentPaneWorkspace(row.worktreeId, row.connectionId) : null,
    now: Date.now
  })
  disposers.push(
    dispose,
    detector.subscribe((change) => source.observe(change)),
    detector.attach(server)
  )
  return { detector, ledger, open: () => ledger.snapshot() }
}

describe('Terminal final prose questions', () => {
  it.each([
    { agentType: 'codex', connectionId: null, worktreeId: 'repo-1::/work/shopscout' },
    { agentType: 'codex', connectionId: 'ssh-1', worktreeId: 'folder-workspace-1' },
    { agentType: 'claude', connectionId: null, worktreeId: 'folder-workspace-1' },
    { agentType: 'pi-bolt', connectionId: 'ssh-1', worktreeId: 'folder-workspace-1' },
    { agentType: 'gemini', connectionId: null, worktreeId: 'repo-1::/work/shopscout' },
    { agentType: 'opencode', connectionId: 'ssh-1', worktreeId: 'repo-1::/work/shopscout' }
  ])(
    'shows an unanswered $agentType reply on host $connectionId in Needs you',
    ({ agentType, connectionId, worktreeId }) => {
      const server = trackServer(new AgentHookServer())
      const { detector, open } = followNeedsYou(server)
      const send = (hookEventName: string, payload: ParsedAgentStatusPayload) =>
        server.ingestRemote(
          { paneKey: PANE, worktreeId, source: agentType, hookEventName, payload },
          connectionId
        )
      const task = { prompt: 'Implement used ones near me', agentType }
      send('UserPromptSubmit', { ...task, state: 'working' })
      send('Stop', { ...task, state: 'done', lastAssistantMessage: REPLY, toolName: 'Bash' })

      expect(paneRow(server)).toMatchObject({
        state: 'waiting',
        mainAgent: { state: 'done' },
        lastAssistantMessage: REPLY
      })
      expect(paneRow(server)?.interactivePrompt).toBeUndefined()
      expect(detector.phaseOf(PANE)).toBe('needs-you')
      expect(open()).toEqual([
        expect.objectContaining({
          title: QUESTION,
          context: REPLY,
          counted: true,
          answerShape: 'none'
        })
      ])
      expect(open()[0]?.command).toBeUndefined()
      expect(server.readWorkerTerminalHookBlock(PANE)).toBe('prompt')
      expect(server.getStatusChangeSnapshot()).toMatchObject([{ state: 'waiting' }])
      const replay = vi.fn()
      server.setListener(replay)
      expect(replay).toHaveBeenCalledWith(
        expect.objectContaining({ payload: expect.objectContaining({ state: 'waiting' }) })
      )
      expect(server._getStateForTests().lastStatusByPaneKey.get(PANE)?.payload.state).toBe('done')

      const holdKey = open()[0]?.holdKey
      send('Stop', { ...task, state: 'done', lastAssistantMessage: REPLY })
      expect(open().map((item) => item.holdKey)).toEqual([holdKey])
      server.ingestTerminalStatus({
        paneKey: PANE,
        worktreeId,
        connectionId,
        payload: { ...task, state: 'done' }
      })
      expect(open().map((item) => item.holdKey)).toEqual([holdKey])
      expect(paneRow(server)?.state).toBe('waiting')
      send('UserPromptSubmit', { ...task, state: 'working' })
      expect(open()).toEqual([])
      expect(detector.phaseOf(PANE)).toBe('working')
      send('Stop', { ...task, state: 'done', lastAssistantMessage: REPLY })
      expect(open()).toHaveLength(1)
      server.clearPaneState(PANE)
      expect(open()).toEqual([])
      expect(detector.phaseOf(PANE)).toBe('rest')
    }
  )

  it('keeps a skipped async question visible when the final reply asks it again', async () => {
    const server = await startHookServer()
    const { open, detector } = followNeedsYou(server)
    const post = hookPoster(
      server,
      'codex',
      { session_id: 'session-1', turn_id: 'turn-1' },
      { worktreeId: 'folder-workspace-1' }
    )
    await post({ hook_event_name: 'UserPromptSubmit', prompt: 'Implement the button' })
    await post({
      hook_event_name: 'PreToolUse',
      tool_name: 'request_user_input_async',
      tool_use_id: 'call-1',
      tool_input: {
        questions: [
          { title: QUESTION, options: [{ label: 'Allow two PRs' }, { label: 'Keep one PR' }] }
        ]
      }
    })
    expect(open()).toHaveLength(1)
    expect(server.inferQuestionAnswered({ ...inferenceBaseline(server), codexSkip: true })).toBe(
      true
    )
    expect(open()).toEqual([])
    await post({ hook_event_name: 'Stop', last_assistant_message: REPLY })

    expect(detector.phaseOf(PANE)).toBe('needs-you')
    expect(open()).toEqual([
      expect.objectContaining({ title: QUESTION, counted: true, answerShape: 'none' })
    ])
    expect(paneRow(server)?.interactivePrompt).toBeUndefined()
    expect(paneRow(server)?.turnEndedAt).toEqual(expect.any(Number))
    expect(server.inferQuestionAnswered({ ...inferenceBaseline(server), codexSkip: true })).toBe(
      false
    )

    await post({ hook_event_name: 'UserPromptSubmit', prompt: 'Allow two PRs', turn_id: 'turn-2' })
    expect(open()).toEqual([])
    await post({
      hook_event_name: 'Stop',
      turn_id: 'turn-2',
      last_assistant_message: 'Both PRs are open.'
    })
    expect(open()).toEqual([])
    expect(paneRow(server)?.state).toBe('done')
  })

  it.each([
    { lastAssistantMessage: 'Both PRs are open.' },
    { lastAssistantMessage: 'Can I proceed? I checked and proceeded.\n\nBoth PRs are open.' },
    { lastAssistantMessage: REPLY, interrupted: true },
    { lastAssistantMessage: REPLY, sessionBoundary: true },
    { lastAssistantMessage: REPLY, lastAssistantMessageIsToolOutput: true },
    {
      lastAssistantMessage: REPLY,
      mainAgent: { state: 'done' as const, outcome: 'failure' as const, stateStartedAt: 1 }
    }
  ])('does not report an unanswered question for %j', (payload) => {
    const server = trackServer(new AgentHookServer())
    const { open } = followNeedsYou(server)
    server.ingestTerminalStatus({
      paneKey: PANE,
      worktreeId: 'folder-workspace-1',
      payload: { prompt: 'Implement the button', agentType: 'codex', state: 'done', ...payload }
    })
    expect(paneRow(server)?.state).toBe('done')
    expect(open()).toEqual([])
  })

  it('dismisses the question without letting its retained resume identity block workers', () => {
    const server = trackServer(new AgentHookServer())
    const { open } = followNeedsYou(server)
    server.ingestRemote(
      {
        paneKey: PANE,
        worktreeId: 'folder-workspace-1',
        providerSession: { key: 'session_id', id: 'session-1' },
        payload: {
          state: 'done',
          prompt: 'Implement the button',
          agentType: 'codex',
          lastAssistantMessage: REPLY
        }
      },
      null
    )
    expect(open()).toHaveLength(1)
    server.dropStatusEntry(PANE)
    expect(open()).toEqual([])
    expect(server.readWorkerTerminalHookBlock(PANE)).toBeNull()
    expect(paneRow(server)).toMatchObject({
      providerSessionOnly: true,
      providerSession: { id: 'session-1' }
    })
  })

  it('does not treat a working reply as a final question', () => {
    const server = trackServer(new AgentHookServer())
    const { open } = followNeedsYou(server)
    server.ingestTerminalStatus({
      paneKey: PANE,
      worktreeId: 'folder-workspace-1',
      payload: {
        state: 'working',
        prompt: 'Implement the button',
        agentType: 'codex',
        lastAssistantMessage: REPLY
      }
    })
    expect(paneRow(server)?.state).toBe('working')
    expect(open()).toEqual([])
  })
})
