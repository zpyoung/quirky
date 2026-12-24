import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../shared/agent-status-ipc-payload'
import {
  AGENT_DONE_QUIET_MS,
  hookRowAgentPhase,
  type AgentPhase
} from '../../shared/agent-transitions'
import { TerminalRunFactsRegister } from '../runtime/terminal-run-facts'
import {
  avatarTerminalReportKey,
  pendingAvatarChatReport,
  waitForAvatarChatReport
} from './avatar-chat-follow-up'
import { offerToAvatar } from './avatar-offer'
import { AvatarTerminalFollowUp } from './avatar-terminal-follow-up'

vi.mock('./avatar-offer', () => ({ offerToAvatar: vi.fn() }))

const NOW = Date.UTC(2026, 11, 22, 12)
const PANE = 'terminal-report:11111111-1111-4111-8111-111111111111'
const HANDLE = 'term-report'
const WORKSPACE = 'folder:shopscout'
const REPORT_KEY = avatarTerminalReportKey(HANDLE)
let row: AgentStatusIpcPayload
let phase: AgentPhase
let facts: TerminalRunFactsRegister
let followUp: AvatarTerminalFollowUp

function move(overrides: Partial<AgentStatusIpcPayload>): void {
  row = {
    paneKey: PANE,
    connectionId: null,
    agentType: 'codex',
    prompt: 'Build the chosen option and report back.',
    state: 'working',
    stateStartedAt: NOW,
    receivedAt: Date.now(),
    turnStartedAt: NOW,
    ...overrides
  }
  const to = hookRowAgentPhase(row)
  const workspace = { worktreeId: WORKSPACE, sshHostId: null }
  followUp.observe({ kind: 'observed', paneKey: PANE, workspace, phase: to, at: Date.now() })
  if (to !== phase) {
    followUp.observe({
      kind: 'moved',
      paneKey: PANE,
      workspace,
      from: phase,
      to,
      at: Date.now(),
      transition: to === 'working' ? 'prompt-submitted' : to === 'done' ? 'turn-finished' : null
    })
  }
  phase = to
}

function question(overrides: Partial<AgentStatusIpcPayload> = {}): void {
  move({ state: 'waiting', stateStartedAt: NOW + 1, toolName: 'AskUserQuestion', ...overrides })
}

function type(text: string, at: number): void {
  facts.recordInput('pty-report', 'driving', text, at)
}

function explicitReport(): boolean {
  return followUp.receiveReport({
    paneKey: PANE,
    handle: HANDLE,
    workspaceId: WORKSPACE,
    messageId: 'avatar-job',
    result: 'Finished after both answers.'
  })
}

async function finish(): Promise<void> {
  move({ ...row, state: 'done', stateStartedAt: NOW + 100, lastAssistantMessage: 'Finished.' })
  await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS)
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  phase = 'rest'
  facts = new TerminalRunFactsRegister()
  followUp = new AvatarTerminalFollowUp({
    readHookRow: () => row,
    getHandle: () => HANDLE,
    getProcessIncarnation: () => 'process-one',
    personInputAt: () => facts.readLastDrivingInputAt('pty-report'),
    setTimer: (run, ms) => {
      const timer = setTimeout(run, ms)
      return { cancel: () => clearTimeout(timer) }
    }
  })
  facts.onInput((_ptyId, at, inputKind, data) => {
    if (inputKind === 'driving') {
      followUp.notePersonInput(PANE, data, at)
    }
  })
  waitForAvatarChatReport(REPORT_KEY, 'avatar-job', NOW)
  move({})
})

afterEach(() => {
  followUp.dispose()
  vi.clearAllMocks()
  vi.useRealTimers()
})

describe('directly answered terminal questions', () => {
  it.each([
    { turnStartedAt: undefined, chunks: ['Use option one', '\r', '\n'] },
    { turnStartedAt: NOW, chunks: ['1\r', '2\r', '\r'] },
    { turnStartedAt: NOW + 3, chunks: ['first\rsecond\r'] }
  ])(
    'keeps the hook report after a grouped answer resumes with clock $turnStartedAt',
    async ({ turnStartedAt, chunks }) => {
      question({
        toolName: 'request_user_input',
        interactivePrompt: JSON.stringify({
          questions: [
            { id: 'build', question: 'Which option should I build?' },
            { id: 'scope', question: 'Which workspace should I use?' }
          ]
        })
      })
      let at = NOW + 1
      for (const chunk of chunks) {
        at += 1
        type(chunk, at)
      }
      move({ turnStartedAt, stateStartedAt: NOW + 5 })
      await finish()
      expect(offerToAvatar).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          kind: 'finished',
          source: { kind: 'terminal', id: HANDLE, worktreeId: WORKSPACE }
        })
      )
      expect(pendingAvatarChatReport(REPORT_KEY)).toBeNull()
    }
  )

  it('accepts an addressed report after successive pending questions', () => {
    for (const at of [NOW + 1, NOW + 3]) {
      question({ stateStartedAt: at })
      type('Yes\r', at + 1)
      move({ turnStartedAt: at + 1, stateStartedAt: at + 1 })
    }
    expect(explicitReport()).toBe(true)
    expect(offerToAvatar).toHaveBeenCalledOnce()
    expect(pendingAvatarChatReport(REPORT_KEY)).toBeNull()
  })

  it.each(['working', 'after resume', 'replay', 'restored', 'old question', 'interrupt'] as const)(
    'still drops reports for person input while %s',
    async (situation) => {
      if (situation !== 'working') {
        question({
          stateStartedAt: situation === 'old question' ? NOW - 1 : NOW + 1,
          isReplay: situation === 'replay',
          restoredUnconfirmed: situation === 'restored'
        })
      }
      if (situation === 'after resume') {
        type('Yes\r', NOW + 2)
        move({ stateStartedAt: NOW + 3 })
      }
      type(situation === 'interrupt' ? '\x03' : 'Another task\r', NOW + 4)
      expect(pendingAvatarChatReport(REPORT_KEY)).toBeNull()
      expect(explicitReport()).toBe(false)
      await finish()
      expect(offerToAvatar).not.toHaveBeenCalled()
    }
  )
})
