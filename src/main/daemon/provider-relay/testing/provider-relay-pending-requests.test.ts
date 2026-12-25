import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderProcessExit } from '../../../provider-process/managed-provider-process'
import { isProviderRelayEvent } from '../../../provider-relay/provider-relay-subscription'
import { createNdjsonParser } from '../../ndjson'
import { ProviderRelay } from '../provider-relay'
import { ProviderRelayPendingRequests } from '../provider-relay-pending-requests'

function fakeManaged() {
  const stdout = new PassThrough()
  const stdin = new PassThrough()
  let onExit: (exit: ProviderProcessExit) => void = () => {}
  const managed = {
    child: { stdout, stdin, stderr: new PassThrough() },
    onExit: (listener: typeof onExit) => {
      onExit = listener
    },
    stderrTail: () => '',
    close: async () => ({ root: 'exited' as const, tree: null })
  }
  return {
    managed,
    stdout,
    stdin,
    exit: () => onExit({ code: 0, signal: null, processless: false })
  }
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('provider relay pending requests', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'relay-pending-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('keeps the relay and its tail until the exited supervisor’s provider group is gone', async () => {
    const { managed, stdout, exit } = fakeManaged()
    const sweep = Promise.withResolvers<void>()
    let groupGone = false
    const relay = new ProviderRelay({
      relayId: 'r-group',
      chatKey: 'chat',
      exclusiveSessionId: 'session-1',
      managed,
      exitProof: { groupSwept: sweep.promise, groupGone: () => groupGone },
      spoolPath: join(dir, 'r-group.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    const socket = new PassThrough()
    const frames: unknown[] = []
    const parser = createNdjsonParser((frame) => frames.push(frame))
    socket.setEncoding('utf8').on('data', (chunk: string) => parser.feed(chunk))
    try {
      relay.markSpawned(123)
      await relay.attach('app', { socket }, 0)
      exit()
      stdout.end('final output\n')
      await tick()
      await relay.close()
      expect(relay.info()).toMatchObject({ pid: 123, exit: null, nextSeq: 2 })
      expect(relay.blocksNewProvider('session-1')).toBe(true)
      expect(frames).toEqual([
        {
          type: 'event',
          event: 'relayData',
          sessionId: 'r-group',
          payload: { seq: 1, line: 'final output' }
        }
      ])
      groupGone = true
      sweep.resolve()
      await tick()
      expect(relay.info().exit).toEqual({ code: 0, signal: null })
      expect(relay.blocksNewProvider('session-1')).toBe(false)
      expect(frames[1]).toEqual({
        type: 'event',
        event: 'relayExit',
        sessionId: 'r-group',
        payload: { code: 0, signal: null }
      })
      await relay.close()
      expect(frames).toHaveLength(2)
    } finally {
      await relay.dispose()
    }
  })

  it('keeps an unanswered agent request through a spool ack and reattach, until the client answers it', async () => {
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-1',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-1.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    const stream = { socket: new PassThrough() }
    await relay.attach('app-1', stream, 0)
    relay.write('{"id":41,"method":"turn/start","params":{}}\n')
    stdout.write('{"method":"item/started","params":{"item":{"id":"i1"}}}\n')
    stdout.write(
      '{"id":0,"method":"item/commandExecution/requestApproval","params":{"itemId":"i1"}}\n'
    )
    stdout.write(
      '{"type":"control_request","request_id":"perm-1","request":{"subtype":"can_use_tool"}}\n'
    )
    await tick()
    relay.ack(3)
    await relay.detach()

    const reattached = await relay.attach('app-2', stream, 3)
    expect(reattached.pending).toEqual([2, 3])
    expect(reattached.maxClientRequestId).toBe(41)

    stdout.write('{"method":"serverRequest/resolved","params":{"threadId":"t","requestId":0}}\n')
    await tick()
    expect(relay.info().pendingCount).toBe(1)
    relay.write(
      '{"type":"control_response","response":{"subtype":"success","request_id":"perm-1"}}\n'
    )
    await vi.waitFor(() => expect(relay.info().pendingCount).toBe(0))
    await relay.dispose()
  })

  it('retains the latest ACP prompt and tags only its actual response across replay', async () => {
    const { managed, stdout, exit } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-acp',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-acp.ndjson'),
      keepAcpPrompt: true,
      onSettled: () => {},
      onDetached: () => {}
    })
    const attach = (client: number, fromSeq: number, socket = new PassThrough()) =>
      relay.attach(`app-${client}`, { socket }, fromSeq)
    try {
      await attach(1, 0)
      relay.write('{"jsonrpc":"2.0","id":0,"method":"session/prompt","params":')
      relay.write('{}}\n{"jsonrpc":"2.0","id":41,"method":"session/list","params":{}}\n')
      const writableLength = vi
        .spyOn(managed.child.stdin, 'writableLength', 'get')
        .mockReturnValue(16 * 1024 * 1024)
      try {
        expect(() =>
          relay.write('{"jsonrpc":"2.0","id":99,"method":"session/prompt","params":{}}\n')
        ).toThrow('Relay input is full')
      } finally {
        writableLength.mockRestore()
      }
      stdout.write('{"jsonrpc":"2.0","id":0,"method":"session/request_permission","params":{}}\n')
      stdout.write('{"jsonrpc":"2.0","id":41,"result":{}}\n')
      stdout.write('{"jsonrpc":"2.0","id":"0","result":{}}\n')
      await tick()
      await relay.detach()

      const awaiting = await attach(2, 3)
      expect(awaiting.acpPrompt).toEqual({ requestId: 0 })
      expect(awaiting.maxClientRequestId).toBe(41)
      expect(awaiting.pending).toEqual([1])
      relay.write('{"jsonrpc":"2.0","id":0,"result":null}\n')
      const result = '{"jsonrpc":"2.0","id":0,"result":{"stopReason":"end_turn"}}'
      stdout.write(`${result}\n${result}\n`)
      await tick()
      relay.ack(5)
      await relay.detach()

      const answered = await attach(3, 5)
      expect(answered.acpPrompt).toEqual({ requestId: 0, responseSeq: 4 })
      relay.write('{"jsonrpc":"2.0","id":42,"method":"session/prompt","params":{}}\n')
      stdout.write(`${result}\n`)
      await tick()
      await relay.detach()
      const nextPrompt = await attach(4, 6)
      expect(nextPrompt.acpPrompt).toEqual({ requestId: 42 })
      expect(nextPrompt.maxClientRequestId).toBe(42)
      await relay.detach()

      const error = `{"error":{"code":-32603,"message":"${'x'.repeat(5000)}"},"id":42,"jsonrpc":"2.0"}`
      exit()
      stdout.write(`${error}\n`)
      await tick()
      const replaySocket = new PassThrough()
      const replayLines: unknown[] = []
      const parser = createNdjsonParser((frame) => replayLines.push(frame))
      replaySocket.setEncoding('utf8').on('data', (chunk: string) => parser.feed(chunk))
      const replay = await attach(5, 6, replaySocket)
      expect(replay.acpPrompt).toEqual({ requestId: 42, responseSeq: 7 })
      expect(nextPrompt.acpPrompt).toEqual({ requestId: 42 })
      expect(replayLines).toEqual([
        {
          type: 'event',
          event: 'relayData',
          sessionId: 'r-acp',
          payload: { seq: 7, line: error }
        }
      ])
    } finally {
      await relay.dispose()
    }
  })

  it('keeps the ACP session’s initial and confirmed current options outside the acked spool', () => {
    const pending = new ProviderRelayPendingRequests(true)
    const write = (id: number, method: string, params: unknown) =>
      pending.observeClientData(`${JSON.stringify({ id, method, params })}\n`)
    const stdout = (seq: number, frame: unknown, live = true) =>
      pending.observeAgentLine({ seq, line: JSON.stringify(frame) }, live)
    const baseline = [{ id: 'model', currentValue: 'native-default' }]
    const current = [{ id: 'model', currentValue: 'temporary-pick' }]
    const update = (sessionId: string, configOptions: typeof baseline) => ({
      method: 'session/update',
      params: { sessionId, update: { sessionUpdate: 'config_option_update', configOptions } }
    })
    write(1, 'session/new', {})
    stdout(1, { id: 1, result: { sessionId: 'native', configOptions: baseline } })
    write(2, 'session/set_config_option', { sessionId: 'native' })
    stdout(2, { id: 2, result: { configOptions: current } })
    write(3, 'session/set_config_option', { sessionId: 'native' })
    stdout(3, { id: 3, error: { code: -32603 }, result: null })
    stdout(4, update('other-session', baseline))
    stdout(5, update('native', baseline), false)
    pending.clear()
    expect(pending.acpOptions).toEqual({
      sessionId: 'native',
      initial: { configOptions: baseline },
      config: { seq: 2, options: current }
    })
    stdout(6, update('native', baseline))
    expect(pending.acpOptions?.config).toEqual({ seq: 6, options: baseline })
  })

  it('matches a prompt result whose id follows the result object', () => {
    const pending = new ProviderRelayPendingRequests(true)
    pending.observeClientData('{"jsonrpc":"2.0","id":7,"method":"session/prompt","params":{}}\n')
    pending.observeAgentLine({
      seq: 4,
      line: '{"result":{"stopReason":"end_turn","_meta":{"id":12}},"id":7,"jsonrpc":"2.0"}'
    })
    expect(pending.acpPrompt).toEqual({ requestId: 7, responseSeq: 4 })
  })

  it('does not retain ACP prompt metadata on a relay without the launch opt-in', () => {
    const pending = new ProviderRelayPendingRequests()
    pending.observeClientData('{"jsonrpc":"2.0","id":1,"method":"session/prompt","params":{}}\n')
    pending.observeAgentLine({ seq: 1, line: '{"jsonrpc":"2.0","id":1,"result":{}}' })
    expect(pending.maxClientRequestId).toBe(1)
    expect(pending.acpPrompt).toBeUndefined()
  })

  it('classifies an answer at the app write limit and resumes after skipping an overlong line', () => {
    const pending = new ProviderRelayPendingRequests()
    pending.observeAgentLine({ seq: 1, line: '{"id":1,"method":"request","params":{}}' })
    pending.observeAgentLine({ seq: 2, line: '{"id":2,"method":"request","params":{}}' })
    const prefix = '{"id":1,"result":"'
    const ending = '"}\n'
    const body = 'x'.repeat(32 * 1024 * 1024 - prefix.length - ending.length)
    pending.observeClientData(prefix)
    pending.observeClientData(body)
    pending.releaseAnswered(pending.observeClientData(ending))
    expect(pending.records().map(({ seq }) => seq)).toEqual([2])

    pending.observeClientData('{"id":2,"result":"')
    pending.observeClientData(body)
    pending.releaseAnswered(pending.observeClientData(`xx${ending}`))
    expect(pending.records().map(({ seq }) => seq)).toEqual([2])
    pending.releaseAnswered(pending.observeClientData('{"id":2,"result":null}\n'))
    expect(pending.records()).toEqual([])
  })

  it('pauses an agent owed 256 answers, and still drains its tail once it exits', async () => {
    const { managed, stdout, exit } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-2',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-2.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    await relay.attach('app-1', { socket: new PassThrough() }, 0)
    for (let id = 0; id < 256; id++) {
      stdout.write(`{"id":${id},"method":"session/request_permission","params":{}}\n`)
    }
    await tick()
    expect(relay.info().pendingCount).toBe(256)
    expect(stdout.isPaused()).toBe(true)

    exit()
    expect(stdout.isPaused()).toBe(false)
    for (let id = 256; id < 600; id++) {
      stdout.write(`{"id":${id},"method":"session/request_permission","params":{}}\n`)
    }
    await tick()
    expect(stdout.isPaused()).toBe(false)
    await relay.dispose()
  })

  it('pauses the agent once a megabyte sits unacked, and resumes once acked', async () => {
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-3',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-3.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    await relay.attach('app-1', { socket: new PassThrough() }, 0)
    for (let i = 0; i < 1100; i++) {
      stdout.write(`${'x'.repeat(1000)}\n`)
    }
    await tick()
    expect(stdout.isPaused()).toBe(true)
    relay.ack(relay.info().nextSeq - 1)
    expect(stdout.isPaused()).toBe(false)
    await relay.dispose()
  })

  it('detects a held request whose line spilled to disk once it is stitched back', async () => {
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-4',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-4.ndjson'),
      lineSpillBytes: 1024,
      onSettled: () => {},
      onDetached: () => {}
    })
    await relay.attach('app-1', { socket: new PassThrough() }, 0)
    const request = `{"type":"control_request","request_id":"big","request":{"subtype":"can_use_tool","input":"${'y'.repeat(20_000)}"}}\n`
    for (let at = 0; at < request.length; at += 500) {
      stdout.write(request.slice(at, at + 500))
    }
    await vi.waitFor(() => expect(relay.info().pendingCount).toBe(1))
    expect(relay.info().nextSeq).toBe(2)
    await relay.dispose()
  })

  it('stops a superseded attach from sending once another client takes the relay over', async () => {
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-5',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-5.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    await relay.attach('app-0', { socket: new PassThrough() }, 0)
    const big = 'z'.repeat(3 * 1024 * 1024)
    stdout.write(`{"type":"control_request","request_id":"p","request":{"input":"${big}"}}\n`)
    await vi.waitFor(() => expect(relay.info().pendingCount).toBe(1))
    const slow = new PassThrough()
    Object.defineProperty(slow, 'writableNeedDrain', { value: true })
    let slowWrites = 0
    slow.on('data', () => slowWrites++)
    const first = relay.attach('app-1', { socket: slow }, 0).then(
      () => 'attached',
      (error: unknown) => String(error)
    )
    await vi.waitFor(() => expect(slowWrites).toBe(1))
    const fast = new PassThrough()
    let fastWrites = 0
    fast.on('data', () => fastWrites++)
    await relay.attach('app-2', { socket: fast }, 0)
    slow.emit('drain')
    expect(await first).toContain('superseded')
    expect(slowWrites).toBe(1)
    // 4 held-request pieces plus 4 replayed spool pieces, each once, then one ask to ack the 3 MiB it now holds.
    expect(fastWrites).toBe(9)
    await relay.dispose()
  })

  it('sends a line the agent prints during a takeover to the new client exactly once', async () => {
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-6',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-6.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    await relay.attach('app-0', { socket: new PassThrough() }, 0)
    stdout.write('{"id":7,"method":"session/request_permission","params":{}}\n')
    await vi.waitFor(() => expect(relay.info().pendingCount).toBe(1))
    const socket = new PassThrough()
    let needDrain = true
    Object.defineProperty(socket, 'writableNeedDrain', { get: () => needDrain })
    let received = ''
    socket.on('data', (chunk: Buffer) => {
      received += chunk.toString('utf8')
    })
    const attached = relay.attach('app-1', { socket }, 1)
    stdout.write('{"method":"note","params":{}}\n')
    await tick()
    needDrain = false
    socket.emit('drain')
    await attached
    const dataSeqs = received
      .split('\n')
      .filter((frame) => frame.includes('"relayData"'))
      .map((frame) => {
        const event: { payload?: { seq?: number } } = JSON.parse(frame)
        return event.payload?.seq
      })
    expect(dataSeqs).toEqual([2])
    await relay.dispose()
  })

  it('lists a request the agent makes during the replay, unless it was cancelled meanwhile', async () => {
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-7',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-7.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    const request = (id: string) =>
      `{"type":"control_request","request_id":"${id}","request":{"subtype":"can_use_tool"}}\n`
    try {
      await relay.attach('app-0', { socket: new PassThrough() }, 0)
      stdout.write(request('before'))
      await vi.waitFor(() => expect(relay.info().pendingCount).toBe(1))

      const socket = new PassThrough()
      let needDrain = true
      Object.defineProperty(socket, 'writableNeedDrain', { get: () => needDrain })
      const sent: { event: string; seq: number }[] = []
      const parser = createNdjsonParser((frame) => {
        if (isProviderRelayEvent(frame) && 'seq' in frame.payload) {
          sent.push({ event: frame.event, seq: frame.payload.seq })
        }
      })
      socket.setEncoding('utf8').on('data', (chunk: string) => parser.feed(chunk))
      const attached = relay.attach('app-1', { socket }, 0)
      // Lets the held request through; the replay then waits on the socket after its first line.
      socket.emit('drain')
      await vi.waitFor(() => expect(sent).toContainEqual({ event: 'relayData', seq: 1 }))

      stdout.write(request('during'))
      stdout.write(request('cancelled'))
      stdout.write('{"type":"control_cancel_request","request_id":"cancelled"}\n')
      await vi.waitFor(() => expect(relay.info().nextSeq).toBe(5))
      needDrain = false
      socket.emit('drain')

      expect(await attached).toMatchObject({ replayThroughSeq: 4, pending: [1, 2] })
      await tick()
      expect(sent.filter(({ event }) => event === 'relayPending').map(({ seq }) => seq)).toEqual([
        1, 2
      ])
    } finally {
      await relay.dispose()
    }
  })
})
