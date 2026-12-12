import type { Page } from '@stablyai/playwright-test'
import { expect, test } from './helpers/quirky-app'
import { getActiveWorktreeId, waitForActiveWorktree, waitForSessionReady } from './helpers/store'

const APPROVAL_WORKFLOW_YAML = `id: e2e-approval
name: E2E approval
claims_issue: true
approval: ask
max_active: 1
trigger:
  type: issue
  match: { kind: [bug] }
  accept_automation_filed: false
start: hold
steps:
  hold:
    wait: { for: approval }
    met: end
`

async function openAutomation(page: Page): Promise<string> {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  const workspace = await getActiveWorktreeId(page)
  await page.evaluate(
    (id) =>
      window.__store
        ?.getState()
        .openIssuesPage({ target: { workspace: id ?? undefined }, title: 'E2E' }),
    workspace
  )
  await page
    .locator('[data-slot="issues-views-sidebar"]')
    .getByRole('button', { name: /^Automation(\s+\d+)?$/ })
    .click()
  await expect(page.locator('[data-slot="automation-view"]')).toBeVisible()
  const key = await page.evaluate((id) => {
    const targets = Object.values(window.__store?.getState().issueWorkflowsTargets ?? {})
    return targets.find((entry) => entry.target.workspace === id)?.key ?? ''
  }, workspace)
  expect(key).not.toBe('')
  return key
}

async function openEditorWithYaml(page: Page, targetKey: string, yaml: string): Promise<void> {
  await page.evaluate(
    ({ key, initialYaml }) =>
      window.__store
        ?.getState()
        .setIssueWorkflowsRoute(key, { kind: 'editor', workflow: null, initialYaml }),
    { key: targetKey, initialYaml: yaml }
  )
  await expect(page.locator('[data-slot="workflow-editor"]')).toBeVisible()
}

