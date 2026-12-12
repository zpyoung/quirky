import { describe, expect, it, vi } from 'vitest'
import { AGENT_SEND_WAIT_METHODS } from './agent-send-wait'

const SESSION = `pty_agent_${'a'.repeat(64)}`

const accepted = {
  status: 'accepted',
  receipt: {
    v: 1,
    quirkySessionId: SESSION,
    requestId: 'req-1',
    kind: 'terminal',
    delivery: 'admitted_submitted',
    terminal: {
      handle: 'term_live',
      prompt: {
        requestId: 'req-1',
        stages: ['input_accepted', 'turn_started'],
        provider: 'codex',
        observation: 'supported',
        processIncarnation: 'incarnation-1',
        generation: 1,
        baselineWorkingSequence: 0
      }
    }
  }
}

function wait(options: {
  matches: boolean[]
  binding?: { processIncarnation: string; generation: number }
  idle?: { satisfied: boolean; status?: string }
}) {
  const waitForTerminal = vi.fn(async () => options.idle ?? { satisfied: true })
  const runtime = {
    getExistingOrchestrationDb: () => ({
      getOrCreateLocalMutationCallerFingerprint: () => 'transport',
      getMutationReceipt: () => ({
        method: 'agent.send',
        state: 'completed',
        caller_fingerprint: 'transport',
        request_id: 'req-1',
        payload_hash: 'hash',
        receipt: JSON.stringify(accepted)
      }),
      completeMutationReceipt: vi.fn()
    }),
    matchesTerminalAgentSession: vi.fn(() => options.matches.shift() ?? false),
    getTerminalPromptRequestBinding: () =>
      options.binding ?? { processIncarnation: 'incarnation-1', generation: 1 },
    waitForTerminal
  }
  const method = AGENT_SEND_WAIT_METHODS.find((candidate) => candidate.name === 'agent.wait')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wait path reads only these context members.
  const run = method?.handler as unknown as (params: unknown, ctx: unknown) => Promise<unknown>
  return {
    waitForTerminal,
    result: run({ requestId: 'req-1', timeoutMs: 1_000 }, { runtime })
  }
}

describe('waiting on a terminal session send', () => {
  it('reports the turn only while the pane still holds the launch that took the prompt', async () => {
    const f = wait({ matches: [true, true] })
    expect(await f.result).toMatchObject({
      status: 'done',
      outcome: 'idle',
      quirkySessionId: SESSION
    })
  })

  it.each([
    ['the launch was replaced before the wait', { matches: [false] }],
    [
      'the process incarnation changed',
      { matches: [true], binding: { processIncarnation: 'incarnation-2', generation: 1 } }
    ],
    ['the launch was replaced while it waited', { matches: [true, false] }]
  ])('is fenced, never done, when %s', async (_label, options) => {
    const f = wait(options)
    expect(await f.result).toMatchObject({ status: 'fenced', reason: 'process_replaced' })
  })
})
