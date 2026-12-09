import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as OutputScheduler from '@/lib/pane-manager/pane-terminal-output-scheduler'
import {
  announceMainDrop,
  connectVisiblePane,
  installHiddenRestoreFloodSuiteHooks,
  PTY_ID,
  type PaneDrive
} from './pty-connection-test-hidden-restore-flood'

vi.mock('@/lib/pane-manager/pane-inline-images', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  terminalHasStoredInlineImages: () => true
}))

let scheduler: typeof OutputScheduler

function setVisible(drive: PaneDrive, visible: boolean): void {
  drive.setVisible(visible)
  drive.disposable.syncProcessTracking()
}

describe('hidden inline graphics', () => {
  installHiddenRestoreFloodSuiteHooks(true)
  beforeEach(async () => {
    // the shared driver resets modules, so use the scheduler backing the current pane
    scheduler = await import('@/lib/pane-manager/pane-terminal-output-scheduler')
  })

  it('continues the mounted pane through hide and reveal without a screen replacement', async () => {
    const drive = await connectVisiblePane()
    try {
      vi.mocked(window.api.pty.getMainBufferSnapshot).mockClear()
      setVisible(drive, false)
      expect(window.api.pty.setHiddenRendererPty).toHaveBeenLastCalledWith(PTY_ID, true, true, true)

      drive.deliver('hidden', 6, { background: true })
      scheduler.flushTerminalOutput(drive.pane.terminal)
      setVisible(drive, true)
      drive.deliver('shown', 11)
      scheduler.flushTerminalOutput(drive.pane.terminal)

      expect(drive.writtenChunks().join('')).toContain('hiddenshown')
      expect(window.api.pty.getMainBufferSnapshot).not.toHaveBeenCalled()
    } finally {
      drive.disposable.dispose()
    }
  })

  it('recovers renderer-owned queries from a main drop and in-flight bytes', async () => {
    const drive = await connectVisiblePane()
    try {
      setVisible(drive, false)
      await announceMainDrop(10, undefined, 'pending-cap')
      drive.deliver('\x1b[6n', undefined, { droppedOutput: true })
      drive.deliver('before query\x1b[', 24, { background: true })
      drive.deliver('6n', 26, { background: true })

      expect(drive.transport.sendInputImmediate.mock.calls).toEqual([['\x1b[1;1R'], ['\x1b[1;1R']])
      expect(window.api.pty.setHiddenRendererPty).toHaveBeenLastCalledWith(PTY_ID, true)
      expect(drive.writtenChunks().join('')).not.toContain('before query')
    } finally {
      drive.disposable.dispose()
    }
  })

  it('stops bypassing the gate when the renderer output queue overflows', async () => {
    const drive = await connectVisiblePane()
    try {
      setVisible(drive, false)
      const burst = `${'x'.repeat(scheduler.getTerminalOutputMaxQueueChars())}\x1b[6n`
      drive.deliver(burst, burst.length, { background: true })

      expect(drive.transport.sendInputImmediate.mock.calls).toEqual([['\x1b[1;1R']])
      expect(window.api.pty.setHiddenRendererPty).toHaveBeenLastCalledWith(PTY_ID, true)
    } finally {
      drive.disposable.dispose()
    }
  })

  it('gives a released slot only to a pane starting a new hide', async () => {
    const drives: PaneDrive[] = []
    try {
      const first = await connectVisiblePane()
      drives.push(first)
      const second = await connectVisiblePane('image-pty-2')
      drives.push(second)
      const third = await connectVisiblePane('image-pty-3')
      drives.push(third)
      for (const drive of drives) {
        setVisible(drive, false)
      }
      expect(window.api.pty.setHiddenRendererPty).toHaveBeenCalledWith(
        'image-pty-2',
        true,
        true,
        true
      )
      expect(window.api.pty.setHiddenRendererPty).toHaveBeenLastCalledWith(
        'image-pty-3',
        true,
        true
      )

      setVisible(first, true)
      setVisible(third, false)
      expect(window.api.pty.setHiddenRendererPty).not.toHaveBeenCalledWith(
        'image-pty-3',
        true,
        true,
        true
      )
      setVisible(third, true)
      setVisible(third, false)
      expect(window.api.pty.setHiddenRendererPty).toHaveBeenLastCalledWith(
        'image-pty-3',
        true,
        true,
        true
      )
    } finally {
      for (const drive of drives) {
        drive.disposable.dispose()
      }
    }
  })
})
