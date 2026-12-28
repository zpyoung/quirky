import { existsSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { captureIssuePanel } from './helpers/issues-pilot'
import { capture } from './helpers/plugin-agent-chat-steps'
import { prepareLegacyTracker } from './helpers/legacy-tracker-profile'
import { expect, test } from './helpers/quirky-app'
import { createRecordingAgents } from './helpers/recording-agent'
import { createSeededTestRepo } from './helpers/seeded-test-repo'
import type { Page } from '@stablyai/playwright-test'

const pluginKey = 'quirky.issues'
const repoId = 'demo-project'
const projectKey = `project:repo:${repoId}`
const present = existsSync(resolve('plugins/issues/quirky-plugin.json'))
let repo = ''

const agents = createRecordingAgents(['opencode'])
/** All that the agents were given, since a launch may hand over the prompt either way. */
const received = async () =>
  (await agents.launches()).map(({ args, input }) => `${args.join(' ')}${input}`).join('\n')

test.skip(!present, 'Optional tracker package is absent')
test.use({
  seedTestRepo: false,
  quirkyAppExtraEnv: { PATH: agents.searchPath }
})
test.afterAll(() => agents.remove())

function legacyProfile(version: 1 | 2) {
  return {
    prepare: async (directory: string) => {
      if (!present) {
        return
      }
      await prepareLegacyTracker(directory, projectKey, version)
      repo = createSeededTestRepo({ publishPath: false })
      const file = join(directory, 'quirky-data.json')
      const profile = JSON.parse(await readFile(file, 'utf8'))
      profile.repos = [
        { id: repoId, path: repo, displayName: 'Journal', badgeColor: 'blue', addedAt: Date.now() }
      ]
      profile.settings = {
        ...profile.settings,
        pluginSystemEnabled: true,
        defaultTuiAgent: 'opencode',
        agentCmdOverrides: { opencode: agents.commandOf('opencode') }
      }
      await writeFile(file, JSON.stringify(profile))
    }
  }
}

async function grantAndOpenImportedIssue(page: Page, includeFuture = false) {
  await page
    .locator(`[role="option"][data-worktree-id^="${repoId}::"]`)
    .first()
    .click({ timeout: 30000 })
  await page.evaluate(() => {
    const store = window.__store!.getState()
    store.openSettingsTarget({ pane: 'plugins', repoId: null })
    store.openSettingsPage()
  })
  await page.getByRole('tab', { name: /^Installed/ }).click()
  const row = page.locator(`[data-plugin-key="${pluginKey}"]`)
  await row.getByRole('button', { name: 'Choose projects' }).click({ timeout: 30000 })
  const chooser = page.getByRole('dialog', { name: 'Choose projects' })
  const project = chooser.locator(`[data-project-key="${projectKey}"]`)
  await expect(project).not.toBeChecked()
  await project.click()
  const future = chooser.getByRole('checkbox', { name: /future|automatically/i })
  if (includeFuture) {
    await expect(future).not.toBeChecked()
    await future.click()
    await expect(future).toBeChecked()
    await capture(page, test.info(), 'plugin-future-project-access')
  }
  await chooser.getByRole('button', { name: 'Save' }).click()
  const review = page.getByRole('dialog', { name: 'Review access and content' })
  await expect(review).toContainText(projectKey, { timeout: 15000 })
  await review.getByRole('button', { name: 'Enable plugin' }).click()
  await expect(row).toContainText('Enabled')
  if (includeFuture) {
    await row.getByRole('button', { name: /More actions for/ }).click()
    await page.getByRole('menuitem', { name: 'Change projects' }).click()
    await expect(future).toBeChecked()
    await chooser.getByRole('button', { name: 'Cancel' }).click()
  }
  await page.evaluate(() => {
    const store = window.__store!.getState()
    store.closeSettingsPage()
    store.openModal('worktree-palette')
  })
  const palette = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'Jump to...' }) })
  await palette.getByRole('combobox').fill('Open Issues')
  await palette
    .locator(`[data-value="quick-action:plugin-panel:plugin:${pluginKey}/tracker"]`)
    .click()

  const frame = page.frameLocator('iframe[title="Issues"]')
  const click = async (name: string | RegExp) => {
    const button = frame.getByRole('button', { name, exact: typeof name === 'string' })
    await expect(button).toBeVisible({ timeout: 15000 })
    await expect(frame.locator('main')).not.toHaveAttribute('aria-busy', 'true')
    await expect(button).toBeEnabled()
    await button.dispatchEvent('click')
  }
  const old = frame.getByRole('button', { name: /ARC-41.*Review the archive/ })
  await expect(old).toBeVisible({ timeout: 30000 })
  await click(/ARC-41.*Review the archive/)
  await expect(frame.getByText('Recorded before import')).toBeVisible()

  return { frame, click }
}

