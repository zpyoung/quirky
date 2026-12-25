import type { Page } from '@stablyai/playwright-test'
import type {} from '../../../src/preload/api-types'
import { expect } from './quirky-app'

export const BEHAVIOR_ANALYZER = 'quirky.code-intelligence'

/** Turns the analyzer on for every project here. Its release is installed after the start. */
export async function turnOnAnalyzer(page: Page): Promise<void> {
  await expect(async () => {
    const ready = await page.evaluate(async (pluginKey) => {
      const projects = (await window.api.plugins.listProjectChoices?.()) ?? []
      const installed = (await window.api.plugins.list()).some((one) => one.pluginKey === pluginKey)
      if (!installed || projects.length === 0) {
        return false
      }
      await window.api.plugins.grantProjects?.({
        pluginKey,
        projectKeys: projects.map(({ key }) => key)
      })
      const plugin = (await window.api.plugins.list()).find((one) => one.pluginKey === pluginKey)
      if (!plugin?.consentFingerprint) {
        return false
      }
      await window.api.plugins.consent({
        pluginKey,
        reviewedFingerprint: plugin.consentFingerprint,
        decision: 'approve'
      })
      return true
    }, BEHAVIOR_ANALYZER)
    expect(ready).toBe(true)
  }).toPass({ timeout: 60_000 })
}
