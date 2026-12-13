import type { Page } from '@stablyai/playwright-test'
import { expect } from '../helpers/quirky-app'
import { MERCURY_QUALIFIED_RELEASE } from '../../../src/main/mercury/mercury-qualified-release'

/**
 * Installs the pinned signed release through Settings > Avatar, the app's own download and
 * verification, waits for that exact version, then requires that the avatar can choose Mercury,
 * joining the preview while the release is still in it. Fails by name on an unsigned build; the
 * signed lane never skips a case for want of a release.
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

  const preview = page.getByRole('switch', { name: 'Try Mercury (preview)' })
  if ((await preview.count()) > 0 && !(await preview.isChecked())) {
    await preview.click()
    await expect(preview).toBeChecked({ timeout: 15_000 })
  }
  await page.locator('#avatar-engine').click()
  await expect(
    page.getByRole('option', { name: 'Mercury (preview)' }),
    'the signed lane needs a signed, approved Mercury release pinned and installed (QRK-798)'
  ).not.toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('listbox')).toHaveCount(0)
}
