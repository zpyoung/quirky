import { expect, type FrameLocator } from '@stablyai/playwright-test'
import { SELECT_STORY, STORY_FINISHED } from 'storybook/internal/core-events'
import { test } from './helpers/storybook-server'

test.use({ channel: 'chrome', headless: true, viewport: { width: 1280, height: 900 } })

type StoryIndex = {
  entries: Record<string, { id: string; type: string; title: string }>
}

type StorybookWindow = Window & {
  __STORYBOOK_ADDONS_CHANNEL__?: {
    emit(event: string, selection: { storyId: string }): void
    last(event: string): [{ storyId: string; status: 'success' | 'error' }] | undefined
  }
}

const families = [
  ['Agents', 'agents-dashboard--popout-board', 'checkout-speed'],
  ['Automation', 'automation-loops--running-rail', 'Resume'],
  ['Chat', 'chat-conversation--complete', 'Check the keyboard navigation in the workspace picker.'],
  ['Controls', 'controls-actions--button-variants', 'Force stop'],
  ['Design', 'design-tokens--gallery', 'Semantic colors and contrast'],
  ['Review', 'review-checks--retry-check-details', 'Failed jobs'],
  ['Settings', 'settings-general--overview', 'Editor and diffs'],
  ['Setup', 'setup-onboarding--no-detected-agents', /No agents detected on your PATH/],
  ['Tasks', 'tasks-github--issues', 'Keep filter selections on reload'],
  ['Web', 'web-pairing--initial', 'Connect to Quirky'],
  ['Workspaces', 'workspaces-sidebar--projects', 'Projects']
] as const

async function expectStoryFinished(preview: FrameLocator, id: string) {
  await expect
    .poll(
      () =>
        preview.locator('html').evaluate((_, event) => {
          const [result] =
            (window as StorybookWindow).__STORYBOOK_ADDONS_CHANNEL__?.last(event) ?? []
          return result && { storyId: result.storyId, status: result.status }
        }, STORY_FINISHED),
      { message: `Preview finishes rendering ${id} and its play function`, timeout: 45_000 }
    )
    .toEqual({ storyId: id, status: 'success' })
}

async function expectNoPreviewFailure(preview: FrameLocator) {
  await expect(preview.locator('body')).not.toHaveClass(/\bsb-show-(errordisplay|nopreview)\b/)
  await expect(preview.locator('vite-error-overlay')).toBeHidden()
}

