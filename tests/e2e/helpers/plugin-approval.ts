import type { Page } from '@stablyai/playwright-test'

export const listedPlugin = (page: Page, pluginKey: string) =>
  page.evaluate(
    async (pluginKey) =>
      (await window.api.plugins.list()).find((entry) => entry.pluginKey === pluginKey),
    pluginKey
  )

export async function approvePlugin(page: Page, pluginKey: string) {
  const plugin = await listedPlugin(page, pluginKey)
  if (!plugin?.consentFingerprint) {
    throw new Error(`Missing plugin: ${pluginKey}`)
  }
  await page.evaluate(
    ({ pluginKey, reviewedFingerprint }) =>
      window.api.plugins.consent({ pluginKey, reviewedFingerprint, decision: 'approve' }),
    { pluginKey, reviewedFingerprint: plugin.consentFingerprint }
  )
}
