/**
 * A plugin's agent, end to end: link plugins/pi-bolt, allow its program, chat with it, restart,
 * and turn the plugin off. The program is a stand-in that speaks Pi's RPC protocol.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { MODEL_PRICING } from '../../src/main/claude-usage/claude-model-pricing'
import { chatComposer } from './helpers/native-chat-view'
import {
  startQuirky,
  capture,
  captureThemes,
  observeProject,
  openPluginSettings,
  packPlugin,
  closeSettings,
  composerStop,
  linkPlugin,
  allowAgent,
  visibleChat,
  openNewChat,
  piBoltRow,
  lookAtPiBolt,
  applyModelPicker,
  cancelModelPicker,
  send,
  expectIdle,
  expectReply,
  readChatTab,
  turnModuleOn,
  type Quirky
} from './helpers/plugin-agent-chat-steps'
import { createPiBoltStandIn } from './helpers/plugin-agent-stub'
import { expect } from './helpers/quirky-app'
import { test } from './helpers/structured-claude-stub'

const INSTALL = 'brew install opensec-git/tap/pi-bolt'

test.describe('plugin agent chats', () => {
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
      const picker = await lookAtPiBolt(page, chat, async (open) => {
        await expect(piBoltRow(open)).toHaveAttribute('aria-checked', 'true')
        await expect(open.getByText('Stub Large').first()).toBeVisible()
      })
      await capture(page, testInfo, 'choose-the-agent-default')
      await applyModelPicker(picker)
      await expect(chat.getByRole('button', { name: /^Model and effort: Pi-Bolt/ })).toBeVisible()
      await capture(page, testInfo, 'built-in-view-empty')

      standIn.hold('start')
      await send(page, chat, 'hello from quirky')
      await expect.poll(() => standIn.chatLaunches().length, { timeout: 30_000 }).toBe(1)
      await capture(page, testInfo, 'built-in-view-loading')
      standIn.release('start')
      await expectReply(chat, 'Stand-in reply to: hello from quirky')

      await send(page, chat, 'take it slow')
      const stop = composerStop(chat)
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
      await chat.getByText('The background job finished.').scrollIntoViewIfNeeded()
      await capture(page, testInfo, 'built-in-view-default')

      await send(page, chat, 'crash now')
      const failure = chat.getByText('stopped while this response was in progress').first()
      await expect(failure).toBeVisible({ timeout: 30_000 })
      await expectIdle(chat)
      await failure.scrollIntoViewIfNeeded()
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

  test('turn a module on inside Pi-Bolt, see it in a chat, and turn it off', async ({
    claudeStub
  }, testInfo) => {
    test.setTimeout(180_000)
    // A version no compatibility report will ever cover, from a program that loads no extension.
    const standIn = createPiBoltStandIn({ version: '1.99.0' })
    mkdirSync(path.join(standIn.pluginDir, 'extension'))
    writeFileSync(
      path.join(standIn.pluginDir, 'extension', 'index.mjs'),
      'export default () => {}\n'
    )
    let quirky: Quirky | undefined
    try {
      quirky = await startQuirky(testInfo, standIn, claudeStub.command)
      const { page } = quirky
      await linkPlugin(page, standIn.pluginDir)
      await allowAgent(page, standIn)
      const row = page.locator('[data-approval="extension:pi-bolt"]')
      await expect(row).toContainText('Off')
      const review = row.getByRole('button', { name: 'Review Modules inside Pi-Bolt' })
      await review.click()
      const dialog = page.getByRole('dialog', { name: 'Turn on modules inside Pi-Bolt?' })
      const allow = dialog.getByRole('button', { name: 'Allow modules' })
      const module = dialog.getByRole('checkbox', { name: /^Run summary/ })
      await expect(dialog).toContainText('This plugin’s code runs inside Pi-Bolt.')
      await expect(dialog).toContainText('Shows the model only the tools for the task you pick')
      await expect(module).not.toBeChecked()
      await expect(allow).toBeDisabled()
      await capture(page, testInfo, 'turn-on-modules-default')
      await module.click()
      await dialog.getByRole('checkbox', { name: /^Allow untested versions/ }).click()
      await allow.click()
      await expect(dialog).toBeHidden()
      await expect(row).toContainText('Allowed')
      await closeSettings(page)

      const chat = await openNewChat(page)
      const picker = await lookAtPiBolt(page, chat, async (open) => {
        await expect(open.getByText('Stub Large').first()).toBeVisible()
      })
      await applyModelPicker(picker)
      await send(page, chat, 'hello from quirky')
      await expectReply(chat, 'Stand-in reply to: hello from quirky')
      await expect(
        chat.getByText('Pi-Bolt modules are off because the extension isn’t connected.')
      ).toBeVisible({ timeout: 30_000 })
      await capture(page, testInfo, 'built-in-view-modules-not-connected')
      const chatStart = standIn.chatLaunches().find((args) => !args.includes('--no-session'))
      expect(chatStart).toContain('-e')

      await openPluginSettings(page)
      await review.click()
      await expect(module).toBeChecked()
      await capture(page, testInfo, 'turn-on-modules-allowed')
      await dialog.getByRole('button', { name: 'Turn all off' }).click()
      await expect(dialog).toBeHidden()
      await expect(row).not.toContainText('Allowed')
      await closeSettings(page)
      await expect(chat.getByText(/^Pi-Bolt modules are off\.$/)).toBeVisible({ timeout: 30_000 })
      await capture(page, testInfo, 'built-in-view-modules-off')
    } finally {
      await quirky?.dispose()
      standIn.dispose()
    }
  })

  test('pin context for Pi-Bolt, and see that an untested version sends none of it', async ({
    claudeStub
  }, testInfo) => {
    test.setTimeout(180_000)
    const standIn = createPiBoltStandIn({ version: '1.99.0' })
    mkdirSync(path.join(standIn.pluginDir, 'extension'))
    writeFileSync(
      path.join(standIn.pluginDir, 'extension', 'index.mjs'),
      'export default () => {}\n'
    )
    let quirky: Quirky | undefined
    try {
      quirky = await startQuirky(testInfo, standIn, claudeStub.command)
      const { page } = quirky
      await linkPlugin(page, standIn.pluginDir)
      await allowAgent(page, standIn)
      const row = page.locator('[data-approval="extension:pi-bolt"]')
      await row.getByRole('button', { name: 'Review Modules inside Pi-Bolt' }).click()
      const dialog = page.getByRole('dialog', { name: 'Turn on modules inside Pi-Bolt?' })
      await dialog.getByRole('checkbox', { name: /^Pinned context/ }).click()
      await dialog.getByRole('checkbox', { name: /^Allow untested versions/ }).click()
      await dialog.getByRole('button', { name: 'Allow modules' }).click()
      await expect(dialog).toBeHidden()
      await closeSettings(page)

      const chat = await openNewChat(page)
      await expect(chat.getByRole('button', { name: 'Context', exact: true })).toHaveCount(0)
      const picker = await lookAtPiBolt(page, chat, async (open) => {
        await expect(open.getByText('Stub Large').first()).toBeVisible()
      })
      await applyModelPicker(picker)
      await send(page, chat, 'hello from quirky')
      await expectReply(chat, 'Stand-in reply to: hello from quirky')
      await expect(chat.getByText(/^Pinned context is off because Quirky hasn’t/)).toBeVisible({
        timeout: 30_000
      })

      await chat.getByRole('button', { name: 'Context', exact: true }).click()
      const context = page.getByRole('dialog', { name: 'Pinned context' })
      await expect(context).toContainText('Quirky hasn’t tested it with Pi-Bolt 1.99.0')
      await expect(context).toContainText('Nothing is pinned.')
      await capture(page, testInfo, 'pinned-context-empty')
      const notObserved = context.locator('[data-chat-context-cost="not-observed"]')
      await expect(notObserved).toContainText('so its costs aren’t known')
      await notObserved.scrollIntoViewIfNeeded()
      await capture(page, testInfo, 'context-cost-not-observed')

      await context.getByLabel('Goal and acceptance criteria').fill('Ship the importer')
      await context.getByRole('button', { name: 'Save goal' }).click()
      await expect(context.getByRole('region', { name: 'Goal and acceptance' })).toContainText(
        'Ship the importer'
      )
      const pin = context.getByLabel('New pin')
      await pin.fill('Never edit the lockfile')
      await context.getByRole('checkbox', { name: /^Required/ }).click()
      await context.getByRole('button', { name: 'Pin', exact: true }).click()
      const entry = context
        .locator('[data-chat-context-entry]')
        .filter({ hasText: 'Never edit the lockfile' })
      await expect(entry).toContainText('It’s required')
      await expect(entry).toContainText('Not checked in a request yet')
      await expect(pin).toHaveValue('')
      await capture(page, testInfo, 'pinned-context-untested')

      await pin.fill(`token ghp_${'a1B2'.repeat(9)}`)
      await context.getByRole('button', { name: 'Pin', exact: true }).click()
      await expect(context.getByRole('alert')).toContainText('looks like a password or key')
      await capture(page, testInfo, 'pinned-context-error')

      await entry.getByRole('button', { name: 'Unpin' }).click()
      await expect(entry).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(context).toBeHidden()
      await send(page, chat, 'what did you get')
      await expectReply(chat, 'Stand-in reply to: what did you get')
      expect(standIn.prompts().at(-1)).toBe('what did you get')
    } finally {
      await quirky?.dispose()
      standIn.dispose()
    }
  })

  // oxlint-disable-next-line no-empty-pattern -- This computer has no Claude stand-in fixture.
  test('see what an observed chat cost and which input was sent again', async ({}, testInfo) => {
    test.setTimeout(180_000)
    const [listedModel] = Object.keys(MODEL_PRICING)
    // The module that traces runs on a build with a committed report: only Linux has one.
    const standIn = createPiBoltStandIn({ platform: 'linux-x64', chatView: true, listedModel })
    let quirky: Quirky | undefined
    try {
      await packPlugin(standIn)
      quirky = await startQuirky(testInfo, standIn)
      const { page, worktreeId } = quirky
      await linkPlugin(page, standIn.pluginDir)
      await allowAgent(page, standIn)
      await turnModuleOn(page, /^Activity trace/)
      await closeSettings(page)
      await observeProject(page, worktreeId)

      const chat = await openNewChat(page)
      for (const words of ['hello from quirky', 'and once more']) {
        await send(page, chat, words)
        await expectReply(chat, `Stand-in reply to: ${words}`)
      }
      const context = page.getByRole('dialog', { name: 'Pinned context' })
      const cost = context.locator('[data-chat-context-cost="report"]')
      // The last events can arrive after the sheet was opened, which reads them once.
      await expect(async () => {
        await page.keyboard.press('Escape')
        await expect(context).toBeHidden({ timeout: 3_000 })
        await chat.getByRole('button', { name: 'Context', exact: true }).click({ timeout: 3_000 })
        // Each request sent 20 tokens, wrote 900 to the cache and read none of them back.
        await expect(cost).toContainText('1,840 tokens', { timeout: 3_000 })
      }).toPass({ timeout: 60_000 })
      await expect(cost).toContainText('Estimate from quirky-claude-list')
      await expect(cost).toContainText('Unknown: nothing Quirky recorded had changed')
      await expect(cost).toContainText('doesn’t prove it was the cause')
      await expect(cost).not.toContainText('These sums can be too low.')
      await captureThemes(page, testInfo, 'context-cost-report', cost)
    } finally {
      await quirky?.dispose()
      standIn.dispose()
    }
  })

  // oxlint-disable-next-line no-empty-pattern -- This computer has no Claude stand-in fixture.
  test('start a chat on a computer whose only agent is Pi-Bolt', async ({}, testInfo) => {
    test.setTimeout(180_000)
    const standIn = createPiBoltStandIn()
    let quirky: Quirky | undefined
    try {
      quirky = await startQuirky(testInfo, standIn)
      const { page } = quirky
      await linkPlugin(page, standIn.pluginDir)
      await allowAgent(page, standIn)
      await closeSettings(page)

      const chat = await openNewChat(page, 'Pi-Bolt', async (launcher) => {
        await expect(
          launcher.getByRole('button', { name: 'Pi-Bolt', exact: true })
        ).toHaveAttribute('aria-pressed', 'true')
        await expect(launcher.getByRole('radiogroup', { name: 'Chat engine' })).toHaveCount(0)
        await capture(page, testInfo, 'new-agent-only-pi-bolt')
      })
      await expect(chat.getByRole('button', { name: /^Model and effort: Pi-Bolt/ })).toBeVisible()
      await send(page, chat, 'hello from quirky')
      await expectReply(chat, 'Stand-in reply to: hello from quirky')
    } finally {
      await quirky?.dispose()
      standIn.dispose()
    }
  })

  test('browse the model picker, cancel without changing the active route, then apply Pi-Bolt', async ({
    claudeStub
  }, testInfo) => {
    test.setTimeout(180_000)
    const standIn = createPiBoltStandIn()
    let quirky: Quirky | undefined
    try {
      quirky = await startQuirky(testInfo, standIn, claudeStub.command)
      const { page } = quirky
      await linkPlugin(page, standIn.pluginDir)
      await allowAgent(page, standIn)
      await closeSettings(page)

      const chat = await openNewChat(page)
      const trigger = chat.getByRole('button', { name: /^Model and effort:/ })
      await expect(trigger).toBeVisible()
      // The seeded native engine is active before anything is browsed.
      const active = await trigger.getAttribute('aria-label')
      expect(active).toMatch(/^Model and effort: /)
      expect(active).not.toContain('Pi-Bolt')

      let picker = await lookAtPiBolt(page, chat, async (open) => {
        await expect(open.getByRole('radio', { name: /Stub Large/ })).toBeVisible()
      })
      await expect(piBoltRow(picker)).toBeVisible()
      await picker.getByRole('searchbox', { name: 'Search models' }).fill('Stub Small')
      await expect(picker.getByRole('radio', { name: /Stub Large/ })).toHaveCount(0)
      const stubSmall = picker.getByRole('radio', { name: /Stub Small/ })
      await expect(stubSmall).toBeVisible()
      await stubSmall.click()
      // Browsing stages a draft: the composer still names the active route.
      await expect(trigger).toHaveAttribute('aria-label', active ?? '')
      await capture(page, testInfo, 'model-picker-pi-bolt-draft')
      await cancelModelPicker(picker)
      await expect(trigger).toHaveAttribute('aria-label', active ?? '')
      expect(standIn.chatLaunches()).toEqual([])

      picker = await lookAtPiBolt(page, chat, async (open) => {
        await expect(open.getByRole('radio', { name: /Stub Large/ })).toBeVisible()
      })
      await picker.getByRole('radio', { name: /Stub Small/ }).click()
      await applyModelPicker(picker)
      const applied = await trigger.getAttribute('aria-label')
      expect(applied).toMatch(/^Model and effort: Pi-Bolt/)
      expect(applied).toContain('Stub Small')
      expect(standIn.chatLaunches()).toEqual([])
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
      const loading = await lookAtPiBolt(page, chat, async (open) => {
        await capture(page, testInfo, 'models-being-asked')
        await expect(open.getByText('Asking Pi-Bolt for its models…')).toBeVisible({
          timeout: 2_000
        })
      })
      await capture(page, testInfo, 'choose-the-agent-loading')
      standIn.release('models')
      await expect(loading.getByText('Stub Large').first()).toBeVisible({ timeout: 30_000 })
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

      await lookAtPiBolt(page, await openNewChat(page), async (open) => {
        await expect(open).toContainText('Install Pi-Bolt on')
        await expect(piBoltRow(open)).toHaveAttribute('aria-disabled', 'true')
        await expect(piBoltRow(open).getByText('Pi-Bolt', { exact: true })).toBeInViewport({
          ratio: 0.9
        })
        const install = open.locator('[data-plugin-agent-install="program-missing"]')
        await expect(install).toContainText(INSTALL)
        await capture(page, testInfo, 'choose-the-agent-not-installed')
        await expect(install).toBeVisible()
      })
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

      await lookAtPiBolt(page, await openNewChat(page), async (open) => {
        await expect(open).toContainText(/Pi-Bolt 0\.9\.2 on .+ isn’t supported/)
        await expect(piBoltRow(open)).toHaveAttribute('aria-disabled', 'true')
        await expect(piBoltRow(open).getByText('Pi-Bolt', { exact: true })).toBeInViewport({
          ratio: 0.9
        })
        const update = open.locator('[data-plugin-agent-install="version-unsupported"]')
        await expect(update).toContainText('0.9.2')
        await expect(update).toContainText('1.5.0 up to, but not including, 2.0.0')
        await expect(update).toContainText(INSTALL)
        await capture(page, testInfo, 'choose-the-agent-wrong-version')
        await expect(update).toBeVisible()
      })
      expect(standIn.chatLaunches()).toEqual([])
    } finally {
      await quirky?.dispose()
      standIn.dispose()
    }
  })
})
