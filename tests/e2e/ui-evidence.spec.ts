import { writeFile } from 'node:fs/promises'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

test('captures a rendered workspace from the hidden Electron target', async ({
  quirkyPage: page
}, info) => {
  await waitForSessionReady(page)
  await page.setViewportSize({ width: 1100, height: 800 })
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const image = Buffer.from(data, 'base64')
    expect(image.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect(image.readUInt32BE(16)).toBeGreaterThanOrEqual(1100)
    expect(image.readUInt32BE(20)).toBeGreaterThanOrEqual(800)
    const path = info.outputPath('workspace.png')
    await writeFile(path, image)
    await info.attach('workspace', { path, contentType: 'image/png' })
  } finally {
    await cdp.detach()
  }
})
