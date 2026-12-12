/**
 * A chat visual's in-page links on both mobile surfaces, in real engines.
 *
 * The visual is a srcdoc document, and a srcdoc document inherits its embedder's policy before its
 * own meta parses. So whether the shell's `about:srcdoc` base applies -- and with it whether `#x`
 * stays in the visual -- is decided by the host page's policy, which only an engine can answer.
 * WebKit as well as Chromium, because WebKit also fires the frame's `load` for an in-page link in a
 * sandboxed frame, which the host must not mistake for the visual navigating away.
 */
import { createServer } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, webkit } from 'playwright-core'
import { mobileWebAppDependenciesPresent } from './mobile-web-app-bundle-dependencies.mjs'
import { readShellCsp } from './mobile-web-app-render-harness.mjs'

/**
 * @typedef {import('node:http').Server} HttpServer
 * @typedef {import('playwright-core').Browser} Browser
 * @typedef {import('playwright-core').Page} Page
 * @typedef {import('playwright-core').Frame} Frame
 * @typedef {typeof import('../../src/shared/native-chat-visual-shell').buildNativeChatVisualDocument} BuildNativeChatVisualDocument
 * @typedef {typeof import('../../mobile/src/session/mobile-native-chat-visual-host-document').buildMobileNativeChatVisualHostDocument} BuildMobileNativeChatVisualHostDocument
 * @typedef {import('../../src/shared/native-chat-visual-shell').NativeChatVisualTheme} NativeChatVisualTheme
 * @typedef {{ marker?: string }} VisualMarkerWindow
 * @typedef {{ sent?: { kind: string }[] }} VisualSentWindow
 */

const bundles = mobileWebAppDependenciesPresent()
const describeEngines = bundles ? describe : describe.skip

/** @type {NativeChatVisualTheme} */
const THEME = { colorScheme: 'light', tokens: {} }
// Short so a real escape is reported quickly; the shipped wait is the same mechanism, longer.
const PONG_TIMEOUT_MS = 300
const VISUAL =
  '<style>section{height:900px}section:target{outline:1px solid}</style>' +
  '<script>window.marker = String(Math.random())</script>' +
  '<a id="to-s2" href="#s2">s2</a> <a id="to-route" href="#/reports">reports</a>' +
  '<section id="s1">one</section><section id="s2">two</section>'
// The shell's click containment (a document capture listener) swallows a plain about:blank
// anchor, so this visual's own window capture handler runs ahead of it, as an agent-authored
// handler could; the trusted click then genuinely navigates the frame blank in both engines.
// (A fragment link after removing the base stayed same-document in WebKit, so it never left.)
const BLANK_LINK_VISUAL = `<script>addEventListener("click",function(event){if(event.target&&event.target.id==="to-blank")event.stopPropagation()},true)</script><a id="to-blank" href="about:blank">blank</a>${VISUAL}`
// Stands in for the WebView bridge: the host page posts here, and the test reads what it sent.
const BRIDGE =
  '<script>window.sent=[];window.ReactNativeWebView={postMessage:function(m){window.sent.push(JSON.parse(m))}}</script>'

/** @type {{ [engine: string]: Browser | null }} */
const browsers = {}
/** @type {HttpServer | null} */
let shellServer = null
/** @type {string | null} */
let shellOrigin = null
/** @type {HttpServer | null} */
let hostServer = null
/** @type {string | null} */
let hostOrigin = null
// The one native host document currently served; tests run sequentially within this file.
let currentHostDocument = ''
/** @type {BuildNativeChatVisualDocument | null} */
let buildNativeChatVisualDocument = null
/** @type {BuildMobileNativeChatVisualHostDocument | null} */
let buildMobileNativeChatVisualHostDocument = null

