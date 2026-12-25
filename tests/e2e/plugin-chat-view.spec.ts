/**
 * A plugin's chat view, end to end: pack plugins/pi-bolt, allow its view, chat in it, choose it and
 * leave it, then a view that throws and one that never returns from drawing.
 */

import { cp, mkdir, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Locator, Page } from '@stablyai/playwright-test'
import { buildPlugin } from '../../src/cli/plugin-build'
import { quotePosixShell } from '../../src/shared/shell-argument-quoting'
import { composerText, expectDecisionTurnDone, RELEASE_FORM } from './helpers/decision-card-chat'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer } from './helpers/native-chat-view'
import {
  allowAgent,
  capture,
  closeSettings,
  composerStop,
  linkPlugin,
  lookAtPiBolt,
  openNewChat,
  openPluginSettings,
  readChatTab,
  send,
  visibleChat
} from './helpers/plugin-agent-chat-steps'
import { createPiBoltStandIn, type PiBoltStandIn } from './helpers/plugin-agent-stub'
import { expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'
import { test as claudeTest } from './helpers/structured-claude-stub'

const test = claudeTest.extend<{ standIn: PiBoltStandIn }>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright fixture callbacks require object destructuring here.
  standIn: async ({}, provideFixture) => {
    const standIn = createPiBoltStandIn({ chatView: true })
    await provideFixture(standIn)
    standIn.dispose()
  },
  // Only the two stand-ins and the system tools: no installed agent can be picked up.
  launchEnv: async ({ claudeStub, standIn }, provideFixture) => {
    await provideFixture({
      PATH: [
        standIn.binDir,
        path.dirname(claudeStub.command),
        '/usr/bin',
        '/bin',
        '/usr/sbin',
        '/sbin'
      ].join(path.delimiter),
      PI_CODING_AGENT_DIR: standIn.agentDir
    })
  }
})

/** The chat tab on screen, with what the slot draws around the view. */
const SLOT = '[data-chat-view-surface="tab"]:visible'
const PLUGIN_SLOT = '[data-chat-view-surface="tab"][data-plugin-chat-view]:visible'

const LONG_STATUS = `mcp: 3 servers connected: ${'github, linear, sentry, '.repeat(8)}postgres`

const BROKEN_VIEW = `import { useState } from 'react'
import { ChatComposer, ChatHeader, ChatTimeline } from '@quirky/plugin-sdk/chat-view'
import './pi-bolt.css'

export const chatViewKit = 1

export function ChatView() {
  const [broken, setBroken] = useState('')
  if (broken === 'throw') {
    throw new Error('The test view threw while drawing')
  }
  while (broken === 'freeze') {}
  return (
    <>
      <ChatHeader />
      <button type="button" onClick={() => setBroken('throw')}>Break this view</button>
      <button type="button" onClick={() => setTimeout(() => setBroken('freeze'), 500)}>
        Freeze this view
      </button>
      <ChatTimeline />
      <ChatComposer />
    </>
  )
}
`

async function configure(page: Page, claudeCommand: string): Promise<void> {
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
}

/** Packs the linked copy as `quirky plugin dev` does, with `source` as its view when given. */
async function packView(standIn: PiBoltStandIn, source?: string): Promise<void> {
  if (source) {
    await writeFile(path.join(standIn.pluginDir, 'src', 'chat-view', 'pi-bolt.tsx'), source)
  }
  const modules = path.join(standIn.pluginDir, 'node_modules')
  const sdk = path.join(standIn.pluginDir, 'sdk')
  await mkdir(path.join(modules, '@quirky'), { recursive: true })
  await cp(path.resolve('src/packages/plugin-sdk'), sdk, { recursive: true })
  await symlink(sdk, path.join(modules, '@quirky', 'plugin-sdk'), 'dir')
  await symlink(path.resolve('node_modules/esbuild'), path.join(modules, 'esbuild'), 'dir')
  await buildPlugin(standIn.pluginDir, '2026.1221.0')
}

/** Allows the view without its dialog, for the spec about what comes after. */
async function allowView(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const rows = await window.api.plugins.approvals()
    const row = rows.find((entry) => entry.subject.kind === 'view')
    if (!row?.fingerprint) {
      throw new Error(`no approvable view: ${JSON.stringify(rows)}`)
    }
    await window.api.plugins.decideApproval({
      pluginKey: row.pluginKey,
      subject: row.subject,
      reviewedFingerprint: row.fingerprint,
      decision: 'approve'
    })
  })
}

