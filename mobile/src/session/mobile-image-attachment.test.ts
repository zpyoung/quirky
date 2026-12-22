import { describe, expect, it, vi } from 'vitest'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import { attachMobileImageToTerminal } from './mobile-image-attachment'

type Deps = Parameters<typeof attachMobileImageToTerminal>[1]

const sendReply = (accepted = true) => rpcOk({ send: { accepted } })

// The chunked start is unknown to this host, so the upload falls back to the single-frame save.
const singleFrame = (path: string, ...rest: RpcResponse[]) =>
  rpcTestClient([rpcFail('no', 'method_not_found'), rpcOk(path), ...rest])

function attach(
  client: ReturnType<typeof rpcTestClient>,
  base64: string | null,
  overrides: Partial<Deps> = {},
  source: Parameters<typeof attachMobileImageToTerminal>[0] = 'library'
) {
  return attachMobileImageToTerminal(source, {
    client,
    agent: 'claude',
    terminal: 'term-1',
    deviceToken: null,
    getConnectionId: async () => null,
    pickImage: vi.fn().mockResolvedValue(base64 === null ? null : { base64 }),
    ...overrides
  })
}

function paramsOf(client: ReturnType<typeof rpcTestClient>, method: string) {
  return client.sendRequest.mock.calls.find(([sent]) => sent === method)?.[1]
}

describe('attachMobileImageToTerminal', () => {
  it('keeps the captured OMP format while the picker is pending', async () => {
    const client = singleFrame('/tmp/my image.png', sendReply())
    let resolvePick!: (value: { base64: string }) => void
    const deps = {
      client,
      terminal: 'omp-term',
      agent: 'omp',
      deviceToken: null,
      getConnectionId: async () => null,
      pickImage: () =>
        new Promise<{ base64: string }>((resolve) => {
          resolvePick = resolve
        })
    }
    const pending = attachMobileImageToTerminal('library', deps)
    deps.agent = 'claude'
    deps.terminal = 'other-term'
    resolvePick({ base64: 'AAAA' })
    expect(await pending).toBe(true)
    expect(paramsOf(client, 'terminal.send')).toMatchObject({
      terminal: 'omp-term',
      text: '\x1b[200~@"/tmp/my image.png"\x1b[201~ ',
      enter: false
    })
  })

  it('uploads the picked image and pastes its bracketed path into the terminal', async () => {
    const client = singleFrame('/tmp/quirky-attach.png', sendReply())

    const sent = await attach(client, 'AAAA', {
      deviceToken: 'device-9',
      getConnectionId: async () => 'conn-7'
    })

    expect(sent).toBe(true)
    expect(paramsOf(client, 'terminal.send')).toEqual({
      terminal: 'term-1',
      // The trailing space keeps what the user types next from joining the path.
      text: '\x1b[200~/tmp/quirky-attach.png\x1b[201~ ',
      enter: false,
      client: { id: 'device-9', type: 'mobile' }
    })
  })

  it('passes the active worktree connectionId to the upload', async () => {
    const client = singleFrame('/tmp/x.png', sendReply())

    await attach(client, 'BBBB', { getConnectionId: async () => 'conn-ssh' }, 'files')

    expect(paramsOf(client, 'clipboard.saveImageAsTempFile')).toMatchObject({
      connectionId: 'conn-ssh'
    })
  })

  it('forwards the picked fileName when attaching from files', async () => {
    const client = rpcTestClient([
      rpcOk({ uploadId: 'upload-file-1' }),
      rpcOk({ received: 4 }),
      rpcOk('/tmp/quirky-paste-1/柴静-看见.txt'),
      sendReply()
    ])
    const pickImage = vi.fn().mockResolvedValue({ base64: 'BBBB', fileName: '柴静-看见.txt' })

    await expect(attach(client, 'BBBB', { pickImage }, 'files')).resolves.toBe(true)

    expect(paramsOf(client, 'clipboard.startImageUpload')).toMatchObject({
      fileName: '柴静-看见.txt'
    })
  })

  it('does nothing and returns false when the picker is cancelled', async () => {
    const client = rpcTestClient([])

    await expect(attach(client, null)).resolves.toBe(false)
    expect(client.sendRequest).not.toHaveBeenCalled()
  })

  it('omits the client field when there is no device token', async () => {
    const client = singleFrame('/tmp/y.png', sendReply())

    await attach(client, 'CCCC', { terminal: 'term-2' })

    expect(paramsOf(client, 'terminal.send')).not.toHaveProperty('client')
  })

  it('drops the image payload when the final pre-send check observes an input lease gap', async () => {
    const client = singleFrame('/tmp/pending.png')
    // The upload can outlive the stream subscription that enabled the composer.
    const beforeTerminalSend = vi.fn(async () => false)

    await expect(
      attach(client, 'DDDD', { terminal: 'term-pending', beforeTerminalSend })
    ).resolves.toBe(false)

    expect(beforeTerminalSend).toHaveBeenCalledWith('term-pending')
    expect(paramsOf(client, 'terminal.send')).toBeUndefined()
  })

  it('reports failure when the terminal rejects the uploaded image path', async () => {
    const client = singleFrame('/tmp/rejected.png', sendReply(false))

    await expect(attach(client, 'EEEE', { terminal: 'term-rejected' })).resolves.toBe(false)
  })
})
