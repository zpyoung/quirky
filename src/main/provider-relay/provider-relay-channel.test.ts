import { describe, expect, it, vi } from 'vitest'
import { DaemonClient } from '../daemon/client'
import {
  PROVIDER_RELAY_PROTOCOL_VERSION,
  RELAY_WRITE_CHUNK_CHARS,
  type ProviderRelayAttachResult,
  type ProviderRelayDataEvent
} from '../daemon/daemon-provider-relay-protocol'
import {
  DaemonConnectionLostError,
  DaemonProtocolError,
  DaemonRequestTimeoutError
} from '../daemon/types'
import { ProviderRelayChannel } from './provider-relay-channel'

const emptyReplay: ProviderRelayAttachResult = {
  replayThroughSeq: 0,
  pending: [],
  initializeResultSent: false,
  maxClientRequestId: null,
  stderrTail: '',
  exit: null
}

function setup(supportsKeptSpawns = false) {
  const client = new DaemonClient({ socketPath: 'unused', tokenPath: 'unused' })
  const request = vi.spyOn(client, 'request').mockResolvedValue(emptyReplay)
  const events = new Set<(event: unknown) => void>()
  const disconnects = new Set<() => void>()
  vi.spyOn(client, 'onEvent').mockImplementation((listener) => {
    events.add(listener)
    return () => events.delete(listener)
  })
  vi.spyOn(client, 'onDisconnected').mockImplementation((listener) => {
    disconnects.add(listener)
    return () => disconnects.delete(listener)
  })
  const channel = new ProviderRelayChannel(
    client,
    PROVIDER_RELAY_PROTOCOL_VERSION,
    'instance',
    supportsKeptSpawns
  )
  const sink = { line: vi.fn(), exit: vi.fn(), ackWanted: vi.fn(), disconnected: vi.fn() }
  const unbind = channel.bind('r', sink)
  return {
    channel,
    sink,
    request,
    unbind,
    drop() {
      for (const listener of disconnects) {
        listener()
      }
    },
    stream(event: string, payload: unknown) {
      for (const listener of events) {
        listener({ type: 'event', sessionId: 'r', event, payload })
      }
    }
  }
}

function sentChunks(calls: readonly [string, unknown, ...unknown[]][]): string[] {
  const chunks: string[] = []
  for (const [type, payload] of calls) {
    if (
      type === 'relayWrite' &&
      typeof payload === 'object' &&
      payload !== null &&
      'data' in payload &&
      typeof payload.data === 'string'
    ) {
      chunks.push(payload.data)
    }
  }
  return chunks
}

describe('ProviderRelayChannel spawn', () => {
  const spec = { command: 'codex', args: ['app-server'], cwd: '/work', env: {} }

  it('retries one missing reply using the original launch key and authenticated channel', async () => {
    const { channel, request } = setup(true)
    const original = { relayId: 'r', pid: 42, daemonInstance: 'instance' }
    request
      .mockRejectedValueOnce(new DaemonRequestTimeoutError('lost reply'))
      .mockResolvedValueOnce(original)
    await expect(channel.spawn(spec, 'chat:token')).resolves.toEqual(original)
    expect(request.mock.calls).toEqual([
      ['relaySpawn', { spec, chatKey: 'chat:token' }, 30_000],
      ['relaySpawn', { chatKey: 'chat:token', retry: true }, 30_000]
    ])
  })

  it.each(['older daemon', 'lost channel', 'aborted start', 'daemon refusal'])(
    'does not retry on %s',
    async (reason) => {
      const { channel, request, drop } = setup(reason !== 'older daemon')
      const controller = new AbortController()
      const error =
        reason === 'daemon refusal'
          ? new DaemonProtocolError('launch not admitted')
          : new DaemonRequestTimeoutError('missing reply')
      request.mockImplementationOnce(async () => {
        if (reason === 'lost channel') {
          drop()
        } else if (reason === 'aborted start') {
          controller.abort()
        }
        throw error
      })
      await expect(channel.spawn(spec, 'chat:token', controller.signal)).rejects.toBe(error)
      expect(request).toHaveBeenCalledOnce()
    }
  )

  it('reports a second uncertain reply without issuing another spawn', async () => {
    const { channel, request } = setup(true)
    const timeout = new DaemonRequestTimeoutError('launch result unknown')
    request.mockRejectedValue(timeout)
    await expect(channel.spawn(spec, 'chat:token')).rejects.toBe(timeout)
    expect(request).toHaveBeenCalledTimes(2)
  })
})

