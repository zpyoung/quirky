import { describe, expect, it, vi } from 'vitest'
import { createDeferred, flushAsyncTicks, renderHeadlessBuffer } from './pty-connection-test-async'
import {
  connectDrive,
  installHiddenRestoreFloodSuiteHooks,
  OVERFLOW_CHUNK
} from './pty-connection-test-hidden-restore-flood'

const { safeFitAndThen } = vi.hoisted(() => ({ safeFitAndThen: vi.fn() }))
vi.mock('@/lib/pane-manager/pane-tree-ops', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  safeFitAndThen
}))

describe('hidden-output restore interrupted during the fit', () => {
  installHiddenRestoreFloodSuiteHooks()

  it('repaints overflowed live output when the deadline interrupts an answered snapshot', async () => {
    const fit = createDeferred<boolean>()
    safeFitAndThen.mockReturnValue({ completion: Promise.resolve(true), cancel: vi.fn() })

    const getSnapshot = vi.mocked(window.api.pty.getMainBufferSnapshot)
    const hidden = 'hidden-before-flood\r\n'
    const done = 'HIDDEN_FLOOD_DONE\r\n'
    getSnapshot
      .mockResolvedValueOnce({ data: hidden, cols: 120, rows: 40, seq: hidden.length })
      .mockResolvedValue({
        data: done,
        cols: 120,
        rows: 40,
        seq: hidden.length + OVERFLOW_CHUNK.length
      })
    const drive = await connectDrive({
      deps: { isVisibleRef: { current: false }, startup: { command: 'codex' } }
    })
    safeFitAndThen.mockClear()
    safeFitAndThen.mockReturnValueOnce({
      completion: fit.promise,
      cancel: vi.fn(() => fit.resolve(false))
    })
    vi.useFakeTimers()
    drive.deliver(hidden, hidden.length)
    drive.setVisible(true)
    drive.deliver('v', hidden.length + 1)
    await flushAsyncTicks(30)
    expect(safeFitAndThen).toHaveBeenCalledTimes(1)
    drive.deliver(OVERFLOW_CHUNK, hidden.length + OVERFLOW_CHUNK.length)
    await vi.advanceTimersByTimeAsync(750)
    fit.resolve(true)
    await flushAsyncTicks(30)
    await vi.advanceTimersByTimeAsync(2_000)
    await flushAsyncTicks(30)
    const output = drive.written()
    expect(output).toContain(done)
    expect(output).not.toContain('main recovery was unavailable')
    expect(getSnapshot).toHaveBeenCalledTimes(2)
    drive.disposable.dispose()
    vi.useRealTimers()
    expect(await renderHeadlessBuffer([output])).toEqual(await renderHeadlessBuffer([done]))
  })
})
