/** The steps the plugin agent and chat view specs share, over the Pi-Bolt stand-in. */

import { readFileSync } from 'node:fs'
import { cp, mkdir, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Locator, Page, TestInfo } from '@stablyai/playwright-test'
import { buildPlugin } from '../../../src/cli/plugin-build'
import type {} from '../../../src/preload/api-types'
import { PI_BOLT_AGENT_ID } from '../../../src/shared/plugins/pi-bolt-agent-id'
import { getRepoIdFromWorktreeId } from '../../../src/shared/worktree/id'
import { TEST_REPO_PATH_FILE } from '../global-setup'
import { buildFakeAgentCommandOverride } from './fake-agent-command-override'
import { chatComposer, chatStopButton } from './native-chat-view'
import type { PiBoltStandIn } from './plugin-agent-stub'
import { expect } from './quirky-app'
import { attachRepoAndOpenTerminal, createRestartSession } from './quirky-restart'
import { waitForSessionReady } from './store'

const PLUGIN_KEY = 'quirky.pi-bolt'

export type Quirky = {
  page: Page
  worktreeId: string
  /** Quits and relaunches on the same profile, and returns the new window. */
  restart(): Promise<Page>
  dispose(): Promise<void>
}

export async function startQuirky(
  testInfo: TestInfo,
  standIn: PiBoltStandIn,
  /** Omitted: a computer whose only agent is the Pi-Bolt stand-in. */
  claudeCommand?: string,
  /** The Git repository to open; omitted, the one the specs share. */
  repoPath = readFileSync(TEST_REPO_PATH_FILE, 'utf8').trim()
): Promise<Quirky> {
  // Only the stand-ins and the system tools: no installed agent can be picked up.
  const session = createRestartSession(testInfo, {
    PATH: [
      standIn.binDir,
      ...(claudeCommand ? [path.dirname(claudeCommand)] : []),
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
  const worktreeId = await attachRepoAndOpenTerminal(page, repoPath)
  await waitForSessionReady(page)
  await page.evaluate(
    async (claude) => {
      await window.__store?.getState().updateSettings({
        pluginSystemEnabled: true,
        ...(claude
          ? {
              defaultTuiAgent: 'claude',
              newChatEngine: { agent: 'claude' },
              agentCmdOverrides: { claude }
            }
          : {}),
        nativeChatQueueFollowUps: false
      })
      await window.api.plugins.refresh()
    },
    claudeCommand ? buildFakeAgentCommandOverride(claudeCommand) : null
  )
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
export async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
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

export async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate((next) => window.__store?.getState().updateSettings({ theme: next }), theme)
  const dark = /(^|\s)dark(\s|$)/
  const root = expect(page.locator('html'))
  await (theme === 'dark' ? root.toHaveClass(dark) : root.not.toHaveClass(dark))
}

export async function captureThemes(
  page: Page,
  testInfo: TestInfo,
  name: string,
  shown: Locator
): Promise<void> {
  await setTheme(page, 'dark')
  await shown.scrollIntoViewIfNeeded()
  await capture(page, testInfo, `${name}-dark`)
  await setTheme(page, 'light')
  await shown.scrollIntoViewIfNeeded()
  await capture(page, testInfo, name)
}

export async function openPluginSettings(page: Page): Promise<Locator> {
  await page.evaluate(() => {
    window.__store?.getState().openSettingsTarget({ pane: 'plugins', repoId: null })
    window.__store?.getState().openSettingsPage()
  })
  const section = page.locator('[data-settings-section="plugins"]')
  await expect(section).toBeVisible()
  await section.getByRole('tab', { name: /^Installed/ }).click()
  return section
}

export async function closeSettings(page: Page): Promise<void> {
  await page.evaluate(() => window.__store?.getState().closeSettingsPage())
}

/** Links the folder the way a person does, and returns the agent's approval row. */
export async function linkPlugin(page: Page, folder: string): Promise<Locator> {
  const section = await openPluginSettings(page)
  await section.locator('summary', { hasText: 'Development' }).click()
  await section.getByLabel('Development plugin folder path').fill(folder)
  await section.getByRole('button', { name: 'Add path' }).click()
  const approval = section.locator('[data-approval="agent:pi-bolt"]')
  await expect(approval).toContainText('Waiting', { timeout: 30_000 })
  return approval
}

/** Allows the agent without the dialog, for the specs about what comes after. */
export async function allowAgent(page: Page, standIn: PiBoltStandIn): Promise<void> {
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

export const modulesRow = (page: Page): Locator =>
  page.locator('[data-approval="extension:pi-bolt"]')

export async function reviewModules(page: Page): Promise<Locator> {
  await modulesRow(page).getByRole('button', { name: 'Review Modules inside Pi-Bolt' }).click()
  return page.getByRole('dialog', { name: 'Turn on modules inside Pi-Bolt?' })
}

/** Turns on the one module inside Pi-Bolt whose label starts as given. */
export async function turnModuleOn(page: Page, module: RegExp): Promise<void> {
  const dialog = await reviewModules(page)
  await dialog.getByRole('checkbox', { name: module }).click()
  await dialog.getByRole('button', { name: 'Allow modules' }).click()
  await expect(dialog).toBeHidden()
  await expect(modulesRow(page)).toContainText('Allowed')
}

/** Turns Observe on for the workspace's project, as `quirky observe enable` does. */
export async function observeProject(page: Page, worktreeId: string): Promise<void> {
  await page.evaluate(
    async ({ repoId, agent }) => {
      const project = (await window.api.projects.list()).find(({ sourceRepoIds }) =>
        sourceRepoIds.includes(repoId)
      )
      const response = await window.api.runtime.call({
        method: 'traceObservation.enable',
        params: { project: `project:${project?.id}`, agent }
      })
      if (!response.ok) {
        throw new Error(`${response.error.code}: ${response.error.message}`)
      }
    },
    { repoId: getRepoIdFromWorktreeId(worktreeId), agent: PI_BOLT_AGENT_ID }
  )
}

/** Packs the linked copy as `quirky plugin dev` does, with `source` as its view when given. */
export async function packPlugin(standIn: PiBoltStandIn, source?: string): Promise<void> {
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
export async function allowView(page: Page): Promise<void> {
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

export const visibleChat = (page: Page): Locator =>
  page.locator('[data-native-chat-root="true"]:visible')

export async function openNewChat(
  page: Page,
  choice?: 'Pi-Bolt',
  beforeDone?: (launcher: Locator) => Promise<void>
): Promise<Locator> {
  await page.getByRole('button', { name: 'New tab' }).click({ force: true })
  const trigger = page.getByRole('menuitem', { name: 'New agent', exact: true })
  await trigger.click()
  const launcher = page.locator('[data-agent-launch-picker]')
  const chatChoice = launcher
    .getByRole('button', { name: choice ?? /^(Chat|Pi-Bolt)$/, exact: true })
    .first()
  await expect(chatChoice).toBeVisible()
  const [from, to] = [await trigger.boundingBox(), await launcher.boundingBox()]
  if (!from || !to) {
    throw new Error('the New agent launcher is not on screen')
  }
  // The menu closes its launcher unless the pointer left the item on the launcher's side, which can be either.
  const side = to.x < from.x ? from.x + 8 : from.x + from.width - 8
  await page.mouse.move(side, from.y + from.height / 2)
  await chatChoice.click()
  await beforeDone?.(launcher)
  await launcher.getByRole('button', { name: 'Done', exact: true }).click()
  const chat = visibleChat(page)
  await expect(chatComposer(chat)).toBeVisible({ timeout: 30_000 })
  await expect(chat.getByRole('status').filter({ hasText: /^Ready$/ })).toBeVisible({
    timeout: 30_000
  })
  return chat
}

export async function openModelPicker(page: Page, chat: Locator): Promise<Locator> {
  const picker = page.getByRole('dialog', { name: 'Model and effort', exact: true })
  if (!(await picker.isVisible())) {
    await chat.getByRole('button', { name: /^Model and effort:/ }).click()
  }
  await expect(picker).toBeVisible()
  return picker
}

export const piBoltRow = (picker: Locator): Locator =>
  picker.getByRole('radio', { name: /^Pi-Bolt/ })

/** Applies the picker's browsed draft: engine, model and effort change only now. */
export async function applyModelPicker(picker: Locator) {
  await picker.getByRole('button', { name: 'Apply', exact: true }).click()
  await expect(picker).toBeHidden()
}

/** Discards the picker's browsed draft; the active route stays as it was. */
export async function cancelModelPicker(picker: Locator) {
  await picker.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(picker).toBeHidden()
}

/** Looks at Pi-Bolt in the picker until `shown` holds. A new chat focuses its composer once it is
 *  ready, which closes a picker opened before that. Clicking the engine row only stages it as
 *  the draft; callers that want it selected apply the picker. An unavailable Pi-Bolt sits under
 *  the collapsed Unavailable section, which this expands first. */
export async function lookAtPiBolt(
  page: Page,
  chat: Locator,
  shown: (picker: Locator) => Promise<void>
): Promise<Locator> {
  await expect(async () => {
    const picker = await openModelPicker(page, chat)
    if ((await piBoltRow(picker).count()) === 0) {
      const unavailable = picker.getByRole('button', { name: 'Unavailable' })
      if ((await unavailable.count()) > 0) {
        await unavailable.first().click()
      }
    }
    // Forced: a row that is off still takes the click, which says what to do about it.
    await piBoltRow(picker).click({ force: true, timeout: 3_000 })
    await shown(await openModelPicker(page, chat))
  }).toPass({ timeout: 60_000 })
  return openModelPicker(page, chat)
}

export async function send(page: Page, chat: Locator, text: string): Promise<void> {
  await chatComposer(chat).click()
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}

/** Opens the picker and looks at Pi-Bolt, then applies it: the proven way to select it in a new chat. */
export async function lookForModels(page: Page, chat: Locator): Promise<void> {
  const picker = await lookAtPiBolt(page, chat, async (open) => {
    await expect(open.getByText('Stub Large').first()).toBeVisible()
  })
  await applyModelPicker(picker)
}

export function countChatTabs(page: Page, worktreeId: string): Promise<number> {
  return page.evaluate(
    (id) =>
      (window.__store?.getState().unifiedTabsByWorktree[id] ?? []).filter(
        (tab) => tab.contentType === 'agent-session'
      ).length,
    worktreeId
  )
}

/** The composer's Stop; each running turn's footer has one too. */
export const composerStop = (chat: Locator): Locator =>
  chatStopButton(chat.locator('[data-composer-toolbar]'))

export async function expectIdle(chat: Locator): Promise<void> {
  await expect(chat).toHaveAttribute('data-native-chat-working', 'false', { timeout: 30_000 })
}

export async function expectReply(chat: Locator, text: string): Promise<void> {
  await expect(chat.getByText(text).first()).toBeVisible({ timeout: 30_000 })
  await expectIdle(chat)
}

export function readChatTab(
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

const VIEW_SLOT = '[data-chat-view-surface="tab"]:visible'

/** A new chat focuses its composer once it is ready, which closes a menu opened before that. */
export async function openViewMenu(page: Page): Promise<Locator> {
  const menu = page.getByRole('menu')
  await expect(async () => {
    if (!(await menu.isVisible())) {
      await page
        .locator(VIEW_SLOT)
        .getByRole('button', { name: /^View:/ })
        .click({ timeout: 3_000 })
    }
    await expect(menu).toBeVisible({ timeout: 3_000 })
  }).toPass({ timeout: 30_000 })
  return menu
}

export async function chooseFromViewMenu(
  page: Page,
  role: 'menuitem' | 'menuitemradio',
  name: string
): Promise<void> {
  await expect(async () => {
    const menu = await openViewMenu(page)
    await menu.getByRole(role, { name, exact: true }).click({ timeout: 3_000 })
  }).toPass({ timeout: 30_000 })
}
