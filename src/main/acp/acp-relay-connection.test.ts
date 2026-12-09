import { expect, it, vi } from 'vitest'
import { DaemonClient } from '../daemon/client'
import type { ProviderRelayAttachResult } from '../daemon/daemon-provider-relay-protocol'
import { ProviderRelayChannel } from '../provider-relay/provider-relay-channel'
import { AcpRelayConnection } from './acp-relay-connection'

it('settles the original prompt, then writes a new prompt on the same ACP relay', async () => {
  const client = new DaemonClient({ socketPath: 'unused', tokenPath: 'unused' })
  let stream: ((event: unknown) => void) | undefined
  vi.spyOn(client, 'onEvent').mockImplementation((receive) => {
    stream = receive
    return () => {
      stream = undefined
    }
  })
  vi.spyOn(client, 'onDisconnected').mockReturnValue(() => {})
  vi.spyOn(client, 'disconnect').mockImplementation(() => {})
  const line = (event: 'relayData' | 'relayInitialize', seq: number, frame: unknown) =>
    stream?.({
      type: 'event',
      event,
      sessionId: 'relay',
      payload: { seq, line: JSON.stringify(frame) }
    })
  const sent: unknown[] = []
  vi.spyOn(client, 'request').mockImplementation(async (type, payload) => {
    if (type === 'relayAttach') {
      line('relayInitialize', 0, { jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } })
      return {
        replayThroughSeq: 0,
        pending: [],
        maxClientRequestId: 4,
        initializeResultSent: true,
        stderrTail: '',
        exit: null,
        acpPrompt: { requestId: 3 }
      } satisfies ProviderRelayAttachResult
    }
    if (
      type === 'relayWrite' &&
      payload &&
      typeof payload === 'object' &&
      'data' in payload &&
      typeof payload.data === 'string'
    ) {
      sent.push(JSON.parse(payload.data))
    }
    return {}
  })
  const channel = new ProviderRelayChannel(client, 52, 'daemon-start', true, true)
  const connection = new AcpRelayConnection(
    {
      channel,
      relayId: 'relay',
      pid: 42,
      reattaching: true,
      fromSeq: 0
    },
    {},
    'original-session'
  )
  try {
    await connection.spawned
    await connection.initialize()
    await connection.start({ cwd: '/work', mcpServers: [], sessionId: 'original-session' })
    await connection.relay.releaseReplay()
    expect(sent).toEqual([])
    line('relayData', 1, { jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } })
    await expect(connection.keptPrompt).resolves.toEqual({ stopReason: 'end_turn' })

    const prompt = [{ type: 'text', text: 'Fresh turn' }] as const
    const response = connection.prompt([...prompt])
    await vi.waitFor(() =>
      expect(sent).toEqual([
        {
          jsonrpc: '2.0',
          id: 5,
          method: 'session/prompt',
          params: { sessionId: 'original-session', prompt }
        }
      ])
    )
    line('relayData', 2, { jsonrpc: '2.0', id: 5, result: { stopReason: 'end_turn' } })
    await expect(response).resolves.toEqual({ stopReason: 'end_turn' })
    expect(connection.exited).toBe(false)
  } finally {
    connection.relay.release()
  }
})
