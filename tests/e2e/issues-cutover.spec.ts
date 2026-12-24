import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { captureIssuePanel } from './helpers/issues-pilot'
import { prepareLegacyTracker } from './helpers/legacy-tracker-profile'
import { expect, test } from './helpers/quirky-app'
import { createSeededTestRepo } from './helpers/seeded-test-repo'
import type { Page } from '@stablyai/playwright-test'

const pluginKey = 'quirky.issues'
const repoId = 'demo-project'
const projectKey = `project:repo:${repoId}`
const present = existsSync(resolve('plugins/issues/quirky-plugin.json'))
let repo = ''

// Stands in for OpenCode: it opens a composer the way the real one does, then records its
// arguments and input, since a launch may hand over the prompt either way. It reports busy
// through the title and the real hook, so live-marker assertions skip the launch grace period.
const agentDirectory = mkdtempSync(join(tmpdir(), 'quirky-cutover-agent-'))
const received = join(agentDirectory, 'received.txt')
writeFileSync(
  join(agentDirectory, 'opencode'),
  `#!/usr/bin/env node
const { appendFileSync } = require('node:fs')
if (process.argv.includes('--version')) {
  console.log('1.0.0')
  process.exit(0)
}
appendFileSync(${JSON.stringify(received)}, process.argv.slice(2).join(' '))
process.stdin.setRawMode?.(true)
process.stdin.resume()
async function reportBusy() {
  const response = await fetch('http://127.0.0.1:' + process.env.QUIRKY_AGENT_HOOK_PORT + '/hook/opencode', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Quirky-Agent-Hook-Token': process.env.QUIRKY_AGENT_HOOK_TOKEN
    },
    body: JSON.stringify({
      paneKey: process.env.QUIRKY_PANE_KEY,
      tabId: process.env.QUIRKY_TAB_ID,
      worktreeId: process.env.QUIRKY_WORKTREE_ID,
      launchToken: process.env.QUIRKY_AGENT_LAUNCH_TOKEN,
      env: process.env.QUIRKY_AGENT_HOOK_ENV,
      version: process.env.QUIRKY_AGENT_HOOK_VERSION,
      payload: { hook_event_name: 'SessionBusy', sessionID: 'cutover-' + process.pid }
    })
  })
  if (!response.ok) {
    throw new Error('OpenCode fixture hook refused: ' + response.status)
  }
}
const working = () => {
  process.stdout.write('\\x1b]0;OpenCode working\\x07')
  reportBusy().catch((error) => console.error(error))
}
process.stdin.on('data', (data) => {
  appendFileSync(${JSON.stringify(received)}, data)
  working()
})
process.stdout.write('\\x1b[?2004h\\x1b[2J\\x1b[HReady\\r\\n> \\x1b[?25h')
if (process.argv.includes('--prompt')) {
  working()
}
`,
  { mode: 0o755 }
)

test.skip(!present, 'Optional tracker package is absent')
test.use({
  seedTestRepo: false,
  quirkyAppExtraEnv: { PATH: [agentDirectory, process.env.PATH ?? ''].join(delimiter) }
})
test.afterAll(() => rm(agentDirectory, { recursive: true, force: true }))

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
        agentCmdOverrides: { opencode: join(agentDirectory, 'opencode') }
      }
      await writeFile(file, JSON.stringify(profile))
    }
  }
}

async function grantAndOpenImportedIssue(page: Page) {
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
  await chooser.getByRole('button', { name: 'Save' }).click()
  const review = page.getByRole('dialog', { name: 'Review access and content' })
  await expect(review).toContainText(projectKey, { timeout: 15000 })
  await review.getByRole('button', { name: 'Enable plugin' }).click()
  await expect(row).toContainText('Enabled')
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
    const { frame, click } = await grantAndOpenImportedIssue(page)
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
    const prompts = await readFile(received, 'utf8')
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
    const prompt = () => readFile(received, 'utf8').catch(() => '')
    await expect.poll(prompt, { timeout: 30000 }).toContain('Work on ARC-41: Review the archive')
    expect((await prompt()).split('Work on ARC-41').length - 1).toBe(1)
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