beforeAll(async () => {
  if (!bundles) {
    return
  }
  // Imported behind the gate: transforming a mobile/ module reads mobile/tsconfig.json, which
  // extends a package the root-only unit shards do not install (see the session-dictation check).
  ;({ buildNativeChatVisualDocument } = await import('../../src/shared/native-chat-visual-shell'))
  ;({ buildMobileNativeChatVisualHostDocument } =
    await import('../../mobile/src/session/mobile-native-chat-visual-host-document'))
  const header = await readShellCsp()
  if (!buildNativeChatVisualDocument) {
    throw new Error('native chat visual builder was not loaded')
  }
  const sealed = buildNativeChatVisualDocument({ html: VISUAL, channel: 'sealed', theme: THEME })
  // The web shell's page, under the header the shell ships, holding the visual as the web sibling does.
  shellServer = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': header })
    response.end(
      `<!doctype html><body><iframe sandbox="" referrerpolicy="no-referrer" srcdoc="${sealed
        .replaceAll('&', '&amp;')
        .replaceAll('"', '&quot;')}"></iframe></body>`
    )
  })
  const shell = shellServer
  if (!shell) {
    throw new Error('shell server was not created')
  }
  await new Promise((resolve) => shell.listen(0, '127.0.0.1', () => resolve(undefined)))
  const shellAddress = shell.address()
  if (!shellAddress || typeof shellAddress === 'string') {
    throw new Error('shell server did not bind to a TCP port')
  }
  shellOrigin = `http://127.0.0.1:${shellAddress.port}`
  // The native host is served like the shell page above, never injected into a synthetic
  // about:blank target: that target is the one page shape CI's Chromium closed on, while
  // every served page in these suites loads. Any path answers the current host document,
  // so a visual that navigates away meets the same unanswered ping as the unserved page.
  hostServer = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' })
    response.end(currentHostDocument)
  })
  const host = hostServer
  if (!host) {
    throw new Error('host server was not created')
  }
  await new Promise((resolve) => host.listen(0, '127.0.0.1', () => resolve(undefined)))
  const hostAddress = host.address()
  if (!hostAddress || typeof hostAddress === 'string') {
    throw new Error('host server did not bind to a TCP port')
  }
  hostOrigin = `http://127.0.0.1:${hostAddress.port}`
  const executablePath = process.env.QUIRKY_MOBILE_WEB_RENDER_BROWSER
  browsers.chromium = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {})
  })
  browsers.webkit = await webkit.launch({ headless: true }).catch(() => null)
}, 300_000)

afterAll(async () => {
  await browsers.chromium?.close()
  await browsers.webkit?.close()
  shellServer?.close()
  hostServer?.close()
})

/** @param {Page} page */
async function visualFrame(page) {
  await expect.poll(() => page.frames().length).toBe(2)
  const frame = page.frames().find((one) => one !== page.mainFrame())
  if (!frame) {
    throw new Error('visual frame not found')
  }
  return frame
}

/** @param {Frame} frame */
const readMarker = (frame) =>
  frame.evaluate(() => /** @type {Window & VisualMarkerWindow} */ (window).marker)

/**
 * The native host page with one visual, in its own context, served like the WebView loads it.
 * @param {Browser} browser
 * @param {string} [html]
 */
async function openNativeHost(browser, html = VISUAL) {
  if (!buildNativeChatVisualDocument || !buildMobileNativeChatVisualHostDocument || !hostOrigin) {
    throw new Error('native host builders and origin are not initialized')
  }
  const buildVisualDocument = buildNativeChatVisualDocument
  const buildHostDocument = buildMobileNativeChatVisualHostDocument
  const origin = hostOrigin
  const context = await browser.newContext()
  const page = await context.newPage()
  try {
    const visualDocument = buildVisualDocument({ html, channel: 'c1', theme: THEME })
    const host = buildHostDocument({
      visualDocument,
      channel: 'c1',
      token: 'token',
      title: 'Visual',
      mode: 'fullscreen',
      pongTimeoutMs: PONG_TIMEOUT_MS
    })
    currentHostDocument = host.replace('\u003chead>\n', `\u003chead>\n${BRIDGE}\n`)
    await page.goto(`${origin}/`)
    const frame = await visualFrame(page)
    await expect
      .poll(() =>
        readMarker(frame)
          .then((marker) => typeof marker)
          .catch(() => null)
      )
      .toBe('string')
    return { context, page, frame }
  } catch (error) {
    await context.close()
    throw error
  }
}

/** @param {Page} page */
const escaped = (page) =>
  page.evaluate(() => {
    const sent = /** @type {Window & VisualSentWindow} */ (window).sent
    return sent?.some((message) => message.kind === 'escaped') ?? false
  })

/**
 * Longer than the host waits for an answer, so a missing one would have been reported.
 * @param {Page} page
 */
const outlastTheAnswer = (page) => page.waitForTimeout(PONG_TIMEOUT_MS * 3)

