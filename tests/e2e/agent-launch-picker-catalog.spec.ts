import { expect, test } from './helpers/quirky-app'
import { configureGoldenStubAgent, getGoldenStubAgentLaunchEnv } from './helpers/golden-stub-agent'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'

test.use({ launchEnv: getGoldenStubAgentLaunchEnv() })

test('shows and filters the launch picker catalog without starting an agent', async ({
  quirkyPage
}) => {
  await waitForSessionReady(quirkyPage)
  await waitForActiveWorktree(quirkyPage)
  await ensureTerminalVisible(quirkyPage)
  await configureGoldenStubAgent(quirkyPage, { agent: 'codex' })

  await quirkyPage.getByRole('button', { name: 'New tab' }).click({ force: true })
  await quirkyPage.getByRole('menuitem', { name: 'New agent', exact: true }).click()
  const picker = quirkyPage.locator('[data-agent-launch-picker]')
  await picker.getByRole('button', { name: 'Codex', exact: true }).click()
  await expect(
    picker.getByRole('radiogroup', { name: 'Model', exact: true }).getByRole('radio', {
      name: 'GPT-5.5',
      exact: true
    })
  ).toBeVisible()

  const search = picker.getByRole('textbox', { name: 'Search models and agents' })
  await search.fill('gpt-5.5')
  await expect(
    picker.getByRole('radiogroup', { name: 'Codex', exact: true }).getByRole('radio', {
      name: 'GPT-5.5',
      exact: true
    })
  ).toBeVisible()
  await search.fill('no-such-fixture-model')
  await expect(picker.getByText('No matching models or agents.')).toBeVisible()
})
