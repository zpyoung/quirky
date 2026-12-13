import type { Page } from '@stablyai/playwright-test'
import { expect } from '../helpers/quirky-app'

/**
 * Fails unless this build lets the avatar choose Mercury: a signed, approved release pinned and
 * installed, with this host in the preview while the release is still in it. The signed lane never
 * skips a case for want of one, so an unsigned build fails here by name.
 */
export async function requireMercuryChoice(page: Page): Promise<void> {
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