test('renders product families and opaque first-party panels from the catalog', async ({
  page,
  request,
  storybookOrigin: origin
}, testInfo) => {
  // Budget for all catalog entries and their first-time Vite transforms, not a single story.
  test.setTimeout(360_000)
  const response = await request.get(`${origin}/index.json`)
  expect(response.ok()).toBe(true)
  const index: StoryIndex = await response.json()
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const failures: { id: string; error: unknown }[] = []
  const preview = page.frameLocator('#storybook-preview-iframe')
  let started = false

  async function review(
    id: string,
    family: string,
    assertContent: (preview: FrameLocator) => Promise<void>,
    screenshot = family.toLowerCase()
  ) {
    errors.length = 0
    async function visit() {
      expect(index.entries[id]).toMatchObject({
        id,
        type: 'story',
        title: expect.stringMatching(`^${family}/`)
      })
      if (!started) {
        await page.goto(`${origin}/?path=/story/${id}`, { waitUntil: 'domcontentloaded' })
        started = true
      } else {
        // Use the preview's select-story event so the manager routes in-place, just as it
        // does for a story link. The sidebar virtualizes rows, including collapsed families.
        await preview.locator('html').evaluate(
          (_, { event, storyId }) => {
            const channel = (window as StorybookWindow).__STORYBOOK_ADDONS_CHANNEL__
            if (!channel) {
              throw new Error('Storybook preview channel is not ready')
            }
            channel.emit(event, { storyId })
          },
          { event: SELECT_STORY, storyId: id }
        )
      }
      await expect(page).toHaveURL((url) => url.searchParams.get('path') === `/story/${id}`)
      await expectStoryFinished(preview, id)
      await assertContent(preview)
      await expectNoPreviewFailure(preview)
      const name = `storybook-${screenshot}`
      const file = testInfo.outputPath('appearance-screenshots', `${name}.png`)
      await page.screenshot({ path: file })
      await testInfo.attach(name, { path: file, contentType: 'image/png' })
      expect(errors).toEqual([])
    }
    try {
      await test.step(id, visit)
    } catch (error) {
      failures.push({ id, error })
      // A failed preview may no longer have a channel. Open the next story in a fresh manager.
      started = false
    }
  }

  for (const [family, id, content] of families) {
    await review(id, family, async (preview) => {
      // Onboarding portals its modal outside the otherwise zero-sized story root.
      const surface =
        family === 'Setup'
          ? preview.getByRole('dialog', { name: /^Quirky onboarding$/ })
          : preview.locator('#storybook-root')
      await expect(surface).toBeVisible()
      await expect(surface.getByText(content).filter({ visible: true }).first()).toBeVisible()
    })
  }

  await review('shell-window--linux-windowed', 'Shell', async (preview) => {
    await expect(preview.getByRole('button', { name: /^Minimize$/ })).toBeVisible()
  })

  await review('tools-browser--page-header', 'Tools', async (preview) => {
    await expect(preview.getByRole('combobox', { name: 'Search or enter URL' })).toBeVisible()
  })

  await review('mobile-accounts--default', 'Mobile', async (preview) => {
    const mobile = preview.frameLocator('iframe[title="Quirky mobile: accounts"]')
    await expect(mobile.getByText('Accounts', { exact: true })).toBeVisible()
    await expect(mobile.getByText(/^Use the agent's own login$/).first()).toBeVisible()
  })

  const panels = [
    [
      'plugins-issues--list',
      'iframe[title="Issues"]',
      (panel: FrameLocator) =>
        panel.getByRole('button', { name: /^QRK-12\b.*Flag stale work after an agent disconnects/ })
    ],
    ['plugins-system-explorer--no-index', 'iframe[title="System Explorer"]', /not indexed yet/],
    ['plugins-pipelines-panel--library', 'iframe[title="Pipelines"]', 'Release readiness (r3)'],
    ['plugins-workstreams--active', 'iframe[title="Workstreams"]', 'Release readiness'],
    [
      'plugins-project-resources--library',
      'iframe[title="Project Resources"]',
      'Observatory release guide'
    ],
    [
      'plugins-ownership--change-detail',
      'iframe[title="Ownership"]',
      'Recover workspace sessions after restart'
    ],
    [
      'plugins-evaluations--run-detail',
      'iframe[title="Evaluations"]',
      'Validate release artifacts'
    ],
    [
      'plugins-brainstorm--questions',
      'iframe[data-workflow-panel="transcript"]',
      'When should saved articles expire?'
    ],
    [
      'plugins-brainstorm--side-panel',
      'iframe[data-workflow-panel="sidePanel"]',
      'Retention · confirmed'
    ]
  ] as const
  for (const [id, selector, content] of panels) {
    await review(
      id,
      'Plugins',
      async (preview) => {
        const frame = preview.locator(selector)
        await expect(frame).toBeVisible()
        await expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
        await expect(frame).toHaveCSS('opacity', '1')
        const panel = preview.frameLocator(selector)
        const target =
          typeof content === 'function'
            ? content(panel)
            : panel.getByText(content, { exact: true }).filter({ visible: true }).first()
        await expect(target).toBeVisible()
      },
      id
    )
  }

  const contributions = [
    ['plugins-navigation-shortcuts--proposed-bindings', 'Open Tasks'],
    ['plugins-multipass--choose-workspace-recipe', 'This Mac'],
    ['plugins-portuguese--saved-pack-unavailable', 'English'],
    ['plugins-pi-bolt--extension-status', 'review: Checks passed'],
    ['plugins-pi-durable--worker-unavailable', /couldn’t find this program/]
  ] as const
  for (const [id, content] of contributions) {
    await review(
      id,
      'Plugins',
      async (preview) => {
        await expect(
          preview.getByText(content, { exact: true }).filter({ visible: true }).first()
        ).toBeVisible()
      },
      id
    )
  }
  if (failures.length > 0) {
    throw new AggregateError(
      failures.map(({ error }) => error),
      `Catalog stories failed: ${failures.map(({ id }) => id).join(', ')}`
    )
  }
})
