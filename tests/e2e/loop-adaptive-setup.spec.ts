/**
 * Setting up an adaptive loop with the keyboard: each goal, its preview, going back to an earlier
 * result, then one started loop whose goal is edited while it runs. A folder workspace explains
 * itself.
 *
 * Run (CI): dispatch e2e.yml with this spec in test_files.
 */
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Locator, Page, TestInfo } from '@stablyai/playwright-test'
import type { ProjectGroup } from '../../src/shared/project-group-types'
import { createIdleLoopAgent } from './helpers/idle-loop-agent'
import { expect, test } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

const agent = createIdleLoopAgent()
test.use({ quirkyAppExtraEnv: { PATH: agent.searchPath } })
test.afterAll(() => agent.remove())

async function setTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  await page.evaluate(
    (value) => window.__store?.getState().updateSettingsOrThrow({ theme: value, uiLanguage: 'en' }),
    theme
  )
  const root = expect(page.locator('html'))
  await (theme === 'dark' ? root : root.not).toHaveClass(/\bdark\b/)
}

async function captureThemes(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await mkdir(testInfo.outputPath('appearance-screenshots'), { recursive: true })
  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme)
    await page.screenshot({
      path: testInfo.outputPath('appearance-screenshots', `${name}-${theme}.png`),
      animations: 'disabled'
    })
  }
}

async function openSetup(page: Page, worktreeId: string): Promise<Locator> {
  await page.evaluate(
    (id) => window.__store?.getState().openLoopSetup({ worktreeId: id }),
    worktreeId
  )
  const dialog = page.getByRole('dialog', { name: 'New loop' })
  await expect(dialog).toBeVisible()
  return dialog
}

async function press(control: Locator, key: string): Promise<void> {
  await control.focus()
  await control.press(key)
}

async function enter(dialog: Locator, label: string, text: string): Promise<void> {
  const field = dialog.getByLabel(label, { exact: true })
  await field.focus()
  await field.pressSequentially(text)
}

test('an adaptive loop is set up with the keyboard and its rail shows the goal', async ({
  quirkyPage: page
}, testInfo) => {
  test.setTimeout(240_000)
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(
    (command) =>
      window.__store?.getState().updateSettingsOrThrow({
        uiLanguage: 'en',
        defaultTuiAgent: 'claude',
        agentCmdOverrides: { claude: command }
      }),
    agent.command
  )
  const dialog = await openSetup(page, worktreeId)
  const preview = dialog.getByRole('region', { name: 'What Quirky will measure' })
  await expect(preview).toHaveCount(0)
  await press(dialog.getByRole('radio', { name: 'Adaptive' }), 'Space')

  await test.step('each goal asks for its own settings', async () => {
    await press(dialog.getByRole('radio', { name: 'Improve' }), 'Space')
    await enter(dialog, 'Command that prints the number', 'echo 140')
    await enter(dialog, 'Unit', 'ms')
    await enter(dialog, 'Smallest change that counts', '5')
    await expect(dialog.getByRole('combobox', { name: 'Better when' })).toBeVisible()
    await expect(preview.getByText('Runs echo 140 after each iteration.')).toBeVisible()
    await press(dialog.getByRole('radio', { name: 'Maintain' }), 'Space')
    await enter(dialog, 'Healthy to', '200')
    await expect(preview.getByText('Runs echo 140 every 60 minutes.')).toBeVisible()
    await press(dialog.getByRole('radio', { name: 'Complete' }), 'Space')
    await enter(dialog, 'Required checks', 'false')
    await expect(preview.getByText('Runs false, after each iteration. Must pass.')).toBeVisible()
  })

  await test.step('a loop can go back when results get worse', async () => {
    await press(dialog.getByRole('button', { name: 'Advanced' }), 'Enter')
    const recovery = dialog.getByRole('combobox', { name: 'Go back to an earlier result' })
    await expect(recovery).toHaveText('Never')
    await press(recovery, 'Enter')
    await press(page.getByRole('option', { name: 'Ask me first' }), 'Enter')
    await dialog.getByLabel('Worse iterations allowed in a row', { exact: true }).fill('2')
    await captureThemes(page, testInfo, 'loop-adaptive-setup')
  })

  const rail = page.getByRole('complementary', { name: 'Loop', exact: true })
  const goal = rail.getByRole('region', { name: 'Goal' })

  await test.step('Tab leaves the prompt and reaches Start', async () => {
    const start = dialog.getByRole('button', { name: 'Start loop' })
    await dialog.getByRole('textbox', { name: 'Prompt', exact: true }).focus()
    await page.keyboard.type('Fix the parser')
    const isOnStart = (): Promise<boolean> =>
      start.evaluate((button) => button === document.activeElement)
    for (let presses = 0; presses < 150 && !(await isOnStart()); presses += 1) {
      await page.keyboard.press('Tab')
    }
    await expect(start).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(dialog).toBeHidden({ timeout: 60_000 })
  })

  await test.step('the started loop shows its goal and claims no result', async () => {
    // a new loop opens its tab in the background
    await page.getByRole('button', { name: /^Fix the parser/ }).click()
    await expect(goal.getByText('Complete', { exact: true })).toBeVisible({ timeout: 60_000 })
    await expect(goal.getByText('Not measured')).toBeVisible()
    await captureThemes(page, testInfo, 'loop-adaptive-started')
  })

  await test.step('an edit replaces the goal of the running loop', async () => {
    await press(rail.getByRole('button', { name: 'Edit', exact: true }), 'Enter')
    const checks = rail.getByLabel('Required checks', { exact: true })
    await expect(checks).toHaveValue('false')
    await checks.fill('exit 3')
    await captureThemes(page, testInfo, 'loop-adaptive-edit')
    await press(rail.getByRole('button', { name: 'Save', exact: true }), 'Enter')
    await expect(checks).toBeHidden({ timeout: 30_000 })
    await expect(goal.getByText('exit 3')).toBeVisible()
    const loop = await page.evaluate(
      (id) =>
        Object.values(window.__store?.getState().loopsById ?? {}).find(
          ({ worktreeId: owner }) => owner === id
        ),
      worktreeId
    )
    expect(loop).toMatchObject({
      state: 'running',
      objective: { revision: 2 },
      config: { checkpoints: { recovery: 'ask', explorationIterations: 2 } }
    })
  })
})

