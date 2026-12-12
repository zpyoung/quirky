import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium } from 'playwright-core'
import { buildMobileWebAppBundle } from './build-mobile-web-app-bundle.mjs'
import { mobileWebAppDependenciesPresent } from './mobile-web-app-bundle-dependencies.mjs'
import {
  BROWSER_VIEWPORT_ID,
  CHAT_MIC_ID,
  DPAD_LABEL,
  REPEAT_KEY_LABEL,
  TAP_KEY_LABEL,
  TERMINAL_MIC_ID,
  browserPaneProbeRouteSource,
  commandDockProbeRouteSource,
  holdDictationProbeRouteSource
} from './mobile-web-app-held-press-probe-routes.mjs'
import { MOBILE_WEB_APP_ROUTE_ROOT } from './mobile-web-app-route-manifest.mjs'
import {
  createBundleServer,
  installShellDouble,
  projectDir,
  readBridgeFaultGrant,
  readBridgeProtocolVersion,
  readShellCsp
} from './mobile-web-app-render-harness.mjs'
import { LAYOUT_SOURCE } from './mobile-web-app-terminal-probe-route.mjs'

/**
 * Held presses on the page. Held ~500 ms, Android WebView turns a touch into a long-press: it fires
 * `contextmenu`, and where text can be selected it starts a selection and then cancels the touch.
 * react-native-web ends a press on all three unless the press refuses `contextmenu` (a Pressable
 * with `onLongPress`), and the page's native-parity style leaves no text to select. Traced on an
 * emulator; headless Chromium generates no long-press from CDP touches, so `holdLikeAndroidWebView`
 * plays it.
 */

const ROUTES = {
  mic: `/${MOBILE_WEB_APP_ROUTE_ROOT}/hold-dictation-probe`,
  keys: `/${MOBILE_WEB_APP_ROUTE_ROOT}/command-dock-probe`,
  browser: `/${MOBILE_WEB_APP_ROUTE_ROOT}/browser-pane-probe`
}
/** When Android WebView's long-press lands; a selection's cancel follows ~20-50 ms later. */
const LONG_PRESS_MS = 500
const bundles = mobileWebAppDependenciesPresent()
const describeRender = bundles ? describe : describe.skip

/**
 * The page globals the probe routes and the shell double install in the page.
 *
 * SAFETY: accesses cast `globalThis` to this shape because those globals are installed by scripts
 * serialized into the browser, where no import carries their type. Each probe route installs only
 * the method its cases call, hence the optional methods.
 *
 * @typedef {object} HeldPressProbe
 * @property {(() => { terminal: number, chat: number })} [pressOuts]
 * @property {(() => string[])} [sent]
 * @property {(() => string[])} [toasts]
 * @property {(() => Array<{ method: string, params: { button: string, page: string } }>)} [requests]
 *
 * @typedef {typeof globalThis & { __quirkyHeldPressProbe: HeldPressProbe, __quirkyRenderCheckFaults: unknown[] }} HeldPressGlobal
 */

/** @type {import('playwright-core').Browser | null} */
let browser = null
/** @type {string | null} */
let origin = null
/** @type {string | null} */
let scratch = null
/** @type {import('node:http').Server | null} */
let server = null
/** @type {number | null} */
let bridgeVersion = null
/** @type {string | null} */
let faultGrant = null

