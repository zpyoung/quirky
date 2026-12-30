import { expect, type Page } from '@stablyai/playwright-test'
import type { StoryEnvironment } from '../../config/storybook/environment'
import { capture } from './helpers/plugin-agent-chat-steps'
import { test } from './helpers/storybook-server'

const executablePath = process.env.QUIRKY_BROWSER_EXECUTABLE
test.use({
  channel: process.env.CI && !executablePath ? 'chrome' : undefined,
  launchOptions: { executablePath },
  headless: true,
  viewport: { width: 1280, height: 900 }
})

const panelSelector = 'iframe[title="Issues"]'
const issueTitle = 'Keep the selected issue visible after refresh'
const issueRow = /QRK-1\b.*Keep the selected issue visible after refresh/
const emptyMessage = 'No issues here. Change filters or file a new issue.'
const draftTitle = 'Restore scroll position in the file browser'
const problems = [
  [{ connection: 'offline' }, /offline/i],
  [{ connection: 'reconnecting' }, /reconnecting/i],
  [{ data: 'error' }, /could not load issues/i]
] as const

function previews(page: Page, origin: string) {
  async function open(id: string, environment: Partial<StoryEnvironment> = {}) {
    const globals = Object.entries(environment)
      .map(([name, value]) => `${name}:${value}`)
      .join(';')
    await page.goto(
      `${origin}/iframe.html?id=${id}&viewMode=story${globals ? `&globals=${globals}` : ''}`,
      { waitUntil: 'domcontentloaded' }
    )
  }

  return {
    open,
    async panel(
      story: 'board' | 'detail' | 'empty' | 'new-issue' | 'list' | 'triage',
      environment?: Partial<StoryEnvironment>
    ) {
      await open(`plugins-issues--${story}`, environment)
      await expect(page.locator(panelSelector)).toHaveAttribute('sandbox', 'allow-scripts')
      return page.frameLocator(panelSelector)
    },
    design(story: 'queue' | 'workbench' | 'flow', environment?: Partial<StoryEnvironment>) {
      return open(`plugins-issues-designs--${story}`, environment)
    }
  }
}

// Storybook servers for the same config share Vite's dependency cache.
test.describe.configure({ mode: 'default' })

