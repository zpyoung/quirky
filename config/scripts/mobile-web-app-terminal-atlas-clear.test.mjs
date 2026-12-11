import { PNG } from 'pngjs'
import { expect, it } from 'vitest'
import {
  openProbeTerminal,
  startTerminalRenderFixture
} from './mobile-web-app-terminal-render-fixture.mjs'

const ERASE = '\x1b[0m\x1b[2J\x1b[H\x1b[?25l'
const MARKER = '\x1b[38;2;16;255;32m████\x1b[0m'

function observeAtlasStorage() {
  const pixels = WebGL2RenderingContext.prototype.texImage2D
  const draw = WebGL2RenderingContext.prototype.drawElementsInstanced
  const remove = HTMLCanvasElement.prototype.remove
  const trace = { gl: null, slots: new Map(), removed: [], uploads: 0, frames: 0 }
  const uploadedPages = new WeakSet()
  globalThis.__atlasStorage = trace

  WebGL2RenderingContext.prototype.texImage2D = function (...args) {
    pixels.apply(this, args)
    const source = args[5]
    if (source instanceof HTMLCanvasElement && this.canvas.closest('.xterm-screen')) {
      trace.gl ??= this
    }
    if (trace.gl !== this) {
      return
    }
    const slot = this.getParameter(this.ACTIVE_TEXTURE) - this.TEXTURE0
    if (source instanceof HTMLCanvasElement) {
      uploadedPages.add(source)
      trace.slots.set(slot, source)
      trace.uploads++
    } else if (args[3] === 1 && args[4] === 1 && trace.slots.delete(slot)) {
      trace.uploads++
    }
  }
  WebGL2RenderingContext.prototype.drawElementsInstanced = function (...args) {
    draw.apply(this, args)
    if (trace.gl === this) {
      trace.frames++
    }
  }
  HTMLCanvasElement.prototype.remove = function () {
    if (uploadedPages.has(this)) {
      trace.removed.push(this)
    }
    remove.call(this)
  }
}

function markerPixels(bytes) {
  const { data } = PNG.sync.read(bytes)
  let count = 0
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] < 48 && data[i + 1] > 220 && data[i + 2] < 64) {
      count++
    }
  }
  return count
}

async function waitForDraw(page, previousFrame) {
  await page.waitForFunction(
    (previous) => globalThis.__atlasStorage.frames > previous,
    previousFrame
  )
}

async function recover(page, repeats = 1) {
  const frame = await page.evaluate((count) => {
    if (document.visibilityState !== 'visible') {
      throw new Error('Visibility recovery requires a visible document')
    }
    const { frames } = globalThis.__atlasStorage
    for (let i = 0; i < count; i++) {
      document.dispatchEvent(new Event('visibilitychange'))
    }
    return frames
  }, repeats)
  await waitForDraw(page, frame)
}

it('releases uploaded atlas pages on visibility recovery and repaints the same glyphs', async () => {
  const fixture = await startTerminalRenderFixture({ browserArgs: ['--enable-unsafe-swiftshader'] })
  try {
    const { page, errors } = await fixture.openTerminal({
      beforeNavigate: (opened) => opened.addInitScript(observeAtlasStorage)
    })
    await openProbeTerminal(page)
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    await recover(page)
    const screen = page.locator('.xterm-screen')
    const drawText = async (text) => {
      const frame = await page.evaluate((input) => {
        const { frames } = globalThis.__atlasStorage
        globalThis.__quirkyTerminalProbe.write(input)
        return frames
      }, text)
      await waitForDraw(page, frame)
    }

    // Use distinct true-colour full-cell glyphs to fill real, unmodified 512px pages.
    let pages = 0
    for (let batch = 0; batch < 20 && pages < 3; batch++) {
      const colors = Array.from({ length: 520 }, (_, i) => {
        const color = batch * 520 + i
        return `\x1b[38;2;200;${color >> 8};${color & 255}m█`
      }).join('')
      await drawText(ERASE + colors)
      pages = await page.evaluate(() => globalThis.__atlasStorage.slots.size)
    }
    expect(pages).toBeGreaterThanOrEqual(3)
    await drawText(ERASE + MARKER)
    const before = markerPixels(await screen.screenshot())
    expect(before).toBeGreaterThan(10)
    const populated = await page.evaluate(() => {
      const trace = globalThis.__atlasStorage
      trace.before = Array.from(trace.slots.values())
      trace.removed.length = 0
      return trace.before.map((canvas) => canvas.width)
    })
    expect(populated).toEqual(Array(pages).fill(512))

    await recover(page, 2)
    const retired = await page.evaluate(() => {
      const { before, gl, removed, slots } = globalThis.__atlasStorage
      const replacement = slots.get(0)
      return {
        removals: before.map(
          (canvas) => removed.filter((candidate) => candidate === canvas).length
        ),
        replacement: replacement && !before.includes(replacement) ? replacement.width : null,
        remainingSlots: [...slots.keys()],
        contextLost: gl.isContextLost()
      }
    })
    expect(retired).toEqual({
      removals: Array(pages).fill(1),
      replacement: 512,
      remainingSlots: [0],
      contextLost: false
    })
    const screenshot = await screen.screenshot({ path: process.env.QUIRKY_ATLAS_CLEAR_SCREENSHOT })
    expect(markerPixels(screenshot)).toBe(before)

    await drawText(ERASE)
    expect(markerPixels(await screen.screenshot())).toBe(0)
    await recover(page)
    const empty = () =>
      page.evaluate(() => {
        const { removed, slots, uploads } = globalThis.__atlasStorage
        return { removed: removed.length, slots: [...slots.keys()], uploads }
      })
    const firstEmpty = await empty()
    expect(firstEmpty.removed).toBe(pages + 1)
    expect(firstEmpty.slots).toEqual([0])
    await recover(page, 2)
    expect(await empty()).toEqual(firstEmpty)
    expect(errors).toEqual([])
    console.log(
      '[atlas clear]',
      JSON.stringify({ populated, retired, markerPixels: before, firstEmpty })
    )
  } finally {
    await fixture.close()
  }
}, 120_000)