beforeAll(async () => {
  if (!bundles) {
    return
  }
  const sessionDir = join(projectDir, 'mobile', 'src', 'session')
  const browserDir = join(projectDir, 'mobile', 'src', 'browser')
  const terminalDir = join(projectDir, 'mobile', 'src', 'terminal')
  const cspHeader = await readShellCsp()
  bridgeVersion = await readBridgeProtocolVersion()
  faultGrant = await readBridgeFaultGrant()
  scratch = await mkdtemp(join(tmpdir(), 'quirky-mobile-web-held-press-'))
  const appDir = join(scratch, 'app')
  const routeDir = join(appDir, MOBILE_WEB_APP_ROUTE_ROOT)
  await mkdir(routeDir, { recursive: true })
  await writeFile(join(routeDir, '_layout.tsx'), LAYOUT_SOURCE)
  await writeFile(
    join(routeDir, 'hold-dictation-probe.tsx'),
    holdDictationProbeRouteSource({
      terminalActionsModule: join(sessionDir, 'MobileTerminalInputActions'),
      chatComposerModule: join(sessionDir, 'MobileNativeChatComposer')
    })
  )
  await writeFile(
    join(routeDir, 'command-dock-probe.tsx'),
    commandDockProbeRouteSource({
      commandDockModule: join(sessionDir, 'MobileSessionCommandDock'),
      keyDefinitionsModule: join(terminalDir, 'terminal-key-definitions'),
      modifiersModule: join(sessionDir, 'use-terminal-toolbar-modifiers')
    })
  )
  await writeFile(
    join(routeDir, 'browser-pane-probe.tsx'),
    browserPaneProbeRouteSource({
      paneViewModule: join(browserDir, 'MobileBrowserPaneView'),
      interactionsModule: join(browserDir, 'use-mobile-browser-interactions'),
      geometryModule: join(browserDir, 'browser-touch-geometry')
    })
  )
  const built = await buildMobileWebAppBundle({
    appDir,
    outDir: join(scratch, 'bundle'),
    pageRoutes: Object.values(ROUTES).map((pathname) => ({ pathname, grants: [] }))
  })
  const served = await createBundleServer({
    outDir: built.outDir,
    cspHeader
  })
  server = served.server
  origin = served.origin
  const executablePath = process.env.QUIRKY_MOBILE_WEB_RENDER_BROWSER
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) })
}, 600_000)

afterAll(async () => {
  await browser?.close()
  server?.close()
  if (scratch) {
    await rm(scratch, { recursive: true, force: true })
  }
})

/**
 * @param {string} pathname
 * @returns {Promise<{ errors: string[], page: import('playwright-core').Page }>}
 */
