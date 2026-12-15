/**
 * End-to-end proof of the Chat release boundary, against the built renderer.
 *
 * Releases are built and signed in `beforeAll` with an ephemeral Ed25519 key that the app trusts
 * only through `QUIRKY_CHAT_RELEASE_TEST_PUBLIC_KEY`, then installed with
 * `window.api.chatRelease.installFromFile`.
 *
 * The Avatar pane can't run in e2e, so the Avatar test covers the override through
 * `setAvatarOverride` and the status it reports. Rendering the override in an Avatar-surface
 * slot while the tab keeps the official view is covered by
 * `src/renderer/src/components/chat-plugin/ChatViewSlot.test.tsx`.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ElectronApplication, Locator, Page } from '@stablyai/playwright-test'
import {
  CHAT_RELEASE_CHANNELS,
  type ChatReleaseStatus
} from '../../src/shared/chat-plugin/chat-release-status'
import {
  buildChatRelease,
  createChatReleaseSigner,
  type BuiltChatRelease,
  type ChatReleaseSigner
} from './helpers/chat-release-builder'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton, chatView } from './helpers/native-chat-view'
import { expect } from './helpers/quirky-app'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/quirky-restart'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { SUPPORTED, createChatOnHost, test } from './helpers/structured-claude-stub'

const UPDATED_VERSION = '9.9.0-e2e'
const THROWING_VERSION = '9.9.1-e2e-throw'
const ALTERNATE_VERSION = '9.9.2-e2e-alt'
const THROWING_ENTRY = 'tests/e2e/fixtures/chat-release/render-throw-entry.tsx'
const ALTERNATE_ENTRY = 'tests/e2e/fixtures/chat-release/alternate-view-entry.tsx'

// the controller confirms a trial 10 s after it starts, and an idle chat swaps on the next tick
const ACTIVATION_TIMEOUT_MS = 90_000
const CONFIRMATION_TIMEOUT_MS = 60_000
const CHAT_PLUGIN_ROW_ID = 'settings-chat-plugin'

type BuiltReleases = {
  signer: ChatReleaseSigner
  updated: BuiltChatRelease
  throwing: BuiltChatRelease
  alternate: BuiltChatRelease
}

let workDir: string | null = null
let built: BuiltReleases | null = null

function releases(): BuiltReleases {
  if (!built) {
    throw new Error('The chat releases were not built')
  }
  return built
}

function appEnv(launchEnv: NodeJS.ProcessEnv): Record<string, string> {
  const { PATH } = launchEnv
  if (!PATH) {
    throw new Error('The Claude stub fixture provided no PATH')
  }
  return { PATH, QUIRKY_CHAT_RELEASE_TEST_PUBLIC_KEY: releases().signer.publicKeyPem }
}

function tabSlot(page: Page): Locator {
  return page.locator('[data-chat-view-surface="tab"]:visible')
}

function transcript(page: Page): Locator {
  return chatView(page).locator('[data-native-chat-transcript-column]')
}

/** The composer's Stop; the running turn's footer carries a second button with the same name. */
function composerStopButton(chat: Locator): Locator {
  return chat.getByTitle('Stop (Esc)', { exact: true })
}

function escapeRegExp(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\-]/g, '\\$&')
}

async function readStatus(page: Page): Promise<ChatReleaseStatus> {
  return page.evaluate(() => {
    const api = window.api.chatRelease
    if (!api) {
      throw new Error('window.api.chatRelease is missing')
    }
    return api.getStatus()
  })
}

async function installRelease(page: Page, release: BuiltChatRelease): Promise<ChatReleaseStatus> {
  return page.evaluate((file) => {
    const api = window.api.chatRelease
    if (!api) {
      throw new Error('window.api.chatRelease is missing')
    }
    return api.installFromFile(file)
  }, release.envelopePath)
}

