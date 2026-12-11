import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type { RuntimeTerminalRead } from '../../../shared/runtime-terminal-contracts'
import type { ClaudePermissionHookChannel } from '../../agent-hooks/server/claude-permission-hook-hold'
import type { OrchestrationCompatibilityTerminalAuthority } from '../runtime-terminal-contracts'
import { OrchestrationDb } from './db'
import { reattachDispatchConsumer } from './db/root-dispatch-test-fixture'
import { TerminalWorkerApprovals } from './terminal-worker-approvals'

vi.mock('../../../shared/agent-process-presence-probe', () => ({
  probeAgentProcessPresence: async () => 'live'
}))

const PANE = 'worker:75dc79be-2044-4812-a46b-6646e6ccbdd7'
const HANDLE = 'term_worker'
const INCARNATION = 'pty-approval:run-1'
const TOKEN = 'exact-local-launch'
const launchTokenHash = createHash('sha256').update(TOKEN).digest('hex')
const PERMISSION = [
  'Do you want to create hello.txt?',
  '❯ 1. Yes',
  '   2. Yes, and switch to accept edits (shift+tab)',
  '   3. No',
  'Esc to cancel · Tab to amend'
]

function event(overrides: Partial<AgentHookEventPayload> = {}): AgentHookEventPayload {
  return {
    paneKey: PANE,
    source: 'claude',
    connectionId: null,
    launchToken: TOKEN,
    hookEventName: 'PermissionRequest',
    providerPromptId: 'prompt-1',
    providerSession: { key: 'session_id', id: 'session-1' },
    toolUseId: 'toolu_1',
    agentPresence: {
      agent: 'claude',
      process: { pid: 123, platform: 'darwin', startTime: 'initial' }
    },
    payload: { agentType: 'claude', state: 'waiting', prompt: '', toolName: 'Edit' },
    ...overrides
  }
}

async function withWorker(
  test: (args: {
    db: OrchestrationDb
    dispatchId: string
    approvals: TerminalWorkerApprovals
    channel: ClaudePermissionHookChannel
    open: () => ClaudePermissionHookChannel
    approvalId: () => string
    previewTitle: () => string
    enable: (enabled: boolean) => void
    setScreen: (lines: string[]) => void
  }) => Promise<void>
): Promise<void> {
  vi.useFakeTimers()
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.createRun({
      objective: 'approval',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'coord:5930de85-218b-41ae-ab2e-4ee51ba58a6d'
    })
    const { dispatch } = db.createStartingWorkerDispatch({
      taskId: db.createTask({ runId: run.id, spec: 'make an edit' }).id,
      startOptions: { agent: 'claude' },
      creator: { kind: 'system' },
      maxDepth: 1
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: HANDLE,
      paneKey: PANE,
      processIncarnation: INCARNATION,
      launchTokenHash,
      worktreeId: 'workspace',
      effects: [],
      setupState: 'not_configured',
      terminalOwnership: 'created'
    })
    db.markWorkerDispatchReady(dispatch.id)
    const authority: OrchestrationCompatibilityTerminalAuthority = {
      runtimeId: 'test',
      terminalHandle: HANDLE,
      ptyId: 'pty-approval',
      worktreeId: 'workspace',
      processIncarnation: INCARNATION,
      paneKey: PANE,
      launchTokenHash,
      hostScope: { kind: 'local', hostId: 'local' }
    }
    const view: RuntimeTerminalRead = {
      handle: HANDLE,
      status: 'running',
      tail: PERMISSION,
      truncated: false,
      nextCursor: null,
      source: 'screen'
    }
    let enabled = true
    let id = ''
    let title = ''
    const channel = {
      isOpen: vi.fn(() => true),
      answer: vi.fn(async (_decision: 'allow' | 'deny') => true),
      release: vi.fn()
    }
    const approvals = new TerminalWorkerApprovals({
      getDb: () => db,
      getHandle: () => HANDLE,
      getAuthority: () => authority,
      isEnabled: () => enabled,
      hasCoordinator: () => true,
      readScreen: async () => view,
      onApproval: (_db, _dispatch, approval) => {
        id = approval.id
        title = approval.title
      }
    })
    try {
      await test({
        db,
        dispatchId: dispatch.id,
        approvals,
        channel,
        open: () => channel,
        approvalId: () => id,
        previewTitle: () => title,
        enable: (value) => {
          enabled = value
        },
        setScreen: (lines) => {
          view.tail = lines
        }
      })
    } finally {
      approvals.retire(PANE)
    }
  } finally {
    db.close()
    vi.useRealTimers()
  }
}

