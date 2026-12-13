import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { RuntimeClient } from '../../src/cli/runtime/client'
import { buildPlugin } from '../../src/cli/plugin-build'
import { createStructuredAgentSessionOperationId } from '../../src/shared/structured-agent-session-mutation'
import {
  structuredAgentSessionMessageSendMutation,
  structuredAgentSessionSendBody
} from '../../src/shared/structured-agent-session-send-mutation'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { SUPPORTED, createChatOnHost, test } from './helpers/structured-claude-stub'
import { expect } from './helpers/quirky-app'
import { buildPilot, pilotVersion, pilotEnv } from './helpers/run-history-pilot'
import { createSeededTestRepo } from './helpers/seeded-test-repo'

const pluginKey = 'lab.follow-ups'
let root: string
let repo: string
let userData: string
test.use({
  seedTestRepo: false,
  quirkyAppExtraEnv: {
    ...pilotEnv,
    QUIRKY_PLUGIN_REVIEW_AGENT: 'claude',
    QUIRKY_PLUGIN_LAUNCH_LIMIT: '1'
  },
  profileSetup: {
    prepare: async (directory) => {
      userData = directory
      const base = join(directory, 'authors')
      await mkdir(base)
      root = (await buildPilot(base, 'follow-ups')).root
      // Only shorten the plugin's scheduling policy. All host leases, reviews
      // and approvals use their actual production paths.
      const worker = join(root, 'src', 'worker.ts')
      await writeFile(
        worker,
        (await readFile(worker, 'utf8')).replace('const delay = 60000', 'const delay = 1000')
      )
      await buildPlugin(root, pilotVersion)
      const file = join(directory, 'quirky-data.json')
      const profile = JSON.parse(await readFile(file, 'utf8'))
      repo = createSeededTestRepo({ publishPath: false })
      profile.repos = [
        {
          id: pilotEnv.QUIRKY_PLUGIN_PROJECT_ID,
          path: repo,
          displayName: 'Follow-ups',
          badgeColor: 'blue',
          addedAt: Date.now()
        }
      ]
      profile.settings = { ...profile.settings, pluginSystemEnabled: true, devPluginPaths: [root] }
      await writeFile(file, JSON.stringify(profile))
    }
  }
})

test('resumes an agent review after hot reload and accepts a single owner decision in a disposable project', async ({
  quirkyPage: page,
  claudeStub,
  registerPostElectronShutdownCleanup
}) => {
  test.skip(!SUPPORTED, 'The provider fixture is POSIX only')
  test.setTimeout(150000)
  registerPostElectronShutdownCleanup(() => rm(repo, { recursive: true, force: true }))
  const workspaceId = `${pilotEnv.QUIRKY_PLUGIN_PROJECT_ID}::${repo}`
  await page.evaluate(
    async ({ command, pluginKey }) => {
      await window.__store?.getState().updateSettings({ agentCmdOverrides: { claude: command } })
      const row = (await window.api.plugins.list()).find((p) => p.pluginKey === pluginKey)
      if (!row?.consentFingerprint) {
        throw new Error('Missing pilot')
      }
      await window.api.plugins.consent({
        pluginKey,
        reviewedFingerprint: row.consentFingerprint,
        decision: 'approve'
      })
    },
    { command: buildFakeAgentCommandOverride(claudeStub.command), pluginKey }
  )
  const sessionId = await createChatOnHost(page, workspaceId)
  const tail = () =>
    page.evaluate(
      (sessionId) =>
        window.api.runtime.call({
          method: 'agentSession.history',
          params: { sessionId, direction: 'tail' }
        }),
      sessionId
    )
  const snapshot = z
    .object({ ok: z.literal(true), result: z.object({ page: z.object({ fence: z.number() }) }) })
    .parse(await tail())
  const mutation = structuredAgentSessionMessageSendMutation({
    sessionId,
    clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
    expectedRuntimeFence: snapshot.result.page.fence,
    body: structuredAgentSessionSendBody('Prepare a follow-up', [])
  })
  expect(
    await page.evaluate(
      (params) => window.api.runtime.call({ method: 'agentSession.send', params }),
      mutation
    )
  ).toMatchObject({ ok: true })
  await expect
    .poll(async () => JSON.stringify(await tail()), { timeout: 30000 })
    .toContain('Stub reply.')
  const sleep = await page.evaluate(
    (workspaceId) =>
      window.api.runtime.call({
        method: 'agentSession.sleepWorkspace',
        params: { workspaceId, markAsleep: true }
      }),
    workspaceId
  )
  expect(sleep, JSON.stringify(sleep)).toMatchObject({ ok: true })
  const command = { pluginKey, commandId: 'queue.list' }
  const queue = () => page.evaluate((p) => window.api.plugins.invokeCommand(p), command)
  await expect
    .poll(queue, { timeout: 35000 })
    .toEqual([{ id: expect.any(String), status: 'reviewing' }])
  const before = await queue()
  const original = (await page.evaluate(() => window.api.plugins.list())).find(
    (p) => p.pluginKey === pluginKey
  )
  const worker = join(root, 'src', 'worker.ts')
  await writeFile(
    worker,
    (await readFile(worker, 'utf8')).replace('Review follow-up for', 'Review remaining work for')
  )
  const replacement = await buildPlugin(root, pilotVersion)
  const client = new RuntimeClient(userData, 15000, null, null)
  const current = async () =>
    (
      await client.call<{ pluginKey: string; generation?: string; revision?: string }[]>(
        'plugins.list'
      )
    ).result.find((p) => p.pluginKey === pluginKey)
  await expect
    .poll(async () => (await current())?.revision, { timeout: 20000 })
    .toBe(replacement.hash)
  const generation = (await current())?.generation
  expect(generation).toBeTruthy()
  expect(generation).not.toBe(original?.generation)
  const read = async () => (await client.call('plugins.invokeCommand', command)).result
  expect(await read()).toEqual(before)
  await expect
    .poll(read, { timeout: 45000 })
    .toEqual([{ id: expect.any(String), status: 'pending' }])
  const proposals = await page.evaluate(
    async (target) => window.api.plugins.manage?.({ action: 'proposals', ...target }),
    { pluginKey, expectedGeneration: generation! }
  )
  expect(proposals?.proposals).toHaveLength(1)
  const proposal = proposals!.proposals![0]!
  expect(proposal.draft.description).toContain('Stub reply.')
  expect(proposal.codeRevision).toBe(replacement.hash)
  const decision = {
    action: 'decide' as const,
    pluginKey,
    expectedGeneration: generation!,
    approve: true,
    operationId: proposal.operationId,
    digest: proposal.digest
  }
  await expect(client.call('plugins.manage', decision)).rejects.toThrow()
  const outcomes = await page.evaluate(async (request) => {
    const decide = () => window.api.plugins.manage!(request)
    return (await Promise.allSettled([decide(), decide()])).map((r) =>
      r.status === 'fulfilled' ? r.value.proposals?.[0]?.status : 'rejected'
    )
  }, decision)
  expect(outcomes.sort()).toEqual(['applied', 'rejected'])
  await page.evaluate(
    (pluginKey) => window.api.plugins.setEnabled({ pluginKey, enabled: false }),
    pluginKey
  )
  await expect(read()).rejects.toThrow()
})
