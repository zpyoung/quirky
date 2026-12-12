import { EventEmitter } from 'node:events'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, relative } from 'node:path'
import type { WebContents } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserScreencastResult } from '../../shared/runtime-browser-contracts'
import { BROWSER_VIEWER_FILES_CLIENT_CAPABILITY } from '../../shared/browser-runtime-capabilities'
import { BROWSER_VIEWER_FILE_TRANSFER_TIMEOUT_MS } from '../../shared/browser-viewer-file-transfer'
import { BrowserClientUploadStaging } from './browser-client-upload-staging'
import { runWithActiveRpcCaller } from '../runtime/rpc/rpc-active-caller'
import { withFileChooserBlocked } from './guest-file-chooser'
import {
  addBrowserViewerFiles,
  beginBrowserViewerFiles,
  browserViewerFileChooser,
  finishBrowserViewerFiles,
  prepareBrowserViewerDrop,
  showBrowserViewerFileChooser,
  writeBrowserViewerFile
} from './browser-viewer-files'

const URL = 'https://upload.example.test/'

function guestFixture() {
  const sent: { method: string; params: Record<string, unknown> }[] = []
  let hit = 11
  const debug = Object.assign(new EventEmitter(), {
    isAttached: () => true,
    sendCommand: async (method: string, params: Record<string, unknown>) => {
      sent.push({ method, params })
      if (method === 'DOM.resolveNode') {
        return { object: { objectId: `input-${params.backendNodeId}` } }
      }
      if (method === 'DOM.getNodeForLocation') {
        return { backendNodeId: hit, frameId: 'main' }
      }
      return {}
    }
  })
  const events = Object.assign(new EventEmitter(), {
    id: 41,
    getURL: () => URL,
    isDestroyed: () => false,
    isCrashed: () => false,
    setIgnoreMenuShortcuts: () => {},
    debugger: debug
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements the guest and debugger methods the transfer calls.
  const guest = events as unknown as WebContents
  return {
    guest,
    sent,
    events,
    debug,
    changeHit: () => {
      hit++
    }
  }
}

describe('streamed browser file admission', () => {
  let root: string
  let release: () => void
  let staging: BrowserClientUploadStaging
  let fixture: ReturnType<typeof guestFixture>
  let events: BrowserScreencastResult[]

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'quirky-browser-viewer-files-'))
    staging = new BrowserClientUploadStaging(join(root, 'scratch'))
    fixture = guestFixture()
    events = []
    release = addBrowserViewerFiles({
      guest: fixture.guest,
      pageId: 'page-a',
      subscriptionId: 'subscriber-a',
      deviceId: 'desktop-a',
      emit: (event) => events.push(event),
      canTransferFiles: () => true,
      staging
    })
  })

  afterEach(async () => {
    vi.useRealTimers()
    release()
    await staging.releaseAll()
    await rm(root, { recursive: true, force: true })
  })

  function requestChooser(): string {
    const viewer = browserViewerFileChooser(fixture.guest, 'desktop-a')
    if (!viewer) {
      throw new Error('The desktop must be opted into the stream.')
    }
    showBrowserViewerFileChooser(viewer, {
      backendNodeId: 9,
      sessionId: undefined,
      multiple: false
    })
    const event = events.at(-1)
    if (event?.type !== 'fileChooser') {
      throw new Error('The desktop was not asked to choose a file.')
    }
    return event.request.requestId
  }

  async function stage(requestId: string): Promise<void> {
    await beginBrowserViewerFiles('desktop-a', {
      requestId,
      files: [{ filename: '../selected.txt', byteLength: 2 }]
    })
    await writeBrowserViewerFile('desktop-a', {
      requestId,
      fileIndex: 0,
      offset: 0,
      contentBase64: 'aGk='
    })
  }

  it('does not forward a picker from a phone or CLI sharing the viewer’s pairing', async () => {
    const open = () =>
      withFileChooserBlocked(
        fixture.guest,
        async () => {
          fixture.debug.emit('message', {}, 'Page.fileChooserOpened', { backendNodeId: 9 })
        },
        { agent: false }
      )
    const caller = { kind: 'paired-device', deviceId: 'desktop-a' } as const
    await expect(
      runWithActiveRpcCaller(caller, open, { clientKind: 'runtime' })
    ).rejects.toMatchObject({ code: 'browser_file_chooser_opened' })
    await expect(
      runWithActiveRpcCaller(caller, open, {
        clientKind: 'mobile',
        clientCapabilities: [BROWSER_VIEWER_FILES_CLIENT_CAPABILITY]
      })
    ).rejects.toMatchObject({ code: 'browser_file_chooser_opened' })
    expect(events).toEqual([])

    await runWithActiveRpcCaller(caller, open, {
      clientKind: 'runtime',
      clientCapabilities: [BROWSER_VIEWER_FILES_CLIENT_CAPABILITY]
    })
    expect(events.at(-1)).toMatchObject({ type: 'fileChooser', request: { multiple: false } })
  })

  it('sets only the chosen input from this desktop’s staged bytes and refuses replay', async () => {
    const requestId = requestChooser()
    await expect(
      beginBrowserViewerFiles('desktop-a', {
        requestId,
        files: [
          { filename: 'first.txt', byteLength: 1 },
          { filename: 'second.txt', byteLength: 1 }
        ]
      })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    await stage(requestId)
    await expect(
      finishBrowserViewerFiles('desktop-b', { requestId, accept: true })
    ).rejects.toMatchObject({ code: 'browser_tab_changed' })
    expect(fixture.sent.some(({ method }) => method === 'DOM.setFileInputFiles')).toBe(false)
    await finishBrowserViewerFiles('desktop-a', { requestId, accept: true })
    const command = fixture.sent.find(({ method }) => method === 'DOM.setFileInputFiles')
    expect(command?.params.objectId).toBe('input-9')
    const files = command?.params.files
    if (!Array.isArray(files) || typeof files[0] !== 'string') {
      throw new Error('The input did not receive a staged file.')
    }
    expect(basename(files[0])).toBe('selected.txt')
    expect(relative(root, files[0])).toMatch(/^scratch\//)
    expect(await readFile(files[0], 'utf8')).toBe('hi')
    await expect(
      finishBrowserViewerFiles('desktop-a', { requestId, accept: true })
    ).rejects.toMatchObject({ code: 'browser_tab_changed' })
  })

  it('refuses another desktop or an unknown request before staging any bytes', async () => {
    const requestId = requestChooser()
    const attempts = [
      { deviceId: 'desktop-b', requestId },
      { deviceId: 'desktop-a', requestId: 'unknown-request' }
    ]
    for (const attempt of attempts) {
      await expect(
        beginBrowserViewerFiles(attempt.deviceId, {
          requestId: attempt.requestId,
          files: [{ filename: 'selected.txt', byteLength: 2 }]
        })
      ).rejects.toMatchObject({ code: 'browser_tab_changed' })
      await expect(
        writeBrowserViewerFile(attempt.deviceId, {
          requestId: attempt.requestId,
          fileIndex: 0,
          offset: 0,
          contentBase64: 'aGk='
        })
      ).rejects.toMatchObject({ code: 'browser_tab_changed' })
    }
    expect(await readdir(join(root, 'scratch'), { recursive: true }).catch(() => [])).toEqual([])
    await stage(requestId)
  })

  it('retires a chooser on a same-URL reload before exposing staged files', async () => {
    const requestId = requestChooser()
    await stage(requestId)
    fixture.events.emit('did-start-navigation')
    expect(events.at(-1)).toEqual({ type: 'fileChooserClosed', requestId })
    await expect(
      finishBrowserViewerFiles('desktop-a', { requestId, accept: true })
    ).rejects.toMatchObject({ code: 'browser_tab_changed' })
    expect(fixture.sent.some(({ method }) => method === 'DOM.setFileInputFiles')).toBe(false)
  })

  it('refuses a drop after its target has moved while the bytes were staging', async () => {
    const { requestId } = await prepareBrowserViewerDrop('desktop-a', {
      subscriptionId: 'subscriber-a',
      page: 'page-a',
      expectUrl: URL,
      x: 10,
      y: 10
    })
    await stage(requestId)
    fixture.changeHit()
    await expect(
      finishBrowserViewerFiles('desktop-a', { requestId, accept: true })
    ).rejects.toMatchObject({ code: 'browser_element_not_interactable' })
    expect(fixture.sent.some(({ method }) => method === 'Input.dispatchDragEvent')).toBe(false)
  })

  it('refuses expired chooser receipts even if cleanup has not run yet', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const requestId = requestChooser()
    await stage(requestId)
    vi.setSystemTime(Date.now() + BROWSER_VIEWER_FILE_TRANSFER_TIMEOUT_MS)
    await expect(
      finishBrowserViewerFiles('desktop-a', { requestId, accept: true })
    ).rejects.toMatchObject({ code: 'browser_tab_changed' })
    expect(fixture.sent.some(({ method }) => method === 'DOM.setFileInputFiles')).toBe(false)
  })
})
