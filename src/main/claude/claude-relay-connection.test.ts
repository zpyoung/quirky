import { expect, it, vi } from 'vitest'
import { DaemonClient } from '../daemon/client'
import type {
  ProviderRelayAttachResult,
  ProviderRelayDataEvent
} from '../daemon/daemon-provider-relay-protocol'
import { ProviderRelayChannel } from '../provider-relay/provider-relay-channel'
import { openKeptClaudeRelayConnection } from './claude-relay-connection'

function setup() {
  const client = new DaemonClient({ socketPath: 'unused', tokenPath: 'unused' })
  let events: ((frame: unknown) => void) | undefined
  vi.spyOn(client, 'onEvent').mockImplementation((listener) => {
    events = listener
    return () => {
      events = undefined
    }
  })
  vi.spyOn(client, 'onDisconnected').mockReturnValue(() => {})
  vi.spyOn(client, 'disconnect').mockImplementation(() => {})
  const request = vi.spyOn(client, 'request').mockResolvedValue({})
  const channel = new ProviderRelayChannel(client, 52, 'test-start', true)
  return {
    placement: { channel, relayId: 'claude', pid: 123, reattaching: true, fromSeq: 0 },
    request,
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
