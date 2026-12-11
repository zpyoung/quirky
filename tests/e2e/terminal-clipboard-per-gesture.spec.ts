import { readFile, rm, writeFile } from 'node:fs/promises'
import { test as base, expect } from './helpers/quirky-app'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import {
  focusActiveTerminalInput,
  waitForActivePanePtyId,
  waitForActiveTerminalManager
} from './helpers/terminal'
import type { PtyWriteLogEntry } from './helpers/terminal-pty-write-spy'

type ClipboardFixture = {
  reads: number
  legacyReads: number
  writes: PtyWriteLogEntry[]
}

const test = base.extend({
  electronApp: async ({ electronApp }, provideFixture) => {
    // Install before the seeded worktree opens a terminal. Neither seam starts a real PTY.
    const page = await electronApp.firstWindow({ timeout: 120_000 })
    await page.waitForFunction(() => Boolean(window.__store))
    await electronApp.evaluate(({ clipboard, ClipboardItem, ipcMain, nativeImage }) => {
      type Handler = (event: unknown, args: PtyWriteLogEntry) => unknown
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron stores the existing invoke handlers in this map.
      const ipc = ipcMain as unknown as { _invokeHandlers?: Map<string, Handler> }
      const handlers = ipc._invokeHandlers
      if (!handlers?.has('pty:spawn') || !handlers.has('pty:writeAccepted')) {
        throw new Error('Inert terminal handlers cannot be installed')
      }
      const fixture: ClipboardFixture = { reads: 0, legacyReads: 0, writes: [] }
      Object.assign(globalThis, { terminalClipboardFixture: fixture })
      handlers.set('pty:spawn', () => ({ id: 'clipboard-fixture-pty' }))
      handlers.set('pty:writeAccepted', (_event, write) => {
        fixture.writes.push({ id: write.id, data: write.data })
        return true
      })
      ipcMain.prependListener('pty:write', (_event, write: PtyWriteLogEntry) => {
        fixture.writes.push({ id: write.id, data: write.data })
      })
      const png = nativeImage
        .createFromBitmap(Buffer.alloc(8 * 6 * 4, 255), {
          width: 8,
          height: 6
        })
        .toPNG()
      const pixels = new Blob([new Uint8Array(png)], { type: 'image/png' })
      const sibling = new Blob(['file:///tmp/clipboard-fixture-sibling.png\r\n'])
      const generations = [
        [
          new ClipboardItem({
            'text/plain': 'first\r\nsecond\nthird\rfourth',
            'text/uri-list': sibling,
            'image/png': pixels
          })
        ],
        [new ClipboardItem({ 'text/uri-list': sibling, 'image/png': pixels })],
        [new ClipboardItem({ 'text/html': '<b>unsupported</b>' })],
        [new ClipboardItem({ 'image/png': new Blob(['not a raster image']) })],
        [],
        [new ClipboardItem({ 'text/plain': 'new gesture' })]
      ]
      clipboard.read = async () => generations[fixture.reads++] ?? []
      clipboard.readText = async () => {
        fixture.legacyReads++
        return 'unexpected legacy clipboard read'
      }
    })
    await provideFixture(electronApp)
  }
})

test('terminal paste delivers only the generation sampled by its gesture', async ({
  electronApp,
  quirkyPage
}, testInfo) => {
  await waitForSessionReady(quirkyPage)
  await waitForActiveWorktree(quirkyPage)
  await ensureTerminalVisible(quirkyPage)
  await waitForActiveTerminalManager(quirkyPage)
  const id = await waitForActivePanePtyId(quirkyPage)
  expect(id).toBe('clipboard-fixture-pty')
  await focusActiveTerminalInput(quirkyPage)

  const readFixture = () =>
    electronApp.evaluate(() => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Installed by this test's app fixture before the renderer is seeded.
      const scope = globalThis as typeof globalThis & { terminalClipboardFixture: ClipboardFixture }
      return scope.terminalClipboardFixture
    })
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  const paste = () => quirkyPage.keyboard.press(`${mod}+V`)
  await quirkyPage.evaluate((modifier) => {
    const target = document.activeElement
    if (!target?.classList.contains('xterm-helper-textarea')) {
      throw new Error('Terminal textarea does not own focus')
    }
    target.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'v',
        code: 'KeyV',
        ctrlKey: modifier === 'Control',
        metaKey: modifier === 'Meta',
        bubbles: true,
        cancelable: true
      })
    )
    target.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true }))
    window.dispatchEvent(new CustomEvent('quirky-app-menu-paste', { cancelable: true }))
  }, mod)
  expect(await readFixture()).toEqual({ reads: 0, legacyReads: 0, writes: [] })

  const first = { id, data: 'first\rsecond\rthird\rfourth' }
  await electronApp.evaluate(({ BrowserWindow }) => {
    const [host] = BrowserWindow.getAllWindows()
    if (!host) {
      throw new Error('Missing hidden app window')
    }
    host.webContents.send('ui:appMenuPaste')
  })
  await expect.poll(readFixture).toEqual({ reads: 1, legacyReads: 0, writes: [first] })

  await paste()
  await expect.poll(async () => (await readFixture()).writes.length).toBe(2)
  const image = (await readFixture()).writes[1]
  if (!image) {
    throw new Error('Image paste did not write to the fixture')
  }
  const open = '\x1b[200~'
  const close = '\x1b[201~'
  const path = image.data.slice(open.length, -close.length)
  expect(image.id).toBe(id)
  expect(path).toMatch(/[/]quirky-paste-[^/]+\.png$/)
  expect(image.data).toBe(`${open}${path}${close}`)
  try {
    const png = await readFile(path)
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([8, 6])
  } finally {
    await rm(path, { force: true })
  }

  for (const reads of [3, 4, 5]) {
    await paste()
    await expect.poll(readFixture).toEqual({ reads, legacyReads: 0, writes: [first, image] })
  }
  await focusActiveTerminalInput(quirkyPage)
  await paste()
  await expect.poll(readFixture).toEqual({
    reads: 6,
    legacyReads: 0,
    writes: [first, image, { id, data: 'new gesture' }]
  })
  const cdp = await quirkyPage.context().newCDPSession(quirkyPage)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const screenshotPath = testInfo.outputPath('terminal-clipboard-per-gesture.png')
    await writeFile(screenshotPath, Buffer.from(data, 'base64'))
    await testInfo.attach('terminal-clipboard-per-gesture.png', {
      path: screenshotPath,
      contentType: 'image/png'
    })
  } finally {
    await cdp.detach()
  }
})
