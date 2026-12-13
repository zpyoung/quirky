import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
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

async function openAvatarSettings(page: Page): Promise<void> {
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

test.describe('Mercury migration settings', () => {
  test.beforeEach(async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
  })

  test('keeps the move gated, lets you decline it, and moves a preview choice back to Claude', async ({
    quirkyPage
  }, testInfo) => {
    await openAvatarSettings(quirkyPage)
    const migration = quirkyPage.getByTestId('mercury-migration')
    await migration.scrollIntoViewIfNeeded()
    await expect(migration).toBeVisible({ timeout: 15_000 })
    const state = migration.getByTestId('mercury-migration-state')
    await expect(state).toContainText('The avatar and bots run on Claude.')
    // CI pins no signed release, so every gate a real move needs stays shut
    await expect(migration).toContainText(
      'No signed Mercury release this Quirky can run is available yet.'
    )
    await expect(migration).toContainText(
      'Join the Mercury preview on this host to move to Mercury.'
    )
    await expect(migration.getByRole('button', { name: 'Keep Claude' })).toHaveCount(0)
    await capture(quirkyPage, testInfo, 'mercury-migration-gated')

    // joining the preview opens the offer but not the release gate
    const preview = migration.getByRole('switch', { name: 'Try Mercury (preview)' })
    await preview.click()
    await expect(preview).toBeChecked({ timeout: 15_000 })
    await expect(migration.getByRole('button', { name: 'Keep Claude' })).toBeVisible()
    await migration.getByRole('button', { name: 'Review move…' }).click()
    const review = quirkyPage.getByRole('dialog', { name: 'Move the avatar and bots to Mercury?' })
    await expect(review).toBeVisible()
    await expect(review).toContainText('billed to your Anthropic account')
    await expect(review.getByTestId('mercury-migration-plan')).toContainText('Avatar')
    await expect(review.getByTestId('mercury-migration-plan')).toContainText(
      "Mercury isn't installed and ready on this host."
    )
    await expect(review.getByRole('button', { name: 'Move 0 to Mercury' })).toBeDisabled()
    await expect(review).toHaveCSS('opacity', '1')
    await capture(quirkyPage, testInfo, 'mercury-migration-review')
    await review.getByRole('button', { name: 'Cancel' }).click()

    // declining keeps Claude and stops the offer
    await migration.getByRole('button', { name: 'Keep Claude' }).click()
    await expect(state).toContainText('You chose to keep Claude.', { timeout: 15_000 })
    await expect(migration.getByRole('button', { name: 'Keep Claude' })).toHaveCount(0)
    const engine = quirkyPage.locator('#avatar-engine')
    await expect(engine).toContainText('Claude')

    // a preview choice of Mercury can always be moved back, whatever the gates say
    await engine.click()
    await quirkyPage.getByRole('option', { name: 'Mercury (preview)' }).click()
    await quirkyPage
      .getByRole('dialog', { name: 'Run the avatar on Mercury?' })
      .getByRole('button', { name: 'Switch to Mercury' })
      .click()
    await expect(engine).toContainText('Mercury', { timeout: 15_000 })
    await migration.getByRole('button', { name: 'Move back to Claude…' }).click()
    const rollback = quirkyPage.getByRole('dialog', {
      name: 'Move the avatar and bots back to Claude?'
    })
    await expect(rollback).toBeVisible()
    await expect(rollback).toContainText('Mercury stores stay on this host')
    await expect(rollback.getByRole('switch', { name: /Stop Mercury turns/ })).not.toBeChecked()
    await expect(rollback).toHaveCSS('opacity', '1')
    await capture(quirkyPage, testInfo, 'mercury-migration-rollback')
    await rollback.getByRole('button', { name: 'Move back to Claude' }).click()
    await expect(engine).toContainText('Claude', { timeout: 15_000 })
    await expect(state).toContainText('You moved back to Claude.')
    await expect(migration).toContainText('1 moved')

    // diagnostics name the runs by correlation id and carry no key, name or path
    await migration.getByRole('button', { name: 'Show diagnostics' }).click()
    const report = quirkyPage.getByTestId('mercury-migration-diagnostics')
    await expect(report).toBeVisible()
    const text = (await report.textContent()) ?? ''
    const parsed: unknown = JSON.parse(text)
    expect(parsed).toMatchObject({
      kind: 'quirky-mercury-migration-diagnostics',
      rollout: { stage: 'preview', previewEnrolled: true, decision: 'rolled-back' }
    })
    expect(text).toMatch(/"correlationId": "[0-9a-f-]{36}"/)
    expect(text).not.toContain('sk-ant')
    expect(text).not.toContain('"label"')
    expect(text).not.toContain('/Users/')
    await capture(quirkyPage, testInfo, 'mercury-migration-diagnostics')
  })
})
