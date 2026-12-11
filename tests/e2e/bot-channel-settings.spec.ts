import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { cleanupTestRepository } from './global-teardown'
import { createSeededTestRepo } from './helpers/seeded-test-repo'
import { test as base } from './helpers/structured-claude-stub'
import { expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

const BOT_NAME = 'Channel Shepherd'
const REVIEW_REPO = 'github.com/e2e-quirky/review-consent-fixture'
const REVIEW_REPO_LABEL = 'Review consent fixture'
const test = base.extend({
  launchEnv: async ({ claudeStub }, provideFixture) => {
    const bin = dirname(claudeStub.command)
    writeFileSync(
      join(bin, 'gh'),
      `#!${process.execPath}
const { appendFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (args[0] === 'api' && args.includes('graphql') &&
    args.includes('owner=e2e-quirky') && args.includes('name=review-consent-fixture')) {
  const data = {
    viewer: { id: 'fixture-viewer-id', login: 'e2e-owner' },
    repository: { id: 'fixture-project-id', nameWithOwner: 'e2e-quirky/review-consent-fixture' }
  }
  const search = args.some(arg => arg.startsWith('search='))
  appendFileSync(${JSON.stringify(join(bin, 'review-reads.log'))}, search ? 'page\\n' : 'identity\\n')
  if (search) {
    data.search = { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } }
  }
  console.log(JSON.stringify({ data }))
} else {
  process.exitCode = 1
}
`,
      { mode: 0o755 }
    )
    await provideFixture({
      PATH: [bin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter),
      GH_CONFIG_DIR: join(bin, 'gh-config'),
      GH_TOKEN: '',
      GITHUB_TOKEN: '',
      GH_ENTERPRISE_TOKEN: '',
      GITHUB_ENTERPRISE_TOKEN: ''
    })
  }
})

test('bot channel setup offers file import without token fields', async ({
  quirkyPage,
  claudeStub,
  electronApp,
  registerPostElectronShutdownCleanup
}, testInfo) => {
  await waitForSessionReady(quirkyPage)
  await expect(quirkyPage.getByTestId('bots-section')).toBeVisible({ timeout: 30_000 })
  const repoPath = createSeededTestRepo({ publishPath: false })
  registerPostElectronShutdownCleanup(async () => cleanupTestRepository(repoPath))
  execFileSync('git', ['remote', 'add', 'origin', `https://${REVIEW_REPO}.git`], { cwd: repoPath })
  await quirkyPage.evaluate(
    async ({ path, displayName }) => {
      const repo = await window.api.repos.add({ path, displayName })
      if ('error' in repo) {
        throw new Error(repo.error)
      }
    },
    { path: repoPath, displayName: REVIEW_REPO_LABEL }
  )
  const botId = await quirkyPage.evaluate(async (name) => {
    const result = await window.api.runtime.call({
      method: 'bots.create',
      params: { name, instructions: 'Watch release chores.', channels: ['home'] }
    })
    if (!result.ok) {
      throw new Error(result.error.message)
    }
    const payload = result.result
    const bot = payload && typeof payload === 'object' && 'bot' in payload ? payload.bot : null
    if (!bot || typeof bot !== 'object' || !('id' in bot) || typeof bot.id !== 'string') {
      throw new Error('No bot ID in the creation result')
    }
    return bot.id
  }, BOT_NAME)
  await quirkyPage.getByTestId('bot-row').filter({ hasText: BOT_NAME }).click()
  const composer = quirkyPage
    .locator('[data-composer-toolbar]')
    .filter({ hasText: 'Bot tools only' })
  await expect(composer).toBeVisible()
  await expect(composer.getByRole('button', { name: /^Permission mode:/ })).toHaveCount(0)
  await quirkyPage.getByRole('button', { name: `Show ${BOT_NAME} chats` }).click()
  const tree = quirkyPage.getByTestId('bot-chat-tree')
  await expect(tree.getByRole('button', { name: 'Home', exact: true })).toBeVisible()
  await quirkyPage.getByRole('button', { name: `Hide ${BOT_NAME} chats` }).click()
  await expect(tree).toHaveCount(0)
  await quirkyPage.getByRole('button', { name: 'Bot options' }).click()
  await quirkyPage.getByRole('menuitem', { name: 'Review legacy channel data' }).click()
  const legacy = quirkyPage.getByRole('dialog', { name: 'Review legacy channel data' })
  await expect(legacy.getByText('No unattributed records to review.')).toBeVisible()
  await legacy
    .locator('[data-slot="dialog-footer"]')
    .getByRole('button', { name: 'Close', exact: true })
    .click()
  await expect(legacy).toHaveCount(0)
  await quirkyPage.getByRole('button', { name: 'Bot settings' }).click()
  const reviews = quirkyPage.getByTestId('bot-review-settings')
  const selector = reviews.getByRole('combobox', { name: 'Hosted reviews' })
  await expect(selector).toHaveText('Off')
  await expect(reviews.getByText(/Review chats cannot run tools/)).toBeVisible()
  await expect(reviews.getByText(/account signed in on the bot/)).toBeVisible()
  const bin = dirname(claudeStub.command)
  // Login-shell hydration can put a system gh ahead of the inert CLI.
  await electronApp.evaluate(
    (_electron, { bin, delimiter, missingShell }) => {
      process.env.PATH = [bin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter)
      process.env.SHELL = missingShell
    },
    { bin, delimiter, missingShell: join(bin, 'no-login-shell') }
  )
  await selector.click()
  const option = `${REVIEW_REPO_LABEL} (${REVIEW_REPO})`
  await quirkyPage.getByRole('option', { name: option, exact: true }).click()
  try {
    await expect(selector).toHaveText(option)
  } finally {
    const reads = join(bin, 'review-reads.log')
    await testInfo.attach('inert-review-cli-reads', {
      body: existsSync(reads) ? readFileSync(reads) : 'No inert identity or review reads',
      contentType: 'text/plain'
    })
  }
  const persisted = await quirkyPage.evaluate(async (botId) => {
    const result = await window.api.runtime.call({ method: 'bots.get', params: { botId } })
    if (!result.ok) {
      throw new Error(result.error.message)
    }
    return result.result
  }, botId)
  expect(persisted).toMatchObject({
    bot: {
      reviewSource: {
        enrollment: {
          provider: 'github',
          host: 'github.com',
          projectId: 'fixture-project-id',
          accountId: 'fixture-viewer-id'
        }
      }
    }
  })
  await testInfo.attach('bot-review-enrollment', {
    body: await reviews.screenshot(),
    contentType: 'image/png'
  })
  await selector.click()
  await quirkyPage.getByRole('option', { name: 'Off', exact: true }).click()
  await expect(selector).toHaveText('Off')
  const settings = quirkyPage.getByTestId('bot-slack-settings')
  await expect(settings.getByRole('button', { name: 'Import Slack credentials' })).toBeVisible()
  await expect(settings.getByText(/can read history in any public channel/)).toBeVisible()
  await expect(settings.getByRole('textbox')).toHaveCount(0)
  await testInfo.attach('bot-channel-settings', {
    body: await settings.screenshot(),
    contentType: 'image/png'
  })
  const gmail = quirkyPage.getByTestId('bot-gmail-settings')
  await expect(gmail.getByRole('button', { name: 'Connect Gmail' })).toBeVisible()
  await expect(gmail.getByRole('textbox')).toHaveCount(0)
  await testInfo.attach('bot-gmail-settings', {
    body: await gmail.screenshot(),
    contentType: 'image/png'
  })
  const botSettings = quirkyPage.getByTestId('bot-settings')
  await botSettings.getByRole('button', { name: 'Delete bot', exact: true }).click()
  await expect(botSettings.getByText(/Outsider channel chats are removed/)).toBeVisible()
  await testInfo.attach('bot-delete-confirmation', {
    body: await botSettings.screenshot(),
    contentType: 'image/png'
  })
})
