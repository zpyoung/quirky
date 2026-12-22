import { describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc-client'
import { PROGRAM_STATUS_QUERY_REPLY } from '../../../src/shared/program-status/protocol'
import { sendMobileTerminalQueryReply } from './mobile-terminal-query-reply'

function createClient() {
  return {
    sendRequest: vi.fn().mockResolvedValue({
      id: '1',
      ok: true,
      result: { send: { accepted: true, bytesWritten: 6 } },
      _meta: { runtimeId: 'runtime-1' }
    })
  } as unknown as Pick<RpcClient, 'sendRequest'>
}

/** A reply from a subscribed, connected terminal on a capable host, with one thing changed. */
async function send(overrides: Partial<Parameters<typeof sendMobileTerminalQueryReply>[0]> = {}) {
  const client = createClient()
  const sent = await sendMobileTerminalQueryReply({
    bytes: '\x1b[3;4R',
    client,
    clientId: 'mobile-1',
    connected: true,
    handle: 'terminal-1',
    hostSupportsQueryReplyInput: true,
    hostSupportsProgramStatus: true,
    subscribedTerminals: new Set(['terminal-1']),
    ...overrides
  })
  return { client, sent }
}

async function expectNothingSent(overrides: Parameters<typeof send>[0]) {
  const { client, sent } = await send(overrides)
  expect(sent).toBe(false)
  expect(client.sendRequest).not.toHaveBeenCalled()
}

describe('sendMobileTerminalQueryReply', () => {
  it('sends a subscribed terminal reply immediately with additive RPC metadata', async () => {
    const { client, sent } = await send()

    expect(sent).toBe(true)
    expect(client.sendRequest).toHaveBeenCalledWith('terminal.send', {
      terminal: 'terminal-1',
      text: '\x1b[3;4R',
      enter: false,
      inputKind: 'query-reply',
      client: { id: 'mobile-1', type: 'mobile' }
    })
  })

  it.each([
    ['disconnected', false, new Set(['terminal-1']), '\x1b[3;4R', 'terminal-1'],
    ['unsubscribed', true, new Set<string>(), '\x1b[3;4R', 'terminal-1'],
    ['stale handle', true, new Set(['terminal-2']), '\x1b[3;4R', 'terminal-1'],
    ['ordinary input', true, new Set(['terminal-1']), 'a', 'terminal-1']
  ])('does not send %s data', async (_case, connected, subscribedTerminals, bytes, handle) => {
    await expectNothingSent({ connected, subscribedTerminals, bytes, handle })
  })

  // Hosts without terminal.query-reply-input.v1 strip inputKind and would treat the reply as
  // floor-taking shell input.
  it('does not send to a host that has not advertised query-reply input support', async () => {
    await expectNothingSent({ hostSupportsQueryReplyInput: false })
  })

  it('does not answer program status for a host that cannot read its reports', async () => {
    await expectNothingSent({
      bytes: PROGRAM_STATUS_QUERY_REPLY,
      hostSupportsProgramStatus: false
    })
  })
})
