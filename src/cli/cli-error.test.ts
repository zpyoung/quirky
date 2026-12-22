import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatCliError, reportCliError } from './cli-error'
import { RuntimeClientError, RuntimeRpcFailureError } from './runtime/types'

const PLACEHOLDER_NEXT = [{ command: 're-run with --yes', why: 'confirms the effects listed' }]

function destructivePreview(): RuntimeClientError {
  return new RuntimeClientError('needs_confirmation', 'preview', {
    reason: 'preview',
    next: PLACEHOLDER_NEXT,
    effects: ['delete workspace old-spike']
  })
}

describe('needs_confirmation next step', () => {
  let logSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    logSpy.mockRestore()
  })

  const rawArgs = ['action', 'run', 'workspace.delete', '--workspace', 'old spike']

  it('replaces the runtime placeholder with the invocation plus --yes in JSON output', () => {
    reportCliError(destructivePreview(), true, {
      commandPath: ['action', 'run'],
      rawArgs,
      publicContract: true
    })
    const { error } = JSON.parse(String(logSpy.mock.calls[0][0]))
    expect(error.code).toBe('needs_confirmation')
    expect(error.data.next).toEqual([
      {
        command: `quirky action run workspace.delete --workspace 'old spike' --yes`,
        why: 'confirms the effects listed'
      }
    ])
    expect(error.data.effects).toEqual(['delete workspace old-spike'])
  })

  it('replaces the runtime placeholder in human output too', () => {
    const text = formatCliError(destructivePreview(), { commandPath: ['action', 'run'], rawArgs })
    expect(text).toBe(
      `preview\nNext: quirky action run workspace.delete --workspace 'old spike' --yes  (confirms the effects listed)`
    )
  })

  it('does not append a second --yes when the invocation already had one', () => {
    reportCliError(destructivePreview(), true, {
      commandPath: ['action', 'run'],
      rawArgs: ['action', 'run', 'workspace.delete', '--yes'],
      publicContract: true
    })
    const { error } = JSON.parse(String(logSpy.mock.calls[0][0]))
    expect(error.data.next[0].command).toBe('quirky action run workspace.delete --yes')
  })

  it('keeps a step that is already an executable quirky command', () => {
    reportCliError(
      new RuntimeClientError('needs_confirmation', 'preview', {
        next: [{ command: 'quirky tab close t1 --yes', why: 'confirm' }]
      }),
      true,
      { commandPath: ['tab', 'close'], rawArgs: ['tab', 'close', 't1'], publicContract: true }
    )
    const { error } = JSON.parse(String(logSpy.mock.calls[0][0]))
    expect(error.data.next).toEqual([{ command: 'quirky tab close t1 --yes', why: 'confirm' }])
  })

  it('leaves the placeholder alone when the invocation is unknown', () => {
    reportCliError(destructivePreview(), true, { commandPath: ['action', 'run'] })
    const { error } = JSON.parse(String(logSpy.mock.calls[0][0]))
    expect(error.data.next).toEqual(PLACEHOLDER_NEXT)
  })

  it('does not rewrite next steps of other error codes', () => {
    reportCliError(new RuntimeClientError('conflict', 'moved', { next: PLACEHOLDER_NEXT }), true, {
      commandPath: ['rpc'],
      rawArgs: ['rpc', 'x'],
      publicContract: true
    })
    const { error } = JSON.parse(String(logSpy.mock.calls[0][0]))
    expect(error.data.next).toEqual(PLACEHOLDER_NEXT)
  })
})

