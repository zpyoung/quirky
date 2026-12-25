/** What a person sees in a chat a plugin started with a limit or read-only, over the Claude stand-in. */

import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { buildPlugin, createPlugin } from '../../src/cli/plugin-build'
import type {} from '../../src/preload/api-types'
import { prepareArchiveFolderProfile } from './helpers/archive-folder-profile'
import { composerText, showChatTab } from './helpers/decision-card-chat'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { captureThemes, send } from './helpers/plugin-agent-chat-steps'
import { expect } from './helpers/quirky-app'
import { pilotVersion } from './helpers/run-history-pilot'
import { waitForSessionReady } from './helpers/store'
import { test, type ClaudeStub } from './helpers/structured-claude-stub'

const pluginKey = 'lab.chat-limits'
const projectKey = 'folder:archive'

async function buildChatStarter(base: string): Promise<string> {
  const root = await createPlugin(base, 'chat-limits', 'lab')
  const modules = join(root, 'node_modules')
  await mkdir(join(modules, '@quirky'), { recursive: true })
  await symlink(join(root, 'sdk'), join(modules, '@quirky', 'plugin-sdk'), 'dir')
  await symlink(resolve('node_modules/esbuild'), join(modules, 'esbuild'), 'dir')
  const manifest = join(root, 'quirky-plugin.json')
  await writeFile(
    manifest,
    JSON.stringify({
      ...JSON.parse(await readFile(manifest, 'utf8')),
      requires: { commands: 1, projects: 1, invocation: 1, sessions: 1 },
      capabilities: [{ kind: 'projects:read' }, { kind: 'sessions:manage' }],
      contributes: {
        commands: ['start', 'read', 'stop'].map((id) => ({ id, title: id, internal: true }))
      }
    })
  )
  await writeFile(
    join(root, 'src', 'worker.ts'),
    `import { definePlugin } from '@quirky/plugin-sdk'
export default definePlugin({
  prepare(registry) {
    registry.command('start', ({ sessions }, input) =>
      sessions.startChat({ ...input, workspaceId: input.projectKey, agent: 'claude' }))
    registry.command('read', ({ sessions }, input) => sessions.readChat(input))
    registry.command('stop', ({ sessions }, input) => sessions.stop(input))
  }
})
`
  )
  await buildPlugin(root, pilotVersion)
  return root
}

test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({ [pluginKey]: [projectKey] })
  },
  profileSetup: {
    prepare: (directory) =>
      prepareArchiveFolderProfile(directory, async (base) => [await buildChatStarter(base)])
  }
})

const saveForStub = ({ launchLog }: ClaudeStub, name: string, value: unknown): Promise<void> =>
  writeFile(join(dirname(launchLog), name), JSON.stringify(value))

const call = (page: Page, commandId: string, args: Record<string, unknown>): Promise<unknown> =>
  page.evaluate((command) => window.api.plugins.invokeCommand(command), {
    pluginKey,
    commandId,
    args: { projectKey, ...args }
  })

async function prepareHost(page: Page, claudeStub: ClaudeStub): Promise<void> {
  // Quirky isolates no older Claude.
  await saveForStub(claudeStub, 'agent-version.json', '2.1.300')
  await waitForSessionReady(page)
  await page.evaluate(
    async ({ key, claude }) => {
      await window.__store?.getState().updateSettings({ agentCmdOverrides: { claude } })
      const plugin = (await window.api.plugins.list()).find((entry) => entry.pluginKey === key)
      if (!plugin?.consentFingerprint) {
        throw new Error(plugin?.error ?? `Missing ${key}`)
      }
      await window.api.plugins.consent({
        pluginKey: key,
        reviewedFingerprint: plugin.consentFingerprint,
        decision: 'approve'
      })
      window.__store?.getState().setActiveFolderWorkspace('archive')
    },
    { key: pluginKey, claude: buildFakeAgentCommandOverride(claudeStub.command) }
  )
}

const started = z.object({ status: z.literal('started'), sessionId: z.string() })

async function startChat(page: Page, input: Record<string, unknown>): Promise<string> {
  const result = await call(page, 'start', { prompt: 'Look at this folder', ...input })
  return started.parse(result, { reportInput: true }).sessionId
}

/** Opens a chat that has no tab yet, as its row in the session history does. */
async function openChat(page: Page, sessionId: string) {
  const reply = await page.evaluate(
    (params) => window.api.runtime.call({ method: 'agentSession.reveal', params }),
    { sessionId }
  )
  expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true })
  return showChatTab(page, projectKey, sessionId)
}

/** From here Claude signs in through the person's own settings, which such a chat never reads. */
async function signInThroughOwnSettings(app: ElectronApplication): Promise<void> {
  const home = await app.evaluate(() => process.env.HOME)
  if (!home) {
    throw new Error('The app has no home folder.')
  }
  const file = join(home, '.claude', 'settings.json')
  await mkdir(dirname(file), { recursive: true })
  const settings = await readFile(file, 'utf8').catch(() => '{}')
  await writeFile(file, JSON.stringify({ ...JSON.parse(settings), apiKeyHelper: '/usr/bin/true' }))
}