async function filePandoIssues(page: Page) {
  const titles = ['Tell me how much disk space each worktree uses', 'Undo the last clean']
  const description =
    'Start both new Pando issues at the same time, WRK4-25 and WRK4-26, one agent each, reviewed by a different agent and merged.'
  await page.evaluate(
    async ({ pluginKey, projectKey, titles, description }) => {
      for (const title of titles) {
        const result = await window.api.plugins.invokeCommand({
          pluginKey,
          commandId: 'panel.action',
          args: {
            projectKey,
            name: 'create',
            input: { kind: 'task', status: 'backlog', title, description }
          }
        })
        if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== true) {
          throw new Error('Could not file the Pando evidence issues')
        }
      }
    },
    { pluginKey, projectKey, titles, description }
  )
  return titles
}

test.describe('an old tracker at schema version 2, as real profiles have it', () => {
  test.use({ profileSetup: legacyProfile(2) })

  test('starts both new Pando issues from one selection and one dialog', async ({
    quirkyPage: page,
    registerPostElectronShutdownCleanup
  }) => {
    test.setTimeout(300000)
    registerPostElectronShutdownCleanup(() => rm(repo, { recursive: true, force: true }))
    const { frame, click } = await grantAndOpenImportedIssue(page, true)
    const titles = await filePandoIssues(page)
    await click('Back to issues')
    await frame.getByRole('checkbox', { name: 'Select ARC-42', exact: true }).dispatchEvent('click')
    await frame.getByRole('checkbox', { name: 'Select ARC-43', exact: true }).dispatchEvent('click')
    await expect(frame.getByText('2 selected', { exact: true })).toBeVisible()
    await click('Refresh')
    await expect(frame.getByRole('checkbox', { name: 'Select ARC-42', exact: true })).toBeChecked()
    await click('Board')
    await expect(frame.getByRole('checkbox', { name: 'Select ARC-43', exact: true })).toBeChecked()
    await click('List')
    const cdp = await page.context().newCDPSession(page)
    try {
      await captureIssuePanel(page, cdp, 'issues-batch-selection')
      await click('Start selected…')
      const dialog = frame.getByRole('dialog', { name: 'Start 2 issues', exact: true })
      await expect(dialog.getByLabel('Agent', { exact: true })).toHaveValue('opencode', {
        timeout: 30000
      })
      for (const title of titles) {
        await expect(dialog.getByText(new RegExp(title))).toBeVisible()
      }
      await captureIssuePanel(page, cdp, 'issues-batch-start')
      await dialog.getByRole('button', { name: 'Start', exact: true }).dispatchEvent('click')
      await expect(dialog.getByText('Working', { exact: true })).toHaveCount(2, { timeout: 150000 })
      await dialog
        .getByRole('button', { name: 'Back to issues', exact: true })
        .dispatchEvent('click')
      await expect(dialog).toHaveCount(0)
      for (const id of ['ARC-42', 'ARC-43']) {
        await expect(
          frame.getByRole('button', { name: new RegExp(`${id}.*in progress`) })
        ).toBeVisible()
        await expect(
          frame.getByRole('checkbox', { name: `Select ${id}`, exact: true })
        ).toHaveCount(0)
      }
      const columns = await frame
        .locator('.list button.row')
        .evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().x))
      expect(new Set(columns).size).toBe(1)
      await captureIssuePanel(page, cdp, 'issues-batch-working')
    } finally {
      await cdp.detach()
    }
    const prompts = await received()
    for (const title of titles) {
      expect(prompts).toContain(title)
    }
    const worktrees = await page.evaluate(
      (id) =>
        (window.__store!.getState().worktreesByRepo[id] ?? [])
          .filter((tree) => tree.branch?.includes('arc-42') || tree.branch?.includes('arc-43'))
          .map((tree) => tree.id),
      repoId
    )
    expect(worktrees).toHaveLength(2)
    expect(new Set(worktrees).size).toBe(2)
  })

  test('closing a batch start keeps the list usable while both host calls are unanswered', async ({
    quirkyPage: page,
    registerPostElectronShutdownCleanup
  }) => {
    test.setTimeout(300000)
    registerPostElectronShutdownCleanup(() => rm(repo, { recursive: true, force: true }))
    const { frame, click } = await grantAndOpenImportedIssue(page)
    await filePandoIssues(page)
    await click('Back to issues')
    for (const id of ['ARC-42', 'ARC-43']) {
      await frame
        .getByRole('checkbox', { name: `Select ${id}`, exact: true })
        .dispatchEvent('click')
    }
    await click('Start selected…')
    const dialog = frame.getByRole('dialog', { name: 'Start 2 issues', exact: true })
    await expect(dialog.getByLabel('Agent', { exact: true })).toHaveValue('opencode', {
      timeout: 30000
    })
    await page.evaluate(() => {
      let blocked = true
      const held: MessageEvent[] = []
      window.addEventListener(
        'message',
        (event) => {
          if (
            blocked &&
            event.data?.action === 'commands.invoke' &&
            event.data.params?.id === 'panel.action' &&
            event.data.params.args?.name === 'agent.start'
          ) {
            event.stopImmediatePropagation()
            held.push(event)
            document.documentElement.dataset.heldIssueStarts = String(held.length)
          }
        },
        true
      )
      window.addEventListener(
        'release-issue-starts',
        () => {
          blocked = false
          for (const event of held) {
            window.dispatchEvent(
              new MessageEvent('message', {
                data: event.data,
                origin: event.origin,
                source: event.source
              })
            )
          }
        },
        { once: true }
      )
    })
    await dialog.getByRole('button', { name: 'Start', exact: true }).dispatchEvent('click')
    await expect(page.locator('html')).toHaveAttribute('data-held-issue-starts', '2')
    const oldRows = await frame.locator('.list').elementHandle()
    await dialog.getByRole('button', { name: 'Close', exact: true }).dispatchEvent('click')
    await expect(dialog).toHaveCount(0)
    await expect(frame.locator('main')).not.toHaveAttribute('aria-busy', 'true')
    await expect(frame.locator('#view')).not.toHaveAttribute('inert', '')
    await expect.poll(() => oldRows?.evaluate((node) => node.isConnected)).toBe(false)
    await click('Board')
    await expect(frame.getByRole('button', { name: 'Board', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await page.evaluate(() => window.dispatchEvent(new Event('release-issue-starts')))
    await click('List')
    for (const id of ['ARC-42', 'ARC-43']) {
      await expect(
        frame.getByRole('button', { name: new RegExp(`${id}.*in progress`) })
      ).toBeVisible({ timeout: 150000 })
    }
  })

  test('grants a project in Settings, imports the old tracker and starts an agent on an old issue', async ({
    quirkyPage: page,
    registerPostElectronShutdownCleanup
  }) => {
    test.setTimeout(300000)
    registerPostElectronShutdownCleanup(() => rm(repo, { recursive: true, force: true }))
    const { frame, click } = await grantAndOpenImportedIssue(page)

    await click('Start work…')
    const dialog = frame.getByRole('dialog', { name: 'Start work on ARC-41' })
    await expect(dialog.getByLabel('Agent', { exact: true })).toHaveValue('opencode', {
      timeout: 30000
    })
    await expect(dialog.getByLabel('New worktree')).toBeChecked()
    await expect(dialog.getByLabel('Prompt', { exact: true })).toHaveValue(
      /^Work on ARC-41: Review the archive/
    )
    await dialog.getByLabel('Worktree', { exact: true }).fill('arc-41-review')
    const cdp = await page.context().newCDPSession(page)
    try {
      await captureIssuePanel(page, cdp, 'issues-start-agent')
      await dialog.getByRole('button', { name: 'Start', exact: true }).dispatchEvent('click')
      // The dialog keeps checking while the worktree is created and the agent boots.
      await expect(dialog).toHaveCount(0, { timeout: 150000 })
      // The list keeps its own copy of the marker, hidden behind the open issue.
      await expect(
        frame.getByRole('region', { name: 'Issue details' }).getByText('opencode working')
      ).toBeVisible({ timeout: 15000 })
      await expect(frame.getByText(/did not receive the prompt/)).toHaveCount(0)
      await captureIssuePanel(page, cdp, 'issues-agent-working')
    } finally {
      await cdp.detach()
    }
    const started = () =>
      page.evaluate((id) => {
        const trees = window.__store!.getState().worktreesByRepo[id] ?? []
        return trees.filter((tree) => tree.branch?.endsWith('arc-41-review')).length
      }, repoId)
    await expect.poll(started, { timeout: 30000 }).toBe(1)
    await expect.poll(received, { timeout: 30000 }).toContain('Work on ARC-41: Review the archive')
    expect((await received()).split('Work on ARC-41').length - 1).toBe(1)
  })
})

test.describe('an old tracker still at schema version 1', () => {
  test.use({ profileSetup: legacyProfile(1) })

  test('is upgraded privately and imported', async ({
    quirkyPage: page,
    registerPostElectronShutdownCleanup
  }) => {
    test.setTimeout(300000)
    registerPostElectronShutdownCleanup(() => rm(repo, { recursive: true, force: true }))
    await grantAndOpenImportedIssue(page)
  })
})
