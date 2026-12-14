import { expect, type Page } from '@stablyai/playwright-test'

export async function expectInactiveTracker(page: Page) {
  const pluginKey = 'quirky.issues'
  await expect(page.locator('iframe[title="Issues"]')).toHaveCount(0)
  await expect
    .poll(() =>
      page.evaluate(async (key) => {
        const entry = (await window.api.plugins.list()).find((row) => row.pluginKey === key)
        return entry?.status ?? 'absent'
      }, pluginKey)
    )
    .toMatch(/^(disabled|absent)$/)

  // The previously authorized panel command must fail even if the caller retained its ID.
  await expect(
    page.evaluate(
      (key) =>
        window.api.plugins.invokeCommand({ pluginKey: key, commandId: 'panel.projects', args: {} }),
      pluginKey
    )
  ).rejects.toThrow(/plugin quirky\.issues is not enabled/)
}
