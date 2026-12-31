import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { runProcess } from '@quirky/process-host'
import { expect, test } from '@stablyai/playwright-test'
import { captureStories } from '../../config/scripts/storybook-review/capture.mjs'
import { renderReview } from '../../config/scripts/storybook-review/render.mjs'
import { selectStories } from '../../config/scripts/storybook-review/select.mjs'
import { capture } from './helpers/plugin-agent-chat-steps'

test.use({ channel: 'chrome', headless: true, viewport: { width: 1280, height: 900 } })
test.skip(!process.env.CI, 'Storybook review browser coverage runs in CI')

const changedId = 'primitives-button--playground'
const relatedId = 'primitives-button--disabled'
const mobileId = 'mobile-hosts--root-navigation'
const dismissedDialogId = 'automation-editor--changed-setup-approval'
const groupSlotId = 'plugins-issues-host--group-slot'
const retrySlotId = 'plugins-evaluations-host--settings-slot-retry'
const workspaceSlotId = 'plugins-workstreams-host--workspace-slot'
const splitRightId = 'tools-terminal--split-right'
const mixedTabsId = 'shell-tabs--mixed-tabs'
const mockReviewId = 'plugins-brainstorm--mock-review'

async function decodedSize(element: Element) {
  if (!(element instanceof HTMLImageElement)) {
    throw new Error('Expected a story screenshot image')
  }
  await element.decode()
  return { width: element.naturalWidth, height: element.naturalHeight }
}

async function run(program: string, args: string[], timeoutMs: number, output?: 'tail') {
  const result = await runProcess(
    {
      program,
      args,
      env: { ...process.env, STORYBOOK_DISABLE_TELEMETRY: '1' },
      timeoutMs,
      terminationBarrier: true
    },
    output
  )
  expect(result.code, `${program} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`).toBe(0)
  return result.stdout
}

