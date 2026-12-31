import { chromium } from 'playwright'
import { PNG } from 'pngjs'
import { preview } from 'vite'

const LOOPBACK = '127.0.0.1'
const TIMEOUT = 30_000
const PARALLELISM = 3
const DESKTOP = { width: 960, height: 760 }
const MOBILE = { width: 375, height: 760 }
const STORY_ROOT = '#storybook-root'
const OVERLAYS =
  'dialog[open], :popover-open, [role="dialog"], [role="alertdialog"], [role="tooltip"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper], [data-sonner-toast]'
const PREVIEW_CHROME =
  '#storybook-docs, .sb-nopreview, .sb-errordisplay, .sb-preparing-story, .sb-preparing-docs'
// Portals can be outside the canvas, but preview scaffolding is never story content.
const STORY_PORTALS = `body :is(${OVERLAYS}):not(${STORY_ROOT} *, :is(${PREVIEW_CHROME}), :is(${PREVIEW_CHROME}) *)`

async function serve(directory, servers) {
  const server = await preview({
    configFile: false,
    envDir: false,
    appType: 'mpa',
    build: { outDir: directory },
    preview: { host: LOOPBACK, port: 0, strictPort: true, open: false }
  })
  servers.push(server)
  return `http://${LOOPBACK}:${server.httpServer.address().port}`
}

// Listen before Storybook initializes: the story can finish before navigation returns.
function observeStory({ id, portals }) {
  if (window !== window.top) {
    return
  }
  let currentPreview
  const result = (window.__quirkyStorybookReview = { finished: false, played: false, error: null })
  const failure = (error) => {
    result.error ??= Array.isArray(error)
      ? error.map((item) => item?.message ?? String(item)).join('; ')
      : [error?.title, error?.description, error?.message].filter(Boolean).join(': ') ||
        String(error ?? 'Storybook reported a render error')
  }

  Object.defineProperty(window, '__STORYBOOK_PREVIEW__', {
    configurable: true,
    get: () => currentPreview,
    set(value) {
      currentPreview = value
      const channel = value.channel
      channel.on('storyPrepared', (prepared) => {
        const render = value.currentRender
        if (prepared.id !== id || !render?.story?.playFunction || render.story.usesMount) {
          return
        }
        // A fixture can still be installing its host in an effect when the first commit finishes.
        const renderToScreen = render.renderToScreen
        render.renderToScreen = async function (context, canvas) {
          render.renderToScreen = renderToScreen
          const teardown = await renderToScreen.call(this, context, canvas)
          const mounted = () => canvas.hasChildNodes() || document.querySelector(portals)
          if (!mounted()) {
            await new Promise((resolve) => {
              const observer = new MutationObserver(() => {
                if (mounted()) {
                  observer.disconnect()
                  resolve()
                }
              })
              observer.observe(document.body, { childList: true, subtree: true })
            })
          }
          const hover = prepared.parameters?.pseudo?.hover
          const mobile = canvas.querySelector('iframe[src^="/storybook-mobile/index.html"]')
          if (mobile || typeof hover === 'string') {
            await window.__quirkyPrepareInteraction(Boolean(mobile), hover)
          }
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve))
          )
          return teardown
        }
      })
      channel.on('storyRenderPhaseChanged', ({ storyId, newPhase }) => {
        if (storyId === id && newPhase === 'played') {
          result.played = true
        }
      })
      channel.on('storyFinished', ({ storyId, status }) => {
        if (storyId !== id) {
          return
        }
        if (status === 'success') {
          result.finished = true
        } else {
          failure(`Storybook finished with status ${status}`)
        }
      })
      for (const event of [
        'configError',
        'storyErrored',
        'storyThrewException',
        'playFunctionThrewException',
        'unhandledErrorsWhilePlaying'
      ]) {
        channel.on(event, failure)
      }
      channel.on('storyMissing', () => failure(`Story not found: ${id}`))
    }
  })
}

