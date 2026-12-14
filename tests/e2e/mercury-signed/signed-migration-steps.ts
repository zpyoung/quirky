import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Locator, Page, TestInfo } from '@stablyai/playwright-test'
import { FEATURE_TIP_IDS } from '../../../src/shared/feature-tips'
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

/**
 * A fresh install's first launch, as you meet it: the app's own onboarding, left by Escape and
 * Skip on its confirmation. Nothing is written into the profile before the app starts, so the app
 * itself decides the install is new.
 */
export async function skipFreshOnboarding(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { name: /Pick your default agent/i })).toBeVisible({
    timeout: 30_000
  })
  await page.keyboard.press('Escape')
  const confirm = page.getByRole('dialog', { name: /Skip onboarding\?/i })
  await expect(confirm).toBeVisible()
  await confirm.getByRole('button', { name: /^Skip$/ }).click()
  await expect(page.locator('[data-onboarding-overlay]')).toHaveCount(0)
  await expect
    .poll(() =>
      page.evaluate(async () => Reflect.get(Object(await window.api.onboarding.get()), 'outcome'))
    )
    .toBe('dismissed')
}

/**
 * Closes, with each tip's own Close button as you would, the feature tips a later launch of a fresh
 * install may open once its saved UI is ready (the first launch suppresses them while onboarding
 * shows), and returns their titles. It waits for the dialog itself, not only the store's flag,
 * never takes a tip's action, and stops past as many tips as the app has.
 */
export async function closeLaunchFeatureTips(page: Page): Promise<string[]> {
  await page.waitForFunction(() => window.__store?.getState().persistedUIReady === true, null, {
    timeout: 30_000
  })
  const tipOpen = () =>
    page.evaluate(() => window.__store?.getState().activeModal === 'feature-tips')
  const closed: string[] = []
  for (;;) {
    const opened = await expect
      .poll(tipOpen, { timeout: 3_000 })
      .toBe(true)
      .then(
        () => true,
        () => false
      )
    if (!opened) {
      return closed
    }
    expect(closed.length, `more feature tips than the app has: ${closed.join(', ')}`).toBeLessThan(
      FEATURE_TIP_IDS.length
    )
    const dialog = page.getByRole('dialog').filter({ visible: true })
    await expect(dialog).toHaveCount(1, { timeout: 15_000 })
    closed.push((await dialog.getByRole('heading').first().textContent())?.trim() ?? '')
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect.poll(tipOpen).toBe(false)
  }
}