async function lookForModels(page: Page, chat: Locator): Promise<void> {
  const picker = await lookAtPiBolt(page, chat, async (open) => {
    await expect(open.getByText('Stub Large').first()).toBeVisible()
  })
  await page.keyboard.press('Escape')
  await expect(picker).toBeHidden()
}

function countChatTabs(page: Page, worktreeId: string): Promise<number> {
  return page.evaluate(
    (id) =>
      (window.__store?.getState().unifiedTabsByWorktree[id] ?? []).filter(
        (tab) => tab.contentType === 'agent-session'
      ).length,
    worktreeId
  )
}

/** A new chat focuses its composer once it is ready, which closes a menu opened before that. */
async function openViewMenu(page: Page): Promise<Locator> {
  const menu = page.getByRole('menu')
  await expect(async () => {
    if (!(await menu.isVisible())) {
      await page
        .locator(SLOT)
        .getByRole('button', { name: /^View:/ })
        .click({ timeout: 3_000 })
    }
    await expect(menu).toBeVisible({ timeout: 3_000 })
  }).toPass({ timeout: 30_000 })
  return menu
}

async function chooseFromViewMenu(
  page: Page,
  role: 'menuitem' | 'menuitemradio',
  name: string
): Promise<void> {
  await expect(async () => {
    const menu = await openViewMenu(page)
    await menu.getByRole(role, { name, exact: true }).click({ timeout: 3_000 })
  }).toPass({ timeout: 30_000 })
}

