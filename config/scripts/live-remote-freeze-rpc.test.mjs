import { describe, expect, it } from 'vitest'
import { appendQuirkyRpcOutput, resolveQuirkyCliCommand } from './live-remote-freeze-rpc.mjs'

describe('live remote freeze RPC', () => {
  it('resolves the Quirky CLI for managed, dev, Linux, and default runtimes', () => {
    expect(resolveQuirkyCliCommand({ env: { QUIRKY_CLI_COMMAND: 'custom-quirky' } })).toBe(
      'custom-quirky'
    )
    expect(resolveQuirkyCliCommand({ env: { QUIRKY_DEV_REPO_ROOT: '/repo' } })).toBe('quirky-dev')
    expect(resolveQuirkyCliCommand({ env: {}, platform: 'linux' })).toBe('quirky-ide')
    expect(resolveQuirkyCliCommand({ env: {}, platform: 'darwin' })).toBe('quirky')
  })

  it('caps combined asynchronous output before retaining the overflow chunk', () => {
    const first = appendQuirkyRpcOutput('', '1234', 0, 5)
    expect(first).toEqual({ output: '1234', bytes: 4, exceeded: false })

    const overflow = appendQuirkyRpcOutput(first.output, '67', first.bytes, 5)
    expect(overflow).toEqual({ output: '1234', bytes: 6, exceeded: true })
  })
})
