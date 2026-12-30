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

  const projectRepository = (preview: FrameLocator, address: string) =>
    preview.getByRole('button', { name: new RegExp(address.replaceAll('.', '\\.'), 'i') })
  const repositoryBrowser = (preview: FrameLocator) =>
    preview.getByRole('region', { name: 'Repository browser preview' })

  await review(
    'workspaces-sidebar--projects-with-remotes',
    'Workspaces',
    async (preview) => {
      const beacon = preview.locator('[data-repo-header-id]').filter({ hasText: 'Beacon' })
      await beacon.getByText('Beacon', { exact: true }).click()
      await expect(beacon).toHaveAttribute('aria-expanded', 'false')

      const shortcut = projectRepository(preview, 'github.com/zach/beacon')
      await shortcut.press('Enter')
      await expect(preview.getByText('Beacon · Index metrics')).toBeVisible()
      const browser = repositoryBrowser(preview)
      await expect(browser.getByRole('tabpanel')).toHaveText('https://github.com/zach/beacon')
      await expect(beacon).toHaveAttribute('aria-expanded', 'false')

      await browser.getByRole('tab', { name: 'Issue 42' }).click()
      await expect(browser.getByRole('tabpanel')).toHaveText(
        'https://github.com/zach/beacon/issues/42'
      )
      await shortcut.press('Space')
      const homepage = browser.getByRole('tab', { name: 'GitHub', exact: true })
      await expect(homepage).toHaveCount(1)
      await expect(homepage).toHaveAttribute('aria-selected', 'true')
      await expect(browser.getByRole('tab', { name: 'Issue 42' })).toBeVisible()
      await expect(beacon).toHaveAttribute('aria-expanded', 'false')

      await projectRepository(preview, 'gitlab.com/team/atlas').click()
      await expect(preview.getByText('Atlas · Keyboard shortcuts')).toBeVisible()
      await expect(browser.getByRole('tabpanel')).toHaveText('https://gitlab.com/team/atlas')
      await expect(browser.getByRole('tab', { name: 'Issue 42' })).toHaveCount(0)
      await shortcut.click()
      await expect(browser.getByRole('tabpanel')).toHaveText('https://github.com/zach/beacon')
    },
    'repository-shortcut'
  )

  await review(
    'workspaces-sidebar--repository-chooser',
    'Workspaces',
    async (preview) => {
      const atlas = preview.locator('[data-repo-header-id]').filter({ hasText: 'Atlas' })
      await expect(atlas).toBeVisible()
      await expect(atlas.getByRole('button', { name: /repository/i })).toHaveCount(0)

      const chooser = preview.getByRole('button', { name: /choose.*remote/i })
      await chooser.press('Enter')
      const mirror = preview.getByRole('menuitem', { name: /mirror.*github\.com\/ops\/beacon/ })
      const release = preview.getByRole('menuitem', { name: /release.*gitlab\.com\/team\/beacon/ })
      await expect(mirror).toBeVisible()
      await expect(release).toBeVisible()
      await expect(mirror).toBeFocused()
      await mirror.press('Escape')
      await expect(chooser).toBeFocused()
      await expect(repositoryBrowser(preview)).toHaveCount(0)

      await chooser.press('ArrowDown')
      await expect(mirror).toBeFocused()
      await mirror.press('ArrowDown')
      await expect(release).toBeFocused()
      await release.press('Enter')
      await expect(repositoryBrowser(preview).getByRole('tabpanel')).toHaveText(
        'https://gitlab.com/team/beacon'
      )
    },
    'repository-chooser'
  )

  for (const [id, addresses] of [
    [
      'bitbucket-and-azure-repos',
      ['bitbucket.org/team/beacon', 'dev.azure.com/team/Apps/_git/atlas']
    ],
    ['codeberg-and-generic-host', ['codeberg.org/team/beacon', 'code.example.org/team/atlas']]
  ] as const) {
    await review(
      `workspaces-sidebar--${id}`,
      'Workspaces',
      async (preview) => {
        for (const address of addresses) {
          await expect(projectRepository(preview, address)).toBeVisible()
        }
      },
      `repository-${id}`
    )
  }

  await review(
    'workspaces-sidebar--narrow-project-links',
    'Workspaces',
    async (preview) => {
      const name = 'Beacon rendering service for desktop'
      const shortcut = projectRepository(preview, 'github.com/zach/beacon')
      await expect(preview.getByText(name, { exact: true })).toBeVisible()
      await shortcut.hover()
      await expect(shortcut).toBeInViewport()
      await expect(
        preview.getByRole('button', { name: `Create workspace for ${name}` })
      ).toBeInViewport()
      const actions = preview.getByRole('button', { name: `Project actions for ${name}` })
      await actions.click()
      await expect(preview.getByRole('menu')).toBeVisible()
      await preview.getByRole('menu').press('Escape')
    },
    'repository-narrow'
  )

  await review(
    'workspaces-sidebar--last-known-repository',
    'Workspaces',
    async (preview) => {
      const shortcut = projectRepository(preview, 'gitlab.com/team/atlas')
      await shortcut.hover()
      await expect(preview.getByRole('tooltip')).toContainText(/last known/i)
      await expect(preview.getByRole('tooltip')).toContainText('team/atlas')
    },
    'repository-last-known'
  )

  await review(
    'workspaces-sidebar--repository-browser-unavailable',
    'Workspaces',
    async (preview) => {
      await expect(preview.getByText(/workspace browser unavailable/i)).toBeVisible()
      await expect(preview.getByText('Keyboard shortcuts', { exact: true })).toBeVisible()
      await expect(repositoryBrowser(preview)).toHaveCount(0)
    },
    'repository-browser-unavailable'
  )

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
