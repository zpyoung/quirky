import type { FrameLocator, Page } from '@stablyai/playwright-test'
import { expect } from './quirky-app'
import { withholdLiveType } from './live-run-provider'
import { linkPilot } from './run-history-pilot'

const history = 'lab.run-history'
const pipelines = 'quirky.pipelines'
const PANEL = 'iframe[title="Run History"]'

export const pluginFingerprint = (page: Page, pluginKey: string) =>
  page.evaluate(
    async (pluginKey) =>
      (await window.api.plugins.list()).find((entry) => entry.pluginKey === pluginKey)
        ?.consentFingerprint ?? null,
    pluginKey
  )

export async function approvePlugin(page: Page, pluginKey: string) {
  const reviewedFingerprint = await pluginFingerprint(page, pluginKey)
  if (!reviewedFingerprint) {
    throw new Error(`Missing plugin: ${pluginKey}`)
  }
  await page.evaluate((input) => window.api.plugins.consent(input), {
    pluginKey,
    reviewedFingerprint,
    decision: 'approve' as const
  })
}

export async function linkAndApprove(page: Page, root: string, pluginKey: string) {
  await linkPilot(page, root)
  await approvePlugin(page, pluginKey)
}

/** Releases Pipelines without Run History's right to `type`, up to where the owner must review it. */
export async function releaseWithout(page: Page, provider: string, type: string) {
  const approved = await pluginFingerprint(page, pipelines)
  await withholdLiveType(provider, type)
  await expect
    .poll(
      async () => {
        await page.evaluate(() => window.api.plugins.refresh())
        const current = await pluginFingerprint(page, pipelines)
        return current !== null && current !== approved
      },
      { timeout: 30_000 }
    )
    .toBe(true)
}

/** Changes the fixture provider's run of one project, as a late event or cost would. */
export const adjustRun = (
  page: Page,
  projectKey: string,
  change: { finished?: boolean; micros?: string }
) =>
  page.evaluate(
    ({ pluginKey, args }) =>
      window.api.plugins.invokeCommand({ pluginKey, commandId: 'adjust', args }),
    { pluginKey: pipelines, args: { projectKey, ...change } }
  )

export const LIVE_UPDATES_OFF = 'Live updates are off. Refresh to see changes.'

/** Turns live updates on in one open panel. */
export async function turnOnLiveUpdates(panel: FrameLocator) {
  const toggle = panel.getByLabel('Live updates')
  await expect(toggle).toBeEnabled({ timeout: 30_000 })
  // Another panel can have saved the choice already.
  if (!(await toggle.isChecked())) {
    // Native pointer coordinates in hidden Electron can miss a sandboxed frame.
    await toggle.dispatchEvent('click')
  }
  await expect(toggle).toBeChecked()
}

/** Opens the panel once for each place, beside each other, because a hidden panel stops following. */
export async function openRunHistory(page: Page, count: number): Promise<FrameLocator[]> {
  await page.evaluate(
    async ({ pluginKey, count }) => {
      const panel = (await window.api.plugins.list())
        .find((entry) => entry.pluginKey === pluginKey)
        ?.panels.find(({ id }) => id === 'history')
      const state = window.__store?.getState()
      const worktreeId = state?.activeWorktreeId
      if (!panel || !state || !worktreeId) {
        throw new Error('Run History has nowhere to open')
      }
      let groupId: string | undefined = state.activeGroupIdByWorktree[worktreeId]
      for (let index = 0; index < count; index += 1) {
        if (index > 0 && groupId) {
          groupId = state.createEmptySplitGroup(worktreeId, groupId, 'right') ?? undefined
        }
        state.createUnifiedTab(worktreeId, 'plugin', {
          entityId: panel.tabKey,
          label: panel.title,
          activate: true,
          ...(groupId ? { targetGroupId: groupId } : {})
        })
      }
      state.setActiveTabType('plugin', worktreeId)
    },
    { pluginKey: history, count }
  )
  await expect(page.locator(PANEL)).toHaveCount(count, { timeout: 30_000 })
  return Array.from({ length: count }, (_, index) => page.locator(PANEL).nth(index).contentFrame())
}