test.describe('Issue workflows: Automation view', () => {
  test('an empty project offers the starter workflows', async ({ quirkyPage }, testInfo) => {
    await openAutomation(quirkyPage)

    const starters = quirkyPage.locator('[data-slot="workflow-starters"]')
    await expect(starters).toBeVisible()
    await expect(starters.getByRole('button', { name: /Fix a bug/ })).toBeVisible()
    await expect(starters.getByRole('button', { name: 'Start from scratch' })).toBeVisible()
    await expect(quirkyPage.getByRole('tab', { name: /Pending/ })).toBeVisible()
    await expect(quirkyPage.getByRole('tab', { name: /Recent/ })).toBeVisible()
    await quirkyPage.screenshot({
      path: testInfo.outputPath('issue-workflows-screenshots', 'starters.png')
    })
  })

  test('a starter opens in the editor, and a broken YAML edit blocks Save', async ({
    quirkyPage
  }, testInfo) => {
    await openAutomation(quirkyPage)
    await quirkyPage.getByRole('button', { name: /Fix a bug/ }).click()
    await expect(quirkyPage.locator('[data-slot="workflow-editor"]')).toBeVisible()
    await expect(quirkyPage.getByRole('textbox', { name: 'Workflow name' })).toHaveValue(
      'Fix a bug'
    )

    await quirkyPage.getByRole('tab', { name: 'YAML' }).click()
    const yaml = quirkyPage.locator('[data-slot="workflow-yaml-editor"]')
    await expect(yaml).toBeVisible()

    await yaml.locator('.monaco-editor').first().click()
    await quirkyPage.keyboard.press('ControlOrMeta+A')
    await quirkyPage.keyboard.insertText('name: [unterminated')
    await expect(quirkyPage.getByRole('alert').first()).toBeVisible()
    await expect(quirkyPage.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
    await quirkyPage.screenshot({
      path: testInfo.outputPath('issue-workflows-screenshots', 'editor-problems.png')
    })

    await quirkyPage.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(quirkyPage.locator('[data-slot="automation-view"]')).toBeVisible()
  })

  test('a saved workflow is listed, and pausing shows how to resume', async ({
    quirkyPage
  }, testInfo) => {
    const targetKey = await openAutomation(quirkyPage)
    await openEditorWithYaml(quirkyPage, targetKey, APPROVAL_WORKFLOW_YAML)
    await quirkyPage.getByRole('button', { name: 'Save', exact: true }).click()
    await quirkyPage.getByRole('button', { name: 'Cancel', exact: true }).click()

    const row = quirkyPage.locator('[data-slot="workflow-row"][data-workflow="e2e-approval"]')
    await expect(row).toBeVisible()
    await expect(row.getByRole('button', { name: 'Reorder E2E approval' })).toBeVisible()
    await expect(row.getByRole('switch')).toBeVisible()

    const pause = quirkyPage.getByRole('switch', { name: 'Pause issue automation' })
    await pause.click()
    const notice = quirkyPage.locator('[data-slot="automation-paused-notice"]')
    await expect(notice).toBeVisible()
    await expect(
      notice.getByRole('button', { name: 'Resume and start held matches' })
    ).toBeVisible()
    await quirkyPage.screenshot({
      path: testInfo.outputPath('issue-workflows-screenshots', 'paused-notice.png')
    })
    await notice.getByRole('button', { name: 'Resume and dismiss them' }).click()
    await expect(notice).toHaveCount(0)
  })

  test('the issue banner offers Approve for a run waiting on approval', async ({
    quirkyPage
  }, testInfo) => {
    const targetKey = await openAutomation(quirkyPage)
    const row = quirkyPage.locator('[data-slot="workflow-row"][data-workflow="e2e-approval"]')
    if ((await row.count()) === 0) {
      await openEditorWithYaml(quirkyPage, targetKey, APPROVAL_WORKFLOW_YAML)
      await quirkyPage.getByRole('button', { name: 'Save', exact: true }).click()
      await quirkyPage.getByRole('button', { name: 'Cancel', exact: true }).click()
    }
    await expect(row).toBeVisible()

    const enabledSwitch = row.getByRole('switch')
    if ((await enabledSwitch.getAttribute('aria-checked')) !== 'true') {
      await enabledSwitch.click()
    }
    await expect(enabledSwitch).toBeChecked()

    const pausedNotice = quirkyPage.locator('[data-slot="automation-paused-notice"]')
    if (await pausedNotice.isVisible()) {
      await pausedNotice.getByRole('button', { name: 'Resume and dismiss them' }).click()
      await expect(pausedNotice).toHaveCount(0)
    }

    const issueId = await quirkyPage.evaluate(async (key) => {
      const state = window.__store?.getState().issuesTargets[key]
      const reply = await window.api.runtime.call({
        method: 'issues.create',
        params: {
          target: state?.target ?? {},
          kind: 'bug',
          title: 'Banner e2e bug',
          status: 'todo'
        }
      })
      const result: unknown = reply.ok ? reply.result : null
      const created =
        typeof result === 'object' && result !== null && 'issue' in result ? result.issue : null
      return typeof created === 'object' && created !== null && 'id' in created
        ? String(created.id)
        : ''
    }, targetKey)
    expect(issueId).not.toBe('')

    await quirkyPage.evaluate(
      ({ key, id }) => {
        const state = window.__store?.getState()
        state?.setIssuesViewPreferences(key, { mainView: 'issues', viewId: 'all', filters: {} })
        state?.selectIssue(key, id)
      },
      { key: targetKey, id: issueId }
    )

    const banner = quirkyPage.locator('[data-slot="issue-workflow-banner"]')
    await expect(banner).toBeVisible({ timeout: 30_000 })
    await expect(banner).toHaveAttribute('data-banner-state', 'pending-wait')
    await expect(banner.getByRole('button', { name: 'Approve' })).toBeVisible()
    await expect(banner.getByRole('button', { name: 'Dismiss' })).toBeVisible()
    await quirkyPage.screenshot({
      path: testInfo.outputPath('issue-workflows-screenshots', 'approval-banner.png')
    })

    await banner.getByRole('button', { name: 'Dismiss' }).click()
    await expect(banner).toHaveCount(0)
  })
})
