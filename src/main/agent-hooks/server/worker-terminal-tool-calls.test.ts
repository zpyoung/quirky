import { expect, it } from 'vitest'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import { WorkerTerminalToolCalls } from './worker-terminal-tool-calls'

it('does not end a long tool on a parallel result, child Stop or replay', () => {
  const calls = new WorkerTerminalToolCalls()
  const paneKey = 'worker-pane'
  const event: AgentHookEventPayload = {
    paneKey,
    connectionId: null,
    providerSession: { key: 'session_id', id: 'worker-session' },
    payload: { agentType: 'codex', state: 'working', prompt: 'Continue' }
  }
  calls.observe({ ...event, hookEventName: 'PreToolUse', toolUseId: 'long' })
  calls.observe({ ...event, hookEventName: 'PreToolUse', toolUseId: 'parallel' })
  calls.observe({ ...event, hookEventName: 'PostToolUse', toolUseId: 'parallel' })
  calls.observe({ ...event, hookEventName: 'Stop', toolAgentId: 'child' })
  calls.observe({ ...event, hookEventName: 'Stop', isReplay: true })
  expect(calls.hasOpen(paneKey)).toBe(true)

  calls.observe({ ...event, hookEventName: 'PostToolUseFailure', toolUseId: 'long' })
  expect(calls.hasOpen(paneKey)).toBe(false)
})