/**
 * @param {Browser} browser
 * @param {string} html
 * @param {(frame: Frame) => Promise<void>} leave
 */
async function expectVisualRetired(browser, html, leave) {
  const { context, page, frame } = await openNativeHost(browser, html)
  try {
    /** @type {string[]} */
    const navigated = []
    page.on('framenavigated', (navigatedFrame) => {
      if (navigatedFrame !== page.mainFrame()) {
        navigated.push(navigatedFrame.url())
      }
    })

    await leave(frame)
    // Genuine blank first: the child really navigated to about:blank and its shell is gone,
    // instead of trusting that triggering the leave worked in this engine.
    await expect.poll(() => navigated.includes('about:blank')).toBe(true)
    await expect
      .poll(() =>
        readMarker(frame)
          .then((marker) => typeof marker)
          .catch(() => null)
      )
      .not.toBe('string')
    // The host retires after two missed pong windows; allow several for CI scheduling.
    await expect.poll(() => escaped(page), { timeout: PONG_TIMEOUT_MS * 6 }).toBe(true)
    expect(await page.evaluate(() => document.querySelector('iframe'))).toBeNull()
  } finally {
    await context.close()
  }
}

for (const engine of ['chromium', 'webkit']) {
  describeEngines(
    `a chat visual's in-page links on ${engine}`,
    () => {
      const browser = () => {
        const one = browsers[engine]
        if (!one) {
          throw new Error(`${engine} is not installed for playwright-core`)
        }
        return one
      }

      it('moves within the visual in the app, and the host keeps it', async () => {
        const { context, page, frame } = await openNativeHost(browser())
        try {
          const marker = await readMarker(frame)
          expect(await frame.evaluate(() => document.baseURI)).toBe('about:srcdoc')
          await frame.click('#to-s2')
          await outlastTheAnswer(page)
          expect(await frame.evaluate(() => document.querySelector(':target')?.id)).toBe('s2')
          await frame.click('#to-route')
          await frame.evaluate(() => history.pushState(null, '', '#/pushed'))
          await outlastTheAnswer(page)
          expect(await frame.evaluate(() => location.href)).toBe('about:srcdoc#/pushed')
          expect(await readMarker(frame)).toBe(marker)
          expect(await escaped(page)).toBe(false)
        } finally {
          await context.close()
        }
      })

      it("refuses a base the visual declares, so the shell's stays", async () => {
        const own = '<head><base href="https://example.com/"></head>'
        const { context, frame } = await openNativeHost(browser(), own + VISUAL)
        try {
          expect(await frame.evaluate(() => document.baseURI)).toBe('about:srcdoc')
          await frame.evaluate(() => {
            const base = document.createElement('base')
            base.href = 'https://example.com/'
            document.head.prepend(base)
          })
          expect(await frame.evaluate(() => document.baseURI)).not.toMatch(/^https:/)
        } finally {
          await context.close()
        }
      })

      it('still retires a visual that went blank, from a link or a navigation', async () => {
        await expectVisualRetired(browser(), VISUAL, async (frame) => {
          await frame
            .evaluate(() => {
              location.href = 'about:blank'
            })
            .catch(() => {})
        })
        await expectVisualRetired(browser(), BLANK_LINK_VISUAL, async (frame) => {
          await frame.click('#to-blank')
        })
      })

      it('keeps a visual that reran its own page, which is the same host-owned document', async () => {
        const { context, page, frame } = await openNativeHost(browser())
        try {
          const marker = await readMarker(frame)
          await frame.evaluate(() => location.reload()).catch(() => {})
          await outlastTheAnswer(page)
          await expect.poll(() => readMarker(frame)).not.toBe(marker)
          expect(await escaped(page)).toBe(false)
        } finally {
          await context.close()
        }
      })

      it('moves within the sealed visual on the web shell, under its shipped policy', async () => {
        const context = await browser().newContext()
        try {
          const page = await context.newPage()
          if (!shellOrigin) {
            throw new Error('shell server origin is not initialized')
          }
          await page.goto(`${shellOrigin}/`)
          const frame = await visualFrame(page)
          await frame.click('#to-s2')
          await expect.poll(() => frame.url()).toBe('about:srcdoc#s2')
        } finally {
          await context.close()
        }
      })
    },
    120_000
  )
}
