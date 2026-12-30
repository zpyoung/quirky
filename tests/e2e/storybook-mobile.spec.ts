import { expect, type Locator, type Page, type TestInfo } from '@stablyai/playwright-test'
import { test } from './helpers/storybook-server'

// The outer browser hosts Storybook; each story sizes its own production WebView.
test.use({ channel: 'chrome', headless: true, viewport: { width: 1280, height: 1280 } })
test.describe.configure({ timeout: 240_000 })

type Route =
  | 'home'
  | 'agent-history'
  | 'tasks'
  | 'accounts'
  | 'files'
  | 'preview'
  | 'source-control'
  | 'review'
  | 'session'

const routePaths: Record<Route, RegExp> = {
  home: /\/h\/storybook-host\/?$/,
  'agent-history': /\/h\/storybook-host\/agent-history\/[^/]+$/,
  tasks: /\/h\/storybook-host\/tasks\/?$/,
  accounts: /\/h\/storybook-host\/accounts\/?$/,
  files: /\/h\/storybook-host\/files\/[^/]+$/,
  preview: /\/h\/storybook-host\/files\/preview\/[^/]+$/,
  'source-control': /\/h\/storybook-host\/source-control\/[^/]+$/,
  review: /\/h\/storybook-host\/review\/[^/]+$/,
  session: /\/h\/storybook-host\/session\/[^/]+$/
}

async function openStory(page: Page, origin: string, id: string, route: Route, globals?: string) {
  const url = new URL('/iframe.html', origin)
  url.searchParams.set('id', id)
  url.searchParams.set('viewMode', 'story')
  if (globals) {
    url.searchParams.set('globals', globals)
  }
  await page.goto(url.href)
  const selector = `iframe[title="Quirky mobile: ${route}"]`
  const iframe = page.locator(selector)
  const mobile = page.frameLocator(selector)
  const document = mobile.locator('html')
  // These belong to the shipped entry, not the Storybook wrapper. Fail on fallback documents.
  await expect(document).toHaveAttribute('data-quirky-web-entry', 'mounted', { timeout: 30_000 })
  await expect.poll(() => document.evaluate(() => location.pathname)).toMatch(routePaths[route])
  return { iframe, mobile, document }
}

async function captureMobile(iframe: Locator, testInfo: TestInfo, name: string) {
  const path = testInfo.outputPath('appearance-screenshots', `${name}.png`)
  await iframe.screenshot({ path, animations: 'disabled' })
  await testInfo.attach(name, { path, contentType: 'image/png' })
}

test('renders the nine shipped mobile route types inside Storybook', async ({
  storybookOrigin,
  page
}, testInfo) => {
  const routes: { id: string; route: Route; content: string }[] = [
    { id: 'workspaces--default', route: 'home', content: 'Mobile workspace' },
    { id: 'agent-history--default', route: 'agent-history', content: 'Fix the explorer' },
    { id: 'tasks--default', route: 'tasks', content: 'Review mobile layout' },
    { id: 'accounts--default', route: 'accounts', content: 'design@example.com' },
    { id: 'files--typical', route: 'files', content: 'README.md' },
    { id: 'preview--markdown', route: 'preview', content: 'Mobile release notes' },
    { id: 'source-control--typical', route: 'source-control', content: 'layout.ts' },
    { id: 'review--typical', route: 'review', content: 'src/layout.ts' },
    { id: 'session--terminal', route: 'session', content: 'Mobile build' }
  ]
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  for (const { id, route, content } of routes) {
    await test.step(route, async () => {
      const { iframe, mobile } = await openStory(page, storybookOrigin, `mobile-${id}`, route)
      await expect(mobile.getByText(content, { exact: true }).first()).toBeVisible({
        timeout: 15_000
      })
      if (route === 'session') {
        await expect(mobile.locator('#terminal-surface .xterm')).toBeVisible({ timeout: 15_000 })
      }
      await captureMobile(iframe, testInfo, `mobile-${id}`)
      if (route === 'tasks') {
        await mobile.getByText(content, { exact: true }).click()
        await expect(
          mobile.getByText(
            'Check the workspace list at phone and tablet widths, then review the file preview.',
            { exact: true }
          )
        ).toBeVisible()
      }
    })
  }
  expect(errors).toEqual([])
})

test('renders phone, compact landscape and tablet layouts at their actual iframe dimensions', async ({
  storybookOrigin,
  page
}, testInfo) => {
  for (const { story, width, height } of [
    { story: 'phone', width: 390, height: 844 },
    { story: 'compact-landscape', width: 667, height: 375 },
    { story: 'tablet', width: 820, height: 1180 }
  ]) {
    await test.step(`${story} (${width}×${height})`, async () => {
      const id = `mobile-workspaces--${story}`
      const { iframe, mobile, document } = await openStory(page, storybookOrigin, id, 'home')
      await expect(mobile.getByText('Mobile workspace', { exact: true }).first()).toBeVisible()
      await expect(iframe).toHaveCSS('width', `${width}px`)
      await expect(iframe).toHaveCSS('height', `${height}px`)
      expect(
        await document.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
      ).toEqual({ width, height })
      await captureMobile(iframe, testInfo, id)
    })
  }
})

