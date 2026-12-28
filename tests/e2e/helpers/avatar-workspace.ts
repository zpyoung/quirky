import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page, TestInfo } from '@stablyai/playwright-test'
import { z } from 'zod'
import { buildFakeAgentCommandOverride } from './fake-agent-command-override'
import { startHiddenRendererFrameCapture } from './hidden-renderer-frame-capture'
import { expect } from './quirky-app'
import { waitForSessionReady } from './store'
import { test as structuredTest, type ClaudeStub } from './structured-claude-stub'

export const FLOATING_WORKSPACE_ID = 'global-floating-terminal'
export const WORKSPACE_PANEL = '[data-floating-terminal-panel][aria-hidden="false"]'
export const WORKSPACE_SHORTCUT = process.platform === 'darwin' ? 'Meta+Alt+a' : 'Control+Alt+a'
export const workspaceLauncher = (page: Page) =>
  page.locator('button[data-floating-terminal-toggle]')
export const workspacePanel = (page: Page) => page.locator(WORKSPACE_PANEL)
export const avatarTab = (page: Page) => page.getByTestId('avatar-workspace-tab')
export const avatarPane = (page: Page) => workspacePanel(page).getByTestId('avatar-pane')
export const avatarComposer = (page: Page) =>
  avatarPane(page).getByRole('textbox', { name: 'Message', exact: true })

type HiddenFixtures = { avatarHiddenDesktopPolicy: void }

export const test = structuredTest.extend<HiddenFixtures>({
  avatarHiddenDesktopPolicy: [
    // oxlint-disable-next-line no-empty-pattern -- Playwright requires fixture destructuring even without dependencies.
    async ({}, use, testInfo) => {
      // Never launch a visible window, even when someone selects a headful project locally.
      testInfo.skip(
        process.env.QUIRKY_E2E_FORCE_HEADFUL === '1' ||
          process.env.QUIRKY_E2E_HEADFUL === '1' ||
          testInfo.project.metadata.quirkyHeadful === true,
        'Avatar desktop acceptance runs only in hidden windows'
      )
      await use()
    },
    { auto: true }
  ],
  quirkyPage: async ({ quirkyPage, electronApp, avatarHiddenDesktopPolicy }, providePage) => {
    void avatarHiddenDesktopPolicy
    await expectHiddenDesktop(electronApp)
    await quirkyPage.setViewportSize({ width: 1440, height: 1000 })
    await quirkyPage.emulateMedia({ reducedMotion: 'reduce' })
    const stopPainting = await startHiddenRendererFrameCapture(quirkyPage)
    try {
      await providePage(quirkyPage)
      await expectHiddenDesktop(electronApp)
    } finally {
      await stopPainting()
    }
  }
})

export async function expectHiddenDesktop(app: ElectronApplication): Promise<void> {
  const windows = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((window) => ({
      visible: window.isVisible(),
      focused: window.isFocused()
    }))
  )
  // SAFETY: a nonempty window set prevents a vacuous hidden-window proof.
  expect(windows.length).toBeGreaterThan(0)
  for (const window of windows) {
    // SAFETY: native visibility/focus is observed, never changed by this harness.
    expect(window).toEqual({ visible: false, focused: false })
  }
}

/** Only the provider is deterministic. All navigation, layout, history and sends use production paths. */
export async function installAvatarProvider(
  stub: ClaudeStub,
  scenario: Record<string, string | number> = {}
): Promise<void> {
  await writeFile(
    path.join(path.dirname(stub.launchLog), 'avatar-refresh.json'),
    JSON.stringify({
      question: 'What needs me?',
      answer: 'Your review is ready.',
      inputTokens: 1000,
      refreshReply: '',
      otherReply: 'I will keep watching the open jobs.',
      ...scenario
    })
  )
  const quote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`
  await writeFile(
    stub.command,
    `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(path.join(process.cwd(), 'tests/e2e/fixtures/avatar-refresh-claude-stub.cjs'))} ${quote(stub.launchLog)} "$@"\n`
  )
}

export async function configureAvatarWorkspace(
  page: Page,
  stub: ClaudeStub,
  {
    avatar = true,
    tools = true,
    theme = 'dark'
  }: {
    avatar?: boolean
    tools?: boolean
    theme?: 'dark' | 'light'
  } = {}
): Promise<void> {
  await waitForSessionReady(page)
  await page.evaluate(
    async ({ command, avatar, tools, theme }) => {
      const state = window.__store?.getState()
      if (!state) {
        throw new Error('Quirky store is unavailable')
      }
      await state.updateSettingsOrThrow({
        theme,
        floatingTerminalEnabled: tools,
        floatingTerminalTriggerLocation: 'floating-button',
        tabAutoGenerateTitle: false,
        agentCmdOverrides: { claude: command },
        avatar: { enabled: false, engine: { agent: 'claude', model: null }, fallback: null }
      })
      const reply = await window.api.runtime.call({
        method: 'avatar.setEnabled',
        params: { enabled: avatar }
      })
      if (!reply.ok) {
        throw new Error(JSON.stringify(reply))
      }
    },
    { command: buildFakeAgentCommandOverride(stub.command), avatar, tools, theme }
  )
  // SAFETY: screenshots and behavior assertions must observe the requested actual theme.
  await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`))
}

export async function openAvatarWorkspace(page: Page): Promise<void> {
  // SAFETY: there must be one configured launcher, not a duplicate sidebar destination.
  await expect(workspaceLauncher(page)).toHaveCount(1)
  await workspaceLauncher(page).click()
  await expectAvatarSelected(page)
}

