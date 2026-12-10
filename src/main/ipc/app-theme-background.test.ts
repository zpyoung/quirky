import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  APP_THEME_BACKGROUND_CHANNELS as channels,
  APP_THEME_BACKGROUND_LIMITS
} from '../../shared/app-theme-background'
import { registerAppThemeBackgroundHandlers } from './app-theme-background'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  showOpenDialog: vi.fn(),
  trusted: vi.fn()
}))

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => ({}) },
  dialog: { showOpenDialog: mocks.showOpenDialog },
  ipcMain: { handle: mocks.handlers.set.bind(mocks.handlers) }
}))
vi.mock('./ui', () => ({ isTrustedUIRenderer: mocks.trusted }))

function png(red: number, width = 640): Buffer {
  const image = new PNG({ width, height: 360 })
  image.data.fill(red)
  return PNG.sync.write(image)
}

let root: string
const frame = {}
const sender = { mainFrame: frame, isDestroyed: () => false, send: vi.fn() }
const event = { sender, senderFrame: frame }

async function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  const handler = mocks.handlers.get(channel)
  if (!handler) {
    throw new Error(`Missing IPC handler: ${channel}`)
  }
  return handler(event, ...args)
}

async function select(path: string): Promise<unknown> {
  mocks.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [path] })
  return invoke(channels.choose)
}

async function stage(path: string): Promise<string> {
  const result = await select(path)
  if (!result || typeof result !== 'object' || !('id' in result) || typeof result.id !== 'string') {
    throw new Error('Fixture did not pass background selection')
  }
  return result.id
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-app-theme-background-'))
  mocks.handlers.clear()
  mocks.showOpenDialog.mockReset()
  mocks.trusted.mockReturnValue(true)
  sender.send.mockClear()
  registerAppThemeBackgroundHandlers(root)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('protected app theme background', () => {
  it('reads only the installed copy and replaces it only after successful decode', async () => {
    const source = join(root, 'photo.png')
    const original = png(128)
    await writeFile(source, original)
    const first = await stage(source)
    expect(await invoke(channels.read, source)).toBeNull()
    await invoke(channels.finishChoice, first, true)
    await rm(source)
    const originalImage = { mimeType: 'image/png', base64: original.toString('base64') }
    expect(await invoke(channels.read)).toEqual(originalImage)

    const replacement = png(255)
    await writeFile(source, replacement)
    await invoke(channels.finishChoice, await stage(source), false)
    expect(await invoke(channels.read)).toEqual(originalImage)
    mocks.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
    expect(await invoke(channels.choose)).toEqual({ status: 'canceled' })

    const next = await stage(source)
    await expect(invoke(channels.finishChoice, first, true)).rejects.toThrow('selection expired')
    await invoke(channels.finishChoice, next, true)
    expect(await invoke(channels.read)).toEqual({
      mimeType: 'image/png',
      base64: replacement.toString('base64')
    })
    await invoke(channels.remove)
    expect(await invoke(channels.hasImage)).toBe(false)
    expect(await invoke(channels.read)).toBeNull()
    expect(sender.send.mock.calls).toEqual([
      [channels.changed],
      [channels.changed],
      [channels.changed]
    ])
  })

  it('refuses untrusted and subframe requests', async () => {
    const read = mocks.handlers.get(channels.read)!
    mocks.trusted.mockReturnValueOnce(false)
    expect(() => read(event)).toThrow('Untrusted theme background request')
    expect(() => read({ sender, senderFrame: {} })).toThrow('Untrusted theme background request')
  })

  it('does not follow a symlink swapped into the profile slot', async () => {
    const source = join(root, 'other.png')
    await writeFile(source, png(128))
    await symlink(source, join(root, 'app-theme-background.raster'))
    expect(await invoke(channels.read)).toBeNull()
  })

  it.each([
    ['an SVG disguised as a PNG', () => Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['an undersized PNG', () => png(128, 639)],
    ['a file above the byte limit', () => Buffer.alloc(APP_THEME_BACKGROUND_LIMITS.maxBytes + 1)],
    [
      'an animated PNG',
      () => {
        const still = png(128)
        const animation = Buffer.from('000000086163544c0000000100000000b42de9a0', 'hex')
        return Buffer.concat([still.subarray(0, 33), animation, still.subarray(33)])
      }
    ]
  ] as const)('rejects %s before sending bytes to the renderer', async (_name, content) => {
    const source = join(root, 'picked.png')
    await writeFile(source, content())
    expect(await select(source)).toEqual({ status: 'invalid-image' })
    expect(await invoke(channels.hasImage)).toBe(false)
  })
})
