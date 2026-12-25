import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { createIdleLoopAgent } from './helpers/idle-loop-agent'
import { withPresetApp } from './helpers/preset-workspaces'
import {
  project,
  resources,
  runResources,
  withRepository
} from './helpers/project-resources-profile'
import { expect, test } from './helpers/quirky-app'
import { saveExactCopy } from './helpers/saved-exact-copy'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

const agent = createIdleLoopAgent()
test.afterAll(() => agent.remove())

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('Page.captureScreenshot', { format: 'png' })
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const directory = testInfo.outputPath('appearance-screenshots')
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, `${name}.png`), Buffer.from(data, 'base64'))
  } finally {
    await cdp.detach()
  }
}

test('lets a new loop choose what each iteration inherits', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(
    (worktreeId) => window.__store?.getState().openLoopSetup({ worktreeId }),
    worktreeId
  )
  const dialog = page.getByRole('dialog', { name: 'New loop' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Advanced', exact: true }).click()
  const inherits = dialog
    .getByRole('combobox')
    .filter({ hasText: /Follow the session setting|Verified results only/ })
  await expect(inherits).toHaveText('Follow the session setting')
  await expect(dialog.getByLabel('Files to point new sessions to')).toHaveCount(0)

  await inherits.click()
  await page.getByRole('option', { name: 'Verified results only', exact: true }).click()
  await expect(inherits).toHaveText('Verified results only')
  const files = dialog.getByLabel('Files to point new sessions to')
  await files.fill('docs/plan.md')
  await files.scrollIntoViewIfNeeded()

  await capture(page, testInfo, 'loop-handoff-setup')
})

test('gives a loop an exact copy, keeps the choice, and says when nothing can name it', async () => {
  test.setTimeout(300_000)
  const testInfo = test.info()
  const rules = 'Release rules'
  await withRepository(async (base, repository) => {
    const options = { env: { PATH: agent.searchPath } }
    await withPresetApp(testInfo, { base, repository }, options, async ({ page }) => {
      const worktreeId = await waitForActiveWorktree(page)
      await saveExactCopy(page, project, rules, 'Ship on Tuesday after the review.')
      await page.evaluate(
        async ({ worktreeId, command }) => {
          const state = window.__store!.getState()
          await state.updateSettingsOrThrow({
            defaultTuiAgent: 'claude',
            agentCmdOverrides: { claude: command }
          })
          state.openLoopSetup({ worktreeId })
        },
        { worktreeId, command: agent.command }
      )

      const dialog = page.getByRole('dialog', { name: 'New loop' })
      await dialog.getByRole('textbox', { name: 'Prompt', exact: true }).focus()
      await page.keyboard.type('Fix the parser')
      await dialog.getByRole('button', { name: 'Advanced', exact: true }).click()
      await dialog.getByRole('combobox', { name: 'What each new iteration inherits' }).click()
      await page.getByRole('option', { name: 'Verified results only', exact: true }).click()
      const offered = dialog.getByRole('group', { name: 'Exact copies to give each new session' })
      const copy = offered.getByRole('checkbox', { name: rules, exact: true })
      await expect(copy).not.toBeChecked({ timeout: 30_000 })
      await expect(offered).toContainText('Text snippet')
      await copy.click()
      await expect(
        offered.getByRole('checkbox', { name: `Required: ${rules}`, exact: true })
      ).toBeChecked()
      await expect(offered.getByRole('status')).toHaveText(/^\d+ characters$/)
      await offered.scrollIntoViewIfNeeded()
      await capture(page, testInfo, 'loop-exact-copies-setup')
      await dialog.getByRole('button', { name: 'Start loop', exact: true }).click()
      await expect(dialog).toBeHidden({ timeout: 60_000 })
      await expect
        .poll(() => runResources(page, 'inputs.list', { projectKey: project, limit: 1 }), {
          timeout: 60_000
        })
        .toMatchObject({ value: { items: [{ label: rules, usedBy: { loops: 1, runs: 0 } }] } })

      // a new loop opens its tab in the background
      await page.getByRole('button', { name: /^Fix the parser/ }).click()
      const rail = page.getByRole('complementary', { name: 'Loop', exact: true })
      const chosen = rail.getByRole('group', { name: 'Exact copies to give each new session' })
      const edit = async () => {
        await rail.getByRole('button', { name: 'Edit', exact: true }).click()
        await rail.getByRole('button', { name: 'Advanced', exact: true }).click()
      }
      await edit()
      await expect(chosen.getByRole('checkbox', { name: rules, exact: true })).toBeChecked({
        timeout: 30_000
      })
      const required = chosen.getByRole('checkbox', { name: `Required: ${rules}`, exact: true })
      await required.click()
      await expect(required).not.toBeChecked()
      await rail.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(chosen).toBeHidden({ timeout: 30_000 })

      await page.evaluate(
        (pluginKey) => window.api.plugins.setEnabled({ pluginKey, enabled: false }),
        resources
      )
      await edit()
      await expect(chosen.getByRole('status')).toHaveText(
        'Turn on Project Resources to choose exact copies.'
      )
      await expect(
        chosen.getByRole('checkbox', { name: 'Exact copy 1', exact: true })
      ).toBeChecked()
      await expect(
        chosen.getByRole('checkbox', { name: 'Required: Exact copy 1', exact: true })
      ).not.toBeChecked()
      await expect(chosen.getByText('Not available', { exact: true })).toBeVisible()
      await chosen.scrollIntoViewIfNeeded()
      await capture(page, testInfo, 'loop-exact-copies-plugin-off')
    })
  })
})