export async function expectAvatarSelected(page: Page): Promise<void> {
  // SAFETY: use the fixed public projection selector, not the structured backing tab.
  await expect(avatarTab(page)).toHaveCount(1)
  // SAFETY: explicit Avatar navigation selects chat even when a tool was restored.
  await expect(avatarTab(page)).toHaveAttribute('aria-selected', 'true')
  // SAFETY: selected chrome alone cannot prove the conversation actually rendered.
  await expect(avatarPane(page)).toBeVisible()
}

export async function expectAvatarReady(page: Page): Promise<void> {
  // SAFETY: wait for the real runtime/provider handshake before interacting with the composer.
  await expect(avatarComposer(page)).toBeEnabled({ timeout: 60_000 })
}

export async function avatarThread(page: Page): Promise<{ sessionId: string; tabId: string }> {
  return z
    .object({
      ok: z.literal(true),
      result: z.object({ sessionId: z.string(), tabId: z.string() })
    })
    .parse(
      await page.evaluate(() => window.api.runtime.call({ method: 'avatar.thread', params: {} }))
    ).result
}

export async function captureAvatarWorkspace(
  page: Page,
  testInfo: TestInfo,
  name: string
): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const screenshot = testInfo.outputPath('appearance-screenshots', `${name}.png`)
    await mkdir(path.dirname(screenshot), { recursive: true })
    await writeFile(screenshot, Buffer.from(data, 'base64'))
    await testInfo.attach(name, { path: screenshot, contentType: 'image/png' })
  } finally {
    await cdp.detach()
  }
}

export async function readAvatarProviderTurns(stub: ClaudeStub): Promise<string[]> {
  return (await readFile(`${stub.launchLog}.avatar-turns`, 'utf8')).trim().split('\n')
}

export async function addWorkspaceTerminal(page: Page): Promise<string> {
  const panel = workspacePanel(page)
  await panel.getByRole('button', { name: 'New tab', exact: true }).first().click()
  await page.getByRole('menuitem', { name: /^New Terminal/ }).click()
  const tab = panel.locator('[data-tab-id]').filter({ hasText: 'Terminal' })
  // SAFETY: a real tool tab must appear; a shell hosted inside Avatar would not satisfy this.
  await expect(tab).toHaveCount(1)
  const id = await tab.getAttribute('data-tab-id')
  if (!id) {
    throw new Error('Created terminal has no tab id')
  }
  // SAFETY: the tab must own a visible terminal, not merely exist in saved state.
  await expect(panel.locator('.xterm:visible')).toHaveCount(1)
  return id
}

export async function addWorkspaceNote(page: Page, name = 'Notes.md'): Promise<string> {
  const directory = await page.evaluate(() => window.api.app.getFloatingMarkdownDirectory())
  return page.evaluate(
    async ({ filePath, name, worktreeId }) => {
      const state = window.__store?.getState()
      if (!state) {
        throw new Error('Quirky store is unavailable')
      }
      await window.api.fs.createFile({ filePath })
      await window.api.fs.writeFile({
        filePath,
        content: '# Workspace acceptance note\n\nKeep this note open.\n'
      })
      state.openFile(
        {
          filePath,
          relativePath: name,
          worktreeId,
          language: 'markdown',
          mode: 'edit',
          runtimeEnvironmentId: null
        },
        { preview: false, suppressActiveRuntimeFallback: true }
      )
      const current = window.__store?.getState()
      const file = current?.openFiles.find((file) => file.filePath === filePath)
      const tab = current?.unifiedTabsByWorktree[worktreeId]?.find(
        (tab) => tab.contentType === 'editor' && tab.entityId === file?.id
      )
      if (!tab) {
        throw new Error('Floating note was not opened')
      }
      return tab.id
    },
    { filePath: path.join(directory, name), name, worktreeId: FLOATING_WORKSPACE_ID }
  )
}

export async function moveWorkspaceTabRight(page: Page, tabId: string): Promise<void> {
  const panel = workspacePanel(page)
  const tab = panel.locator(`[data-tab-id="${tabId}"]`)
  const sourceGroup = await tab.evaluate((element) =>
    element.closest('[data-tab-group-strip-id]')?.getAttribute('data-tab-group-strip-id')
  )
  if (!sourceGroup) {
    throw new Error('Workspace tab has no source group')
  }
  await tab.click({ button: 'right' })
  const moveMenu = page.getByRole('menuitem', { name: 'Move Tab to Split', exact: true })
  // SAFETY: even the only tool beside pinned Avatar must expose the real split action.
  await expect(moveMenu).toBeVisible()
  await moveMenu.hover()
  await page.getByRole('menuitem', { name: /^Right/ }).click()
  // SAFETY: the owner must finish moving the tab before callers interact with the new split.
  await expect(
    panel.locator(`[data-tab-group-strip-id="${sourceGroup}"] [data-tab-id="${tabId}"]`)
  ).toHaveCount(0)
  await expect(tab).toBeVisible()
}

export async function closeWorkspaceTab(page: Page, tabId: string): Promise<void> {
  await workspacePanel(page).locator(`[data-tab-id="${tabId}"]`).click({ button: 'right' })
  await page
    .getByRole('menuitem', { name: /^Close(?:\s|⌘|Ctrl|$)/ })
    .first()
    .click()
}