async function chooseInSettings(page: Page, option: string): Promise<void> {
  await page.getByRole('combobox', { name: 'Chat view for Pi-Bolt' }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
  await closeSettings(page)
}

/** The id of the window showing `page`, which outlives the page if its renderer is replaced. */
function windowIdOf(app: ElectronApplication, page: Page): Promise<number> {
  return app.evaluate(({ BrowserWindow }, url) => {
    const window = BrowserWindow.getAllWindows().find((each) => each.webContents.getURL() === url)
    if (!window) {
      throw new Error(`no window shows ${url}`)
    }
    return window.id
  }, page.url())
}

/** Runs `code` in the window from main: Playwright's page doesn't survive a lost renderer. */
function readWindow(app: ElectronApplication, windowId: number, code: string): Promise<unknown> {
  return app.evaluate(
    ({ BrowserWindow }, { id, script }) =>
      BrowserWindow.fromId(id)?.webContents.executeJavaScript(script),
    { id: windowId, script: code }
  )
}

test.describe('plugin chat views', () => {
  test('allow Pi-Bolt’s view, chat in it, and choose or leave it', async ({
    claudeStub,
    standIn,
    quirkyPage: page
  }, testInfo) => {
    test.setTimeout(300_000)
    await packView(standIn)
    await configure(page, claudeStub.command)
    const worktreeId = await page.evaluate(() => window.__store?.getState().activeWorktreeId ?? '')

    const views = page.locator('#settings-plugin-chat-views')
    await openPluginSettings(page)
    await expect(views).toContainText('No plugin on this Mac adds a chat view.')
    await views.scrollIntoViewIfNeeded()
    await capture(page, testInfo, 'choose-a-view-per-agent-empty')
    await closeSettings(page)

    // Sent, so the next new chat can't reuse it and it stays on Claude.
    const claude = await openNewChat(page)
    await send(page, claude, 'hello')
    await expect(claude.getByText('Stub reply.')).toBeVisible({ timeout: 30_000 })
    const claudeTab = await readChatTab(page, worktreeId)
    expect(claudeTab).not.toBeNull()

    const approval = await linkPlugin(page, standIn.pluginDir)
    await approval.getByRole('button', { name: 'Review Agent: Pi-Bolt' }).click()
    const agentDialog = page.getByRole('dialog', { name: 'Allow Pi-Bolt to run an agent?' })
    await agentDialog.getByRole('button', { name: 'Allow agent' }).click()
    // Allowing the agent moves on to the view, and closing that decides nothing.
    const consent = page.getByRole('dialog', { name: 'Let Pi-Bolt draw its own chats?' })
    await expect(consent).toBeVisible()
    await consent.getByRole('button', { name: 'Close' }).click()
    await expect(consent).toBeHidden()
    await expect(page.locator('[data-approval="view:pi-bolt"]')).toContainText('Waiting')
    await expect(views).toContainText(
      'Pi-Bolt’s view isn’t allowed yet, so these chats use the built-in view.'
    )
    await views.scrollIntoViewIfNeeded()
    await capture(page, testInfo, 'choose-a-view-per-agent-error')
    await closeSettings(page)

    const chat = await openNewChat(page)
    // Until the new tab is in, the chat on screen is still the Claude one.
    await expect.poll(() => countChatTabs(page, worktreeId)).toBe(2)
    await lookForModels(page, chat)
    const slot = page.locator(SLOT)
    const pending = slot.locator('[data-plugin-chat-view-notice="pending"]')
    await expect(pending).toContainText('Pi-Bolt’s view isn’t allowed yet')
    await expect(page.locator(PLUGIN_SLOT)).toHaveCount(0)

    await pending.getByRole('button', { name: 'Review' }).click()
    await expect(consent).toContainText('This code runs as part of the Quirky app.')
    const allow = consent.getByRole('button', { name: 'Allow view' })
    await expect(allow).toBeDisabled()
    await capture(page, testInfo, 'allow-the-chat-view-default')
    await consent
      .getByRole('checkbox', { name: 'I trust this plugin to run as Quirky app code' })
      .click()
    await allow.click()
    await expect(consent).toBeHidden()
    await closeSettings(page)

    await expect(slot).toHaveAttribute('data-plugin-chat-view', /\/pi-bolt$/, { timeout: 30_000 })
    await expect(chatComposer(chat)).toBeVisible({ timeout: 30_000 })
    await expect(chat.getByRole('log', { name: 'Chat' })).toBeEmpty()
    const strip = chat.getByRole('region', { name: 'Extensions' })
    await expect(strip).toHaveCount(0)
    await capture(page, testInfo, 'pi-bolt-view-empty')

    await send(page, chat, 'take it slow')
    const stop = composerStop(chat)
    await expect(chat.getByText('Working on it.')).toBeVisible({ timeout: 30_000 })
    await expect(strip).toContainText('todo: 1 of 2 done')
    const long = strip.getByRole('listitem').filter({ hasText: /^mcp:/ })
    await expect(long).toHaveAttribute('title', LONG_STATUS)
    await expect.poll(() => long.evaluate((item) => item.scrollWidth > item.clientWidth)).toBe(true)
    await openViewMenu(page)
    await capture(page, testInfo, 'pi-bolt-view-default')
    await page.keyboard.press('Escape')

    await send(page, chat, 'also add this')
    await expect(strip).toContainText('todo: 2 of 2 done', { timeout: 30_000 })
    await expect(long).toHaveCount(0)
    await expect(stop).toBeVisible()
    await stop.click()
    await expect(stop).toBeHidden()

    await chooseFromViewMenu(page, 'menuitem', 'Choose for all Pi-Bolt chats…')
    await expect(views).toContainText('Uses its own view unless you change it')
    await expect(page.getByRole('combobox', { name: 'Chat view for Pi-Bolt' })).toContainText(
      'Pi-Bolt (plugin)'
    )
    await views.scrollIntoViewIfNeeded()
    await capture(page, testInfo, 'choose-a-view-per-agent-default')
    await chooseInSettings(page, 'Built-in')
    await expect(page.locator(PLUGIN_SLOT)).toHaveCount(0)
    await expect(chat.getByText('Also noted: also add this')).toBeVisible({ timeout: 30_000 })
    await chooseFromViewMenu(page, 'menuitem', 'Choose for all Pi-Bolt chats…')
    await chooseInSettings(page, 'Pi-Bolt (plugin)')
    await expect(slot).toHaveAttribute('data-plugin-chat-view', /\/pi-bolt$/, { timeout: 30_000 })

    await chooseFromViewMenu(page, 'menuitemradio', 'Built-in, for this chat')
    await expect(page.locator(PLUGIN_SLOT)).toHaveCount(0)
    await expect(slot.getByRole('button', { name: 'View: Built-in' })).toBeVisible()
    await chooseFromViewMenu(page, 'menuitemradio', 'Pi-Bolt')
    await expect(slot).toHaveAttribute('data-plugin-chat-view', /\/pi-bolt$/, { timeout: 30_000 })

    await page.locator(`[data-testid="sortable-tab"][data-tab-id="${claudeTab?.id}"]`).click()
    await expect(slot).toHaveAttribute('data-chat-view-release', 'bundled')
    await expect(page.locator(PLUGIN_SLOT)).toHaveCount(0)
    await expect(slot.locator('[data-plugin-chat-view-notice]')).toHaveCount(0)
    await expect(visibleChat(page).getByText('Stub reply.')).toBeVisible()

    // The stand-ins can't start an Avatar, so this covers its pane and not a running Avatar chat.
    await page.evaluate(() => {
      window.__store?.getState().setRightSidebarTab('avatar')
      window.__store?.getState().setRightSidebarOpen(true)
    })
    const avatar = page.getByTestId('avatar-pane')
    await expect(avatar).toBeVisible({ timeout: 30_000 })
    await expect(avatar.locator('[data-plugin-chat-view]')).toHaveCount(0)
    await expect(avatar.getByRole('button', { name: /^View:/ })).toHaveCount(0)
  })

  test('a decision started in the plugin’s view is finished in the built-in one, and answers once', async ({
    claudeStub,
    standIn,
    quirkyPage: page
  }, testInfo) => {
    test.setTimeout(300_000)
    await packView(standIn)
    await configure(page, claudeStub.command)
    await linkPlugin(page, standIn.pluginDir)
    await allowAgent(page, standIn)
    await allowView(page)
    await closeSettings(page)
    const title = 'Release plan'
    const publish = ['view', 'open', '--placement', 'pane', '--title', title, '--json', '--spec']
    const spec = JSON.stringify({ title, ...RELEASE_FORM })
    await writeFile(
      path.join(standIn.agentDir, 'publish-decision.sh'),
      [process.execPath, path.resolve('out/cli/index.js'), ...publish, spec]
        .map(quotePosixShell)
        .join(' ')
    )

    const chat = await openNewChat(page)
    await lookForModels(page, chat)
    const slot = page.locator(SLOT)
    await expect(slot).toHaveAttribute('data-plugin-chat-view', /\/pi-bolt$/, { timeout: 30_000 })
    await send(page, chat, 'publish a decision')
    const card = chat.locator('[data-view-card]')
    await expect(card.getByRole('radio', { name: 'Beta' })).toBeVisible({ timeout: 60_000 })
    await expectDecisionTurnDone(chat)
    await composerText(chat).click()
    await page.keyboard.type('Keep this draft')
    await card.getByRole('radio', { name: 'Beta' }).click()
    await card.getByRole('textbox', { name: 'Days to bake?' }).fill('3')
    await capture(page, testInfo, 'decision-form-in-the-pi-bolt-view')

    await chooseFromViewMenu(page, 'menuitemradio', 'Built-in, for this chat')
    await expect(page.locator(PLUGIN_SLOT)).toHaveCount(0)
    await chat.getByRole('button', { name: /^Release plan v1.*Needs an answer/ }).click()
    const panel = page.getByRole('region', { name: 'Visuals' })
    await expect(panel.getByRole('radio', { name: 'Beta' })).toBeChecked()
    await expect(panel.getByRole('textbox', { name: 'Days to bake?' })).toHaveValue('3')
    await panel.getByRole('button', { name: 'Use this plan' }).dblclick()
    await expect(panel.locator('[data-view-answer="answered"]')).toBeVisible()
    await expect(panel.getByRole('definition')).toHaveText(['Beta', '3'])

    await chooseFromViewMenu(page, 'menuitemradio', 'Pi-Bolt')
    await expect(slot).toHaveAttribute('data-plugin-chat-view', /\/pi-bolt$/, { timeout: 30_000 })
    await expect(card.getByRole('definition')).toHaveText(['Beta', '3'])
    await expect(card.locator('[data-view-control]')).toHaveCount(0)
    await expect(composerText(chat)).toHaveText('Keep this draft')
    // The stand-in logs a prompt as it arrives, so a second answer sent during this turn counts too.
    await expect(chat.getByText(/^Stand-in reply to:/)).toBeVisible({ timeout: 30_000 })
    await expect(composerStop(chat)).toBeHidden()
    const answers = standIn.prompts().filter((prompt) => prompt.includes('My answer to'))
    expect(answers).toEqual([expect.stringContaining('My answer to "Release plan": Use this plan')])
  })

  test('a view that throws or never returns hands its chat back', async ({
    claudeStub,
    standIn,
    quirkyPage: page,
    electronApp
  }, testInfo) => {
    test.setTimeout(300_000)
    await packView(standIn, BROKEN_VIEW)
    await configure(page, claudeStub.command)
    await linkPlugin(page, standIn.pluginDir)
    await allowAgent(page, standIn)
    await allowView(page)
    await closeSettings(page)

    const chat = await openNewChat(page)
    await lookForModels(page, chat)
    const breakButton = chat.getByRole('button', { name: 'Break this view' })
    await expect(breakButton).toBeVisible({ timeout: 30_000 })
    await send(page, chat, 'take it slow')
    await expect(chat.getByText('Working on it.')).toBeVisible({ timeout: 30_000 })
    await chatComposer(chat).click()
    await page.keyboard.type('Try the clock fix')

    await breakButton.click()
    const crashed = page.locator(`${SLOT} [data-plugin-chat-view-notice="crashed"]`)
    await expect(crashed).toContainText(
      'Pi-Bolt’s chat view stopped working, so this chat moved to the built-in view.'
    )
    await expect(page.locator(PLUGIN_SLOT)).toHaveCount(0)
    await expect(chat).toHaveAttribute('data-native-chat-working', 'true')
    await expect(chatComposer(chat)).toContainText('Try the clock fix')
    await expect(composerStop(chat)).toBeVisible()
    await capture(page, testInfo, 'built-in-view-view-failed')

    await crashed.getByRole('button', { name: 'Try again' }).click()
    await expect(breakButton).toBeVisible({ timeout: 30_000 })
    await expect(crashed).toHaveCount(0)
    await expect(chatComposer(chat)).toContainText('Try the clock fix')
    await expect(composerStop(chat)).toBeVisible()

    const windowId = await windowIdOf(electronApp, page)
    const worktreeId = await page.evaluate(() => window.__store?.getState().activeWorktreeId ?? '')
    const chatTab = await readChatTab(page, worktreeId)
    await chat.getByRole('button', { name: 'Freeze this view' }).click()
    await expect
      .poll(
        () =>
          electronApp.evaluate(
            ({ BrowserWindow }, id) =>
              Promise.race([
                BrowserWindow.fromId(id)!
                  .webContents.executeJavaScript('true')
                  .then(
                    () => false,
                    () => false
                  ),
                new Promise<boolean>((resolve) => setTimeout(resolve, 1_000, true))
              ]),
            windowId
          ),
        { timeout: 30_000 }
      )
      .toBe(true)
    // A hidden window doesn't reliably report a hang, so send the signal Electron sends for one.
    const restart = await electronApp.evaluateHandle(({ BrowserWindow }, id) => {
      const window = BrowserWindow.fromId(id)!
      const seen = { loaded: false }
      window.webContents.once('did-finish-load', () => {
        seen.loaded = true
      })
      window.emit('unresponsive')
      return seen
    }, windowId)
    await expect.poll(() => restart.evaluate((seen) => seen.loaded), { timeout: 60_000 }).toBe(true)

    // The chat's tab is brought forward in case the lost window hadn't saved it as the active one.
    const notice = `(() => {
      const found = document.querySelector('[data-plugin-chat-view-notice="froze"]')
      const state = window.__store?.getState()
      if (!found && state?.workspaceSessionReady) {
        state.setActiveWorktree(${JSON.stringify(worktreeId)})
        state.activateTab(${JSON.stringify(chatTab?.id)})
      }
      return found?.textContent ?? ''
    })()`
    await expect
      .poll(() => readWindow(electronApp, windowId, notice), { timeout: 60_000 })
      .toContain(
        'The window froze while Pi-Bolt’s chat view was open, so Quirky turned that view off.'
      )
    expect(
      await readWindow(
        electronApp,
        windowId,
        `document.querySelectorAll('[data-plugin-chat-view]').length`
      )
    ).toBe(0)
  })
})
