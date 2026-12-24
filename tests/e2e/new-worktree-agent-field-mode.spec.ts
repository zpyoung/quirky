import { expect, test } from './helpers/quirky-app'
import { configureGoldenStubAgent, getGoldenStubAgentLaunchEnv } from './helpers/golden-stub-agent'
import { openSidebarWorkspaceComposer } from './helpers/sidebar-project-dialog'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

test.use({ launchEnv: getGoldenStubAgentLaunchEnv() })

test('the new worktree agent field says Full access before Claude starts with bypass permissions', async ({
  quirkyPage
}, testInfo) => {
  await waitForSessionReady(quirkyPage)
  await waitForActiveWorktree(quirkyPage)
  await configureGoldenStubAgent(quirkyPage, {
    agent: 'claude',
    agentArgs: '--dangerously-skip-permissions'
  })
  await openSidebarWorkspaceComposer(quirkyPage)
  const dialog = quirkyPage.getByRole('dialog', { name: /Create (Workspace|Worktree)/i })
  const field = dialog.locator('[data-agent-launch-picker-trigger]')
  await expect(field).toContainText('Claude')
  await expect(field.getByText('Full access', { exact: true })).toBeVisible()

  // closing the picker with Escape, as the person did, leaves the mode on the field
  await field.click()
  const search = quirkyPage.getByRole('textbox', { name: 'Search models and agents' })
  await search.click()
  await search.press('Escape')
  await expect(search).toBeHidden()
  await expect(field.getByText('Full access', { exact: true })).toBeVisible()
  await dialog.screenshot({
    path: testInfo.outputPath('appearance-screenshots', 'new-worktree-agent-full-access.png')
  })
})
