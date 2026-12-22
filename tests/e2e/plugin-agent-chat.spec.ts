/**
 * A plugin's agent, end to end: link plugins/pi-bolt, allow its program, chat with it, restart,
 * and turn the plugin off. The program is a stand-in that speaks Pi's RPC protocol.
 */

import { readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Locator, Page, TestInfo } from '@stablyai/playwright-test'
import type {} from '../../src/preload/api-types'
import { TEST_REPO_PATH_FILE } from './global-setup'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatStopButton } from './helpers/native-chat-view'
import { createPiBoltStandIn, type PiBoltStandIn } from './helpers/plugin-agent-stub'
import { expect } from './helpers/quirky-app'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/quirky-restart'
import { waitForSessionReady } from './helpers/store'
import { SUPPORTED, test } from './helpers/structured-claude-stub'

const PLUGIN_KEY = 'quirky.pi-bolt'
const INSTALL = 'brew install opensec-git/tap/pi-bolt'

type Quirky = {
  page: Page
  worktreeId: string
  /** Quits and relaunches on the same profile, and returns the new window. */
  restart(): Promise<Page>
  dispose(): Promise<void>
}

async function startQuirky(
  testInfo: TestInfo,
  standIn: PiBoltStandIn,
  claudeCommand: string
): Promise<Quirky> {
  // Only the two stand-ins and the system tools: no installed agent can be picked up.
  const session = createRestartSession(testInfo, {
    PATH: [
      standIn.binDir,
      path.dirname(claudeCommand),
      '/usr/bin',
      '/bin',
      '/usr/sbin',
      '/sbin'
    ].join(path.delimiter),
    PI_CODING_AGENT_DIR: standIn.agentDir
  })
  let app: ElectronApplication | undefined
  const launch = async (): Promise<Page> => {
    const launched = await session.launch()
    app = launched.app
    return launched.page
  }
  const page = await launch()
  const worktreeId = await attachRepoAndOpenTerminal(
    page,
    readFileSync(TEST_REPO_PATH_FILE, 'utf8').trim()
  )
  await waitForSessionReady(page)
  await page.evaluate(async (claude) => {
    await window.__store?.getState().updateSettings({
      pluginSystemEnabled: true,
      defaultTuiAgent: 'claude',
      newChatEngine: { agent: 'claude' },
      agentCmdOverrides: { claude },
      nativeChatQueueFollowUps: false
    })
    await window.api.plugins.refresh()
  }, buildFakeAgentCommandOverride(claudeCommand))
  return {
    page,
    worktreeId,
    restart: async () => {
      if (app) {
        await session.close(app)
        app = undefined
      }
      const relaunched = await launch()
      await waitForSessionReady(relaunched)
      await relaunched.evaluate(
        (id) => window.__store?.getState().setActiveWorktree(id),
        worktreeId
      )
      return relaunched
    },
    dispose: () => session.dispose(app)
  }
}

/** A screenshot named after the screen state it shows, taken from the hidden window. */
async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 500)
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            clearTimeout(timer)
            resolve()
          })
        )
      })
  )
  const cdp = await page.context().newCDPSession(page)
  try {
    // A hidden window can still hand back its previous frame the first time.
    await cdp.send('Page.captureScreenshot', { format: 'png' })
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const file = testInfo.outputPath('appearance-screenshots', `${name}.png`)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, Buffer.from(data, 'base64'))
    await testInfo.attach(name, { path: file, contentType: 'image/png' })
  } finally {
    await cdp.detach()
  }
}

async function openPluginSettings(page: Page): Promise<Locator> {
  await page.evaluate(() => {
    window.__store?.getState().openSettingsTarget({ pane: 'plugins', repoId: null })
    window.__store?.getState().openSettingsPage()
  })
  const section = page.locator('[data-settings-section="plugins"]')
  await expect(section).toBeVisible()
  await section.getByRole('tab', { name: /^Installed/ }).click()
  return section
}

async function closeSettings(page: Page): Promise<void> {
  await page.evaluate(() => window.__store?.getState().closeSettingsPage())
}

/** Links the folder the way a person does, and returns the agent's approval row. */
async function linkPlugin(page: Page, folder: string): Promise<Locator> {
  const section = await openPluginSettings(page)
  await section.locator('summary', { hasText: 'Development' }).click()
  await section.getByLabel('Development plugin folder path').fill(folder)
  await section.getByRole('button', { name: 'Add path' }).click()
  const approval = section.locator('[data-approval="agent:pi-bolt"]')
  await expect(approval).toContainText('Waiting', { timeout: 30_000 })
  return approval
}

