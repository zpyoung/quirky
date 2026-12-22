import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer, _internals } from './server'
import { inferInterrupt, relayStatus, statusRow } from './hook-status-row-fixture'

let server: AgentHookServer

beforeEach(() => {
  _internals.resetCachesForTests()
  vi.useFakeTimers()
  vi.setSystemTime(1_000)
  server = new AgentHookServer()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

type Turn = {
  agentType: string
  prompt: string
  detail?: { lastAssistantMessage: string }
  start?: { hasExplicitPrompt?: true; hookEventName?: string }
}

/** Starts a working turn at 1s and infers its interrupt at 1.5s. */
function interruptedTurn({ agentType, prompt, detail, start }: Turn): void {
  relayStatus(server, { state: 'working', prompt, agentType, ...detail }, start)
  vi.setSystemTime(1_500)
  expect(inferInterrupt(server)).toBe(true)
}

const OPENCODE_RETRY: Turn = {
  agentType: 'opencode',
  prompt: 'retryable task',
  detail: { lastAssistantMessage: 'partial answer' }
}

describe('late events after an inferred interrupt', () => {
  it.each<{
    name: string
    turn: Turn
    at: number
    late: Record<string, unknown>
    tool: { toolName?: string; toolInput?: string }
  }>([
    {
      name: 'late same-turn working hooks',
      turn: { agentType: 'pi', prompt: 'long task' },
      at: 6_000,
      late: {},
      tool: { toolName: 'bash', toolInput: '/bin/sleep 90' }
    },
    {
      name: 'same-turn Claude tool progress after the stale suppression window',
      turn: {
        agentType: 'claude',
        prompt: 'repeat task',
        start: { hasExplicitPrompt: true, hookEventName: 'UserPromptSubmit' }
      },
      at: 16_501,
      late: { hasExplicitPrompt: true, hookEventName: 'PostToolUse' },
      tool: { toolName: 'bash', toolInput: '/bin/sleep 90' }
    },
    {
      name: 'replayed same-prompt working events',
      turn: { ...OPENCODE_RETRY, start: { hasExplicitPrompt: true } },
      at: 20_000,
      late: { hasExplicitPrompt: true, isReplay: true },
      tool: {}
    }
  ])('suppresses $name', ({ turn, at, late, tool }) => {
    interruptedTurn(turn)

    vi.setSystemTime(at)
    const { agentType, prompt, detail } = turn
    relayStatus(server, { state: 'working', prompt, agentType, ...detail, ...tool }, late)

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        state: 'done',
        prompt,
        agentType,
        interrupted: true,
        receivedAt: 1_500,
        stateStartedAt: 1_500
      })
    ])
  })

  it('does not let late Codex tool hooks with explicit prompt resurrect a confirmed interrupt', () => {
    const prompt = 'Run sleep 30, then reply done.'
    const codex = { prompt, agentType: 'codex' }
    relayStatus(
      server,
      { state: 'working', ...codex },
      { hasExplicitPrompt: true, hookEventName: 'UserPromptSubmit' }
    )
    vi.setSystemTime(1_500)
    relayStatus(
      server,
      { state: 'done', ...codex, interrupted: true },
      { hookEventName: 'Interrupt' }
    )

    vi.setSystemTime(6_000)
    relayStatus(
      server,
      { state: 'working', ...codex, toolName: 'Bash', toolInput: 'sleep 30' },
      { hasExplicitPrompt: true, hookEventName: 'PostToolUse' }
    )

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        state: 'done',
        prompt,
        agentType: 'codex',
        interrupted: true,
        receivedAt: 1_500,
        stateStartedAt: 1_500
      })
    ])
  })

  it.each<{
    name: string
    turn: Turn
    at: number
    next: { prompt?: string }
    envelope: { hasExplicitPrompt?: true }
  }>([
    {
      name: 'a new prompt',
      turn: { agentType: 'pi', prompt: 'first task' },
      at: 2_000,
      next: { prompt: 'second task' },
      envelope: {}
    },
    {
      name: 'an immediate same-prompt retry',
      turn: { agentType: 'pi', prompt: 'retryable task', start: { hasExplicitPrompt: true } },
      at: 2_000,
      next: {},
      envelope: { hasExplicitPrompt: true }
    },
    {
      name: 'an immediate same-prompt retry that carries cached turn detail',
      turn: OPENCODE_RETRY,
      at: 2_000,
      next: {},
      envelope: { hasExplicitPrompt: true }
    },
    {
      name: 'generic non-explicit same-prompt working after the stale suppression window',
      turn: { agentType: 'pi', prompt: 'repeat task' },
      at: 16_501,
      next: {},
      envelope: {}
    }
  ])('allows $name', ({ turn, at, next, envelope }) => {
    interruptedTurn(turn)

    vi.setSystemTime(at)
    const expected = {
      prompt: turn.prompt,
      agentType: turn.agentType,
      ...turn.detail,
      ...next
    }
    relayStatus(server, { state: 'working', ...expected }, envelope)

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        state: 'working',
        ...expected,
        receivedAt: at,
        stateStartedAt: at
      })
    ])
    expect(statusRow(server).interrupted).toBeUndefined()
  })
})
