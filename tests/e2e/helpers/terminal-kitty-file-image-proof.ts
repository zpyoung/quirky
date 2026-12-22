import { expect, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import { PNG } from 'pngjs'
import { readInlineImageState } from './terminal-inline-image-proof'

export type KittyFileImageColor = 'cyan' | 'magenta'

export function kittyFileImageFixture(color: KittyFileImageColor = 'cyan') {
  const png = new PNG({ width: 120, height: 36 })
  const rgba = color === 'cyan' ? [40, 240, 240, 255] : [240, 40, 240, 255]
  for (let index = 0; index < png.data.length; index += 4) {
    png.data.set(rgba, index)
  }
  const rows = ['\u0305', '\u030D', '\u030E']
  const cells = rows.map((row) => `\u{10EEEE}${row}${'\u{10EEEE}'.repeat(14)}`).join('\r\n')
  const payload =
    `\r\nFile-backed Kitty image\r\n` +
    `\x1b_Ga=T,t=f,f=100,i=61680,U=1,c=15,r=3,q=2;FILE_PATH_BASE64\x1b\\` +
    `\x1b[38;2;0;240;240m${cells}\x1b[0m\r\n`
  return { png: PNG.sync.write(png).toString('base64'), payload }
}

export function kittyFileImageProducer(
  filePathExpression: string,
  color: KittyFileImageColor = 'cyan'
): string {
  const fixture = kittyFileImageFixture(color)
  return [
    `const filePath = ${filePathExpression};`,
    `writeFileSync(filePath, Buffer.from('${fixture.png}', 'base64'));`,
    `const payload = Buffer.from('${Buffer.from(fixture.payload).toString('base64')}', 'base64').toString();`,
    `process.stdout.write(payload.replace('FILE_PATH_BASE64', Buffer.from(filePath).toString('base64')));`
  ].join('\n')
}

export async function assertKittyFileImagePixels(
  page: Page,
  screenshotPath: string,
  color: KittyFileImageColor = 'cyan'
): Promise<void> {
  const screen = page.locator('.pane:visible .xterm-screen').first()
  await expect
    .poll(
      async () => {
        const png = PNG.sync.read(await screen.screenshot({ path: screenshotPath }))
        let pixels = 0
        for (let index = 0; index < png.data.length; index += 4) {
          const [r, g, b] = png.data.subarray(index, index + 3)
          if (b > 220 && (color === 'cyan' ? g > 220 && r < 60 : r > 220 && g < 60)) {
            pixels++
          }
        }
        return pixels
      },
      { timeout: 30_000, message: `File-backed Kitty placeholders must paint ${color} pixels` }
    )
    .toBeGreaterThan(1000)
  await expect
    .poll(() => readInlineImageState(page))
    .toMatchObject({ images: 5, pending: 0, decoderBytes: 0 })
}

export async function blockLocalKittyFileReads(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    if (!('_invokeHandlers' in ipcMain) || !(ipcMain._invokeHandlers instanceof Map)) {
      throw new Error('Missing Electron invoke registry')
    }
    const original = ipcMain._invokeHandlers.get('runtime:call')
    if (typeof original !== 'function') {
      throw new Error('Missing local runtime RPC handler')
    }
    ipcMain.removeHandler('runtime:call')
    ipcMain.handle('runtime:call', (event, args: { method: string; params?: unknown }) => {
      if (args.method === 'terminal.readKittyFile') {
        throw new Error('File images must be read by the paired execution host')
      }
      return original(event, args)
    })
  })
}