/** Allows the agent without the dialog, for the specs about what comes after. */
async function allowAgent(page: Page, standIn: PiBoltStandIn): Promise<void> {
  const resolvedPath = await page.evaluate(async (pluginKey) => {
    const rows = await window.api.plugins.approvals()
    const row = rows.find((entry) => entry.pluginKey === pluginKey)
    if (!row?.fingerprint) {
      throw new Error(`no approvable agent: ${JSON.stringify(rows)}`)
    }
    await window.api.plugins.decideApproval({
      pluginKey,
      subject: row.subject,
      reviewedFingerprint: row.fingerprint,
      decision: 'approve'
    })
    return row.agent?.resolvedPath
  }, PLUGIN_KEY)
  expect(resolvedPath).toBe(standIn.command)
}

const visibleChat = (page: Page): Locator => page.locator('[data-native-chat-root="true"]:visible')

async function openNewChat(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'New tab' }).click({ force: true })
  await page.getByRole('menuitem', { name: 'New agent', exact: true }).click()
  const launcher = page.locator('[data-agent-launch-picker]')
  await launcher.getByRole('button', { name: 'Chat', exact: true }).click()
  await launcher.getByRole('button', { name: 'Done', exact: true }).click()
  const chat = visibleChat(page)
  await expect(chatComposer(chat)).toBeVisible({ timeout: 30_000 })
  return chat
}

async function openModelPicker(page: Page, chat: Locator): Promise<Locator> {
  const picker = page.getByRole('dialog', { name: 'Model and effort', exact: true })
  if (!(await picker.isVisible())) {
    await chat.getByRole('button', { name: /^Model and effort/ }).click()
  }
  await expect(picker).toBeVisible()
  return picker
}

const piBoltRow = (picker: Locator): Locator => picker.getByRole('radio', { name: /^Pi-Bolt/ })

async function send(page: Page, chat: Locator, text: string): Promise<void> {
  await chatComposer(chat).click()
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}

async function expectIdle(chat: Locator): Promise<void> {
  await expect(chat).toHaveAttribute('data-native-chat-working', 'false', { timeout: 30_000 })
}

async function expectReply(chat: Locator, text: string): Promise<void> {
  await expect(chat.getByText(text).first()).toBeVisible({ timeout: 30_000 })
  await expectIdle(chat)
}

function readChatTab(
  page: Page,
  worktreeId: string
): Promise<{ id: string; entityId: string } | null> {
  return page.evaluate((id) => {
    const tab = window.__store
      ?.getState()
      .unifiedTabsByWorktree[id]?.find((entry) => entry.contentType === 'agent-session')
    return tab ? { id: tab.id, entityId: tab.entityId } : null
  }, worktreeId)
}

