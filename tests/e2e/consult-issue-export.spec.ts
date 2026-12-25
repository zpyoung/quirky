import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../src/shared/structured-agent-session-mutation'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { prepareEmptyTracker } from './helpers/issue-plugin-build'
import { expect } from './helpers/quirky-app'
import { pilotEnv } from './helpers/run-history-pilot'
import { createSeededTestRepo } from './helpers/seeded-test-repo'
import { switchToWorktree } from './helpers/store'
import { createChatOnHost, test } from './helpers/structured-claude-stub'

const pluginKey = 'quirky.issues'
const repoId = pilotEnv.QUIRKY_PLUGIN_PROJECT_ID
const projectKey = `project:repo:${repoId}`
let repo: string
test.skip(!existsSync('plugins/issues/quirky-plugin.json'), 'Optional provider package is absent')
test.use({
  seedTestRepo: false,
  quirkyAppExtraEnv: pilotEnv,
  profileSetup: {
    prepare: async (directory) => {
      const base = join(directory, 'authors')
      await mkdir(base)
      const file = join(directory, 'quirky-data.json')
      const profile = JSON.parse(await readFile(file, 'utf8'))
      repo = createSeededTestRepo({ publishPath: false })
      profile.repos = [
        {
          id: repoId,
          path: repo,
          displayName: 'Cache review',
          badgeColor: 'blue',
          addedAt: Date.now()
        }
      ]
      profile.settings = {
        ...profile.settings,
        pluginSystemEnabled: true,
        devPluginPaths: [await prepareEmptyTracker(base, directory)]
      }
      await writeFile(file, JSON.stringify(profile))
    }
  }
})

test('exports a reviewed debate from a real chat to the selected project and hides the action without consent', async ({
  quirkyPage: page,
  claudeStub,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(150000)
  registerPostElectronShutdownCleanup(() => rm(repo, { recursive: true, force: true }))
  await writeFile(
    join(dirname(claudeStub.launchLog), 'turn-cost.json'),
    JSON.stringify({ inputTokens: 3000, outputTokens: 100, usd: 0.12 })
  )
  const workspace = `${repoId}::${repo}`
  await page.evaluate(
    async ({ command, repoId }) => {
      const store = window.__store?.getState()
      await store?.updateSettings({
        defaultTuiAgent: 'claude',
        agentCmdOverrides: { claude: command }
      })
      await store?.fetchWorktrees(repoId)
    },
    { command: buildFakeAgentCommandOverride(claudeStub.command), repoId }
  )
  await switchToWorktree(page, workspace)
  const sessionId = await createChatOnHost(page, workspace)
  const readTab = () =>
    page.evaluate(
      ({ workspace, sessionId }) =>
        window.__store
          ?.getState()
          .unifiedTabsByWorktree[workspace]?.find((tab) => tab.entityId === sessionId)?.id,
      { workspace, sessionId }
    )
  await expect.poll(readTab, { timeout: 30000 }).toBeTruthy()
  await page.locator(`[data-testid="sortable-tab"][data-tab-id="${await readTab()}"]`).click()
  const history = await page.evaluate(
    (id) =>
      window.api.runtime.call({
        method: 'agentSession.history',
        params: { sessionId: id, direction: 'tail' }
      }),
    sessionId
  )
  const { fence } = z
    .object({ ok: z.literal(true), result: z.object({ page: z.object({ fence: z.number() }) }) })
    .parse(history).result.page
  const method = 'agentSession.consult.debate.start'
  const fields = {
    leadSessionId: sessionId,
    topic: 'How should the cache expire?',
    rounds: 1,
    peer: { kind: 'ad-hoc', agent: 'claude', model: 'default', effort: null }
  }
  const result = await page.evaluate(
    ({ method, params }) => window.api.runtime.call({ method, params }),
    {
      method,
      params: {
        envelope: {
          sessionId,
          clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
          expectedRuntimeFence: fence,
          payloadFingerprint: structuredAgentSessionPayloadFingerprint({
            method,
            sessionId,
            fields
          })
        },
        ...fields
      }
    }
  )
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true })
  const round = page.locator('[data-debate-state="finished"]')
  await expect(round).toBeVisible({ timeout: 60000 })
  const cards = page.locator('[data-chat-row="peer-card"]')
  await expect(cards.first()).toBeVisible()
  for (const card of await cards.all()) {
    await expect(card).toContainText('3.1k tokens · $0.12 est.')
  }
  const dir = test.info().outputPath('appearance-screenshots')
  await mkdir(dir, { recursive: true })
  const cdp = await page.context().newCDPSession(page)
  const saveScreenshot = async (name: string): Promise<void> => {
    await cdp.send('Page.captureScreenshot', { format: 'png' })
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(dir, `${name}.png`), Buffer.from(data, 'base64'))
  }
  await saveScreenshot('consult-estimated-cost')
  const action = round.getByRole('button', { name: 'Save as decision' })
  await expect(action).toHaveCount(0)
  await page.evaluate(async (pluginKey) => {
    const row = (await window.api.plugins.list()).find((entry) => entry.pluginKey === pluginKey)
    if (!row?.consentFingerprint) {
      throw new Error('Missing tracker fixture')
    }
    await window.api.plugins.consent({
      pluginKey,
      reviewedFingerprint: row.consentFingerprint,
      decision: 'approve'
    })
  }, pluginKey)
  await expect(action).toBeVisible({ timeout: 15000 })
  await action.click()
  const sheet = page.getByRole('dialog', { name: 'Save as decision' })
  await expect(sheet).toContainText(projectKey)
  await expect(sheet.getByLabel('Title')).toHaveValue(fields.topic)
  await sheet.getByLabel('Title').fill('Cache expiry')
  await sheet.getByLabel('Summary').fill('Expire entries after five minutes.')
  await sheet.getByLabel('Open points').fill('Measure the hit rate after rollout.')
  await saveScreenshot('consult-export')
  await sheet.getByRole('button', { name: 'Save as decision' }).click()
  const saved = round.locator('[data-decision-saved]')
  await expect(saved).toContainText(/Saved as .+-D1/)
  await expect(action).toHaveCount(0)
  const id = (await saved.innerText()).replace('Saved as ', '')
  const detail = await page.evaluate(
    ({ pluginKey, projectKey, id }) =>
      window.api.plugins.invokeCommand({
        pluginKey,
        commandId: 'decision.show',
        args: { target: { project: projectKey }, id }
      }),
    { pluginKey, projectKey, id }
  )
  expect(detail).toMatchObject({
    value: {
      decision: {
        title: 'Cache expiry',
        decision: 'Expire entries after five minutes.',
        consequences: 'Measure the hit rate after rollout.'
      }
    }
  })
})