test('reviews static Button and mobile stories and captures a portal-only Jira dialog', async ({
  page
}, testInfo) => {
  test.setTimeout(300_000)
  const head = (await run('git', ['rev-parse', 'HEAD'], 10_000)).trim()
  const changes = JSON.parse(
    await run(
      'pnpm',
      [
        'exec',
        'storybook',
        'tools',
        '--config-dir',
        'config/storybook',
        '--no-attach',
        '--json',
        'stories',
        'changed',
        '--since',
        head
      ],
      60_000
    )
  )
  // A fresh CI checkout can exercise the real analyzer without depending on PR history.
  expect(changes.stories).toEqual([])
  await run('pnpm', ['run', 'build:storybook'], 180_000, 'tail')
  const headDir = path.resolve('out/storybook')
  const headIndex = JSON.parse(await readFile(path.join(headDir, 'index.json'), 'utf8'))
  const dialogId = Object.keys(headIndex.entries).find(
    (id) =>
      id.endsWith('--connect-server-token') &&
      headIndex.entries[id].importPath.endsWith('/Tasks/Jira.stories.tsx')
  )
  if (!dialogId) {
    throw new Error('ConnectServerToken is missing from the static Storybook index')
  }
  const selection = { headIndex, baseIndex: headIndex, files: [] }
  expect(selectStories({ ...selection, changes })).toEqual([])

  // Keep change classification independent of the actual branch diff.
  const stories = selectStories({
    ...selection,
    changes: {
      ...changes,
      stories: [
        {
          storyId: changedId,
          importPath: headIndex.entries[changedId].importPath,
          statusValue: 'status-value:modified'
        },
        {
          storyId: relatedId,
          importPath: headIndex.entries[relatedId].importPath,
          statusValue: 'status-value:affected'
        },
        {
          storyId: dialogId,
          importPath: headIndex.entries[dialogId].importPath,
          statusValue: 'status-value:affected'
        },
        {
          storyId: mobileId,
          importPath: headIndex.entries[mobileId].importPath,
          statusValue: 'status-value:modified'
        }
      ]
    }
  })
  expect(stories).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: changedId, status: 'modified' }),
      expect.objectContaining({ id: relatedId, status: 'related' }),
      expect.objectContaining({ id: dialogId, status: 'related' }),
      expect.objectContaining({ id: mobileId, status: 'modified' })
    ])
  )
  const changed = stories.filter(({ id }: { id: string }) => id === changedId)
  const related = stories.filter(({ id }: { id: string }) => id === relatedId)
  const dialog = stories.filter(({ id }: { id: string }) => id === dialogId)
  const mobile = stories.filter(({ id }: { id: string }) => id === mobileId)
  // The same static build serves as a deterministic Git-HEAD baseline for this fixture.
  // Approval dismisses its only dialog. Slot stories mount controls in effects and open opaque frames.
  const interactions = [dismissedDialogId, groupSlotId, retrySlotId, workspaceSlotId].map((id) => {
    const { title, name } = headIndex.entries[id]
    return { id, title, name, status: 'modified' }
  })
  const [comparison, ...interactive] = await captureStories({
    stories: [...changed, ...interactions],
    headDir,
    baseDir: headDir
  })
  const dynamic = selectStories({
    ...selection,
    changes,
    files: [splitRightId, mixedTabsId, mockReviewId].map((id) => headIndex.entries[id].importPath)
  })
  const split = dynamic.filter(({ id }: { id: string }) => id === splitRightId)
  const mixed = dynamic.filter(({ id }: { id: string }) => id === mixedTabsId)
  const mock = dynamic.filter(({ id }: { id: string }) => id === mockReviewId)
  expect(split).toEqual([expect.objectContaining({ snapshotInitial: true })])
  expect(mixed).toEqual([expect.objectContaining({ snapshotInitial: true })])
  const [withoutBaseline, dialogOnly, rootNavigation, terminalSplit, mixedTabs, mockReview] =
    await captureStories({
      stories: [...related, ...dialog, ...mobile, ...split, ...mixed, ...mock],
      headDir,
      baseDir: null
    })
  // A portal or a sandboxed panel must paint more than an empty canvas or a top-left launcher.
  const inspectContent = (src: string) =>
    page.evaluate(async (src) => {
      const image = new Image()
      image.src = src
      await image.decode()
      const { naturalWidth: width, naturalHeight: height } = image
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')
      if (!context) {
        throw new Error('Could not inspect the Storybook screenshot')
      }
      context.drawImage(image, 0, 0)
      const { data } = context.getImageData(width / 4, height / 4, width / 2, height / 2)
      let min = 255
      let max = 0
      for (let i = 0; i < data.length; i += 4) {
        min = Math.min(min, data[i])
        max = Math.max(max, data[i])
      }
      return { width, height, hasContrast: max - min > 64 }
    }, src)
  expect(interactive).toHaveLength(interactions.length)
  for (const shots of [
    dialogOnly.after,
    ...interactive.flatMap(({ before, after }) => [before, after])
  ]) {
    for (const theme of ['dark', 'light'] as const) {
      expect(await inspectContent(shots?.[theme] ?? '')).toEqual({
        width: 960,
        height: 760,
        hasContrast: true
      })
    }
  }
  expect(withoutBaseline.before).toBeNull()
  for (const shots of [
    comparison.before,
    comparison.after,
    withoutBaseline.after,
    rootNavigation.after,
    terminalSplit.after,
    mixedTabs.after,
    mockReview.after
  ]) {
    expect(shots?.dark).toMatch(/^data:image\/jpeg;base64,/)
    expect(shots?.light).toMatch(/^data:image\/jpeg;base64,/)
    expect(shots?.dark).not.toBe(shots?.light)
  }

  const review = {
    base: head,
    head,
    // Use a different real preview on the Before side so swapped columns fail the UI test.
    stories: [{ ...comparison, before: withoutBaseline.after }, withoutBaseline, rootNavigation]
  }
  await page.setContent(renderReview(review, { all: false, embedded: false }))
  await expect(page.getByRole('heading', { name: 'Storybook review', exact: true })).toBeVisible()
  const card = page.locator(`article[data-story-id="${changedId}"]`)
  const relatedCard = page.locator(`article[data-story-id="${relatedId}"]`)
  await expect(card.getByText(comparison.title, { exact: true })).toBeVisible()
  await expect(relatedCard).toBeHidden()
  await expect(page.locator('a[href="./index.html"]')).toBeVisible()
  const storyLink = card.getByRole('link', { name: /^Open in Storybook/ })

  for (const theme of ['Dark', 'Light'] as const) {
    const toggle = page.getByRole('button', { name: theme, exact: true })
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    const key = theme === 'Dark' ? 'dark' : 'light'
    await expect(storyLink).toBeVisible()
    await expect(storyLink).toHaveAttribute(
      'href',
      `./index.html?path=/story/${changedId}&globals=theme:${key}`
    )
    for (const side of ['Before', 'After'] as const) {
      const image = card.getByRole('img', { name: side, exact: true })
      const shots = side === 'Before' ? withoutBaseline.after : comparison.after
      await expect(image).toBeVisible()
      await expect(image).toHaveAttribute('src', shots?.[key] ?? '')
      const { width, height } = await image.evaluate(decodedSize)
      expect(width).toBeGreaterThan(0)
      expect(height).toBeLessThan(width / 2)
    }
    if (theme === 'Dark') {
      await capture(page, testInfo, 'storybook-review-desktop-dark')
    }
  }

  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'All affected', exact: true }).click()
  await expect(relatedCard).toBeVisible()
  await expect(relatedCard.getByRole('img', { name: 'Before', exact: true })).toHaveCount(0)
  const relatedAfter = relatedCard.getByRole('img', { name: 'After', exact: true })
  await expect(relatedAfter).toBeVisible()
  await expect(relatedAfter).toHaveAttribute('src', withoutBaseline.after?.light ?? '')
  const horizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  )
  expect(horizontalOverflow).toBe(0)
  await capture(page, testInfo, 'storybook-review-narrow-light')
  await page.getByRole('button', { name: 'Changed', exact: true }).click()
  await expect(relatedCard).toBeHidden()

  const mobileAfter = page
    .locator(`article[data-story-id="${mobileId}"]`)
    .getByRole('img', { name: 'After', exact: true })
  for (const theme of ['Dark', 'Light'] as const) {
    const key = theme === 'Dark' ? 'dark' : 'light'
    await page.getByRole('button', { name: theme, exact: true }).click()
    await expect(mobileAfter).toHaveAttribute('src', rootNavigation.after?.[key] ?? '')
    // Root Navigation puts its bottom bar at the foot of the authored 390×844 iframe.
    expect(await mobileAfter.evaluate(decodedSize)).toEqual({ width: 390, height: 844 })
    await mobileAfter.scrollIntoViewIfNeeded()
    await capture(page, testInfo, `storybook-review-root-navigation-${key}`)
  }

  const title = 'Button <span data-unescaped-title>unsafe</span> & "quotes"'
  await page.setContent(
    renderReview(
      { ...review, stories: [{ ...review.stories[0], title }, withoutBaseline] },
      { all: true, embedded: true }
    )
  )
  await expect(card).toContainText(title)
  await expect(page.locator('[data-unescaped-title]')).toHaveCount(0)
  await expect(relatedCard).toBeVisible()
  await expect(page.locator('a[href^="./index.html"]')).toHaveCount(0)
})

test('shows a readable empty review', async ({ page }) => {
  await page.setContent(
    renderReview(
      { base: 'a'.repeat(40), head: 'b'.repeat(40), stories: [] },
      { all: false, embedded: false }
    )
  )
  await expect(page.getByRole('heading', { name: 'Storybook review', exact: true })).toBeVisible()
  await expect(page.getByText('No affected stories.', { exact: true })).toBeVisible()
  await expect(page.locator('article[data-story-id]')).toHaveCount(0)
})
