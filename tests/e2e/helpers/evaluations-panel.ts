import type { ElectronApplication, Locator, Page } from '@stablyai/playwright-test'
import { profileDataDirectory } from '../../../src/main/plugins/plugin-project-scopes'
import { getQuirkyProfileDirectory } from '../../../src/main/quirky-profiles/profile-storage-paths'
import { DEFAULT_LOCAL_QUIRKY_PROFILE_ID } from '../../../src/shared/quirky-profiles'
import { buildIssuePilot } from './issue-plugin-build'
import { captureIssuePanel } from './issues-pilot'
import { approvePlugin } from './plugin-approval'
import { expect, test } from './quirky-app'
import { linkPilot } from './run-history-pilot'

export const EVALUATIONS = 'quirky.evaluations'

/** Where the installed plugin keeps its database. */
export async function evaluationsDirectory(electronApp: ElectronApplication): Promise<string> {
  const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  return profileDataDirectory(
    getQuirkyProfileDirectory(DEFAULT_LOCAL_QUIRKY_PROFILE_ID, userData),
    EVALUATIONS
  )
}

/** Builds the plugin in `base` and approves it, for `projects` or those the environment grants. */
export async function installEvaluations(
  page: Page,
  base: string,
  projects?: string[]
): Promise<void> {
  await linkPilot(page, (await buildIssuePilot(base, 'evaluations')).root)
  if (projects) {
    // a plugin without a project can't be approved
    await page.evaluate((args) => window.api.plugins.grantProjects?.(args), {
      pluginKey: EVALUATIONS,
      projectKeys: projects
    })
  }
  await approvePlugin(page, EVALUATIONS)
}

/** Installs the plugin and opens its panel. The window stays hidden. */
export async function openEvaluationsPanel(
  page: Page,
  electronApp: ElectronApplication,
  base: string
) {
  await installEvaluations(page, base)
  return openInstalledEvaluations(page, electronApp)
}

export async function openInstalledEvaluations(page: Page, electronApp: ElectronApplication) {
  await electronApp.evaluate(({ BrowserWindow }, pluginKey) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send('plugins:openPanel', {
      pluginKey,
      panelId: 'overview'
    })
  }, EVALUATIONS)

  const frame = page.frameLocator('iframe[title="Evaluations"]')
  const cdp = await page.context().newCDPSession(page)
  const press = (name: string, options?: { timeout: number }) =>
    frame.getByRole('button', { name, exact: true }).dispatchEvent('click', undefined, options)
  const capture = (name: string) => captureIssuePanel(page, cdp, `evaluations-${name}`, frame)
  return {
    frame,
    press,
    capture,
    // a table can bear the name of the section around it
    region: (name: string) => frame.getByRole('region', { name, exact: true }).first(),
    chooseFile: (label: string, value: unknown) =>
      frame.locator(`input[aria-label="${label}"]`).setInputFiles({
        name: 'file.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(value))
      }),
    /** Another theme rebuilds the frame, so `path` holds the buttons that lead back from its start. */
    async captureThemes(name: string, from: Locator, path: readonly string[]) {
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((theme) => window.__store?.getState().updateSettings({ theme }), theme)
        await expect(async () => {
          await expect(frame.locator('html')).toHaveClass(theme, { timeout: 3000 })
          for (const step of path) {
            await press(step, { timeout: 3000 })
          }
          await from.evaluate((element) => element.scrollIntoView(), undefined, { timeout: 3000 })
          await capture(`${name}-${theme}`)
          await expect(from).toBeInViewport({ timeout: 1000 })
        }).toPass({ timeout: 60000 })
      }
    },
    async close() {
      const logs = await page.evaluate(
        (pluginKey) => window.api.plugins.getLogs({ pluginKey }),
        EVALUATIONS
      )
      await test.info().attach(`${EVALUATIONS}-logs`, {
        body: JSON.stringify(logs, null, 2),
        contentType: 'application/json'
      })
      await cdp.detach()
    }
  }
}

/** Checks, admits and freezes both built-in cases of a family, from the list of datasets. */
export async function freezeBuiltInFamily(
  {
    frame,
    region,
    press
  }: Pick<Awaited<ReturnType<typeof openInstalledEvaluations>>, 'frame' | 'region' | 'press'>,
  family: string
) {
  const cases = region('Cases').locator('tbody tr')
  await expect(cases).toHaveCount(6)
  for (const label of ['Faulty', 'Clean control']) {
    await cases
      .filter({ hasText: family })
      .filter({ hasText: label })
      .getByRole('button')
      .dispatchEvent('click')
    await frame.getByLabel('What did you check, or why?').fill('Read the whole case.')
    await press('Run checks')
    await expect(frame.locator('#status-line')).toHaveText('Done.', { timeout: 60000 })
    await press('Admit')
    await expect(region('History')).toContainText('Admitted')
    await press('Back to datasets')
  }
  await frame.getByLabel(family).selectOption('development')
  await press('Freeze partitions')
  await expect(region('Partitions')).toContainText('Freeze 1')
}

/** Says that an attempt is done, in a new session and under the conditions of the plan. */
export async function stateAttempt(
  attempt: Locator,
  { cost, environment, providers }: { cost: string; environment: string; providers: string }
) {
  await attempt.getByLabel('New session?').selectOption('yes')
  for (const [field, value] of [
    ['Minutes, if known', '4'],
    ['Cost in US dollars, if known', cost]
  ]) {
    await attempt.getByLabel(field).fill(value)
    await attempt.getByLabel(field).dispatchEvent('change')
  }
  for (const statement of [
    `It ran in: ${environment}`,
    `It used: ${providers}`,
    'Done, take this result'
  ]) {
    await attempt.getByLabel(statement).dispatchEvent('click')
    await expect(attempt.getByLabel(statement)).toBeChecked()
  }
}