test('exercises the Issues plugin in the manager and resets state when switching stories', async ({
  page,
  storybookOrigin: origin
}, testInfo) => {
  await test.step('Review the Issues list and board in the manager', async () => {
    await page.goto(`${origin}/?path=/story/plugins-issues--list`, {
      waitUntil: 'domcontentloaded'
    })
    const preview = page.frameLocator('#storybook-preview-iframe')
    const list = preview.frameLocator(panelSelector)
    const row = list.getByRole('button', { name: issueRow })
    await expect(row).toBeVisible({ timeout: 30_000 })
    await expect(preview.locator(panelSelector)).toHaveAttribute('sandbox', 'allow-scripts')
    await expect(list.getByRole('button', { name: 'List', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await capture(page, testInfo, 'storybook-issues-list')

    await row.click()
    const selected = list.getByRole('heading', { level: 1, name: issueRow })
    await expect(selected).toBeVisible()
    await expect(selected.getByRole('button', { name: issueTitle, exact: true })).toBeVisible()
    await list.getByRole('button', { name: 'Back to issues' }).click()

    await list.getByRole('button', { name: 'Board', exact: true }).click()
    const card = list.getByRole('article', { name: 'QRK-1', exact: true })
    await expect(card).toBeVisible()
    await list.getByRole('searchbox', { name: 'Search', exact: true }).fill('no-matching-issue')
    await list.getByRole('button', { name: 'Apply', exact: true }).click()
    await expect(card).toHaveCount(0)
    await list.getByRole('button', { name: 'Clear', exact: true }).click()
    await expect(card).toBeVisible()

    await test.step('Switching stories in the manager restores the Issues board', async () => {
      await list.getByRole('button', { name: 'List', exact: true }).click()
      await expect(row).toBeVisible()
      await expect(card).toHaveCount(0)
      const managerTimeOrigin = await page.evaluate(() => performance.timeOrigin)
      const previewBody = preview.locator('body')
      const previewTimeOrigin = await previewBody.evaluate(() => performance.timeOrigin)
      // Storybook reloads the preview if a switch interrupts a pending render.
      const waitForStory = (story: 'list' | 'board' | 'detail') =>
        expect
          .poll(() =>
            previewBody.evaluate(() => {
              // SAFETY: Storybook installs its channel on the preview window before rendering.
              const { __STORYBOOK_ADDONS_CHANNEL__: channel } = window as typeof window & {
                __STORYBOOK_ADDONS_CHANNEL__: {
                  last(event: 'storyFinished'): [{ storyId: string }] | undefined
                }
              }
              return channel.last('storyFinished')?.[0].storyId
            })
          )
          .toBe(`plugins-issues--${story}`)
      const boardStory = page.locator('[data-item-id="plugins-issues--board"]')
      const detailStory = page.locator('[data-item-id="plugins-issues--detail"]')
      const inProgress = list.locator('[data-status="in_progress"]').getByRole('article', {
        name: 'QRK-1',
        exact: true
      })
      const done = list.locator('[data-status="done"]').getByRole('article', {
        name: 'QRK-1',
        exact: true
      })

      await waitForStory('list')
      await boardStory.click()
      await expect(page).toHaveURL(/[?&]path=\/story\/plugins-issues--board(?:&|$)/)
      await waitForStory('board')
      await expect(inProgress).toBeVisible()
      await list.getByRole('combobox', { name: 'Move QRK-1', exact: true }).selectOption('done')
      await expect(done).toBeVisible()
      await expect(inProgress).toHaveCount(0)

      await detailStory.click()
      await expect(page).toHaveURL(/[?&]path=\/story\/plugins-issues--detail(?:&|$)/)
      await waitForStory('detail')
      await expect(selected).toBeVisible()

      await boardStory.click()
      await expect(page).toHaveURL(/[?&]path=\/story\/plugins-issues--board(?:&|$)/)
      await waitForStory('board')
      await expect(inProgress).toBeVisible()
      await expect(done).toHaveCount(0)
      expect(await page.evaluate(() => performance.timeOrigin)).toBe(managerTimeOrigin)
      expect(await previewBody.evaluate(() => performance.timeOrigin)).toBe(previewTimeOrigin)
      await capture(page, testInfo, 'storybook-issues-board-reset')
    })
  })
})

test('exercises standalone Issues previews and their URL globals', async ({
  page,
  storybookOrigin: origin
}, testInfo) => {
  const { panel: openStory } = previews(page, origin)
  await test.step('Review the standalone board, detail, triage, empty and creation states', async () => {
    const board = await openStory('board')
    await expect(board.getByRole('article', { name: 'QRK-1', exact: true })).toBeVisible()
    await capture(page, testInfo, 'storybook-issues-board')
    await board.getByRole('combobox', { name: 'Move QRK-1', exact: true }).selectOption('done')
    await expect(
      board.locator('[data-status="done"]').getByRole('article', { name: 'QRK-1' })
    ).toBeVisible()

    const detail = await openStory('detail')
    await expect(detail.getByRole('heading', { level: 1, name: issueRow })).toBeVisible()
    await capture(page, testInfo, 'storybook-issues-detail')
    const markDone = detail.getByRole('button', { name: 'Mark done' })
    await expect(markDone).toBeVisible()
    await markDone.click()
    await expect(markDone).toHaveCount(0)
    await detail.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(markDone).toBeVisible()

    const triage = await openStory('triage', { theme: 'light' })
    await expect(triage.getByRole('heading', { name: 'Needs triage' })).toBeVisible()
    await expect(triage.locator('html')).toHaveClass('light')
    await capture(page, testInfo, 'storybook-issues-triage')

    const empty = await openStory('empty')
    await expect(empty.getByText(emptyMessage, { exact: true })).toBeVisible()
    await expect(empty.getByRole('button', { name: issueRow })).toHaveCount(0)
    await capture(page, testInfo, 'storybook-issues-empty')

    const create = await openStory('new-issue')
    await expect(
      create.getByRole('heading', { level: 1, name: 'New issue', exact: true })
    ).toBeVisible()
    await expect(create.getByRole('textbox', { name: 'Title', exact: true })).toBeEditable()
    await capture(page, testInfo, 'storybook-issues-new-issue')
    await create.getByRole('textbox', { name: 'Title', exact: true }).fill(draftTitle)
    await create.getByRole('button', { name: 'File issue' }).click()
    await expect(create.getByRole('heading', { name: new RegExp(draftTitle) })).toBeVisible()

    const restored = await openStory('list')
    await expect(restored.getByRole('button', { name: issueRow })).toBeVisible()
    await expect(restored.getByText(draftTitle)).toHaveCount(0)
  })

  await test.step('URL globals change the sandboxed Issues panel without leaking into defaults', async () => {
    const panel = await openStory('list', {
      theme: 'light',
      workspace: 'folder',
      connection: 'remote',
      data: 'empty'
    })
    const project = panel.getByRole('combobox', { name: 'Project or folder', exact: true })
    await expect(project).toBeVisible()
    await expect(
      project.getByRole('option', { name: 'Quirky Remote Folder (folder)', exact: true })
    ).toHaveJSProperty('selected', true)
    await expect(panel.locator('html')).toHaveClass('light')
    await expect(panel.getByText(emptyMessage, { exact: true })).toBeVisible()
    await capture(page, testInfo, 'storybook-issues-remote-folder-empty')

    for (const [environment, problem] of problems) {
      const blocked = await openStory('list', environment)
      await expect(blocked.getByRole('alert')).toContainText(problem)
    }

    const defaults = await openStory('list')
    await expect(defaults.getByRole('button', { name: issueRow })).toBeVisible()
    const defaultProject = defaults.getByRole('combobox', {
      name: 'Project or folder',
      exact: true
    })
    await expect(defaultProject.getByRole('option')).toHaveText(['Quirky'])
    await expect(defaults.locator('html')).toHaveClass('dark')
  })
})

test('exercises the standalone Issues design alternatives', async ({
  page,
  storybookOrigin: origin
}, testInfo) => {
  const { design } = previews(page, origin)
  const inspector = page.getByRole('region', { name: 'Issue inspector' })

  await test.step('Review the queue, workbench and flow interactions', async () => {
    await design('queue')
    const first = page.locator('#queue-QRK-1')
    await expect(first).toContainText(issueTitle)
    await capture(page, testInfo, 'issues-queue')
    await first.focus()
    await first.press('j')
    await expect(page.locator('#queue-QRK-7')).toBeFocused()
    await page.keyboard.press('Enter')
    const drawer = page.getByRole('dialog', { name: 'Issue details' })
    await expect(drawer).toContainText('Restore the last filter')
    await page.keyboard.press('Escape')
    await expect(page.locator('#queue-QRK-7')).toBeFocused()

    await first.click()
    await expect(drawer.getByRole('heading', { name: issueTitle })).toBeVisible()
    await expect(drawer.getByRole('region', { name: 'Discussion' })).toContainText('Codex')
    await expect
      .poll(() =>
        drawer.evaluate((node) => {
          const rect = node.getBoundingClientRect()
          return rect.right === innerWidth && rect.left > 0 && rect.height === innerHeight
        })
      )
      .toBe(true)
    await capture(page, testInfo, 'issues-queue-drawer')
    await drawer.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(first).toBeFocused()

    const search = page.getByLabel('Search issues')
    await search.fill('QRK-3')
    await expect(first).toHaveCount(0)
    await page.locator('#queue-QRK-3').click()
    await drawer.getByRole('button', { name: 'Move QRK-3 from Triage' }).click()
    await page.getByRole('menuitem', { name: /Done/ }).click()
    await expect(drawer.getByRole('button', { name: 'Move QRK-3 from Done' })).toBeVisible()
    await page.mouse.click(24, 180)
    await expect(drawer).toHaveCount(0)
    await expect(search).toBeFocused()
    await expect(search).toHaveValue('QRK-3')
    await expect(page.getByText('No matching issues')).toBeVisible()

    await design('workbench')
    await expect(inspector.getByRole('heading', { name: issueTitle })).toBeVisible()
    await capture(page, testInfo, 'issues-workbench')
    await page.locator('#workbench-QRK-3').click()
    await expect(inspector).toContainText('unsent issue draft')
    await page.getByLabel('Comment', { exact: true }).fill('Keep the draft when reconnecting.')
    await page.getByRole('button', { name: 'Add comment' }).click()
    await expect(inspector.getByRole('article')).toContainText('Keep the draft when reconnecting.')
    await page.setViewportSize({ width: 375, height: 760 })
    await page.getByTestId('workbench-back').click()
    await expect(page.locator('#workbench-QRK-1')).toBeVisible()
    await page.setViewportSize({ width: 1280, height: 900 })

    await design('flow', { theme: 'light' })
    await expect(page.getByTestId('flow-lane-in_progress')).toContainText(issueTitle)
    await capture(page, testInfo, 'issues-flow')
    await page.getByRole('button', { name: 'Move QRK-1 from In progress' }).click()
    await page.getByRole('menuitem', { name: /Done/ }).click()
    await page.getByTestId('flow-closed').click()
    await expect(page.getByTestId('flow-lane-done')).toContainText(issueTitle)
    await page.locator('#new-issue').click()
    await page.getByLabel('Title', { exact: true }).fill(draftTitle)
    await page.getByRole('button', { name: 'File issue' }).click()
    await expect(page.getByRole('dialog')).toContainText(draftTitle)
  })

  await test.step('Issues designs handle empty, overloaded, and difficult content fixtures', async () => {
    await design('queue', { workspace: 'folder', data: 'empty' })
    await expect(page.getByText('Quirky Folder', { exact: true })).toBeVisible()
    await expect(page.getByText('No matching issues', { exact: true })).toBeVisible()
    await expect(page.getByRole('status')).toHaveText('0 issues')

    await design('queue', { workspace: 'worktree', data: 'overloaded' })
    await page.getByRole('button', { name: 'All', exact: true }).click()
    const resultCount = page.getByRole('status')
    await expect(resultCount).toHaveText(/^\d{3,} issues$/)
    const total = Number.parseInt(await resultCount.innerText(), 10)
    expect(total).toBeGreaterThanOrEqual(120)
    await page.getByLabel('Search issues').fill(issueTitle)
    await expect(page.getByRole('button', { name: issueRow })).toBeVisible()
    expect(Number.parseInt(await resultCount.innerText(), 10)).toBeLessThan(total)

    for (const [content, query] of [
      ['longNames', 'Workspace synchronization'],
      ['unicode', '東京']
    ] as const) {
      await design('queue', { content })
      await page.getByLabel('Search issues').fill(query)
      await expect(
        page.getByRole('button', { name: new RegExp(`QRK-1\\b.*${query}`) })
      ).toBeVisible()
    }

    await page.setViewportSize({ width: 375, height: 760 })
    await design('workbench', { content: 'longPaths', connection: 'remote' })
    await expect(page.getByText('Quirky Remote', { exact: true })).toBeVisible()
    const longTitle = inspector.getByRole('heading', { name: /packages\/workspaces\// })
    await expect(longTitle).toBeVisible()
    await expect(inspector.getByText(/^packages\/workspaces\//)).toBeVisible()
    await expect
      .poll(() =>
        longTitle.evaluate(
          (node) =>
            node.getBoundingClientRect().right <= innerWidth && node.scrollWidth <= node.clientWidth
        )
      )
      .toBe(true)
    await capture(page, testInfo, 'issues-workbench-long-path-narrow')
    await page.setViewportSize({ width: 1280, height: 900 })

    for (const [environment, problem] of problems) {
      await design('queue', environment)
      await expect(page.getByRole('alert')).toContainText(problem)
    }
    await design('queue')
    await expect(page.getByRole('button', { name: issueRow })).toBeVisible()
    await expect(page.getByRole('alert')).toHaveCount(0)
  })
})

test('renders the standalone token gallery and Button playground', async ({
  page,
  storybookOrigin: origin
}, testInfo) => {
  const { open } = previews(page, origin)
  await test.step('the token gallery compares themes at desktop and narrow widths', async () => {
    await open('design-tokens--gallery')
    const dark = page.getByRole('region', { name: 'Dark', exact: true })
    const light = page.getByRole('region', { name: 'Light', exact: true })
    for (const region of [dark, light]) {
      await expect(region.getByText('--background', { exact: true })).toBeVisible()
      await expect(
        region.getByRole('heading', { name: 'Semantic colors and contrast', exact: true })
      ).toBeVisible()
    }
    const [darkBackground, lightBackground] = await Promise.all(
      [dark, light].map((region) =>
        region.evaluate((node) => getComputedStyle(node).backgroundColor)
      )
    )
    expect(darkBackground).not.toBe(lightBackground)
    await capture(page, testInfo, 'design-tokens-gallery')

    await page.setViewportSize({ width: 375, height: 760 })
    for (const region of [dark, light]) {
      await expect
        .poll(() =>
          region.evaluate((node) => {
            const bounds = node.getBoundingClientRect()
            return (
              bounds.left >= 0 && bounds.right <= innerWidth && node.scrollWidth <= node.clientWidth
            )
          })
        )
        .toBe(true)
    }
    await capture(page, testInfo, 'design-tokens-gallery-narrow')
    await page.setViewportSize({ width: 1280, height: 900 })
  })

  await open('primitives-button--playground')
  await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeEnabled()
})

test('keeps confirmation dialogs inside narrow Storybook Docs previews', async ({
  page,
  storybookOrigin: origin
}, testInfo) => {
  await page.setViewportSize({ width: 375, height: 760 })
  await page.goto(`${origin}/iframe.html?id=controls-shortcuts--docs&viewMode=docs`, {
    waitUntil: 'domcontentloaded'
  })
  const notice = page.locator('#story--controls-shortcuts--acknowledge-notice')
  await notice.getByRole('button', { name: 'Open prompt' }).click()
  const dialog = page.getByRole('dialog', { name: 'Worktree is unavailable' })
  await expect(dialog).toBeInViewport({ ratio: 1 })
  await expect(dialog.getByRole('button', { name: 'Got it' })).toBeEnabled()
  await capture(page, testInfo, 'storybook-controls-confirmation-docs')
  await dialog.getByRole('button', { name: 'Got it' }).click()
  await expect(dialog).toHaveCount(0)
  const rename = page.locator('#story--controls-shortcuts--confirmation-with-field')
  await rename.getByRole('button', { name: 'Open prompt' }).click()
  const form = page.getByRole('dialog', { name: 'Rename worktree' })
  await expect(form).toBeInViewport({ ratio: 1 })
  await expect(form.getByRole('textbox', { name: 'Worktree name' })).toBeEditable()
  await expect(form.getByRole('button', { name: 'Rename' })).toBeEnabled()
  await capture(page, testInfo, 'storybook-controls-rename-docs')
})

test('reviews the Issues collection and submits a CoLab comment', async ({
  request,
  page,
  storybookOrigin: origin
}, testInfo) => {
  await test.step('Review the design previews and comment on the workbench', async () => {
    await page.goto(`${origin}/?path=/story/colab-collection-issues-designs--collection`, {
      waitUntil: 'domcontentloaded'
    })
    const preview = page.frameLocator('#storybook-preview-iframe')
    for (const id of ['queue', 'workbench', 'flow']) {
      const story = preview.frameLocator(`iframe[src*="plugins-issues-designs--${id}"]`)
      await expect(story.locator(`#${id}-QRK-1`)).toContainText(issueTitle, { timeout: 30_000 })
    }
    await capture(page, testInfo, 'issues-colab')
    await preview.locator('[data-colab-comments-toggle]').click()
    const surface = preview.locator('[data-colab-comment-surface="workbench"]')
    await expect(surface).toBeVisible()
    const target = preview
      .frameLocator('iframe[src*="plugins-issues-designs--workbench"]')
      .locator('#new-issue')
    // CoLab scales each iframe and intercepts clicks on the covering comment surface.
    const point = await target.evaluate((button) => {
      const rect = button.getBoundingClientRect()
      return {
        x: (rect.x + rect.width / 2) / innerWidth,
        y: (rect.y + rect.height / 2) / innerHeight
      }
    })
    const box = await surface.boundingBox()
    if (!box) {
      throw new Error('CoLab did not display the comment surface')
    }
    await page.mouse.click(box.x + box.width * point.x, box.y + box.height * point.y)
    const draft = preview.locator('[data-colab-draft]')
    await expect(draft).toContainText('New issue')
    const feedback = 'Keep the new issue action next to the project name.'
    await draft.getByRole('textbox').fill(feedback)
    await draft.getByRole('button', { name: 'Comment', exact: true }).click()
    await expect(preview.locator('[data-colab-pin]')).toHaveCount(1)
    await capture(page, testInfo, 'issues-colab-comment')
    const rpc = await request.post(`${origin}/colab/mcp`, {
      headers: { Accept: 'application/json, text/event-stream' },
      data: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'list_threads',
          arguments: { collectionId: 'issues-designs', waitingOn: 'agent' }
        }
      }
    })
    expect(rpc.ok()).toBeTruthy()
    const response = await rpc.json()
    expect(JSON.parse(response.result.content[0].text).threads).toContainEqual(
      expect.objectContaining({
        body: feedback,
        location: expect.objectContaining({
          storyId: 'plugins-issues-designs--workbench',
          type: 'element',
          name: 'New issue'
        })
      })
    )
  })
})