async function waitForPaint(frame, selector, portals, played = false) {
  const content = await frame.waitForFunction(
    ({ selector, portals, played }) => {
      const root = document.querySelector(selector)
      if (!root || document.readyState !== 'complete' || document.fonts.status !== 'loaded') {
        return false
      }
      // The workflow host replaces its fallback after the sandbox reports its height.
      for (const panel of root.querySelectorAll('iframe[data-workflow-panel]')) {
        if (getComputedStyle(panel).opacity === '0') {
          return false
        }
      }
      const visible = (element) =>
        element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      const inViewport = ({ width, height, top, right, bottom, left }) =>
        width > 0 && height > 0 && right > 0 && bottom > 0 && left < innerWidth && top < innerHeight
      const painted = (element) => visible(element) && inViewport(element.getBoundingClientRect())

      const content = document.createTreeWalker(
        root,
        NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT
      )
      for (let node = content.nextNode(); node; node = content.nextNode()) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          if (painted(node)) {
            return true
          }
        } else if (node.textContent.trim() && visible(node.parentElement)) {
          const text = document.createRange()
          text.selectNode(node)
          if (inViewport(text.getBoundingClientRect())) {
            return true
          }
        }
      }

      if (portals) {
        for (const overlay of document.querySelectorAll(portals)) {
          if (painted(overlay)) {
            return true
          }
        }
      }
      return played ? 'empty-after-play' : false
    },
    { selector, portals, played },
    { timeout: TIMEOUT, polling: 50 }
  )
  if (played && (await content.jsonValue()) === 'empty-after-play') {
    return false
  }
  // Chromium suspends animation frames in offscreen plugin documents. Use the visible page's clock.
  await frame.page().waitForFunction(
    async () => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      return true
    },
    null,
    { timeout: TIMEOUT }
  )
  return true
}

// Chromium can paint an opaque srcdoc within another sandbox without exposing its frame to Playwright.
async function sandboxPainted(iframe) {
  const { data, width, height } = PNG.sync.read(await iframe.screenshot({ animations: 'disabled' }))
  let low = 255
  let high = 0
  // Ignore the frame border; require contrast in the document itself.
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      const red = data[4 * (y * width + x)]
      low = Math.min(low, red)
      high = Math.max(high, red)
      if (high - low > 64) {
        return true
      }
    }
  }
  return false
}

async function waitForFrames(frame, selector, portals) {
  const iframes = portals ? `${selector} iframe, ${portals} iframe` : `${selector} iframe`
  for (const iframe of await frame.locator(iframes).all()) {
    if (
      !(await iframe.evaluate((element) => {
        const { width, height } = element.getBoundingClientRect()
        return (
          width > 0 &&
          height > 0 &&
          element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
        )
      }))
    ) {
      continue
    }
    if (
      await iframe.evaluate((element) =>
        element.matches('[data-view-node="html"][sandbox][srcdoc]')
      )
    ) {
      // The wrapper has no content of its own. Its offscreen document may never receive a frame tick.
      await iframe.scrollIntoViewIfNeeded()
      await iframe
        .contentFrame()
        .locator('iframe#agent[sandbox][srcdoc]')
        .waitFor({ state: 'attached' })
      const deadline = Date.now() + TIMEOUT
      while (!(await sandboxPainted(iframe))) {
        if (Date.now() >= deadline) {
          throw new Error('Nested sandbox preview did not paint visible content')
        }
      }
      continue
    }
    // Resolve through the live locator: an iframe can be replaced during mount, and
    // an inline sandbox can paint without a Playwright URL transition.
    const body = iframe.contentFrame().locator('body:not(:empty)')
    if (
      await iframe.evaluate(
        (element) => element.hasAttribute('sandbox') && !element.sandbox.contains('allow-scripts')
      )
    ) {
      await body.waitFor({ state: 'visible' })
      continue
    }
    const documentBody = await body.elementHandle()
    const child = await documentBody.ownerFrame()
    await documentBody.dispose()
    if (!child) {
      throw new Error('A visible story iframe has no document')
    }
    if (
      await iframe.evaluate(
        (element) => element.title === 'Issues' && element.hasAttribute('srcdoc')
      )
    ) {
      // The opaque-origin sandbox loads its fixture via the async host message bridge.
      await child.waitForFunction(
        () => {
          const panel = document.querySelector('main[aria-label="Issues"]')
          return (
            panel &&
            !panel.hasAttribute('aria-busy') &&
            (panel.querySelector('#view')?.childElementCount ||
              panel.querySelector('#feedback[role="alert"]'))
          )
        },
        null,
        { timeout: TIMEOUT }
      )
    }
    await waitForPaint(child, 'body')
    await waitForFrames(child, 'body')
  }
}

