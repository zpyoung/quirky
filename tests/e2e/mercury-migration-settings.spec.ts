import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { expect, test } from './helpers/quirky-app'
import { expectMigrationActionsOnTheirOwnRow } from './helpers/mercury-migration-layout'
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

  test('keeps the move gated, shows what it would carry, and lets you decline it', async ({
    quirkyPage
  }, testInfo) => {
    await openAvatarSettings(quirkyPage)
    const migration = quirkyPage.getByTestId('mercury-migration')
    await migration.scrollIntoViewIfNeeded()
    await expect(migration).toBeVisible({ timeout: 15_000 })
    const state = migration.getByTestId('mercury-migration-state')
    await expect(state).toContainText('The avatar and bots run on Claude.')
    // the Linux runner can't run the pinned release, so every gate a real move needs stays shut
    await expect(migration).toContainText(
      'No signed Mercury release this Quirky can run is available yet.'
    )
    await expect(migration).toContainText(
      'Join the Mercury preview on this host to move to Mercury.'
    )
    await expect(migration.getByRole('button', { name: 'Keep Claude' })).toHaveCount(0)
    await expect(migration.getByRole('button', { name: 'Move back to Claude…' })).toHaveCount(0)
    await capture(quirkyPage, testInfo, 'mercury-migration-gated')

    // joining the preview opens the offer but not the release gate
    const preview = migration.getByRole('switch', { name: 'Try Mercury (preview)' })
    await preview.click()
    await expect(preview).toBeChecked({ timeout: 15_000 })
    await expect(migration.getByRole('button', { name: 'Keep Claude' })).toBeVisible()
    await expect(migration).not.toContainText('Join the Mercury preview on this host')
    await expectMigrationActionsOnTheirOwnRow(migration)

    // a used-up limit stops every profile spending, and the plan lists it apart from the gates
    const day = quirkyPage
      .getByTestId('mercury-spend-shared')
      .getByTestId('mercury-spend-period-day')
    await day.scrollIntoViewIfNeeded()
    await day.getByRole('textbox', { name: 'Today' }).fill('0')
    await day.getByRole('button', { name: 'Set limit' }).click()
    await expect(day).toContainText('$0.00 of $0.00', { timeout: 15_000 })
    await migration.scrollIntoViewIfNeeded()
    await migration.getByRole('button', { name: 'Review move…' }).click()
    const review = quirkyPage.getByRole('dialog', { name: 'Move the avatar and bots to Mercury?' })
    await expect(review).toBeVisible()
    await expect(review).toContainText('billed to your Anthropic account')
    await expect(review).toContainText('No API key, private memory or tool access is imported.')
    const plan = review.getByTestId('mercury-migration-plan')
    await expect(plan).toContainText('Avatar')
    await expect(plan).toContainText("Mercury isn't installed and ready on this host.")
    await expect(plan.getByTestId('mercury-migration-spend-block').first()).toHaveText(
      'This profile reached a spending limit you set. It runs again when that period resets or you raise the limit.'
    )
    await expect(review).toContainText(
      'No signed Mercury release this Quirky can run is available yet.'
    )
    await expect(review.getByRole('button', { name: 'Move 0 to Mercury' })).toBeDisabled()
    await expect(review).toHaveCSS('opacity', '1')
    await capture(quirkyPage, testInfo, 'mercury-migration-review')
    await review.getByRole('button', { name: 'Cancel' }).click()

    // declining keeps Claude and stops the offer
    await migration.getByRole('button', { name: 'Keep Claude' }).click()
    await expect(state).toContainText('You chose to keep Claude.', { timeout: 15_000 })
    await expect(migration.getByRole('button', { name: 'Keep Claude' })).toHaveCount(0)
    await expect(quirkyPage.locator('#avatar-engine')).toContainText('Claude')

    // diagnostics carry the rollout state and recovery steps, with no key, name or path
    await migration.getByRole('button', { name: 'Show diagnostics' }).click()
    const report = quirkyPage.getByTestId('mercury-migration-diagnostics')
    await expect(report).toBeVisible()
    const text = (await report.textContent()) ?? ''
    const parsed: unknown = JSON.parse(text)
    expect(parsed).toMatchObject({
      kind: 'quirky-mercury-migration-diagnostics',
      runtime: { pinnedTag: null, available: false },
      rollout: { stage: 'preview', approvalTag: null, previewEnrolled: true, decision: 'declined' },
      blockers: ['release-not-qualified'],
      profiles: expect.arrayContaining([
        expect.objectContaining({
          role: 'avatar',
          spendBlock: 'spend-limit-reached',
          unattendedReady: false
        })
      ])
    })
    expect(text).toContain('Update Quirky once a signed Mercury release is qualified for it.')
    expect(text).toMatch(/"capabilityDigest": "[0-9a-f]{64}"/)
    expect(text).not.toContain('sk-ant')
    expect(text).not.toContain('"label"')
    expect(text).not.toContain('/Users/')
    await capture(quirkyPage, testInfo, 'mercury-migration-diagnostics')
  })
})
