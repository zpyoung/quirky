import type { query } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, expect, it, vi } from 'vitest'
import { DaemonClient } from '../daemon/client'
import * as daemonProcessInspection from '../daemon/daemon-process-inspection'
import type {
  ProviderRelayAttachResult,
  ProviderRelayDataEvent
} from '../daemon/daemon-provider-relay-protocol'
import * as relayConnection from '../provider-relay/connect-provider-relay-channel'
import { ProviderRelayChannel } from '../provider-relay/provider-relay-channel'
import { openKeptClaudeRelayConnection } from './claude-relay-connection'
import { openClaudeStreamJsonConnection } from './claude-stream-json-connection'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function setup() {
  const client = new DaemonClient({ socketPath: 'unused', tokenPath: 'unused' })
  let events: ((frame: unknown) => void) | undefined
  vi.spyOn(client, 'onEvent').mockImplementation((listener) => {
    events = listener
    return () => {
      events = undefined
    }
  })
  let disconnected: (() => void) | undefined
  vi.spyOn(client, 'onDisconnected').mockImplementation((listener) => {
    disconnected = listener
    return () => {}
  })
  vi.spyOn(client, 'disconnect').mockImplementation(() => {})
  const request = vi.spyOn(client, 'request').mockResolvedValue({})
  const channel = new ProviderRelayChannel(client, 52, 'test-start', true)
  return {
    placement: { channel, relayId: 'claude', pid: 123, reattaching: true, fromSeq: 0 },
    request,
    loseDaemon: () => disconnected?.(),
    line(event: ProviderRelayDataEvent['event'], seq: number, value: unknown) {
      events?.({
        type: 'event',
        sessionId: 'claude',
        event,
        payload: { seq, line: JSON.stringify(value) }
      })
    }
  }
}

const cached = {
  type: 'control_response',
  response: { request_id: 'initialize', subtype: 'success', response: { commands: [] } }
}
const attach: ProviderRelayAttachResult = {
  replayThroughSeq: 2,
  pending: [2],
  initializeResultSent: true,
  maxClientRequestId: null,
  stderrTail: '',
  exit: null
}

function ask(id: string) {
  return {
    type: 'control_request',
    request_id: id,
    request: {
      subtype: 'can_use_tool',
      tool_name: 'Bash',
      tool_use_id: id,
      input: { command: 'true' }
    }
  }
}

it('restores only outstanding approvals after replaying the turn, without reinitializing Claude', async () => {
  const { line, request, placement } = setup()
  const order: string[] = []
  const canUseTool = vi.fn(async () => {
    order.push('ask')
    return { behavior: 'allow' } as const
  })
  request.mockImplementationOnce(async () => {
    line('relayInitialize', 0, cached)
    line('relayPending', 2, ask('held'))
    line('relayData', 1, { type: 'assistant', message: { content: [] } })
    line('relayData', 2, ask('held'))
    return attach
  })
  const connection = await openKeptClaudeRelayConnection(placement, {
    onMessage: () => {
      order.push('message')
    },
    canUseTool
  })
  try {
    await expect(connection.initializationResult()).resolves.toEqual({ commands: [] })
    expect(order).toEqual([])
    await connection.relay?.releaseReplay()
    expect(order).toEqual(['message', 'ask'])
    await vi.waitFor(() => {
      expect(request.mock.calls.filter(([kind]) => kind === 'relayWrite')).toHaveLength(1)
    })
    expect(request).toHaveBeenLastCalledWith(
      'relayWrite',
      {
        relayId: 'claude',
        data: expect.stringContaining('"request_id":"held"')
      },
      10_000
    )
  } finally {
    connection.relay?.release()
  }
})

it('never turns a missing cached initialize reply into a fresh launch or a child close', async () => {
  const { request, placement } = setup()
  request.mockResolvedValueOnce({
    ...attach,
    replayThroughSeq: 0,
    pending: [],
    initializeResultSent: false
  })
  await expect(openKeptClaudeRelayConnection(placement, {})).rejects.toThrow(
    'could not be reattached'
  )
  expect(request.mock.calls.map(([kind]) => kind)).toEqual(['relayAttach'])
})

it('reports an adopted Claude as exited once its daemon died and its process group is gone', async () => {
  vi.spyOn(relayConnection, 'connectProviderRelayChannel').mockResolvedValue(null)
  vi.spyOn(daemonProcessInspection, 'inspectProcessSignal').mockReturnValue('missing')
  const { line, request, placement, loseDaemon } = setup()
  request.mockImplementationOnce(async () => {
    line('relayInitialize', 0, cached)
    return { ...attach, replayThroughSeq: 0, pending: [] }
  })
  const exited = Promise.withResolvers<unknown>()
  const onExit = vi.fn((_error: Error, exit?: { expected: boolean }) => exited.resolve(exit))
  const connection = await openKeptClaudeRelayConnection(placement, { onExit })
  await connection.relay?.releaseReplay()

  loseDaemon()
  expect(connection.exitVerdict.root).toBe('unverifiable')
  await expect(exited.promise).resolves.toEqual({ expected: false })
  expect(connection.exitVerdict.root).toBe('exited')
  await expect(connection.close()).resolves.toBe(true)
  expect(onExit).toHaveBeenCalledOnce()
})

it('reports a lost SDK Claude as exited even though its reader closed first', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(relayConnection, 'connectProviderRelayChannel').mockResolvedValue(null)
  const group = vi
    .spyOn(daemonProcessInspection, 'inspectProcessSignal')
    .mockReturnValue('occupied')
  const { request, placement, loseDaemon } = setup()
  request.mockResolvedValueOnce({
    ...attach,
    replayThroughSeq: 0,
    pending: [],
    initializeResultSent: false
  })
  const readerClosed = Promise.withResolvers<never>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This injected query exercises only the async iterator used by the connection.
  const queryImpl = ((params: Parameters<typeof query>[0]) => {
    const child = params.options?.spawnClaudeCodeProcess?.({
      command: 'claude',
      args: [],
      env: {},
      signal: new AbortController().signal
    })
    child?.on('error', readerClosed.reject)
    return { [Symbol.asyncIterator]: () => ({ next: () => readerClosed.promise }) }
  }) as unknown as typeof query
  const exited = Promise.withResolvers<unknown>()
  const onExit = vi.fn((_error: Error, exit?: { expected: boolean }) => exited.resolve(exit))
  const connection = await openClaudeStreamJsonConnection(
    { pathToClaudeCodeExecutable: 'claude', options: {}, cwd: '/work/repo' },
    { onExit },
    () => {
      throw new Error('The relay owns this launch')
    },
    queryImpl,
    async (launch) => (launch ? { ...placement, reattaching: false } : null)
  )

  loseDaemon()
  await expect(readerClosed.promise).rejects.toThrow('Lost contact with the provider relay')
  expect(onExit).not.toHaveBeenCalled()
  group.mockReturnValue('missing')
  await vi.advanceTimersByTimeAsync(1_000)
  await expect(exited.promise).resolves.toEqual({ expected: false })
  await expect(connection.close()).resolves.toBe(true)
  expect(onExit).toHaveBeenCalledOnce()
})