function compactPreviewClip(overlaySelector) {
  const { innerWidth: width, innerHeight, scrollX, scrollY } = window
  const { scrollWidth, scrollHeight } = document.scrollingElement
  if (scrollX || scrollY || scrollWidth > width || scrollHeight > innerHeight) {
    return undefined
  }

  // The Storybook root can fill the viewport even when its contents do not.
  const preview = document.createRange()
  preview.selectNodeContents(document.querySelector('#storybook-root'))
  const { top, bottom, height } = preview.getBoundingClientRect()
  if (!height || height >= innerHeight / 2 || top < 0 || bottom > innerHeight) {
    return undefined
  }

  const overlays = document.querySelectorAll(`iframe, ${overlaySelector}`)
  for (const overlay of overlays) {
    if (overlay.checkVisibility({ visibilityProperty: true })) {
      return undefined
    }
  }

  // Keep both sides at the same width without including the unthemed canvas below.
  const y = Math.max(0, Math.floor(top))
  const edge = Math.min(innerHeight, Math.ceil(bottom))
  return { x: 0, y, width, height: edge - y }
}

async function renderStory(page, url) {
  const response = await page.goto(url.href, { waitUntil: 'domcontentloaded' })
  if (!response?.ok()) {
    throw new Error(`iframe.html returned HTTP ${response?.status() ?? 'no response'}`)
  }
  const completion = await page.waitForFunction(() => {
    const result = window.__quirkyStorybookReview
    return result?.error || result?.finished ? result : false
  })
  const { error, played } = await completion.jsonValue()
  if (error) {
    throw new Error(error)
  }
  return played
}

