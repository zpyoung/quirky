import type { Locator, Page, TestInfo } from '@stablyai/playwright-test'

export const STORY_THEMES = ['light', 'dark'] as const

export const STORY_BROWSER = {
  channel: 'chrome',
  headless: true,
  reducedMotion: 'reduce' as const,
  // Chrome smooths a rounded edge differently each time it redraws only a part of it.
  launchOptions: { args: ['--disable-partial-raster'] }
}

/** Opens one story by itself, without running its play function. */
export async function openStoryPage(
  page: Page,
  origin: string,
  story: string,
  globals: Record<string, string>
): Promise<void> {
  const url = new URL('/iframe.html', origin)
  url.searchParams.set('id', story)
  url.searchParams.set('viewMode', 'story')
  url.searchParams.set('embed', 'true')
  url.searchParams.set(
    'globals',
    Object.entries(globals)
      .map(([name, value]) => `${name}:${value}`)
      .join(';')
  )
  await page.goto(url.href, { waitUntil: 'domcontentloaded' })
}

export async function captureStory(
  target: Page | Locator,
  page: Page,
  testInfo: TestInfo,
  name: string
): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready
    // A theme's colors fade in, and a capture taken meanwhile differs in a few pixels each time.
    const isEnding = ({ effect }: Animation) =>
      Number.isFinite(Number(effect?.getComputedTiming().endTime))
    await Promise.allSettled(
      document
        .getAnimations()
        .filter(isEnding)
        .map(({ finished }) => finished)
    )
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done()))
    )
  })
  const path = testInfo.outputPath('appearance-screenshots', `${name}.png`)
  await target.screenshot({ path, animations: 'disabled', caret: 'hide' })
  await testInfo.attach(name, { path, contentType: 'image/png' })
}