describe('Claude terminal worker permission requests', () => {
  it('answers one exact live prompt once and ignores an unrelated tool result', async () => {
    await withWorker(async ({ approvals, open, channel, dispatchId, approvalId }) => {
      const request = event()
      request.payload.interactivePrompt = '{"approval":{"tool":"Edit","summary":"hello.txt"}}'
      expect(approvals.admit(request, open, { file_path: 'hello.txt' })).toBe(true)
      expect(approvals.readPreview(PANE, dispatchId)).toBeNull()
      expect(approvals.observe(event(), false)).toBe(false)
      approvals.observe(event({ hookEventName: 'PostToolUse', toolUseId: 'unrelated' }))
      approvals.observe(event({ hookEventName: 'PostToolUse', toolUseId: undefined }))
      await vi.advanceTimersByTimeAsync(500)
      const answer = { dispatchId, approvalId: approvalId(), decision: 'allow' as const }
      expect(approvals.readPreview(PANE, dispatchId)).toMatchObject({
        promptId: answer.approvalId,
        detail: '{"file_path":"hello.txt"}',
        canAllow: true,
        canDeny: true
      })
      expect(approvals.readPreview(PANE, 'other')).toBeNull()
      expect(await approvals.answer({ ...answer, dispatchId: 'other' })).toBe(false)
      const [first, second] = await Promise.all([
        approvals.answer(answer),
        approvals.answer(answer)
      ])
      expect([first, second]).toEqual([true, false])
      expect(channel.answer).toHaveBeenCalledExactlyOnceWith('allow')
      expect(approvals.readPreview(PANE, dispatchId)).toBeNull()
    })
  })

  it('reports a truncated input as deny-only and never sends allow', async () => {
    await withWorker(async ({ approvals, open, channel, dispatchId, approvalId, previewTitle }) => {
      const request = event({ payload: { ...event().payload, toolInput: 'short status summary' } })
      expect(approvals.admit(request, open, { new_string: 'x'.repeat(1_200) })).toBe(true)
      await vi.advanceTimersByTimeAsync(500)
      expect(previewTitle()).toContain('preview incomplete; deny only')
      expect(approvals.readPreview(PANE, dispatchId)).toMatchObject({
        canAllow: false,
        canDeny: true
      })
      const prompt = { dispatchId, approvalId: approvalId() }
      expect(await approvals.answer({ ...prompt, decision: 'allow' })).toBe(false)
      expect(await approvals.answer({ ...prompt, decision: 'deny' })).toBe(true)
      expect(channel.answer).toHaveBeenCalledExactlyOnceWith('deny')
    })
  })

  it.each(['reshuffled', 'dismissed', 'disabled', 'superseded', 'taken-over', 'expired'] as const)(
    'does not answer a %s prompt',
    async (cause) => {
      await withWorker(
        async ({ db, approvals, open, channel, dispatchId, approvalId, enable, setScreen }) => {
          expect(approvals.admit(event(), open)).toBe(true)
          await vi.advanceTimersByTimeAsync(500)
          expect(approvalId()).not.toBe('')
          if (cause === 'reshuffled') {
            reattachDispatchConsumer(db, {
              dispatchId,
              paneKey: PANE,
              processIncarnation: 'pty-approval:run-2'
            })
            expect(approvals.readPreview(PANE, dispatchId)).toBeNull()
          } else if (cause === 'dismissed') {
            setScreen(['❯ Enter a prompt'])
          } else if (cause === 'disabled') {
            enable(false)
          } else if (cause === 'superseded') {
            approvals.observe(event({ hookEventName: 'PostToolUseFailure' }))
          } else if (cause === 'expired') {
            vi.mocked(channel.isOpen).mockReturnValue(false)
            expect(approvals.readPreview(PANE, dispatchId)).toBeNull()
          }
          expect(
            await approvals.answer({
              dispatchId,
              approvalId: approvalId(),
              decision: 'deny',
              revalidate: () => cause !== 'taken-over'
            })
          ).toBe(false)
          expect(channel.answer).not.toHaveBeenCalled()
          expect(channel.release).toHaveBeenCalledOnce()
        }
      )
    }
  )

  it('leaves plans, questions, missing proof and overlapping prompts to Claude', async () => {
    await withWorker(async ({ approvals, open, channel, approvalId, enable }) => {
      for (const toolName of ['AskUserQuestion', 'ExitPlanMode', 'EnterPlanMode']) {
        expect(approvals.admit(event({ payload: { ...event().payload, toolName } }), open)).toBe(
          false
        )
      }
      const questionInput = { questions: [{ question: 'Continue?', options: [{ label: 'Yes' }] }] }
      const question = event()
      question.payload.toolName = 'request_user_input'
      question.payload.interactivePrompt = JSON.stringify(questionInput)
      expect(approvals.admit(question, open, questionInput)).toBe(false)
      for (const interactivePrompt of [
        '{"questions":[{"question":"Continue?","options":[{"label":"Yes"}]}]}',
        '{"approval":{"tool":"Edit","summary":"another-file.txt"}}'
      ]) {
        const request = event()
        request.payload.interactivePrompt = interactivePrompt
        expect(approvals.admit(request, open, { file_path: 'hello.txt' })).toBe(false)
      }
      expect(approvals.admit(event({ toolUseId: undefined }), open)).toBe(false)
      expect(approvals.admit(event({ launchToken: 'another launch' }), open)).toBe(false)
      enable(false)
      expect(approvals.admit(event(), open)).toBe(false)
      enable(true)
      expect(approvals.admit(event(), open)).toBe(true)
      expect(approvals.observe(event({ toolUseId: 'overlap' }))).toBe(true)
      expect(approvals.admit(event({ toolUseId: 'overlap' }), open)).toBe(false)
      await vi.advanceTimersByTimeAsync(500)
      expect(approvalId()).toBe('')
      expect(channel.answer).not.toHaveBeenCalled()
      expect(channel.release).toHaveBeenCalledOnce()
    })
  })
})
