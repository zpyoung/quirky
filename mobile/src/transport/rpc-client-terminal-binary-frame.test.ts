import { describe, expect, it, vi } from 'vitest'
import { handleTerminalBinaryFrame } from './rpc-client-terminal-binary-frame'
import { encodeTerminalStreamFrame, TerminalStreamOpcode } from './terminal-stream-protocol'

function encodeFrame(opcode: TerminalStreamOpcode, streamId: number, payload: unknown): Uint8Array {
  const body =
    typeof payload === 'string'
      ? new TextEncoder().encode(payload)
      : new TextEncoder().encode(JSON.stringify(payload))
  return encodeTerminalStreamFrame({
    opcode,
    streamId,
    seq: 1,
    payload: body
  })
}

describe('handleTerminalBinaryFrame', () => {
  it('routes terminal metadata frames to the stream listener', () => {
    const listener = vi.fn()

    handleTerminalBinaryFrame(
      encodeFrame(TerminalStreamOpcode.Metadata, 42, { cwd: '/repo/src' }),
      {
        terminalSnapshots: new Map(),
        getListener: (streamId) => (streamId === 42 ? listener : undefined)
      }
    )

    expect(listener).toHaveBeenCalledWith({ type: 'metadata', streamId: 42, cwd: '/repo/src' })
  })

  it('delivers host-rewritten output as ordinary terminal data', () => {
    const listener = vi.fn()
    const options = { terminalSnapshots: new Map(), getListener: () => listener }
    const data = '\x1b]133;D;137\x07\x1b[?1049l\x1b[?1000l\x1b[?25h'

    handleTerminalBinaryFrame(encodeFrame(TerminalStreamOpcode.OutputSpan, 42, '{'), options)
    handleTerminalBinaryFrame(
      encodeFrame(TerminalStreamOpcode.OutputSpan, 42, { data, rawLength: 12, transformed: true }),
      options
    )

    expect(listener.mock.calls).toEqual([[{ type: 'data', streamId: 42, chunk: data }]])
  })
})