async function openProbe(pathname) {
  if (!browser || !origin || bridgeVersion === null || faultGrant === null) {
    throw new Error('held-press probe browser/server not started')
  }
  const version = bridgeVersion
  const grant = faultGrant
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true })
  await page.addInitScript(installShellDouble, {
    version,
    sessionId: 'held-press-session',
    buildId: 'held-press-build',
    route: { pathname, params: {} },
    host: { id: 'held-host', name: 'Held Host', endpoint: 'ws://held', lastConnected: 1 },
    storage: {},
    faultGrant: grant,
    grants: [grant],
    pageRoutes: Object.values(ROUTES),
    replies: {}
  })
  /** @type {string[]} */
  const errors = []
  page.on('pageerror', (error) => errors.push(`${error.name}: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(`console.error: ${message.text()}`)
    }
  })
  await page.goto(`${origin}/`, { waitUntil: 'load' })
  await page.waitForFunction(
    () =>
      /** @type {HeldPressGlobal} */ (globalThis).__quirkyHeldPressProbe !== undefined ||
      /** @type {HeldPressGlobal} */ (globalThis).__quirkyRenderCheckFaults.length > 0,
    { timeout: 60_000, polling: 100 }
  )
  expect(
    await page.evaluate(() => /** @type {HeldPressGlobal} */ (globalThis).__quirkyRenderCheckFaults)
  ).toEqual([])
  return { errors, page }
}

/**
 * Waits for a probe control, and says why it never came: the page errors and bridge faults a
 * crashed mount leaves behind, plus what the page actually painted. A bare selector timeout
 * names none of that, so a route that throws on mount reads exactly like a slow one.
 *
 * @param {import('playwright-core').Page} page
 * @param {string} selector
 * @param {string[]} [errors]
 * @returns {Promise<import('playwright-core').ElementHandle>}
 */
async function waitForVisible(page, selector, errors = []) {
  try {
    const handle = await page.waitForSelector(selector)
    if (!handle) {
      throw new Error(`selector matched nothing: ${selector}`)
    }
    return handle
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const faults = await page
      .evaluate(() => /** @type {HeldPressGlobal} */ (globalThis).__quirkyRenderCheckFaults)
      .catch(() => [])
    const text = await page
      .evaluate(() => document.body?.innerText?.slice(0, 500) ?? '')
      .catch(() => '')
    throw new Error(
      `probe control never appeared: ${selector}\npage errors: ${JSON.stringify(errors)}\nbridge faults: ${JSON.stringify(faults)}\npage text: ${text}\noriginal: ${message}`
    )
  }
}

/**
 * Touch-holds `selector` for `holdMs`, reads `read()` mid-hold, then lifts. At 500 ms it plays
 * Android WebView's long-press: `contextmenu`, then — only where the touch could select text —
 * `selectionchange` and `touchcancel`, which is what the device did while page text was selectable.
 *
 * @template T
 * @param {import('playwright-core').Page} page
 * @param {string} selector
 * @param {{ holdMs: number, read: (target: import('playwright-core').ElementHandle) => Promise<T>, errors: string[] }} options
 * @returns {Promise<{ midHold: { selectable: boolean } & T, afterRelease: T }>}
 */
async function holdLikeAndroidWebView(page, selector, { holdMs, read, errors }) {
  // A handle, not a locator: a label the selector matches can change as soon as the press lands.
  const target = await waitForVisible(page, selector, errors)
  const box = await target.boundingBox()
  if (!box) {
    throw new Error(`probe control has no bounding box: ${selector}`)
  }
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  const input = await page.context().newCDPSession(page)
  await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
  await page.waitForTimeout(LONG_PRESS_MS)
  const selectable = await target.evaluate((node, at) => {
    node.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: at.x,
        clientY: at.y
      })
    )
    // The nearest explicit user-select up the tree decides, as Blink resolves `auto`.
    /** @type {Element | null} */
    let element = node instanceof Element ? node : null
    for (; element; element = element.parentElement) {
      const value = getComputedStyle(element).userSelect
      if (value && value !== 'auto') {
        return value !== 'none'
      }
    }
    return true
  }, point)
  if (selectable) {
    await page.evaluate(() => document.dispatchEvent(new Event('selectionchange')))
    await input.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
  }
  await page.waitForTimeout(holdMs - LONG_PRESS_MS)
  const midHold = { selectable, ...(await read(target)) }
  if (!selectable) {
    await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await page.waitForTimeout(300)
  return { midHold, afterRelease: await read(target) }
}

/**
 * @param {import('playwright-core').Page} page
 * @returns {Promise<{ terminal: number, chat: number } | undefined>}
 */
const pressOuts = (page) =>
  page.evaluate(() =>
    /** @type {HeldPressGlobal} */ (globalThis).__quirkyHeldPressProbe.pressOuts?.()
  )

describeRender(
  'held presses on the page',
  () => {
    describe('hold-to-dictate', () => {
      it('keeps the terminal mic held until the finger lifts', async () => {
        const { errors, page } = await openProbe(ROUTES.mic)
        const { midHold, afterRelease } = await holdLikeAndroidWebView(
          page,
          `#${TERMINAL_MIC_ID} [aria-label="Dictate"]`,
          {
            holdMs: 1500,
            errors,
            read: async (mic) => ({
              label: await mic.getAttribute('aria-label'),
              pressOuts: await pressOuts(page)
            })
          }
        )
        expect(midHold).toEqual({
          selectable: false,
          label: 'Stop and insert',
          pressOuts: { terminal: 0, chat: 0 }
        })
        expect(afterRelease.pressOuts).toEqual({ terminal: 1, chat: 0 })
        expect(errors).toEqual([])
        await page.close()
      }, 300_000)

      it('keeps the chat mic held until the finger lifts', async () => {
        const { errors, page } = await openProbe(ROUTES.mic)
        const { midHold, afterRelease } = await holdLikeAndroidWebView(
          page,
          `#${CHAT_MIC_ID} [aria-label="Dictate"]`,
          {
            holdMs: 1500,
            errors,
            read: async (mic) => ({
              label: await mic.getAttribute('aria-label'),
              pressOuts: await pressOuts(page)
            })
          }
        )
        expect(midHold).toEqual({
          selectable: false,
          label: 'Stop and insert',
          pressOuts: { terminal: 0, chat: 0 }
        })
        // The icon under the finger swaps on press, so the release has to reach the Pressable.
        expect(afterRelease.pressOuts).toEqual({ terminal: 0, chat: 1 })
        expect(errors).toEqual([])
        await page.close()
      }, 300_000)
    })

    describe('the key bar', () => {
      /**
       * @param {import('playwright-core').Page} page
       */
      const sentCount = async (page) =>
        (
          await page.evaluate(
            () => /** @type {HeldPressGlobal} */ (globalThis).__quirkyHeldPressProbe.sent?.() ?? []
          )
        ).length

      it('keeps repeating a held arrow key until the finger lifts', async () => {
        const { errors, page } = await openProbe(ROUTES.keys)
        // Arrow keys ride in the toolbar's D-pad panel now, not the bar itself.
        const dpad = await waitForVisible(page, `[aria-label="${DPAD_LABEL}"]`, errors)
        await dpad.tap()
        const { midHold, afterRelease } = await holdLikeAndroidWebView(
          page,
          `[aria-label="${REPEAT_KEY_LABEL}"]`,
          { holdMs: 1500, errors, read: async () => ({ sent: await sentCount(page) }) }
        )
        // One send on press-in, then every 45 ms from 400 ms: ~25 by 1.5 s, against 1 when the
        // long-press ends the press before the first repeat.
        expect(midHold.sent).toBeGreaterThan(20)
        expect(midHold.selectable).toBe(false)
        // Nothing more once the finger is up.
        expect(afterRelease.sent - midHold.sent).toBeLessThan(3)
        expect(errors).toEqual([])
        await page.close()
      }, 300_000)

      it('selects nothing on a long-press of a tap key', async () => {
        const { errors, page } = await openProbe(ROUTES.keys)
        const { midHold } = await holdLikeAndroidWebView(page, `[aria-label="${TAP_KEY_LABEL}"]`, {
          holdMs: 1000,
          errors,
          read: () => page.evaluate(() => ({ selection: window.getSelection()?.toString() ?? '' }))
        })
        expect(midHold).toEqual({ selectable: false, selection: '' })
        expect(errors).toEqual([])
        await page.close()
      }, 300_000)

      it('sends a tapped key once', async () => {
        const { errors, page } = await openProbe(ROUTES.keys)
        const key = await waitForVisible(page, `[aria-label="${TAP_KEY_LABEL}"]`, errors)
        await key.tap()
        await page.waitForFunction(
          () =>
            /** @type {HeldPressGlobal} */ (globalThis).__quirkyHeldPressProbe.sent?.()?.length ===
            1
        )
        expect(
          await page.evaluate(
            () => /** @type {HeldPressGlobal} */ (globalThis).__quirkyHeldPressProbe.sent?.() ?? []
          )
        ).toEqual(['\x1b'])
        expect(errors).toEqual([])
        await page.close()
      }, 300_000)
    })

    describe('the browser pane', () => {
      /**
       * @param {import('playwright-core').Page} page
       */
      const toasts = (page) =>
        page.evaluate(
          () => /** @type {HeldPressGlobal} */ (globalThis).__quirkyHeldPressProbe.toasts?.() ?? []
        )
      /**
       * @param {import('playwright-core').Page} page
       */
      const clicks = (page) =>
        page.evaluate(() =>
          (/** @type {HeldPressGlobal} */ (globalThis).__quirkyHeldPressProbe.requests?.() ?? [])
            .filter((request) => request.method === 'browser.mouseClick')
            .map((request) => ({ button: request.params.button, page: request.params.page }))
        )

      it('right-clicks on a 1 s hold', async () => {
        const { errors, page } = await openProbe(ROUTES.browser)
        const { midHold, afterRelease } = await holdLikeAndroidWebView(
          page,
          `#${BROWSER_VIEWPORT_ID}`,
          {
            holdMs: 1000,
            errors,
            read: async () => ({ toasts: await toasts(page), clicks: await clicks(page) })
          }
        )
        // The hook's timer is 550 ms, after the WebView's long-press would have ended the press.
        const rightClick = { button: 'right', page: 'held-press-page' }
        expect(midHold).toEqual({
          selectable: false,
          toasts: ['Right click'],
          clicks: [rightClick]
        })
        // The release after a right-click sends no left click.
        expect(afterRelease.clicks).toEqual([rightClick])
        expect(errors).toEqual([])
        await page.close()
      }, 300_000)

      it('left-clicks once on a tap', async () => {
        const { errors, page } = await openProbe(ROUTES.browser)
        const viewport = await waitForVisible(page, `#${BROWSER_VIEWPORT_ID}`, errors)
        await viewport.tap()
        await page.waitForFunction(
          () =>
            (/** @type {HeldPressGlobal} */ (globalThis).__quirkyHeldPressProbe.requests?.() ?? [])
              .length > 0
        )
        expect(await clicks(page)).toEqual([{ button: 'left', page: 'held-press-page' }])
        expect(await toasts(page)).toEqual([])
        expect(errors).toEqual([])
        await page.close()
      }, 300_000)
    })
  },
  900_000
)
