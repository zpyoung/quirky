import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { expect } from '../helpers/quirky-app'

export async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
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

// shaped like a key so the profile is ready; the journey's loopback provider stands in for Anthropic
export const FAKE_KEY = 'sk-ant-api03-signed-qualification-000000000000'

/** Gives the avatar profile its own key and API-charge consent, and waits until it reads Ready. */
export async function giveAvatarKeyAndConsent(page: Page): Promise<void> {
  const profile = page.getByTestId('mercury-profile-avatar')
  await profile.getByLabel('Anthropic API key').fill(FAKE_KEY)
  await profile.getByRole('button', { name: 'Save' }).click()
  await profile.getByRole('switch', { name: 'Allow API charges' }).click()
  await expect(profile.getByTestId('mercury-profile-readiness')).toContainText('Ready', {
    timeout: 30_000
  })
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