describe('agent mention refusals', () => {
  let logSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    logSpy.mockRestore()
  })

  // the runtime forwards an AgentMentionError's own code with no data
  function refusal(code: string, message: string): RuntimeRpcFailureError {
    return new RuntimeRpcFailureError({
      id: 'req-1',
      ok: false,
      error: { code, message },
      _meta: { runtimeId: 'runtime-1' }
    })
  }

  function printedJson(
    error: unknown,
    rawArgs: string[]
  ): {
    code: string
    message: string
    data?: { reason?: string; next?: { command: string; why: string }[] }
  } {
    reportCliError(error, true, { commandPath: rawArgs.slice(0, 2), rawArgs })
    return JSON.parse(String(logSpy.mock.calls[0][0])).error
  }

  const STOP =
    'Quirky stopped this ping: 6 pings in a minute is the limit. Stop pinging and ask the user how to continue.'

  it.each(['mention_loop_guard', 'mention_rate_limited'])(
    '%s is unauthorized, keeps the stop-and-ask message, and offers no retry',
    (code) => {
      const error = printedJson(refusal(code, STOP), ['chat', 'ping', '@neon', '--text', 'hi'])
      expect(error.code).toBe('unauthorized')
      expect(error.data?.reason).toBe(code)
      expect(error.message).toBe(STOP)
      expect(error.data?.next).toBeUndefined()
    }
  )

  it('keeps the stop-and-ask message in human output', () => {
    expect(
      formatCliError(refusal('mention_loop_guard', STOP), { commandPath: ['chat', 'ping'] })
    ).toBe(STOP)
  })

  it('points a taken handle at the handle list', () => {
    const error = printedJson(
      refusal('mention_handle_taken', 'Another agent already goes by @alpha.'),
      ['chat', 'handle', '@neon', 'alpha']
    )
    expect(error.code).toBe('conflict')
    expect(error.data?.reason).toBe('mention_handle_taken')
    expect(error.data?.next).toEqual([{ command: 'quirky chat handles', why: expect.any(String) }])
  })

  it('offers the same ping without --reply-to when the replied-to ping is unknown', () => {
    const error = printedJson(refusal('mention_reply_unknown', 'no such ping'), [
      'chat',
      'ping',
      '@alpha',
      '--reply-to',
      'ping_abcdefgh',
      '--text',
      'four'
    ])
    expect(error.code).toBe('not_found')
    expect(error.data?.next).toEqual([
      { command: 'quirky chat ping @alpha --text four', why: expect.any(String) }
    ])
  })

  it('reports an invalid handle as invalid_argument', () => {
    const error = printedJson(refusal('mention_handle_invalid', 'bad'), [
      'chat',
      'handle',
      '@neon',
      'Bad_Name'
    ])
    expect(error.code).toBe('invalid_argument')
    expect(error.data?.reason).toBe('mention_handle_invalid')
  })
})

describe('a plugin change refused while its agent runs a turn', () => {
  let logSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    logSpy.mockRestore()
  })

  const chats = [{ sessionId: 's1', agentName: 'Pi-Bolt', title: 'Fix the parser' }]
  const busy = () =>
    new RuntimeRpcFailureError({
      id: 'req-1',
      ok: false,
      error: { code: 'plugin_agent_busy', message: 'plugin_agent_busy: running', data: { chats } },
      _meta: { runtimeId: 'runtime-1' }
    })
  const why = 'wait for the turn to finish, or run it with --stop-running to stop it'

  it('is a conflict whose next step is to wait or stop the turn', () => {
    const rawArgs = ['plugins', 'disable', 'lab.pibolt']

    reportCliError(busy(), true, { commandPath: ['plugins', 'disable'], rawArgs })

    expect(JSON.parse(String(logSpy.mock.calls[0][0])).error).toMatchObject({
      code: 'conflict',
      data: {
        reason: 'plugin_agent_busy',
        chats,
        next: [{ command: 'quirky plugins disable lab.pibolt --stop-running', why }]
      }
    })
  })

  it('says so in human output, and keeps plugin unlink’s own code in JSON', () => {
    const context = {
      commandPath: ['plugin', 'unlink'],
      rawArgs: ['plugin', 'unlink', 'lab.pibolt']
    }
    const command = 'quirky plugin unlink lab.pibolt --stop-running'

    expect(formatCliError(busy(), context)).toContain(`Next: ${command}  (${why})`)
    reportCliError(busy(), true, context)

    expect(JSON.parse(String(logSpy.mock.calls[0][0])).error).toMatchObject({
      code: 'plugin_agent_busy',
      data: { stableCode: 'conflict', next: [{ command, why }] }
    })
  })

  it('names the disable command where the invocation can’t be re-run with the flag', () => {
    reportCliError(busy(), true, { commandPath: ['rpc'], rawArgs: ['rpc', 'x'] })

    expect(JSON.parse(String(logSpy.mock.calls[0][0])).error.data.next).toEqual([
      { command: 'quirky plugins disable <key> --stop-running', why }
    ])
  })
})