test('shows a read-only chat with a fixed mode, and why its spent limit ends it', async ({
  quirkyPage: page,
  claudeStub
}, testInfo) => {
  test.setTimeout(180_000)
  await saveForStub(claudeStub, 'turn-cost.json', { inputTokens: 100, outputTokens: 10, usd: 0.2 })
  await prepareHost(page, claudeStub)
  const sessionId = await startChat(page, {
    operationId: 'limited',
    model: 'claude-opus-4-5',
    access: 'read-only',
    limits: { costMicros: 100_000 }
  })
  await expect
    .poll(() => call(page, 'read', { sessionId }), { timeout: 60_000 })
    .toMatchObject({ state: 'ended', agentEnded: true, limits: { endedBy: 'cost' } })
  const chat = await openChat(page, sessionId)

  const modeButton = chat.getByRole('button', { name: 'Permission mode: Read only', exact: true })
  await modeButton.hover()
  await expect(
    page.getByRole('tooltip').filter({ hasText: 'Anything else is refused without asking.' })
  ).toBeVisible()
  await modeButton.click()
  const picker = page.getByRole('dialog', { name: 'Permission mode', exact: true })
  const mode = picker.getByRole('radio')
  await expect(mode).toHaveCount(1)
  await expect(mode).toBeDisabled()
  await expect(picker).toContainText('Set when the session starts')
  await captureThemes(page, testInfo, 'read-only-chat-mode', picker)
  await page.keyboard.press('Escape')
  await expect(picker).toBeHidden()

  // The mode button has the focus again, so its tooltip lies over the message field.
  await send(page, chat, 'Look once more')
  const spent = chat
    .getByText("This chat was started with a time or cost limit and can't continue.")
    .first()
  await expect(spent).toBeVisible({ timeout: 30_000 })
  await expect(chat.getByRole('button', { name: 'Restart', exact: true })).toHaveCount(0)
  await expect(chat.getByRole('button', { name: 'Open in terminal', exact: true })).toHaveCount(0)
  await captureThemes(page, testInfo, 'chat-limit-reached', spent)

  await composerText(chat).click()
  await page.keyboard.type('/clear')
  await page.keyboard.press('Enter')
  const unchanged = chat.getByText("so it doesn't take this change.").first()
  await expect(unchanged).toBeVisible({ timeout: 30_000 })
  await captureThemes(page, testInfo, 'chat-with-limits-not-cleared', unchanged)
})

test('says that a read-only chat was closed for the tools its agent came with', async ({
  quirkyPage: page,
  claudeStub
}, testInfo) => {
  test.setTimeout(180_000)
  await saveForStub(claudeStub, 'reported-tools.json', ['Read', 'Glob', 'Grep', 'Bash'])
  await prepareHost(page, claudeStub)
  const sessionId = await startChat(page, { operationId: 'extra-tools', access: 'read-only' })
  await expect
    .poll(() => call(page, 'read', { sessionId }), { timeout: 60_000 })
    .toMatchObject({ agentEnded: true, refusal: { code: 'access_unsupported' } })

  const chat = await openChat(page, sessionId)
  const closed = chat
    .getByText('offered tools that this read-only chat may not have, so Quirky closed it.')
    .first()
  await expect(closed).toBeVisible({ timeout: 30_000 })
  await expect(chat.getByRole('button', { name: 'Open in terminal', exact: true })).toHaveCount(0)
  await captureThemes(page, testInfo, 'read-only-chat-closed-for-tools', closed)
})

test("says that a chat without the person's settings can't start here", async ({
  quirkyPage: page,
  electronApp,
  claudeStub
}, testInfo) => {
  test.setTimeout(180_000)
  await prepareHost(page, claudeStub)
  const sessionId = await startChat(page, { operationId: 'isolated', access: 'read-only' })
  await expect
    .poll(() => call(page, 'read', { sessionId }), { timeout: 60_000 })
    .toMatchObject({ state: 'idle', newestTurn: { outcome: 'completed' } })
  await call(page, 'stop', { operationId: 'stop-isolated', sessionId })
  await expect
    .poll(() => call(page, 'read', { sessionId }), { timeout: 30_000 })
    .toMatchObject({ agentEnded: true })
  await signInThroughOwnSettings(electronApp)

  const chat = await openChat(page, sessionId)
  await send(page, chat, 'Look once more')
  const refused = chat
    .getByText("This chat runs without your own settings, and Quirky can't start it that way here.")
    .first()
  await expect(refused).toBeVisible({ timeout: 30_000 })
  await captureThemes(page, testInfo, 'isolated-chat-cannot-start', refused)
})
