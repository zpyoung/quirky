import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../args'
import { dispatch, type HandlerContext } from '../dispatch'
import { RuntimeClientError } from '../runtime-client'
import { AGENT_SESSION_COMMAND_SPECS } from '../specs/agent-sessions'
import type * as ChatEnvelope from './chat-mutation-envelope'

vi.mock('./chat-mutation-envelope', async (importOriginal) => ({
  ...(await importOriginal<typeof ChatEnvelope>()),
  readStatusSessions: async () => []
}))

const TERMINAL_SESSION = `pty_agent_${'a'.repeat(64)}`
const originalExitCode = process.exitCode

afterEach(() => {
  process.exitCode = originalExitCode
  vi.restoreAllMocks()
})

function invoke(call: Mock, ...argv: string[]) {
  const specs = AGENT_SESSION_COMMAND_SPECS
  const parsed = normalizeCommandPositionals(
    specs,
    parseArgs(
      argv,
      specs.map(({ path }) => path),
      specs
    )
  )
  // SAFETY: these verbs only require the RPC call; no other client method should run.
  const client = { call, environmentSelector: 'dev-mac' } as unknown as HandlerContext['client']
  return dispatch(parsed.commandPath, { flags: parsed.flags, client, cwd: '/tmp', json: true })
}

describe('agent CLI for terminal agents', () => {
  it('lists only panes the host gave a verified session address, never one guessed from a title', async () => {
    const call = vi.fn().mockResolvedValue({
      result: {
        terminals: [
          {
            worktreeId: 'w1',
            title: 'codex',
            quirkySessionId: TERMINAL_SESSION,
            agentIdentity: 'codex'
          },
          { worktreeId: 'w1', title: 'Codex (looks like an agent)', agentIdentity: 'codex' },
          { worktreeId: 'w1', title: 'forged', quirkySessionId: 'term_forged' },
          { worktreeId: 'w2', title: 'also forged', quirkySessionId: 'pty_agent_short' }
        ],
        truncated: false
      }
    })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await invoke(call, 'agent', 'list')
    const printed = JSON.parse(String(log.mock.calls[0]?.[0]))
    expect(printed.result.terminalSessions).toEqual([
      { sessionId: TERMINAL_SESSION, agent: 'codex', workspace: 'w1', name: 'codex' }
    ])
  })

  it('shows and reads a terminal agent only through the host session query', async () => {
    const call = vi.fn().mockResolvedValue({
      result: {
        sessionId: TERMINAL_SESSION,
        source: 'terminal-output',
        output: {
          handle: 'term_1',
          status: 'running',
          tail: ['out'],
          truncated: false,
          nextCursor: null
        }
      }
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await invoke(call, 'agent', 'read', TERMINAL_SESSION, '--cursor', '2', '--limit', '5')
    expect(call).toHaveBeenCalledOnce()
    expect(call.mock.calls[0]?.slice(0, 2)).toEqual([
      'agent.terminalSession',
      { id: TERMINAL_SESSION, read: { cursor: 2, limit: 5 } }
    ])
  })

  it('refuses a chat paging flag on a terminal agent before asking the host', async () => {
    const call = vi.fn()
    await expect(
      invoke(call, 'agent', 'read', TERMINAL_SESSION, '--before', '3')
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(call).not.toHaveBeenCalled()
  })

  it('reports an older host instead of falling back to a handle', async () => {
    const call = vi
      .fn()
      .mockRejectedValue(new RuntimeClientError('method_not_found', 'unknown method'))
    await expect(invoke(call, 'agent', 'show', TERMINAL_SESSION)).rejects.toMatchObject({
      code: 'incompatible_runtime'
    })
    expect(call).toHaveBeenCalledOnce()
  })
})
