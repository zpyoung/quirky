import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../args'
import { dispatch, type HandlerContext } from '../dispatch'
import { RuntimeClientError } from '../runtime-client'
import { AGENT_SEND_WAIT_COMMAND_SPECS } from '../specs/agent-send-wait'
import type { AgentWaitResult } from '../../shared/agent-send-wait-contract'

const REQUEST = 'c3571ed1-ab49-4fa0-ad62-bd74da73a2cd'
const SESSION = 'quirky_session_id:5b46679a-8b3a-4d0e-8ffd-1a936b3f2330'
const originalExitCode = process.exitCode

afterEach(() => {
  process.exitCode = originalExitCode
  vi.restoreAllMocks()
})

function invoke(call: Mock, ...argv: string[]) {
  const specs = AGENT_SEND_WAIT_COMMAND_SPECS
  const parsed = normalizeCommandPositionals(
    specs,
    parseArgs(
      argv,
      specs.map(({ path }) => path),
      specs
    )
  )
  // SAFETY: these verbs only require the RPC call and selected host; no other client method should run.
  const client = { call, environmentSelector: 'dev-mac' } as unknown as HandlerContext['client']
  return dispatch(parsed.commandPath, { flags: parsed.flags, client, cwd: '/tmp', json: true })
}

describe('agent send/wait CLI', () => {
  it('refuses an older host without trying another write path', async () => {
    const call = vi
      .fn()
      .mockRejectedValue(new RuntimeClientError('method_not_found', 'unknown method'))
    await expect(invoke(call, 'agent', 'send', SESSION, 'hello')).rejects.toMatchObject({
      code: 'incompatible_runtime',
      message: expect.stringContaining('dev-mac')
    })
    expect(call.mock.calls).toEqual([['agent.send', { id: SESSION, text: 'hello' }, undefined]])
  })

  it('reports the request ID on a lost reply and refuses malformed recovery IDs before sending', async () => {
    const call = vi
      .fn()
      .mockRejectedValue(
        new RuntimeClientError('runtime_timeout', 'lost reply', { orchestrationRequestId: REQUEST })
      )
    await expect(invoke(call, 'agent', 'send', SESSION, 'hello')).rejects.toThrow(
      `--retry-request ${REQUEST}`
    )
    call.mockClear()
    await expect(
      invoke(call, 'agent', 'send', SESSION, 'hello', '--retry-request', 'wrong')
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(call).not.toHaveBeenCalled()
  })

  it('rejects a session ID and waits over the maximum before going to the host', async () => {
    const call = vi.fn()
    await expect(invoke(call, 'agent', 'wait', SESSION)).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    await expect(invoke(call, 'agent', 'wait', REQUEST, '--timeout', '601')).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    expect(call).not.toHaveBeenCalled()
  })

  const verdicts: [AgentWaitResult, number][] = [
    [{ requestId: REQUEST, status: 'done', outcome: 'failure', turn: 'own' }, 0],
    [{ requestId: REQUEST, status: 'timed_out', stage: 'queued' }, 2],
    [{ requestId: REQUEST, status: 'fenced', reason: 'process_replaced' }, 1],
    [{ requestId: REQUEST, status: 'unproven', reason: 'receipt_unavailable' }, 1]
  ]
  it.each(verdicts)(
    'prints the verdict and gives it a distinct exit code: %j',
    async (result, exitCode) => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const call = vi
        .fn()
        .mockResolvedValue({ ok: true, id: 'rpc', _meta: { runtimeId: 'host' }, result })
      await invoke(call, 'agent', 'wait', REQUEST, '--timeout', '600')
      expect(call).toHaveBeenCalledWith(
        'agent.wait',
        { requestId: REQUEST, timeoutMs: 600_000 },
        { timeoutMs: 610_000 }
      )
      expect(log.mock.calls.join(' ')).toContain(`"status": "${result.status}"`)
      expect(process.exitCode).toBe(exitCode)
    }
  )
})
