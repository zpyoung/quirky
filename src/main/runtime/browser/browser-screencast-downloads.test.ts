import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { BrowserScreencastDownloadResult } from '../../../shared/runtime-browser-contracts'
import { claimBrowserDownloadCopy } from '../../browser/browser-download-copy-offers'
import { watchScreencastDownloads } from './browser-screencast-downloads'

const mock = vi.hoisted(() => ({ watchDownloads: vi.fn() }))
vi.mock('../../browser/browser-manager', () => ({ browserManager: mock }))

describe('screencast download offers', () => {
  it('adds an owner-bound offer without changing notices for older viewers or remote destinations', async () => {
    const events = new EventEmitter()
    mock.watchDownloads.mockImplementation(
      (pageId: string, emit: (event: BrowserScreencastDownloadResult) => void) => {
        events.on(pageId, emit)
        return () => events.off(pageId, emit)
      }
    )
    const older = vi.fn<(event: BrowserScreencastDownloadResult) => void>()
    const desktop = vi.fn<(event: BrowserScreencastDownloadResult) => void>()
    const stopOlder = watchScreencastDownloads('page', older, undefined)
    const stopDesktop = watchScreencastDownloads('page', desktop, 'desktop')
    const root = await mkdtemp(join(tmpdir(), 'quirky-download-offer-'))
    const savePath = join(root, 'report.pdf')
    try {
      await writeFile(savePath, 'report')
      const completed: BrowserScreencastDownloadResult = {
        type: 'downloadFinished',
        download: { status: 'completed', downloadId: 'report', savePath, error: null }
      }
      const remote: BrowserScreencastDownloadResult = {
        ...completed,
        download: {
          ...completed.download,
          downloadId: 'remote-report',
          remoteDestination: { hostLabel: 'Workspace server', workspaceRelativePath: 'report.pdf' }
        }
      }
      events.emit('page', remote)
      expect(older).toHaveBeenLastCalledWith(remote)
      expect(desktop).toHaveBeenLastCalledWith(remote)
      events.emit('page', completed)
      expect(older).toHaveBeenLastCalledWith(completed)
      await expect
        .poll(() => desktop.mock.calls.at(-1)?.[0])
        .toMatchObject({
          ...completed,
          copyId: expect.any(String)
        })
      const event = desktop.mock.calls.at(-1)?.[0]
      if (event?.type !== 'downloadFinished' || !event.copyId) {
        throw new Error('No download copy was offered')
      }
      await expect(claimBrowserDownloadCopy('other-viewer', event.copyId)).rejects.toThrow(
        'no longer available'
      )
      const source = await claimBrowserDownloadCopy('desktop', event.copyId)
      try {
        await expect(source.handle.readFile('utf8')).resolves.toBe('report')
      } finally {
        await source.handle.close()
      }
    } finally {
      stopDesktop()
      stopOlder()
      await rm(root, { recursive: true, force: true })
    }
  })
})
