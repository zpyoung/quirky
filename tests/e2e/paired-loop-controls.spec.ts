/**
 * A desktop paired to a `quirky serve` controls a loop that runs on that server: the loop rail
 * shows beside the server's terminal in a folder workspace, an edit made there reaches the server,
 * and while the server is down the rail keeps its last state with every action off. Once the server
 * answers again nothing the user pressed before is sent.
 *
 * Run (CI): dispatch e2e.yml with this spec in test_files.
 */
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { LoopSnapshot } from '../../src/shared/fork-loops/loop-types'
import {
  HOST_TERMINAL_SURFACE_SEPARATOR,
  toWebTerminalSurfaceTabId
} from '../../src/shared/terminal-surface-id'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { openTab, waitForWorktree } from './helpers/paired-desktop-server-terminal-tab'
import { expect, test } from './helpers/quirky-app'

const scratch = mkdtempSync(path.join(os.tmpdir(), 'quirky-paired-loop-'))
const fakeAgent = path.join(scratch, 'fake-loop-agent')
// it accepts input and never finishes, so the loop stays in its first iteration
writeFileSync(
  fakeAgent,
  ['#!/usr/bin/env node', 'process.stdin.resume()', 'setInterval(() => {}, 60_000)'].join('\n')
)
chmodSync(fakeAgent, 0o755)
symlinkSync(fakeAgent, path.join(scratch, 'claude'))

const savedPath = process.env.PATH
test.beforeAll(() => {
  // the host resolves `claude` from PATH before it applies the command override
  process.env.PATH = `${scratch}${path.delimiter}${savedPath ?? ''}`
})
test.afterAll(() => {
  process.env.PATH = savedPath
  rmSync(scratch, { recursive: true, force: true })
})

test('a paired desktop controls a loop on its server and replays nothing after an outage', async ({
  testRepoPath
}, testInfo) => {
  test.setTimeout(480_000)
  const host = await launchHeadlessPairedRuntimeHost({
    pinnedServePort: true,
    initialSettings: {
      agentCmdOverrides: { claude: buildFakeAgentCommandOverride(fakeAgent) },
      disabledTuiAgents: []
    }
  })
  let client: PairedElectronClient | null = null
  try {
    const added = await host.client.call<{ repo: { id: string } }>('repo.add', {
      path: testRepoPath,
      kind: 'folder'
    })
    const worktreeId = await waitForWorktree(host, added.result.repo.id)
    const created = (
      await host.client.call<LoopSnapshot>(
        'loops:create',
        {
          worktreeId,
          name: 'Paired loop',
          agent: 'claude',
          preset: 'until-done',
          config: {
            promptSource: { kind: 'repeat', body: 'keep going' },
            pacing: { kind: 'on-idle' },
            sessionPolicy: 'continue',
            done: {},
            caps: { maxIterations: 50 },
            noProgress: true,
            checkpointCommits: false,
            askBeforeNext: false,
            resumeAtLimitReset: false
          }
        },
        { timeoutMs: 60_000 }
      )
    ).result
    const readLoop = async (): Promise<LoopSnapshot> =>
      (await host.client.call<LoopSnapshot>('loops:get', { loopId: created.id })).result
    const hostTabId = created.tab?.tabId.split(HOST_TERMINAL_SURFACE_SEPARATOR)[0]
    expect(hostTabId, 'the server created the loop without a tab').toBeTruthy()

    client = await launchPairedElectronClient(host.offer, testInfo, 'paired-loop-controls')
    const { page } = client
    await openTab(client, worktreeId, toWebTerminalSurfaceTabId(hostTabId ?? ''))
    const rail = page.getByRole('complementary', { name: 'Loop', exact: true })
    const lostContact = rail.getByText(
      "Quirky can't reach this host. Actions return when it reconnects."
    )

    await test.step('an edit made on the desktop reaches the server', async () => {
      await expect(rail.getByRole('heading', { name: 'Paired loop' })).toBeVisible({
        timeout: 30_000
      })
      await rail.getByRole('button', { name: 'Edit', exact: true }).click()
      await rail.getByLabel('Maximum iterations').fill('5')
      await rail.getByRole('button', { name: 'Save' }).click()
      await expect(rail.getByRole('button', { name: 'Save' })).toBeHidden()
      expect((await readLoop()).config.caps).toEqual({ maxIterations: 5 })
    })

    await test.step('an outage keeps the last state and turns every action off', async () => {
      await rail.getByRole('button', { name: 'Stop', exact: true }).click()
      await expect(rail.getByRole('button', { name: 'Now', exact: true })).toBeEnabled()
      await host.restartServeProcess({
        betweenProcesses: async () => {
          await expect(lostContact).toBeVisible({ timeout: 60_000 })
          await expect(rail.getByText(/This may be out of date/)).toBeVisible()
          await expect(rail.getByRole('heading', { name: 'Paired loop' })).toBeVisible()
          for (const name of ['Steer…', 'Edit', 'Stop', 'Now', 'After this iteration']) {
            await expect(rail.getByRole('button', { name, exact: true })).toBeDisabled()
          }
          await page.screenshot({
            path: testInfo.outputPath('appearance-screenshots', 'paired-loop-host-lost.png')
          })
        }
      })
    })

    await test.step('the reconnected desktop shows the server state and sent nothing', async () => {
      await expect(lostContact).toBeHidden({ timeout: 120_000 })
      await expect(rail.getByRole('button', { name: 'Resume' })).toBeEnabled({ timeout: 60_000 })
      const loop = await readLoop()
      expect(loop.state).toBe('paused')
      expect(loop.config.caps).toEqual({ maxIterations: 5 })
    })

    await test.step('the desktop can stop the loop on the server', async () => {
      // reopened, because the prompt closes if the tab remounted after the outage
      await rail.getByRole('button', { name: 'Stop', exact: true }).click()
      await rail.getByRole('button', { name: 'Now', exact: true }).click()
      await expect.poll(async () => (await readLoop()).state, { timeout: 30_000 }).toBe('stopped')
    })
  } finally {
    await client?.dispose()
    await host.dispose()
  }
})
