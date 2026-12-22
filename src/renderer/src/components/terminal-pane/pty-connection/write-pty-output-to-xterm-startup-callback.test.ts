import { describe, expect, it, vi } from 'vitest'
import { bindWritePtyOutputToXterm } from './write-pty-output-to-xterm'
import { createTerminalInputEchoDelay } from './terminal-input-echo-delay'

const writeTerminalOutput = vi.hoisted(() => vi.fn())

vi.mock('@/lib/pane-manager/pane-terminal-output-scheduler', () => ({
  writeTerminalOutput
}))

vi.mock('@/lib/pane-manager/terminal-delivery-credit', () => ({
  takeCurrentTerminalDeliveryCredit: vi.fn(() => undefined)
}))

function createSession(startupOnParsed: () => void) {
  const terminal = {}
  return {
    kittyKeyboardModes: { scan: vi.fn() },
    resetHiddenOutputRestoreIfPtyChanged: vi.fn(),
    transport: { getPtyId: vi.fn(() => 'pty-1') },
    canUseHiddenOutputSnapshot: vi.fn(() => false),
    shouldSnapshotHiddenCodexOutput: false,
    inputEchoDelay: createTerminalInputEchoDelay(),
    scheduleForegroundGridDriftCheck: vi.fn(),
    shouldForceForegroundRenderRefresh: vi.fn(() => false),
    isLatencySensitiveForegroundOutput: vi.fn(() => false),
    shouldRefreshForegroundSynchronously: false,
    beforeTerminalOutputWrite: undefined,
    markHiddenOutputRestoreNeeded: vi.fn(),
    startupTiming: {
      firstWrite: vi.fn(() => ({ beforeWrite: vi.fn(), onParsed: startupOnParsed }))
    },
    writePtyOutputToXterm: vi.fn(),
    pane: { terminal }
  }
}

describe('bindWritePtyOutputToXterm startup callbacks', () => {
  it('forwards the startup timing parsed callback to the scheduler', () => {
    const startupOnParsed = vi.fn()
    const session = createSession(startupOnParsed)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture supplies exactly the fields read by this isolated binding test.
    bindWritePtyOutputToXterm(session as never)

    session.writePtyOutputToXterm?.('frame', true, { liveStartupBatch: true })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scheduler mock receives the binding's documented options object.
    const options = writeTerminalOutput.mock.calls[0]?.[2] as {
      onParsed?: () => void
    }
    options.onParsed?.()

    expect(startupOnParsed).toHaveBeenCalledOnce()
  })
})
