import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { AvatarDatabase } from '../../src/main/avatar/avatar-database'
import { getQuirkyProfileDirectory } from '../../src/main/quirky-profiles/profile-storage-paths'
import { createAvatarStores } from '../../src/main/avatar/avatar-stores'
import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

const LIMIT =
  'After an agent reports back, this rule only covers work in the project it came from. Work in another project still asks you first.'
const PLUGIN_LIMIT =
  'After an agent reports back, plugin actions still ask you first. This rule applies when you type a request.'

test('a proposed allow rule explains the agent-report boundary before confirmation', async ({
  quirkyPage: page,
  electronApp
}, testInfo) => {
  await waitForSessionReady(page)
  const directory = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const profileId = await page.evaluate(
    async () => (await window.api.quirkyProfiles.list()).activeProfileId
  )
  const database = new AvatarDatabase(getQuirkyProfileDirectory(profileId, directory))
  try {
    const stores = createAvatarStores(database)
    for (const verb of ['agent.launch', 'plugins.runAction']) {
      stores.rules.add(
        {
          text: `Allow ${verb} for all projects`,
          kind: 'action',
          action: { verb, effect: 'allow' },
          scope: { kind: 'global', id: null }
        },
        'avatar'
      )
    }
    expect(stores.rules.listLive()).toHaveLength(2)
  } finally {
    database.close()
  }
  const saved = await page.evaluate(() =>
    window.api.runtime.call({ method: 'avatar.rules', params: {} })
  )
  expect(saved).toMatchObject({
    ok: true,
    result: {
      rules: expect.arrayContaining([
        expect.objectContaining({ text: 'Allow agent.launch for all projects' }),
        expect.objectContaining({ text: 'Allow plugins.runAction for all projects' })
      ])
    }
  })
  await page.evaluate(() => window.__store?.getState().setActiveView('avatar-rules'))
  const rules = page.getByTestId('avatar-rules-view')
  const launch = rules
    .getByTestId('avatar-rule-row')
    .filter({ hasText: 'Allow agent.launch for all projects' })
  const plugin = rules
    .getByTestId('avatar-rule-row')
    .filter({ hasText: 'Allow plugins.runAction for all projects' })
  await expect(launch).toContainText(LIMIT)
  await expect(plugin).toContainText(PLUGIN_LIMIT)
  await expect(launch.getByRole('button', { name: 'Confirm', exact: true })).toBeVisible()
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate(
      (theme) => window.__store?.getState().updateSettingsOrThrow({ theme }),
      theme
    )
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`))
    const cdp = await page.context().newCDPSession(page)
    try {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
      const screenshot = testInfo.outputPath(
        'appearance-screenshots',
        `avatar-rule-authority-${theme}.png`
      )
      await mkdir(path.dirname(screenshot), { recursive: true })
      await writeFile(screenshot, Buffer.from(data, 'base64'))
    } finally {
      await cdp.detach()
    }
  }
  await launch.getByRole('button', { name: 'Confirm', exact: true }).click()
  await expect(launch.getByRole('button', { name: 'Confirm', exact: true })).toHaveCount(0)
  await expect(launch).toContainText(LIMIT)
})