describe('ProviderRelayChannel replay', () => {
  it('waits for complete replay and preamble when the control reply wins the race', async () => {
    const { channel, request, sink, stream } = setup()
    request.mockResolvedValueOnce({
      ...emptyReplay,
      replayThroughSeq: 5,
      initializeResultSent: true,
      pending: [4, 5]
    } satisfies ProviderRelayAttachResult)
    const attached = vi.fn()
    const attaching = channel.attach('r', 0).then(attached)
    await Promise.resolve()

    const pieces: [ProviderRelayDataEvent['event'], number, string, true?][] = [
      ['relayPending', 4, 'p4-', true],
      ['relayPending', 5, 'p5-', true],
      ['relayData', 5, 'd5-', true],
      ['relayInitialize', 0, 'init-', true],
      ['relayInitialize', 0, 'result'],
      ['relayPending', 5, 'request'],
      ['relayData', 5, 'record']
    ]
    for (const [kind, seq, line, more] of pieces) {
      stream(kind, more ? { seq, line, more } : { seq, line })
    }
    await Promise.resolve()
    expect(attached).not.toHaveBeenCalled()
    expect(sink.line.mock.calls).toEqual([
      ['relayInitialize', 0, 'init-result'],
      ['relayPending', 5, 'p5-request'],
      ['relayData', 5, 'd5-record']
    ])
    stream('relayPending', { seq: 4, line: 'request' })
    await attaching
    expect(sink.line).toHaveBeenLastCalledWith('relayPending', 4, 'p4-request')
    expect(attached).toHaveBeenCalledOnce()
  })

  it('delivers a stream-first exit only after attach, with no synthetic exit from its reply', async () => {
    const { channel, request, sink, stream } = setup()
    const reply = Promise.withResolvers<ProviderRelayAttachResult>()
    request.mockReturnValueOnce(reply.promise)
    const timeline: string[] = []
    sink.line.mockImplementation(() => timeline.push('line'))
    sink.ackWanted.mockImplementation(() => timeline.push('ack wanted'))
    sink.exit.mockImplementation(() => timeline.push('exit'))
    const attaching = channel.attach('r', 0).then(() => timeline.push('attached'))
    const exit = { code: 0, signal: null }
    stream('relayData', { seq: 1, line: 'done' })
    stream('relayAckWanted', { seq: 1 })
    stream('relayExit', exit)
    expect(timeline).toEqual(['line', 'ack wanted'])

    reply.resolve({ ...emptyReplay, replayThroughSeq: 1, exit })
    await attaching
    expect(timeline).toEqual(['line', 'ack wanted', 'attached', 'exit'])
    expect(sink.ackWanted).toHaveBeenCalledWith(1)
    expect(sink.exit).toHaveBeenCalledExactlyOnceWith(exit)
  })

  it.each([
    { knownReleasedThrough: 7, truncatedThrough: undefined },
    { knownReleasedThrough: 0, truncatedThrough: 7 }
  ])('does not wait for released output (%j) or replace the wire cursor', async (floor) => {
    const { channel, request, sink } = setup()
    const result = {
      ...emptyReplay,
      replayThroughSeq: 7,
      ...(floor.truncatedThrough === undefined ? {} : { truncatedThrough: floor.truncatedThrough })
    }
    request.mockResolvedValueOnce(result)
    await expect(channel.attach('r', 0, floor.knownReleasedThrough)).resolves.toEqual(result)
    expect(request.mock.calls.map(([type, payload]) => [type, payload])).toEqual([
      ['relayAttach', { relayId: 'r', fromSeq: 0 }]
    ])
    expect(sink.line).not.toHaveBeenCalled()
  })

  it('rejects an in-flight attach and invalidates every sink when the stream drops', async () => {
    const { channel, request, sink, stream, drop } = setup()
    const reply = Promise.withResolvers<ProviderRelayAttachResult>()
    request.mockReturnValueOnce(reply.promise)
    const otherSink = { ...sink, disconnected: vi.fn() }
    channel.bind('other', otherSink)
    const attaching = expect(channel.attach('r', 0)).rejects.toBeInstanceOf(
      DaemonConnectionLostError
    )
    stream('relayData', { seq: 1, line: 'old-', more: true })
    drop()
    reply.resolve({ ...emptyReplay, replayThroughSeq: 1 })
    stream('relayData', { seq: 1, line: 'stale' })
    await attaching
    expect(sink.line).not.toHaveBeenCalled()
    expect(sink.exit).not.toHaveBeenCalled()
    expect(sink.disconnected).toHaveBeenCalledOnce()
    expect(otherSink.disconnected).toHaveBeenCalledOnce()
    await expect(channel.list()).rejects.toBeInstanceOf(DaemonConnectionLostError)

    const rebound = setup()
    const reattaching = rebound.channel.attach('r', 0)
    rebound.stream('relayData', { seq: 1, line: 'fresh' })
    await reattaching
    expect(rebound.sink.line).toHaveBeenCalledExactlyOnceWith('relayData', 1, 'fresh')
  })

  it('does not let a stale unbind release another sink or route old frames after detach', async () => {
    const { channel, sink, stream, unbind } = setup()
    unbind()
    const replacement = { ...sink, line: vi.fn() }
    channel.bind('r', replacement)
    unbind()
    await channel.attach('r', 0)
    stream('relayData', { seq: 1, line: 'attached' })
    await channel.detach('r')
    channel.bind('r', sink)
    await expect(channel.attach('r', 1)).rejects.toThrow(/new channel/)
    stream('relayData', { seq: 2, line: 'from the old attachment' })
    expect(replacement.line).toHaveBeenCalledExactlyOnceWith('relayData', 1, 'attached')
    expect(sink.line).not.toHaveBeenCalled()
  })
})