test('a folder workspace offers no checkpoint commits and asks which files to keep', async ({
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}, testInfo) => {
  const folderPath = await realpath(await mkdtemp(path.join(os.tmpdir(), 'quirky-folder-loop-')))
  registerPostElectronShutdownCleanup(() => rm(folderPath, { recursive: true, force: true }))
  await waitForSessionReady(page)
  const folderId = await page.evaluate(async (parentPath) => {
    const store = window.__store
    if (!store) {
      throw new Error('Store unavailable')
    }
    const group = await window.api.runtime
      .call({
        method: 'projectGroup.create',
        params: { name: 'Loop folder', parentPath, createdFrom: 'folder-scan' }
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: projectGroup.create answers with the group it made; a failed call throws on `.group.id` below.
      .then((reply) => (reply as { result: { group: ProjectGroup } }).result.group)
    await store.getState().fetchProjectGroups({ runtimeEnvironmentId: null, throwOnError: true })
    const folder = await store
      .getState()
      .createFolderWorkspace(
        { projectGroupId: group.id, name: 'Loop folder', folderPath: parentPath },
        { runtimeEnvironmentId: null }
      )
    if (!folder) {
      throw new Error('Could not register folder workspace')
    }
    store.getState().setActiveFolderWorkspace(folder.id)
    return folder.id
  }, folderPath)
  const dialog = await openSetup(page, `folder:${folderId}`)
  await press(dialog.getByRole('radio', { name: 'Adaptive' }), 'Space')
  await press(dialog.getByRole('button', { name: 'Advanced' }), 'Enter')
  await press(dialog.getByRole('combobox', { name: 'Go back to an earlier result' }), 'Enter')
  await press(page.getByRole('option', { name: 'Ask me first' }), 'Enter')
  await expect(dialog.getByText(/^A folder workspace has no history/)).toBeVisible()
  await enter(dialog, 'Files to keep', 'score.txt')
  await expect(dialog.getByText(/^A folder workspace has no history/)).toHaveCount(0)
  await expect(dialog.getByText(/checkpoint/i)).toHaveCount(0)
  await captureThemes(page, testInfo, 'loop-adaptive-folder-setup')
})