/** The message `installFromFile` rejects with, or null when it installed. */
async function installFailure(page: Page, release: BuiltChatRelease): Promise<string | null> {
  return page.evaluate(async (file) => {
    try {
      await window.api.chatRelease?.installFromFile(file)
      return null
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }, release.envelopePath)
}

async function configureStubClaude(page: Page, command: string): Promise<void> {
  await page.evaluate(async (override) => {
    await window.__store?.getState().updateSettings({
      defaultTuiAgent: 'claude',
      newChatEngine: { agent: 'claude' },
      agentCmdOverrides: { claude: override }
    })
  }, buildFakeAgentCommandOverride(command))
}

/** Opens the workspace on a launch that has no repo yet, with the Claude stub in place. */
async function setUpFirstLaunch(page: Page, repoPath: string, command: string): Promise<string> {
  const worktreeId = await attachRepoAndOpenTerminal(page, repoPath)
  await waitForSessionReady(page)
  await configureStubClaude(page, command)
  return worktreeId
}

/** Opens the workspace after a relaunch, adding the repo again if the killed app never saved it. */
async function setUpRelaunch(page: Page, repoPath: string, command: string): Promise<string> {
  await waitForSessionReady(page)
  const restored = await page
    .waitForFunction(() => (window.__store?.getState().allWorktrees().length ?? 0) > 0, null, {
      timeout: 20_000
    })
    .then(
      () => true,
      () => false
    )
  const worktreeId = restored
    ? await waitForActiveWorktree(page)
    : await attachRepoAndOpenTerminal(page, repoPath)
  await configureStubClaude(page, command)
  return worktreeId
}

/** Creates a chat on the host, selects its tab and waits for the chat view to be typeable. */
async function openChat(page: Page, worktreeId: string) {
  const sessionId = await createChatOnHost(page, worktreeId)
  const readTabId = () =>
    page.evaluate(
      ({ worktreeId, sessionId }) =>
        window.__store
          ?.getState()
          .unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.entityId === sessionId)?.id,
      { worktreeId, sessionId }
    )
  await expect.poll(readTabId, { timeout: 30_000 }).toBeTruthy()
  await page.locator(`[data-testid="sortable-tab"][data-tab-id="${await readTabId()}"]`).click()
  const chat = chatView(page)
  const composer = chatComposer(chat)
  await expect(composer).toBeVisible({ timeout: 60_000 })
  return { chat, composer, send: chatSendButton(chat), stop: composerStopButton(chat) }
}

/** Closes the crash-report dialog that reports the previous launch's render error. */
async function dismissRenderErrorReport(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog', { name: 'Quirky hit a recoverable UI error' })
  await expect(dialog).toBeVisible({ timeout: 30_000 })
  await expect(dialog.getByText(/React render error in /)).toBeVisible()
  // the corner X button shares the "Close" name with the footer button
  await dialog
    .getByRole('button', { name: 'Close', exact: true })
    .and(page.locator(':not([data-slot="dialog-close"])'))
    .click()
  await expect(dialog).toBeHidden()
}

async function sendAndWaitForReply(page: Page, chat: Locator, composer: Locator, send: Locator) {
  await composer.click()
  await page.keyboard.type('hello')
  await send.click()
  await expect(chat.getByText('Stub reply.')).toBeVisible({ timeout: 30_000 })
  await expect(composerStopButton(chat)).toHaveCount(0)
}

async function waitForConfirmedRelease(page: Page, version: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const status = await readStatus(page)
        return status.trial === null ? (status.effective?.version ?? null) : null
      },
      { timeout: CONFIRMATION_TIMEOUT_MS, message: `Chat ${version} was not confirmed` }
    )
    .toBe(version)
}

async function crash(app: ElectronApplication): Promise<void> {
  const exited = new Promise<void>((resolve) => app.process().once('exit', () => resolve()))
  app.process().kill('SIGKILL')
  await exited
}

