import { randomUUID } from 'node:crypto'
import { cp, symlink, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { runProcess } from '@quirky/process-host'
import { getQuirkyProfileDirectory } from '../../src/main/quirky-profiles/profile-storage-paths'
import { DEFAULT_LOCAL_QUIRKY_PROFILE_ID } from '../../src/shared/quirky-profiles'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { RuntimeClient } from '../../src/cli/runtime/client'
import { createPlugin, buildPlugin } from '../../src/cli/plugin-build'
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
const provider = 'quirky.issues'
const projectKey = 'project:repo:demo-project'
const source = resolve('plugins/issues')
test.skip(!existsSync(join(source, 'quirky-plugin.json')), 'Optional provider package is absent')
async function prepareProvider(base: string, directory: string) {
  const root = await createPlugin(base, 'issues', 'quirky')
  await cp(source, root, {
    recursive: true,
    filter: (path) => !/(^|\/)(node_modules|sdk|\.quirky)$/.test(path)
  })
  const modules = join(root, 'node_modules')
  await mkdir(join(modules, '@quirky'), { recursive: true })
  await symlink(join(root, 'sdk'), join(modules, '@quirky', 'plugin-sdk'), 'dir')
  await symlink(resolve('node_modules/esbuild'), join(modules, 'esbuild'), 'dir')
  for (const name of ['zod', 'yaml']) {
    await cp(resolve('node_modules', name), join(modules, name), {
      recursive: true,
      dereference: true
    })
  }
  const build = await buildPlugin(root, pilotVersion)
  const profile = getQuirkyProfileDirectory(DEFAULT_LOCAL_QUIRKY_PROFILE_ID, directory)
  await mkdir(profile, { recursive: true })
  const setup = await runProcess({
    program: process.execPath,
    cwd: root,
    args: [join(build.path, 'setup.mjs'), profile, 'empty'],
    env: process.env,
    timeoutMs: 30000
  })
  if (setup.code !== 0) {
    throw new Error(setup.stderr)
  }
  return root
}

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
      profile.settings = {
        ...profile.settings,
        pluginSystemEnabled: true,
        devPluginPaths: [root, await prepareProvider(base, directory)]
      }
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
    async ({ command, keys }) => {
      await window.__store?.getState().updateSettings({ agentCmdOverrides: { claude: command } })
      for (const pluginKey of keys) {
        const row = (await window.api.plugins.list()).find((p) => p.pluginKey === pluginKey)
        if (!row?.consentFingerprint) {
          throw new Error('Missing pilot')
        }
        await window.api.plugins.consent({
          pluginKey,
          reviewedFingerprint: row.consentFingerprint,
          decision: 'approve'
        })
      }
    },
    { command: buildFakeAgentCommandOverride(claudeStub.command), keys: [provider, pluginKey] }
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
  const invoke = (commandId: string, args: Record<string, unknown>) =>
    page.evaluate((p) => window.api.plugins.invokeCommand(p), {
      pluginKey: provider,
      commandId,
      args
    })
  // The tracker has no peer work providers installed. Discovery must never
  // launch either provider, and local draft review must remain available.
  expect(
    await invoke('panel.action', { projectKey, name: 'start.options', input: {} })
  ).toMatchObject({
    ok: true,
    value: { workstreams: 'not_enabled', pipelines: 'not_enabled' }
  })
  const proposals = z
    .object({
      ok: z.literal(true),
      value: z
        .array(
          z.object({
            digest: z.string(),
            consumer: z.literal('lab.follow-ups'),
            payload: z.object({ draft: z.object({ description: z.string(), title: z.string() }) })
          })
        )
        .length(1)
    })
    .parse(await invoke('approval.list', { projectKey }))
  const proposal = proposals.value[0]!
  expect(proposal.payload.draft.description).toContain('Stub reply.')
  expect(proposal.payload.draft.title).toContain('Review remaining work')
  const args = { projectKey, approve: true, digest: proposal.digest }
  await expect(
    client.call('plugins.invokeCommand', {
      pluginKey: provider,
      commandId: 'approval.decide',
      args
    })
  ).rejects.toThrow()
  const decide = () => invoke('approval.decide', args)
  const outcomes = await Promise.all([decide(), decide()])
  expect(outcomes[0]).toMatchObject({
    ok: true,
    value: { status: 'applied', result: { issue: { uid: expect.any(String) } } }
  })
  expect(outcomes[1]).toEqual(outcomes[0])
  expect(await invoke('list', { target: { project: projectKey } })).toMatchObject({
    ok: true,
    value: { issues: [{ title: proposal.payload.draft.title }] }
  })
  await expect
    .poll(read, { timeout: 45000 })
    .toEqual([{ id: expect.any(String), status: 'applied' }])
  await page.evaluate(
    (pluginKey) => window.api.plugins.setEnabled({ pluginKey, enabled: false }),
    pluginKey
  )
  await expect(read()).rejects.toThrow()
})
