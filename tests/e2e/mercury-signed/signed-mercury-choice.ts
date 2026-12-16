import type { Locator, Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import { expect } from '../helpers/quirky-app'
import { MERCURY_QUALIFIED_RELEASE } from '../../../src/main/mercury/mercury-qualified-release'
import {
  mercuryRolloutApproval,
  mercuryRolloutStage
} from '../../../src/main/mercury/mercury-rollout-approval'
import type { MercuryRolloutStage } from '../../../src/shared/mercury-migration'
import { call } from './signed-migration-steps'

/** Review the actual Avatar destination and require fresh charge consent before saving a fixture key. */
export async function connectSignedAvatar(profile: Locator, key: string): Promise<void> {
  const controls = profile.getByTestId('mercury-connection-controls')
  await expect(controls.getByTestId('mercury-connection-provider')).toHaveText('Anthropic')
  await controls.getByLabel('API key', { exact: true }).fill(key)
  await controls.getByTestId('mercury-connection-review-btn').click()
  const review = profile.page().getByTestId('mercury-connection-review-dialog')
  const confirm = review.getByRole('button', { name: 'Confirm connection' })
  await expect(confirm).toBeDisabled()
  await review
    .getByRole('checkbox', { name: /send prompts to Anthropic and incur API charges/ })
    .click()
  await confirm.click()
  await expect(review).toBeHidden({ timeout: 30_000 })
  await expect(controls).toContainText('A key is stored in the Keychain for this profile only')
  await expect(controls).not.toContainText(key)
  await expect(controls.getByTestId('mercury-profile-readiness')).toContainText('Ready', {
    timeout: 180_000
  })
}

/** The rollout stage this build's own approval names; the signed lane asserts exactly its behavior. */
export function pinnedStage(): MercuryRolloutStage {
  return mercuryRolloutStage(mercuryRolloutApproval(MERCURY_QUALIFIED_RELEASE))
}

/** How the engine menu names Mercury at `stage`. */
export function mercuryOptionName(stage: MercuryRolloutStage = pinnedStage()): string {
  return stage === 'default' ? 'Mercury (recommended)' : 'Mercury (preview)'
}

/**
 * Installs the pinned signed release through Settings > Avatar, the app's own download and
 * verification, waits for that exact version, then requires the choice its approval stage gives:
 * at preview a preview you join and Mercury listed after Claude; at default no preview switch and
 * Mercury listed first as recommended. Fails by name on an unsigned build; the signed lane never
 * skips a case for want of a release.
 */
export async function requireMercuryChoice(page: Page): Promise<void> {
  const release = MERCURY_QUALIFIED_RELEASE
  expect(release, 'the signed lane needs a signed Mercury release pinned (QRK-798)').not.toBeNull()
  const row = page.getByTestId('mercury-runtime-setting')
  await row.scrollIntoViewIfNeeded()
  const installed = row.getByText(`Version ${release?.manifest.version ?? ''}`, { exact: true })
  if ((await installed.count()) === 0) {
    await row.getByRole('button', { name: /^Install( Mercury)?$/ }).click()
  }
  // the download, digests and signature check run in the app; only the exact pin may finish
  await expect(installed).toBeVisible({ timeout: 300_000 })

  const stage = pinnedStage()
  const reported = z
    .object({ stage: z.enum(['preview', 'default']) })
    .parse(await call(page, 'mercuryMigration.status', {}))
  expect(reported.stage, 'the host reports the stage this build approved').toBe(stage)
  await (stage === 'default'
    ? expect(row).not.toContainText('(preview)')
    : expect(row).toContainText('Mercury runtime (preview)'))
  const preview = page.getByRole('switch', { name: 'Try Mercury (preview)' })
  if (stage === 'preview') {
    await expect(preview).toHaveCount(1)
    if (!(await preview.isChecked())) {
      await preview.click()
      await expect(preview).toBeChecked({ timeout: 15_000 })
    }
  } else {
    await expect(preview).toHaveCount(0)
  }
  await page.locator('#avatar-engine').click()
  const options = page.getByRole('option')
  await expect(options).toHaveText(
    stage === 'default'
      ? [mercuryOptionName(stage), 'Claude']
      : ['Claude', mercuryOptionName(stage)]
  )
  await expect(
    page.getByRole('option', { name: mercuryOptionName(stage) }),
    'the signed lane needs a signed, approved Mercury release pinned and installed (QRK-798)'
  ).not.toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('listbox')).toHaveCount(0)
}

/**
 * Puts one profile's engine select on Mercury as you would, confirming `dialog`. A profile a new
 * install already started on Mercury, which only the default stage does, is left as it is.
 */
export async function chooseMercuryEngine(
  page: Page,
  select: Locator,
  dialog: string
): Promise<void> {
  const stage = pinnedStage()
  if (stage === 'default' && ((await select.textContent()) ?? '').includes('Mercury')) {
    return
  }
  await expect(select).toContainText('Claude')
  await select.click()
  await page.getByRole('option', { name: mercuryOptionName(stage) }).click()
  await page
    .getByRole('dialog', { name: dialog })
    .getByRole('button', { name: 'Switch to Mercury' })
    .click()
  await expect(select).toContainText('Mercury', { timeout: 15_000 })
}
