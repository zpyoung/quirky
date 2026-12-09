import type { Page } from '@stablyai/playwright-test'
import { expect, test } from './helpers/quirky-app'
import {
  configureGoldenStubAgent,
  getGoldenStubAgentLaunchEnv,
  GOLDEN_STUB_AGENTS,
  GOLDEN_STUB_READY_MARKER,
  launchGoldenStubAgentFromNewTab
} from './helpers/golden-stub-agent'
import {
  getFirstWslDistro,
  removeWslGoldenStubAgent,
  stageWslGoldenStubAgent,
  useWslRuntimeForActiveProject
} from './helpers/wsl-golden-stub-agent'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { getTerminalContent, waitForTerminalOutput } from './helpers/terminal'
import type { BuiltInWindowsTerminalShell } from '../../src/shared/windows-terminal-shell'

// Covers the Windows-only tab-bar launch path that the default-shell test misses.

test.use({ launchEnv: getGoldenStubAgentLaunchEnv() })

const WINDOWS_SHELLS: readonly BuiltInWindowsTerminalShell[] = [
  'powershell.exe',
  'cmd.exe',
  'git-bash'
]

async function openWorkspaceTerminal(page: Page): Promise<void> {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await ensureTerminalVisible(page)
}

for (const { id, menuItemName } of GOLDEN_STUB_AGENTS) {
  test(`tab-bar + menu launches ${id} into a live TUI @tab-bar-agent-launch-golden`, async ({
    quirkyPage
  }) => {
    await openWorkspaceTerminal(quirkyPage)
    await configureGoldenStubAgent(quirkyPage, { agent: id })
    await launchGoldenStubAgentFromNewTab(quirkyPage, menuItemName)

    const activeTab = quirkyPage.locator('[data-testid="sortable-tab"][data-active="true"]')
    await expect(activeTab).toHaveAttribute('data-tab-title', /Golden Stub Agent|Codex|Claude/i)
    // The marker distinguishes an agent launch from an identical bare-shell tab.
    expect(await getTerminalContent(quirkyPage)).toContain(GOLDEN_STUB_READY_MARKER)
  })
}

test('New agent sends the selected Codex model and effort to the terminal', async ({
  quirkyPage
}, testInfo) => {
  await openWorkspaceTerminal(quirkyPage)
  await configureGoldenStubAgent(quirkyPage, { agent: 'codex' })
  await quirkyPage.getByRole('button', { name: 'New tab' }).click({ force: true })
  await quirkyPage.getByRole('menuitem', { name: 'New agent', exact: true }).click()
  const picker = quirkyPage.locator('[data-agent-launch-picker]')
  await picker.getByRole('button', { name: 'Codex', exact: true }).click()
  await picker.getByRole('radio', { name: 'GPT-5.5', exact: true }).click()
  await picker
    .getByRole('radiogroup', { name: 'Effort', exact: true })
    .getByRole('radio', { name: 'High', exact: true })
    .click()
  await testInfo.attach('agent launch picker', {
    body: await picker.screenshot(),
    contentType: 'image/png'
  })
  await picker.getByRole('button', { name: 'Done', exact: true }).click()
  await waitForTerminalOutput(quirkyPage, '[GOLDEN_STUB_MODEL] gpt-5.5', 20_000)
  await waitForTerminalOutput(quirkyPage, '[GOLDEN_STUB_EFFORT] high', 20_000)
})

// Suite-level skipping avoids launching Electron for each unsupported case.
test.describe('Windows runtimes', () => {
  test.skip(process.platform !== 'win32', 'Windows agent launch matrix is Windows-only')

  for (const shell of WINDOWS_SHELLS) {
    test(`tab-bar + menu launches an agent under ${shell} @tab-bar-agent-launch-golden`, async ({
      quirkyPage
    }) => {
      await openWorkspaceTerminal(quirkyPage)
      // Each shell family requires different launch-command quoting.
      await configureGoldenStubAgent(quirkyPage, { agent: 'codex', windowsShell: shell })
      await launchGoldenStubAgentFromNewTab(quirkyPage)

      expect(await getTerminalContent(quirkyPage)).toContain(GOLDEN_STUB_READY_MARKER)
    })
  }

  test('tab-bar + menu launches an agent inside WSL @tab-bar-agent-launch-golden', async ({
    quirkyPage
  }) => {
    await openWorkspaceTerminal(quirkyPage)

    const distro = await getFirstWslDistro(quirkyPage)
    test.skip(!distro, 'No WSL distro is available on this Windows host')
    const stage = stageWslGoldenStubAgent(distro!)
    test.skip(!stage, 'WSL distro would not accept the staged stub agent')

    try {
      // WSL must retarget both agent detection and the PTY.
      await useWslRuntimeForActiveProject(quirkyPage, distro!)
      await configureGoldenStubAgent(quirkyPage, { agent: 'codex' })
      await launchGoldenStubAgentFromNewTab(quirkyPage)

      // The distro-only marker proves the agent ran in WSL.
      expect(await getTerminalContent(quirkyPage)).toContain(GOLDEN_STUB_READY_MARKER)
    } finally {
      removeWslGoldenStubAgent(distro!, stage!)
    }
  })
})