test('exercises mobile keyboard filtering, empty state, and local retry reset', async ({
  storybookOrigin,
  page
}, testInfo) => {
  const history = await openStory(
    page,
    storybookOrigin,
    'mobile-agent-history--default',
    'agent-history'
  )
  const search = history.mobile.getByPlaceholder('Search sessions, repo:, path:')
  const session = history.mobile.getByText('Fix the explorer', { exact: true })
  await expect(session).toBeVisible()
  await search.pressSequentially('no such transcript')
  await expect(search).toBeFocused()
  await expect(history.mobile.getByText('No sessions match your filters.')).toBeVisible()
  await expect(session).toHaveCount(0)
  await search.press('ControlOrMeta+a')
  await search.press('Backspace')
  await expect(search).toHaveValue('')
  await expect(session).toBeVisible()

  const empty = await openStory(
    page,
    storybookOrigin,
    'mobile-agent-history--empty',
    'agent-history'
  )
  await expect(empty.mobile.getByText('No past agent sessions in this scope.')).toBeVisible()
  await expect(empty.mobile.getByText('Fix the explorer', { exact: true })).toHaveCount(0)
  await captureMobile(empty.iframe, testInfo, 'mobile-agent-history--empty')

  const retryId = 'mobile-files--retry'
  const globals = 'data:empty;theme:light'
  const retry = await openStory(page, storybookOrigin, retryId, 'files', globals)
  const failureMessage = 'The fixture could not load this file listing.'
  const failure = retry.mobile.getByText(failureMessage, { exact: true })
  await expect(retry.document).toHaveCSS('color-scheme', 'light')
  // The link's explicit retry state wins over the empty toolbar value.
  await expect(failure).toBeVisible()
  await captureMobile(retry.iframe, testInfo, `${retryId}-before`)
  await retry.mobile.getByText('Retry', { exact: true }).click()
  await expect(retry.mobile.getByText('README.md', { exact: true })).toBeVisible()
  await expect(failure).toBeHidden()
  await captureMobile(retry.iframe, testInfo, `${retryId}-recovered`)

  const other = await openStory(page, storybookOrigin, 'mobile-files--typical', 'files', globals)
  await expect(other.mobile.getByText('No files found', { exact: true })).toBeVisible()
  await expect(other.mobile.getByText('README.md', { exact: true })).toHaveCount(0)
  const reopened = await openStory(page, storybookOrigin, retryId, 'files', globals)
  await expect(reopened.mobile.getByText(failureMessage, { exact: true })).toBeVisible()
  await expect(reopened.mobile.getByText('README.md', { exact: true })).toHaveCount(0)
})

test('closes a GitHub issue locally and restores it when returning to the Tasks story', async ({
  storybookOrigin,
  page
}) => {
  const id = 'mobile-tasks--default'
  const title = 'Review mobile layout'
  const { mobile } = await openStory(page, storybookOrigin, id, 'tasks')
  const issue = mobile.getByText(title, { exact: true })
  await issue.click()
  await mobile.getByText('Close issue', { exact: true }).click()
  await expect(mobile.getByText('Close Issue #41?', { exact: true })).toBeVisible()
  await mobile.getByText('Close Issue', { exact: true }).last().click()

  await expect(mobile.getByText('No matching tasks', { exact: true })).toBeVisible()
  await expect(issue).toHaveCount(0)
  const search = mobile.getByPlaceholder('Search GitHub tasks...')
  await search.fill('is:issue is:closed')
  await search.press('Enter')
  await issue.click()
  await expect(mobile.getByText('Reopen issue', { exact: true })).toBeVisible()
  await expect(
    mobile.getByText(
      'Check the workspace list at phone and tablet widths, then review the file preview.',
      { exact: true }
    )
  ).toBeVisible()

  const other = await openStory(page, storybookOrigin, 'mobile-files--typical', 'files')
  await expect(other.mobile.getByText('README.md', { exact: true })).toBeVisible()
  const reopened = await openStory(page, storybookOrigin, id, 'tasks')
  await reopened.mobile.getByText(title, { exact: true }).click()
  await expect(reopened.mobile.getByText('Close issue', { exact: true })).toBeVisible()
  await expect(reopened.mobile.getByText('Reopen issue', { exact: true })).toHaveCount(0)
})

test('shows distinct preview loading, offline and sandboxed HTML states', async ({
  storybookOrigin,
  page
}, testInfo) => {
  for (const { story, message } of [
    { story: 'loading', message: 'Loading preview...' },
    { story: 'offline', message: 'Waiting for desktop...' }
  ]) {
    await test.step(story, async () => {
      const id = `mobile-preview--${story}`
      const { iframe, mobile } = await openStory(page, storybookOrigin, id, 'preview')
      await expect(mobile.getByText(message, { exact: true })).toBeVisible()
      await expect(mobile.getByText('Mobile release notes', { exact: true })).toHaveCount(0)
      await captureMobile(iframe, testInfo, id)
    })
  }

  const { iframe, mobile } = await openStory(
    page,
    storybookOrigin,
    'mobile-preview--html',
    'preview'
  )
  const html = 'iframe[title="HTML preview"]'
  await expect(mobile.locator(html)).toHaveAttribute(
    'sandbox',
    /^(?:allow-top-navigation-by-user-activation)?$/
  )
  await expect(
    mobile.frameLocator(html).getByRole('heading', { name: 'Mobile release notes', exact: true })
  ).toBeVisible()
  await captureMobile(iframe, testInfo, 'mobile-preview--html')
})
