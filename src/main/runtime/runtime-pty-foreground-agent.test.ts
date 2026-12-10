import { describe, expect, it, vi } from 'vitest'
import { RuntimePtyForegroundAgent } from './runtime-pty-foreground-agent'
import type { RuntimePtyController } from './runtime-pty-controller-contract'
import type { RuntimePtyWorktreeRecord } from './runtime-terminal-state-records'

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => (resolve = done))
  return { promise, resolve }
}

function pane(opts: { foregroundNames: string[]; scan: () => Promise<string | null> }) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RuntimePtyForegroundAgent reads only these fields of the record.
  const pty = {
    ptyId: 'pty-1',
    connected: true,
    launchAgent: null,
    foregroundAgent: null
  } as unknown as RuntimePtyWorktreeRecord
  const names = [...opts.foregroundNames]
  const read = vi.fn(async () => (names.length > 1 ? names.shift()! : names[0]!))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the foreground agent calls only these two controller methods.
  const controller = {
    getForegroundProcess: read,
    confirmForegroundProcess: vi.fn(opts.scan)
  } as unknown as RuntimePtyController
  const foreground = new RuntimePtyForegroundAgent({
    getController: () => controller,
    getPty: () => pty,
    touchSnapshot: () => {},
    finishDelayedSnapshot: () => {}
  })
  return { pty, foreground, read }
}

describe('RuntimePtyForegroundAgent', () => {
  // A reattached pane has no launch authority; native Claude's process name is its
  // versions/<semver> binary, and only a process scan reads `claude`.
  it('names a version-named native Claude as Claude', async () => {
    const { pty, foreground } = pane({ foregroundNames: ['2.1.330'], scan: async () => 'claude' })

    await expect(foreground.refresh('pty-1')).resolves.toBe(true)

    expect(pty.foregroundAgent).toBe('claude')
  })

  it('reloads for a title that arrived while a scan named Claude', async () => {
    const scanned = deferred<string | null>()
    const { pty, foreground, read } = pane({
      foregroundNames: ['2.1.330', 'zsh'],
      scan: () => scanned.promise
    })

    const refreshed = foreground.refresh('pty-1', 1)
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    void foreground.refresh('pty-1', 2)
    scanned.resolve('claude')

    await expect(refreshed).resolves.toBe(true)
    expect(read).toHaveBeenCalledTimes(2)
    expect(pty.foregroundAgent).toBeNull()
  })

  it('does not lend a completed native process scan to a disconnected PTY', async () => {
    const scanned = deferred<string | null>()
    const started = deferred<void>()
    const { pty, foreground } = pane({
      foregroundNames: ['2.1.330'],
      scan: () => {
        started.resolve(undefined)
        return scanned.promise
      }
    })

    const identified = foreground.identifyForeground('pty-1')
    await started.promise
    pty.connected = false
    scanned.resolve('claude')

    await expect(identified).resolves.toBeNull()
  })
})
