import { mkdir, writeFile } from 'node:fs/promises'
import { launchAgentPickerFixture } from '../tools/omp-picker-search-rendered/launch'
import en from '../../src/renderer/src/i18n/locales/en.json'
import es from '../../src/renderer/src/i18n/locales/es.json'
import fr from '../../src/renderer/src/i18n/locales/fr.json'
import ja from '../../src/renderer/src/i18n/locales/ja.json'
import ko from '../../src/renderer/src/i18n/locales/ko.json'
import zh from '../../src/renderer/src/i18n/locales/zh.json'
import { expect, test } from './helpers/quirky-app'
import { configureGoldenStubAgent, getGoldenStubAgentLaunchEnv } from './helpers/golden-stub-agent'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'

test.use({ launchEnv: getGoldenStubAgentLaunchEnv() })

test('shows and filters the launch picker catalog without starting an agent', async ({
  quirkyPage
}) => {
  await waitForSessionReady(quirkyPage)
  await waitForActiveWorktree(quirkyPage)
  await ensureTerminalVisible(quirkyPage)
  await configureGoldenStubAgent(quirkyPage, { agent: 'codex' })

  await quirkyPage.getByRole('button', { name: 'New tab' }).click({ force: true })
  await quirkyPage.getByRole('menuitem', { name: 'New agent', exact: true }).click()
  const picker = quirkyPage.locator('[data-agent-launch-picker]')
  await picker.getByRole('button', { name: 'Codex', exact: true }).click()
  await expect(
    picker.getByRole('radiogroup', { name: 'Model', exact: true }).getByRole('radio', {
      name: 'GPT-5.5',
      exact: true
    })
  ).toBeVisible()

  const search = picker.getByRole('textbox', { name: 'Search models and agents' })
  await search.fill('gpt-5.5')
  await expect(
    picker.getByRole('radiogroup', { name: 'Codex', exact: true }).getByRole('radio', {
      name: 'GPT-5.5',
      exact: true
    })
  ).toBeVisible()
  await search.fill('no-such-fixture-model')
  await expect(picker.getByText('No matching models or agents.')).toBeVisible()
})

test('localizes the hidden picker without changing default or host authority', async ({}, testInfo) => {
  test.setTimeout(120_000)
  const { app, fixtureUrl } = await launchAgentPickerFixture(testInfo.outputPath('picker-render'))
  try {
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const hostWindow = await app.browserWindow(page)
    const picker = page.locator('[data-agent-launch-picker]')
    const screenshots = testInfo.outputPath('appearance-screenshots')
    await mkdir(screenshots, { recursive: true })
    const cdp = await page.context().newCDPSession(page)
    const capture = async (name: string) => {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
      await writeFile(`${screenshots}/launch-picker-${name}.png`, Buffer.from(data, 'base64'))
    }
    const open = async (locale: string, scenario: string, name: string) => {
      fixtureUrl.search = new URLSearchParams({ locale, scenario }).toString()
      await page.goto(fixtureUrl.href)
      await page.locator('[data-agent-launch-picker-trigger]').click()
      await expect(page.getByRole('dialog', { name, exact: true })).toBeVisible()
      expect(await hostWindow.evaluate((win) => [win.isVisible(), win.isFocused()])).toEqual([
        false,
        false
      ])
    }

    for (const [locale, catalog] of Object.entries({ en, es, fr, ja, ko, zh })) {
      const copy = catalog.agentLaunchPicker
      const mode = catalog.components.chat.composer
      await test.step(`${locale}: default, permissions and empty search`, async () => {
        await open(locale, 'local', copy.setup)
        const rail = picker.getByRole('group', { name: copy.agents, exact: true })
        const codex = rail.getByRole('button', { name: 'Codex', exact: true })
        await expect(codex).toHaveAttribute('aria-pressed', 'true')
        await expect(codex).toHaveAccessibleDescription(new RegExp(copy.defaultAgent))
        const models = picker.getByRole('radiogroup', { name: copy.model, exact: true })
        await expect(
          models.getByRole('radio', { name: copy.agentDecides, exact: true })
        ).toBeChecked()
        await expect(models.getByRole('radio', { name: 'GPT-5.6 Sol', exact: true })).toBeVisible()
        const search = picker.getByRole('textbox', { name: copy.searchModels, exact: true })
        await expect(search).toHaveAttribute('placeholder', copy.searchModels)
        await expect(
          picker.getByRole('button', { name: copy.refreshModels, exact: true })
        ).toBeVisible()
        await expect(picker.getByRole('button', { name: copy.done, exact: true })).toBeEnabled()

        await picker
          .getByRole('button', {
            name: mode.modeChip.replace('{{mode}}', copy.permissionFullAccess),
            exact: true
          })
          .click()
        const permissions = page.getByRole('radiogroup', { name: mode.modePopover, exact: true })
        await expect(
          permissions.getByRole('radio', { name: copy.permissionFullAccess, exact: true })
        ).toBeChecked()
        await expect(
          permissions.getByRole('radio', { name: copy.permissionAsk, exact: true })
        ).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(permissions).toBeHidden()

        await search.fill('unlisted-fixture-model')
        await expect(picker.getByText(copy.noMatches, { exact: true })).toBeVisible()
        if (locale === 'fr') {
          await capture('fr-empty-search')
        }
      })

      await test.step(`${locale}: empty inventory`, async () => {
        await open(locale, 'empty', copy.setup)
        await expect(picker.getByText(copy.blankTerminalHint, { exact: true })).toBeVisible()
        const chat = picker.getByRole('button', { name: copy.chat, exact: true })
        await expect(chat).toBeDisabled()
        await expect(chat).toHaveAttribute('aria-description', copy.noChatEngine)
        const codex = picker.getByRole('button', { name: 'Codex', exact: true })
        await expect(codex).toHaveAttribute(
          'aria-description',
          `${copy.defaultAgent} · ${copy.notInstalled}`
        )
        await codex.click()
        await expect(
          picker.getByText(
            copy.notInstalledOnHost.replace('{{agent}}', 'Codex').replace('{{host}}', copy.thisMac),
            { exact: true }
          )
        ).toBeVisible()
        await expect(picker.getByRole('button', { name: copy.done, exact: true })).toBeDisabled()
        if (locale === 'ja') {
          await capture('ja-unavailable')
        }
      })

      await test.step(`${locale}: unsupported SSH options`, async () => {
        await open(locale, 'ssh', copy.setup)
        await expect(picker.getByText(copy.sshOptionsUnavailable, { exact: true })).toBeVisible()
        await expect(
          picker.getByRole('textbox', { name: copy.searchModels, exact: true })
        ).toBeDisabled()
        await expect(
          picker
            .getByRole('radiogroup', { name: copy.model, exact: true })
            .getByRole('radio', { name: copy.agentDecides, exact: true })
        ).toBeDisabled()
        await expect(picker.getByRole('button', { name: copy.done, exact: true })).toBeEnabled()
        await expect(
          picker.getByRole('button', { name: 'Codex', exact: true })
        ).not.toHaveAttribute('aria-description', copy.defaultAgent)
        if (locale === 'zh') {
          await capture('zh-ssh-options')
        }
      })
    }
    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})