test.describe('plugin agent chats', () => {
  test.skip(!SUPPORTED, 'the stand-in wrappers are POSIX-only')

  test('allow Pi-Bolt, chat, restart, and turn the plugin off', async ({
    claudeStub
  }, testInfo) => {
    test.setTimeout(300_000)
    const standIn = createPiBoltStandIn()
    let quirky: Quirky | undefined
    try {
      quirky = await startQuirky(testInfo, standIn, claudeStub.command)
      let { page } = quirky

      const approval = await linkPlugin(page, standIn.pluginDir)
      const review = approval.getByRole('button', { name: 'Review Agent: Pi-Bolt' })
      await review.click()
      const dialog = page.getByRole('dialog', { name: 'Allow Pi-Bolt to run an agent?' })
      await expect(dialog).toContainText('pi-bolt --mode rpc')
      // Also proves no installed pi-bolt is about to be allowed.
      await expect(dialog).toContainText(`Found at ${standIn.command}`)
      await expect(dialog).toContainText('Full access to this Mac.')
      await expect(dialog).toContainText(standIn.agentDir)
      await capture(page, testInfo, 'allow-the-agent-default')

      // The plugin changes under the open dialog, so what was reviewed must not be stored.
      standIn.setPluginArgs(['--no-extensions'])
      await page.evaluate(() => window.api.plugins.refresh())
      await dialog.getByRole('button', { name: 'Allow agent' }).click()
      await expect(dialog.getByRole('alert')).toContainText('wasn’t saved')
      await expect(dialog).toContainText('pi-bolt --mode rpc --no-extensions')
      await capture(page, testInfo, 'allow-the-agent-error')
      await dialog.getByRole('button', { name: 'Allow agent' }).click()
      await expect(dialog).toBeHidden()
      await expect(approval).toContainText('Allowed')

      standIn.setPluginArgs([])
      await page.evaluate(() => window.api.plugins.refresh())
      await review.click()
      const changed = page.getByRole('dialog', { name: 'Pi-Bolt wants to run a different command' })
      await expect(changed).toContainText('Before: pi-bolt --mode rpc --no-extensions')
      await capture(page, testInfo, 'allow-the-agent-command-changed')
      await changed.getByRole('button', { name: 'Allow new command' }).click()
      await expect(changed).toBeHidden()
      await expect(approval).toContainText('Allowed')
      await closeSettings(page)

      let chat = await openNewChat(page)
      let picker = await openModelPicker(page, chat)
      await expect(piBoltRow(picker)).toContainText('plugin', { timeout: 30_000 })
      await piBoltRow(picker).click()
      picker = await openModelPicker(page, chat)
      await expect(picker.getByText('Stub Large').first()).toBeVisible({ timeout: 30_000 })
      await capture(page, testInfo, 'choose-the-agent-default')
      await page.keyboard.press('Escape')
      await expect(picker).toBeHidden()
      await expect(chat.getByRole('button', { name: /^Model and effort: Pi-Bolt/ })).toBeVisible()
      await capture(page, testInfo, 'built-in-view-empty')

      standIn.hold('start')
      await send(page, chat, 'hello from quirky')
      await expect.poll(() => standIn.chatLaunches().length, { timeout: 30_000 }).toBe(1)
      await capture(page, testInfo, 'built-in-view-loading')
      standIn.release('start')
      await expectReply(chat, 'Stand-in reply to: hello from quirky')

      await send(page, chat, 'take it slow')
      const stop = chatStopButton(chat)
      await expect(chat.getByText('Working on it.')).toBeVisible({ timeout: 30_000 })
      await expect(stop).toBeVisible()
      await send(page, chat, 'also add this')
      await expect(chat.getByText('Also noted: also add this')).toBeVisible({ timeout: 30_000 })
      await expect(stop).toBeVisible()
      await capture(page, testInfo, 'built-in-view-working')
      await stop.click()
      await expectIdle(chat)
      await expect(stop).toBeHidden()

      await send(page, chat, 'ask me which color')
      const question = chat.getByRole('group', { name: 'Which color should the button be?' })
      await question.getByRole('button', { name: /Green/ }).click({ timeout: 30_000 })
      await expectReply(chat, 'You chose Green.')

      await send(page, chat, 'start a background job')
      const ownTurn = chat.locator('[data-chat-row="agent-started"]')
      await expect(ownTurn).toHaveText('Pi-Bolt continued on its own', { timeout: 30_000 })
      await expectReply(chat, 'The background job finished.')
      await capture(page, testInfo, 'built-in-view-default')

      await send(page, chat, 'crash now')
      await expect(
        chat.getByText('stopped while this response was in progress').first()
      ).toBeVisible({ timeout: 30_000 })
      await expectIdle(chat)
      await capture(page, testInfo, 'built-in-view-error')
      await send(page, chat, 'are you back')
      await expectReply(chat, 'Stand-in reply to: are you back')

      const { worktreeId } = quirky
      const before = await readChatTab(page, worktreeId)
      expect(before).not.toBeNull()
      page = await quirky.restart()
      await expect
        .poll(async () => (await readChatTab(page, worktreeId))?.entityId, { timeout: 30_000 })
        .toBe(before?.entityId)
      const restored = await readChatTab(page, worktreeId)
      await page.locator(`[data-testid="sortable-tab"][data-tab-id="${restored?.id}"]`).click()
      chat = visibleChat(page)
      await expect(chat.getByText('Stand-in reply to: hello from quirky')).toBeVisible({
        timeout: 30_000
      })
      const launchesBeforeResume = standIn.chatLaunches().length
      await send(page, chat, 'what did I say first?')
      await expectReply(chat, 'You first said: hello from quirky')
      const launches = standIn.chatLaunches()
      expect(launches.length).toBeGreaterThan(launchesBeforeResume)
      // Every start after the first went back to the one conversation file.
      const resumed = launches.slice(1).map((args) => args[args.indexOf('--session') + 1])
      expect(new Set(resumed).size).toBe(1)
      expect(resumed[0]).toContain(path.join(standIn.agentDir, 'sessions'))

      await openPluginSettings(page)
      await page.getByRole('switch', { name: 'Disable Pi-Bolt' }).click()
      await expect(page.getByRole('switch', { name: 'Enable Pi-Bolt' })).toBeVisible()
      await closeSettings(page)
      const footer = chat.locator('[data-plugin-agent-footer="plugin-off"]')
      await expect(footer).toContainText('The Pi-Bolt plugin is off', { timeout: 30_000 })
      await expect(footer).toContainText('You can still read this chat.')
      await expect(footer.getByRole('button', { name: 'Turn on plugin' })).toBeVisible()
      await expect(
        footer.getByRole('button', { name: 'Continue with another agent' })
      ).toBeVisible()
      await expect(chat.getByText('You first said: hello from quirky')).toBeVisible()
      await expect(chatComposer(chat)).toHaveCount(0)
      await capture(page, testInfo, 'built-in-view-plugin-off')
    } finally {
      await quirky?.dispose()
      standIn.dispose()
    }
  })

  test('a newly allowed agent is asked for its models', async ({ claudeStub }, testInfo) => {
    test.setTimeout(180_000)
    const standIn = createPiBoltStandIn()
    let quirky: Quirky | undefined
    try {
      quirky = await startQuirky(testInfo, standIn, claudeStub.command)
      const { page } = quirky
      await linkPlugin(page, standIn.pluginDir)
      await closeSettings(page)
      const chat = await openNewChat(page)
      standIn.hold('models')
      await allowAgent(page, standIn)
      let picker = await openModelPicker(page, chat)
      await piBoltRow(picker).click({ timeout: 30_000 })
      picker = await openModelPicker(page, chat)
      await expect(picker.getByText('Asking Pi-Bolt for its models…')).toBeVisible()
      await capture(page, testInfo, 'choose-the-agent-loading')
      standIn.release('models')
      await expect(picker.getByText('Stub Large').first()).toBeVisible({ timeout: 30_000 })
    } finally {
      await quirky?.dispose()
      standIn.dispose()
    }
  })

  test('a missing program shows the install command and starts no chat', async ({
    claudeStub
  }, testInfo) => {
    test.setTimeout(180_000)
    const standIn = createPiBoltStandIn()
    let quirky: Quirky | undefined
    try {
      quirky = await startQuirky(testInfo, standIn, claudeStub.command)
      await linkPlugin(quirky.page, standIn.pluginDir)
      await allowAgent(quirky.page, standIn)
      standIn.removeProgram()
      const page = await quirky.restart()

      const picker = await openModelPicker(page, await openNewChat(page))
      await expect(piBoltRow(picker)).toContainText('not installed on', { timeout: 60_000 })
      // Shown as off, but a click still says what to do about it.
      await piBoltRow(picker).click({ force: true })
      await expect(piBoltRow(picker)).toHaveAttribute('aria-disabled', 'true')
      await expect(piBoltRow(picker).getByText('Pi-Bolt', { exact: true })).toBeInViewport({
        ratio: 0.9
      })
      const install = picker.locator('[data-plugin-agent-install="program-missing"]')
      await expect(install).toContainText(INSTALL)
      await capture(page, testInfo, 'choose-the-agent-not-installed')
      expect(standIn.chatLaunches()).toEqual([])
    } finally {
      await quirky?.dispose()
      standIn.dispose()
    }
  })

  test('an unsupported version shows both versions and starts no chat', async ({
    claudeStub
  }, testInfo) => {
    test.setTimeout(180_000)
    const standIn = createPiBoltStandIn({ version: '0.9.2' })
    let quirky: Quirky | undefined
    try {
      quirky = await startQuirky(testInfo, standIn, claudeStub.command)
      const { page } = quirky
      await linkPlugin(page, standIn.pluginDir)
      await allowAgent(page, standIn)
      await closeSettings(page)

      const picker = await openModelPicker(page, await openNewChat(page))
      await expect(piBoltRow(picker)).toContainText('version 0.9.2 isn’t supported', {
        timeout: 60_000
      })
      // Shown as off, but a click still says what to do about it.
      await piBoltRow(picker).click({ force: true })
      await expect(piBoltRow(picker)).toHaveAttribute('aria-disabled', 'true')
      await expect(piBoltRow(picker).getByText('Pi-Bolt', { exact: true })).toBeInViewport({
        ratio: 0.9
      })
      const update = picker.locator('[data-plugin-agent-install="version-unsupported"]')
      await expect(update).toContainText('0.9.2')
      await expect(update).toContainText('1.5.0 up to, but not including, 2.0.0')
      await expect(update).toContainText(INSTALL)
      await capture(page, testInfo, 'choose-the-agent-wrong-version')
      expect(standIn.chatLaunches()).toEqual([])
    } finally {
      await quirky?.dispose()
      standIn.dispose()
    }
  })
})