describe('ProviderRelayChannel writes', () => {
  it('holds later writes until each chunk has settled and does not split a surrogate pair', async () => {
    const { channel, request } = setup()
    await channel.attach('r', 0)
    const firstChunk = Promise.withResolvers<object>()
    request.mockReturnValueOnce(firstChunk.promise)
    const prefix = 'a'.repeat(RELAY_WRITE_CHUNK_CHARS - 1)
    const wideWrite = channel.write('r', `${prefix}😀\n`)
    const nextWrite = channel.write('r', 'later\n')
    await Promise.resolve()
    const initial = sentChunks(request.mock.calls)
    expect(initial.map((chunk) => chunk.length)).toEqual([prefix.length])
    firstChunk.resolve({})
    await Promise.all([wideWrite, nextWrite])
    const [first, ...rest] = sentChunks(request.mock.calls)
    expect(first === prefix).toBe(true)
    expect(rest).toEqual(['😀\n', 'later\n'])
  })

  it('rejects an over-budget write before sending any of it', async () => {
    const { channel, request } = setup()
    await channel.attach('r', 0)
    await expect(channel.write('r', 'a'.repeat(32 * 1024 * 1024 + 1))).rejects.toThrow(
      /queue is full/
    )
    await channel.write('r', 'fits\n')
    expect(sentChunks(request.mock.calls)).toEqual(['fits\n'])
  })

  it('rejects excess queued writes without dropping or reordering writes already accepted', async () => {
    const { channel, request } = setup()
    await channel.attach('r', 0)
    const first = Promise.withResolvers<object>()
    request.mockReturnValueOnce(first.promise)
    const lines = Array.from({ length: 64 }, (_, index) => `${index}\n`)
    const pending = lines.map((line) => channel.write('r', line))
    await expect(channel.write('r', 'overflow\n')).rejects.toThrow(/queue is full/)
    first.resolve({})
    await Promise.all(pending)
    expect(sentChunks(request.mock.calls)).toEqual(lines)
  })

  it('surfaces a refused chunk and does not append queued input to a partially written record', async () => {
    const { channel, request } = setup()
    await channel.attach('r', 0)
    const refused = new DaemonProtocolError('Relay input is full')
    request.mockResolvedValueOnce({}).mockRejectedValueOnce(refused)
    const writing = channel.write('r', `${'a'.repeat(RELAY_WRITE_CHUNK_CHARS)}tail`)
    const queued = channel.write('r', 'next\n')
    await Promise.all([
      expect(writing).rejects.toBe(refused),
      expect(queued).rejects.toMatchObject({ cause: refused })
    ])
    await expect(channel.write('r', 'try again\n')).rejects.toMatchObject({ cause: refused })
    expect(sentChunks(request.mock.calls).map((chunk) => chunk.length)).toEqual([
      RELAY_WRITE_CHUNK_CHARS,
      4
    ])
  })
})