test.describe('chat releases', () => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  test.skip(process.platform === 'win32', 'Uses POSIX SIGKILL to simulate a crash')

  test.beforeAll(async () => {
    test.setTimeout(900_000)
    workDir = mkdtempSync(path.join(os.tmpdir(), 'quirky-e2e-chat-releases-'))
    const outDir = path.join(workDir, 'releases')
    const signer = createChatReleaseSigner(path.join(workDir, 'keys'))
    const updated = await buildChatRelease({ signer, outDir, version: UPDATED_VERSION })
    const throwing = await buildChatRelease({
      signer,
      outDir,
      version: THROWING_VERSION,
      entry: THROWING_ENTRY
    })
    const alternate = await buildChatRelease({
      signer,
      outDir,
      version: ALTERNATE_VERSION,
      entry: ALTERNATE_ENTRY
    })
    built = { signer, updated, throwing, alternate }
  })

  test.afterAll(() => {
    if (workDir) {
      rmSync(workDir, { recursive: true, force: true })
      workDir = null
    }
    built = null
  })

  test('an idle chat moves to an installed release and rolls back from Plugins with its draft and transcript intact', async ({
    claudeStub,
    launchEnv,
    testRepoPath
  }, testInfo) => {
    test.setTimeout(420_000)
    const session = createRestartSession(testInfo, appEnv(launchEnv))
    let app: ElectronApplication | undefined
    try {
      const launched = await session.launch()
      app = launched.app
      const { page } = launched
      const worktreeId = await setUpFirstLaunch(page, testRepoPath, claudeStub.command)
      const { chat, composer, send } = await openChat(page, worktreeId)
      const slot = tabSlot(page)
      const draft = 'a draft that must outlive the view swap'

      await expect(slot).toHaveAttribute('data-chat-view-release', 'bundled')
      const bundledVersion = await slot.getAttribute('data-chat-view-version')
      expect(bundledVersion).toBeTruthy()
      expect(bundledVersion).not.toBe(UPDATED_VERSION)

      await sendAndWaitForReply(page, chat, composer, send)
      await composer.click()
      await page.keyboard.type(draft)
      await expect(composer).toContainText(draft)
      const transcriptBefore = await transcript(page).innerText()
      expect(transcriptBefore).toContain('Stub reply.')

      await installRelease(page, releases().updated)
      await expect(slot).toHaveAttribute('data-chat-view-version', UPDATED_VERSION, {
        timeout: ACTIVATION_TIMEOUT_MS
      })
      await expect(slot).not.toHaveAttribute('data-chat-view-release', 'bundled')
      await expect(chatComposer(chatView(page))).toContainText(draft)
      await expect.poll(() => transcript(page).innerText()).toBe(transcriptBefore)

      await waitForConfirmedRelease(page, UPDATED_VERSION)
      expect((await readStatus(page)).lastFailure).toBeNull()

      await page.evaluate(() => {
        const state = window.__store?.getState()
        state?.openSettingsPage()
        state?.openSettingsTarget({
          pane: 'plugins',
          repoId: null,
          sectionId: 'settings-chat-plugin'
        })
      })
      const row = page.locator(`#${CHAT_PLUGIN_ROW_ID}`)
      await expect(row).toBeVisible({ timeout: 30_000 })
      await row.getByRole('button', { name: `Roll back to ${bundledVersion}` }).click()
      await expect
        .poll(async () => (await readStatus(page)).effective, { timeout: 30_000 })
        .toBeNull()
      await page.evaluate(() => window.__store?.getState().closeSettingsPage())

      await expect(slot).toHaveAttribute('data-chat-view-release', 'bundled', {
        timeout: ACTIVATION_TIMEOUT_MS
      })
      await expect(slot).toHaveAttribute('data-chat-view-version', bundledVersion ?? '')
      await expect(chatComposer(chatView(page))).toContainText(draft)
      await expect.poll(() => transcript(page).innerText()).toBe(transcriptBefore)
    } finally {
      await session.dispose(app)
    }
  })

  test('a release that throws on render is rolled back, named in the notice and stays inactive after a restart', async ({
    claudeStub,
    launchEnv,
    testRepoPath
  }, testInfo) => {
    test.setTimeout(420_000)
    const session = createRestartSession(testInfo, appEnv(launchEnv))
    let app: ElectronApplication | undefined
    try {
      const first = await session.launch()
      app = first.app
      const worktreeId = await setUpFirstLaunch(first.page, testRepoPath, claudeStub.command)
      await openChat(first.page, worktreeId)
      const slot = tabSlot(first.page)
      const bundledVersion = (await slot.getAttribute('data-chat-view-version')) ?? ''
      expect(bundledVersion).toBeTruthy()

      await installRelease(first.page, releases().throwing)
      const notice = first.page.getByText(
        new RegExp(
          `Chat ${escapeRegExp(THROWING_VERSION)} couldn.t open\\. Restored ${escapeRegExp(bundledVersion)}\\.`
        )
      )
      await expect(notice).toBeVisible({ timeout: ACTIVATION_TIMEOUT_MS })
      await expect(slot).toHaveAttribute('data-chat-view-release', 'bundled')
      await expect(chatComposer(chatView(first.page))).toBeVisible()
      const failed = await readStatus(first.page)
      expect(failed.effective).toBeNull()
      expect(failed.trial).toBeNull()
      expect(failed.lastFailure).toMatchObject({
        release: { version: THROWING_VERSION },
        reason: 'render-error'
      })

      await session.close(first.app)
      app = undefined

      const second = await session.launch()
      app = second.app
      const relaunchedWorktreeId = await setUpRelaunch(
        second.page,
        testRepoPath,
        claudeStub.command
      )
      await dismissRenderErrorReport(second.page)
      const restarted = await readStatus(second.page)
      expect(restarted.effective).toBeNull()
      expect(restarted.candidate).toBeNull()
      expect(restarted.trial).toBeNull()
      expect(restarted.lastFailure).toMatchObject({ release: { version: THROWING_VERSION } })
      expect(await installFailure(second.page, releases().throwing)).toContain('invalid-transition')

      await openChat(second.page, relaunchedWorktreeId)
      await expect(tabSlot(second.page)).toHaveAttribute('data-chat-view-release', 'bundled')
      await expect(tabSlot(second.page)).toHaveAttribute('data-chat-view-version', bundledVersion)
      expect((await readStatus(second.page)).effective).toBeNull()
    } finally {
      await session.dispose(app)
    }
  })

  test('an app killed during an open trial returns on the previous release with the trial release failed', async ({
    claudeStub,
    launchEnv,
    testRepoPath
  }, testInfo) => {
    test.setTimeout(420_000)
    const session = createRestartSession(testInfo, appEnv(launchEnv))
    let app: ElectronApplication | undefined
    try {
      const first = await session.launch()
      app = first.app
      const worktreeId = await setUpFirstLaunch(first.page, testRepoPath, claudeStub.command)
      await openChat(first.page, worktreeId)
      const slot = tabSlot(first.page)
      const bundledVersion = (await slot.getAttribute('data-chat-view-version')) ?? ''

      // the renderer's confirmation is held back so the trial stays open until the kill
      await first.app.evaluate(({ ipcMain }, channel) => {
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, () => null)
      }, CHAT_RELEASE_CHANNELS.confirmTrial)

      await installRelease(first.page, releases().updated)
      await expect(slot).toHaveAttribute('data-chat-view-version', UPDATED_VERSION, {
        timeout: ACTIVATION_TIMEOUT_MS
      })
      await expect
        .poll(async () => (await readStatus(first.page)).trial?.version ?? null, {
          timeout: 10_000,
          intervals: [100]
        })
        .toBe(UPDATED_VERSION)

      await crash(first.app)
      app = undefined

      const second = await session.launch()
      app = second.app
      const relaunchedWorktreeId = await setUpRelaunch(
        second.page,
        testRepoPath,
        claudeStub.command
      )
      const recovered = await readStatus(second.page)
      expect(recovered.trial).toBeNull()
      expect(recovered.effective).toBeNull()
      expect(recovered.lastFailure).toMatchObject({
        release: { version: UPDATED_VERSION },
        reason: 'interrupted'
      })

      await openChat(second.page, relaunchedWorktreeId)
      await expect(tabSlot(second.page)).toHaveAttribute('data-chat-view-release', 'bundled')
      await expect(tabSlot(second.page)).toHaveAttribute('data-chat-view-version', bundledVersion)
      expect((await readStatus(second.page)).candidate).toBeNull()
    } finally {
      await session.dispose(app)
    }
  })

  test('an Avatar override is held apart from the tab, which keeps the official view', async ({
    claudeStub,
    launchEnv,
    testRepoPath
  }, testInfo) => {
    test.setTimeout(300_000)
    const session = createRestartSession(testInfo, appEnv(launchEnv))
    let app: ElectronApplication | undefined
    try {
      const launched = await session.launch()
      app = launched.app
      const { page } = launched
      const worktreeId = await setUpFirstLaunch(page, testRepoPath, claudeStub.command)
      const { composer, send, stop } = await openChat(page, worktreeId)
      const slot = tabSlot(page)

      // a running turn keeps the installed release from activating in the tab
      await composer.click()
      await page.keyboard.type('slow')
      await send.click()
      await expect(stop).toBeVisible({ timeout: 30_000 })

      const installed = await installRelease(page, releases().alternate)
      const candidate = installed.candidate
      expect(candidate?.version).toBe(ALTERNATE_VERSION)
      const withOverride = await page.evaluate((releaseId) => {
        const api = window.api.chatRelease
        if (!api) {
          throw new Error('window.api.chatRelease is missing')
        }
        return api.setAvatarOverride(releaseId)
      }, candidate?.releaseId ?? '')
      expect(withOverride.avatarOverride).toMatchObject({
        releaseId: candidate?.releaseId,
        version: ALTERNATE_VERSION
      })
      expect((await readStatus(page)).avatarOverride?.version).toBe(ALTERNATE_VERSION)

      await expect(slot).toHaveAttribute('data-chat-view-release', 'bundled')
      await expect(page.getByTestId('alternate-chat-view')).toHaveCount(0)
      expect((await readStatus(page)).effective).toBeNull()

      const cleared = await page.evaluate(() => {
        const api = window.api.chatRelease
        if (!api) {
          throw new Error('window.api.chatRelease is missing')
        }
        return api.setAvatarOverride(null)
      })
      expect(cleared.avatarOverride).toBeNull()
    } finally {
      await session.dispose(app)
    }
  })

  test('with Chat disabled the tab shows the disabled state with Stop turn, and New Chat asks instead of opening a terminal', async ({
    claudeStub,
    launchEnv,
    testRepoPath
  }, testInfo) => {
    test.setTimeout(300_000)
    const session = createRestartSession(testInfo, appEnv(launchEnv))
    let app: ElectronApplication | undefined
    try {
      const launched = await session.launch()
      app = launched.app
      const { page } = launched
      const worktreeId = await setUpFirstLaunch(page, testRepoPath, claudeStub.command)
      const { composer, send, stop } = await openChat(page, worktreeId)

      // the stub runs a prompt containing "slow" until it is interrupted
      await composer.click()
      await page.keyboard.type('slow')
      await send.click()
      await expect(stop).toBeVisible({ timeout: 30_000 })

      await page.evaluate(async () => {
        await window.__store?.getState().updateSettings({ chatPluginEnabled: false })
      })
      const disabled = page.locator('[data-chat-slot-status="disabled"]')
      await expect(disabled).toBeVisible({ timeout: 30_000 })
      await expect(disabled.getByText('Chat is disabled.')).toBeVisible()
      const stopTurn = disabled.getByRole('button', { name: 'Stop turn', exact: true })
      await expect(stopTurn).toBeVisible({ timeout: 30_000 })
      await stopTurn.click()
      await expect(stopTurn).toHaveCount(0, { timeout: 30_000 })

      const countTabs = () =>
        page.evaluate(
          (id) => window.__store?.getState().unifiedTabsByWorktree[id]?.length ?? 0,
          worktreeId
        )
      const tabsBefore = await countTabs()
      await page.getByRole('button', { name: 'New tab', exact: true }).first().click()
      await page.getByRole('menuitem', { name: 'New agent', exact: true }).click()
      const picker = page.locator('[data-agent-launch-picker]')
      await picker.getByRole('button', { name: 'Chat', exact: true }).click()
      await picker.getByRole('button', { name: 'Done', exact: true }).click()

      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible({ timeout: 15_000 })
      await expect(
        dialog.getByText('Chat is disabled. Enable it, or start a separate terminal session.')
      ).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'Start in terminal' })).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'Enable Chat' })).toBeVisible()
      await expect.poll(countTabs).toBe(tabsBefore)

      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect.poll(countTabs).toBe(tabsBefore)
    } finally {
      await session.dispose(app)
    }
  })
})