async function captureTheme(browser, origin, story, theme, side, mobile) {
  const page = await browser.newPage({
    viewport: mobile ? MOBILE : DESKTOP,
    hasTouch: mobile,
    colorScheme: theme,
    reducedMotion: 'reduce'
  })
  page.setDefaultTimeout(TIMEOUT)
  let rejectPageError
  const pageError = new Promise((_, reject) => {
    rejectPageError = reject
  })
  page.on('pageerror', rejectPageError)
  try {
    return await Promise.race([
      pageError,
      (async () => {
        await page.exposeBinding(
          '__quirkyPrepareInteraction',
          async ({ frame }, hasMobile, hover) => {
            if (frame !== page.mainFrame()) {
              throw new Error('Only the story canvas can prepare an interaction')
            }
            const canvas = frame.locator(STORY_ROOT)
            if (hasMobile) {
              // The iframe mounts before Expo's deferred route has replaced its empty shell.
              await canvas
                .frameLocator('iframe[src^="/storybook-mobile/index.html"]')
                .locator('#root')
                .filter({ hasText: /\S/ })
                .waitFor({ state: 'visible' })
            }
            if (typeof hover === 'string') {
              // Exercise the native hover rule before the play checks the revealed control.
              await canvas.locator(`css=${hover}`).first().hover()
            }
          }
        )
        await page.addInitScript(observeStory, { id: story.id, portals: STORY_PORTALS })
        const url = new URL('/iframe.html', origin)
        url.search = new URLSearchParams({
          id: story.id,
          viewMode: 'story',
          ...(story.snapshotInitial && { embed: 'true', freeze: 'false' }),
          globals: `theme:${theme}`
        })
        const played = await renderStory(page, url)
        const mobileFrameSize = await page.evaluate((selector) => {
          const iframe = document.querySelector(`${selector} iframe[src^="/storybook-mobile/"]`)
          if (!(iframe instanceof HTMLIFrameElement)) {
            return null
          }
          // Read authored sizes: max-width can already have shrunk the rendered iframe.
          return {
            width: Number.parseFloat(iframe.style.width),
            height: Number.parseFloat(iframe.style.height)
          }
        }, STORY_ROOT)
        if (mobileFrameSize) {
          await page.setViewportSize(mobileFrameSize)
        }
        const frame = page.mainFrame()
        if (!(await waitForPaint(frame, STORY_ROOT, STORY_PORTALS, played))) {
          // A successful play can dismiss the only dialog. Embed renders the authored state without replaying it.
          url.searchParams.set('embed', 'true')
          url.searchParams.set('freeze', 'false')
          await renderStory(page, url)
          await waitForPaint(frame, STORY_ROOT, STORY_PORTALS)
        }
        await waitForFrames(frame, STORY_ROOT, STORY_PORTALS)
        const clip = await page.evaluate(compactPreviewClip, OVERLAYS)
        const screenshot = await page.screenshot({
          clip,
          type: 'jpeg',
          quality: 90,
          caret: 'hide',
          animations: 'disabled'
        })
        return `data:image/jpeg;base64,${screenshot.toString('base64')}`
      })()
    ])
  } catch (error) {
    throw new Error(
      `Could not capture ${side} ${theme} screenshot of ${story.id}: ${error.message}`,
      { cause: error }
    )
  } finally {
    await page.close()
  }
}

async function captureSide(browser, origin, story, side, mobile) {
  return {
    dark: await captureTheme(browser, origin, story, 'dark', side, mobile),
    light: await captureTheme(browser, origin, story, 'light', side, mobile)
  }
}

export async function captureStories({ stories, headDir, baseDir }) {
  if (!stories.length) {
    return []
  }
  const servers = []
  let browser
  try {
    const head = stories.some(({ status }) => status !== 'removed')
      ? await serve(headDir, servers)
      : null
    const base =
      baseDir && stories.some(({ status }) => status !== 'new')
        ? await serve(baseDir, servers)
        : null
    if (head || base) {
      const executablePath = process.env.QUIRKY_BROWSER_EXECUTABLE
      browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' })
    }

    const results = []
    let completed = 0
    let next = 0
    let failed = false
    const workers = Array.from({ length: Math.min(PARALLELISM, stories.length) }, async () => {
      try {
        while (!failed && next < stories.length) {
          const index = next++
          const story = stories[index]
          const mobile = /\bmobile\b/i.test(`${story.title}/${story.name}`)
          const before =
            base && story.status !== 'new'
              ? await captureSide(browser, base, story, 'base', mobile)
              : null
          const after =
            head && story.status !== 'removed'
              ? await captureSide(browser, head, story, 'head', mobile)
              : null
          const { id, title, name, status } = story
          results[index] = { id, title, name, status, before, after }
          completed++
          if (completed % 100 === 0) {
            console.log(`Captured ${completed} of ${stories.length} stories.`)
          }
        }
      } catch (error) {
        failed = true
        throw error
      }
    })
    // Drain active captures before closing Chrome and the servers, including on failure.
    const outcomes = await Promise.allSettled(workers)
    const failure = outcomes.find(({ status }) => status === 'rejected')
    if (failure) {
      throw failure.reason
    }
    return results
  } finally {
    try {
      await browser?.close()
    } finally {
      await Promise.all(servers.map((server) => server.close()))
    }
  }
}
