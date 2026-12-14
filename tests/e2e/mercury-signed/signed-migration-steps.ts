import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Locator, Page, TestInfo } from '@stablyai/playwright-test'
import { expect } from '../helpers/quirky-app'

/**
 * Saves a screenshot of the page as `name`. With `shown`, the element the screenshot claims to
 * show is centred and must be visible in the viewport, with animations off, before it is taken,
 * and the whole element is saved too as `name-section`, however far it runs past the viewport.
 */
export async function capture(
  page: Page,
  testInfo: TestInfo,
  name: string,
  shown?: Locator
): Promise<void> {
  if (shown) {
    await page.addStyleTag({
      content: '*, *::before, *::after { animation: none !important; transition: none !important; }'
    })
    await expect(shown).toBeVisible()
    // a panel above can still be loading and push the section away, so centre it until it holds
    await expect(async () => {
      await shown.evaluate((element) => element.scrollIntoView({ block: 'center' }))
      await expect(shown).toBeInViewport({ timeout: 1_000 })
    }).toPass({ timeout: 30_000 })
  }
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
  if (shown) {
    const section = testInfo.outputPath('appearance-screenshots', `${name}-section.png`)
    await shown.screenshot({ path: section, animations: 'disabled' })
    await testInfo.attach(`${name}-section`, { path: section, contentType: 'image/png' })
  }
}

export async function openAvatarSettings(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = window.__store!.getState()
    state.openSettingsTarget({ pane: 'avatar', repoId: null })
    state.openSettingsPage()
  })
  const featureTip = page.getByRole('dialog', { name: 'Voice Dictation is here' })
  if (await featureTip.isVisible().catch(() => false)) {
    await page.getByRole('button', { name: 'Maybe Later' }).click()
  }
}

/** Moves every profile back to Claude from the migration panel and waits for it to settle. */
export async function rollBack(page: Page): Promise<void> {
  const migration = page.getByTestId('mercury-migration')
  await migration.getByRole('button', { name: 'Move back to Claude…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Move the avatar and bots back to Claude?' })
  await expect(dialog).toContainText('Mercury stores stay on this host')
  await dialog.getByRole('button', { name: 'Move back to Claude' }).click()
  await expect(migration.getByTestId('mercury-migration-state')).toContainText(
    'You moved back to Claude. Mercury stores stay on this host.',
    { timeout: 60_000 }
  )
  // the owner drained, so the run reports no stop it couldn't confirm
  await expect(migration).not.toContainText("couldn't confirm Mercury stopped")
  await expect(page.locator('#avatar-engine')).toContainText('Claude')
}

/** One runtime call as the renderer makes it, failing on a refusal. */
export async function call(page: Page, method: string, params: object): Promise<unknown> {
  return page.evaluate(
    async ({ method, params }) => {
      const result = await window.api.runtime.call({ method, params })
      if (!result.ok) {
        throw new Error(result.error.message)
      }
      return result.result
    },
    { method, params }
  )
}
