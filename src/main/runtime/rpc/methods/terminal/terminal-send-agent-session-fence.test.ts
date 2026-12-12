import { describe, expect, it, vi } from 'vitest'
import { sendTerminalInput } from './terminal-send-method'

const SESSION = `pty_agent_${'a'.repeat(64)}`

// An inert runtime: the only write is a callback that records that it ran.
function fixture(matches: boolean[]) {
  const write = vi.fn()
  const markEffect = vi.fn()
  const matchesTerminalAgentSession = vi.fn(() => matches.shift() ?? false)
  const runtime = new Proxy(
    {
      resolveLiveLeafForHandle: () => ({ ptyId: 'pty-1' }),
      getDriver: () => ({ kind: 'idle' }),
      matchesTerminalAgentSession,
      getTerminalAgentStatus: async () => ({ isRunningAgent: true, status: 'idle' }),
      sendTerminalAgentPrompt: async (
        handle: string,
        _text: string,
        options: { beforeWrite?: (ptyId?: string) => Promise<void> }
      ) => {
        await options.beforeWrite?.('pty-1')
        write()
        return {
          handle,
          accepted: true,
          bytesWritten: 5,
          prompt: {
            requestId: 'request-1',
            stages: ['input_accepted'],
            provider: 'codex',
            observation: 'supported',
            processIncarnation: 'incarnation-1',
            generation: 1,
            baselineWorkingSequence: 0
          }
        }
      }
    } as Record<string, unknown>,
    { get: (target, key: string) => target[key] ?? vi.fn() }
  )
  return { runtime, write, markEffect, matchesTerminalAgentSession }
}

async function send(f: ReturnType<typeof fixture>) {
  return sendTerminalInput(
    {
      terminal: 'term_live',
      text: 'hello',
      enter: true,
      agentPrompt: true,
      client: { id: 'quirky-cli', type: 'desktop' }
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the send path reads only these context members.
    {
      runtime: f.runtime,
      markMutationEffectPossible: f.markEffect,
      orchestrationMutation: { requestId: 'request-1' }
    } as never,
    { id: SESSION, recordPrompt: vi.fn() }
  )
}

describe('a send to a terminal session address', () => {
  it('writes only while the pane still holds that exact launch', async () => {
    const f = fixture([true, true])
    const { send: result } = await send(f)
    expect(result.accepted).toBe(true)
    expect(f.matchesTerminalAgentSession).toHaveBeenCalledWith('term_live', SESSION)
    expect(f.write).toHaveBeenCalledOnce()
    expect(f.markEffect).toHaveBeenCalledOnce()
  })

  it('refuses without writing when the pane no longer holds it', async () => {
    const f = fixture([false])
    const { send: result } = await send(f)
    expect(result).toMatchObject({ accepted: false, bytesWritten: 0 })
    expect(f.write).not.toHaveBeenCalled()
    expect(f.markEffect).not.toHaveBeenCalled()
  })

  it('refuses when the launch is replaced while the status is being rechecked', async () => {
    const f = fixture([true, false])
    const { send: result } = await send(f)
    expect(result).toMatchObject({ accepted: false, bytesWritten: 0 })
    expect(f.write).not.toHaveBeenCalled()
  })
})
