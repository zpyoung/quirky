import { readFile, rm } from 'node:fs/promises'
import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

test('macOS JPEG clipboard bytes produce a PNG and a matching preview', async ({
  electronApp,
  quirkyPage
}) => {
  test.skip(process.platform !== 'darwin', 'macOS native clipboard contract')
  await waitForSessionReady(quirkyPage)
  // Reproduce the measured CleanShot API results without changing the user's clipboard.
  await electronApp.evaluate(({ clipboard, ClipboardItem, nativeImage }) => {
    const image = nativeImage.createFromBitmap(Buffer.alloc(16 * 12 * 4, 200), {
      width: 16,
      height: 12
    })
    const format = 'electron application/osclipboard;format="public.png"'
    clipboard.has = async (type) => type === format
    clipboard.read = async () => [
      new ClipboardItem({
        'text/uri-list': new Blob(['file:///fixture.jpg']),
        [format]: new Blob([new Uint8Array(image.toJPEG(80))])
      })
    ]
  })

  let savedPath: string | null = null
  try {
    expect(await quirkyPage.evaluate(() => window.api.ui.clipboardHasImage())).toBe(true)
    savedPath = await quirkyPage.evaluate(() => window.api.ui.saveClipboardImageAsTempFile())
    expect(savedPath).toMatch(/quirky-paste-.+\.png$/)
    if (!savedPath) {
      throw new Error('Clipboard image was not saved')
    }
    const png = await readFile(savedPath)
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([16, 12])

    const thumbnail = await quirkyPage.evaluate(() => window.api.ui.readClipboardImageThumbnail())
    expect(thumbnail).toMatchObject({ width: 16, height: 12 })
    expect(thumbnail?.dataUrl).toBe(`data:image/png;base64,${png.toString('base64')}`)

    await electronApp.evaluate(({ clipboard, ClipboardItem }) => {
      clipboard.read = async () => [
        new ClipboardItem({
          'electron application/osclipboard;format="public.png"': new Blob(['malformed image'])
        })
      ]
    })
    expect(await quirkyPage.evaluate(() => window.api.ui.saveClipboardImageAsTempFile())).toBeNull()
    expect(await quirkyPage.evaluate(() => window.api.ui.readClipboardImageThumbnail())).toBeNull()

    // A copied image file alone remains outside the clipboard-image save path.
    await electronApp.evaluate(({ clipboard, ClipboardItem }) => {
      clipboard.has = async () => false
      clipboard.read = async () => [
        new ClipboardItem({ 'text/uri-list': new Blob(['file:///fixture.jpg']) })
      ]
    })
    expect(await quirkyPage.evaluate(() => window.api.ui.clipboardHasImage())).toBe(false)
    expect(await quirkyPage.evaluate(() => window.api.ui.saveClipboardImageAsTempFile())).toBeNull()
  } finally {
    if (savedPath) {
      await rm(savedPath, { force: true })
    }
  }
})
