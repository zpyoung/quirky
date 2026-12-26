/**
 * A loop on a server too old to take the answer to its decision: a paired desktop and the CLI show
 * the result it already has and the same reason, and neither sends anything the server can't take.
 * Once the server is updated, nothing pressed before is sent. Settings such a server can't take are
 * refused with a reason in both places, and change nothing. It says once why it can't explain a wait.
 *
 * Run (CI): dispatch e2e.yml with this spec in test_files.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import {
  olderHostExpectation,
  pendingRestore
} from '../../src/shared/fork-loops/adaptive-loop.test-fixture'
import type { AdaptiveLoopConfig } from '../../src/shared/fork-loops/adaptive-objective'
import { ADAPTIVE_LOOP_CHANNELS } from '../../src/shared/fork-loops/adaptive-loop-api'
import { LOOP_RECOVERY_UNSUPPORTED_TEXT } from '../../src/shared/fork-loops/loop-recovery-text'
import type { LoopRubric } from '../../src/shared/fork-loops/loop-rubric'
import { toWebTerminalSurfaceTabId } from '../../src/shared/terminal-surface-id'
import { runCompiledQuirkyCli } from './helpers/compiled-quirky-cli'
import { createIdleLoopAgent } from './helpers/idle-loop-agent'
import { captureThemes } from './helpers/loop-setup-dialog'
import { openTab } from './helpers/paired-desktop-server-terminal-tab'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { recordPairedHostCalls } from './helpers/paired-host-call-log'
import { startPairedLoopRun } from './helpers/paired-loop-host-run'
import { writePendingLoopDecision } from './helpers/pending-loop-decision'
import { expect, test } from './helpers/quirky-app'

const agent = createIdleLoopAgent()
test.afterAll(() => agent.remove())

const adaptive: AdaptiveLoopConfig = {
  version: 1,
  evidenceScope: 'loop',
  objective: {
    kind: 'improve',
    metric: { command: 'echo 140', timeoutSeconds: 30, unit: 'ms', confirmReadings: 1 },
    direction: 'decrease',
    minimumChange: 5,
    target: 100
  }
}
const NEWER_METHODS = new Set<string>(Object.values(ADAPTIVE_LOOP_CHANNELS))
type HostCalls = Awaited<ReturnType<Awaited<ReturnType<typeof recordPairedHostCalls>>>>
const unsupportedIn = (calls: HostCalls): HostCalls =>
  calls.filter(
    ({ method, params }) =>
      NEWER_METHODS.has(method) ||
      (method.startsWith('loops:') && JSON.stringify(params ?? {}).includes('expectedRevision'))
  )

test('an older server keeps its result, says why, and is never sent what it can not take', async ({
  testRepoPath
}, testInfo) => {
  test.setTimeout(600_000)
  await mkdir(testInfo.outputPath('appearance-screenshots'), { recursive: true })
  const { host, worktreeId, hostTabId, loopId, readLoop } = await startPairedLoopRun(
    agent,
    testRepoPath,
    { name: 'Older loop', adaptive, extraEnv: { QUIRKY_E2E_OLDER_LOOP_HOST: '1' } }
  )
  let client: PairedElectronClient | null = null
  try {
    await expect
      .poll(async () => (await readLoop()).objective?.decision?.explanation.baseline?.value, {
        timeout: 60_000
      })
      .toBe(140)
    await host.restartServeProcess({
      betweenProcesses: () =>
        writePendingLoopDecision(host.userDataDir, loopId, {
          ...pendingRestore,
          evidenceIteration: null,
          proposedAt: Date.now()
        })
    })
    client = await launchPairedElectronClient(host.offer, testInfo, 'loop-older-paired-host')
    const { page } = client
    const readCalls = await recordPairedHostCalls(client.app)
    await openTab(client, worktreeId, toWebTerminalSurfaceTabId(hostTabId))
    const rail = page.getByRole('complementary', { name: 'Loop', exact: true })
    const card = rail.getByRole('region', { name: 'Decision needed' })
    const keep = card.getByRole('button', { name: 'Keep current work' })
    const restore = card.getByRole('button', { name: 'Restore files' })
    const result = rail.getByRole('region', { name: 'Goal' }).getByText('140 ms').first()

    await test.step('the desktop shows the result and one reason, and sends no answer', async () => {
      await expect(card).toBeVisible({ timeout: 60_000 })
      await expect(result).toBeVisible()
      await expect(card.getByText(olderHostExpectation.reasonText)).toHaveCount(1)
      await expect(rail.getByText(LOOP_RECOVERY_UNSUPPORTED_TEXT)).toHaveCount(0)
      for (const button of [keep, restore]) {
        await expect(button).toBeDisabled()
        await button.dispatchEvent('click')
      }
      await page.screenshot({
        path: testInfo.outputPath('appearance-screenshots', 'loop-older-host.png')
      })
      expect((await readCalls()).some(({ method }) => method.startsWith('loops:'))).toBe(true)
      expect(unsupportedIn(await readCalls())).toEqual([])
    })

    await test.step('the CLI shows the same result and reason, and sends no answer', async () => {
      const shown = await runCompiledQuirkyCli(host.userDataDir, ['loop', 'show', loopId])
      expect(shown.code).toBe(0)
      expect(shown.stdout).toContain('140 ms')
      expect(shown.stdout).toContain(olderHostExpectation.reasonText)
      expect(shown.stdout).not.toContain('loop decide')
      const refused = await runCompiledQuirkyCli(host.userDataDir, [
        'loop',
        'decide',
        loopId,
        '--decision',
        pendingRestore.id,
        '--decline'
      ])
      expect(refused.code).not.toBe(0)
      expect(`${refused.stdout}${refused.stderr}`).toContain(olderHostExpectation.reasonText)
      // this server could still act on an answer, so one that was sent would have changed it
      expect((await readLoop()).ownerDecisions?.pending?.id).toBe(pendingRestore.id)
    })

    await test.step('the updated server gets no answer until one is pressed again', async () => {
      await host.restartServeProcess({
        betweenProcesses: async () => {
          await expect(
            rail.getByText("Quirky can't reach this host. Actions return when it reconnects.")
          ).toBeVisible({ timeout: 60_000 })
          await expect(result).toBeVisible()
          await keep.dispatchEvent('click')
          await page.screenshot({
            path: testInfo.outputPath('appearance-screenshots', 'loop-older-host-lost.png')
          })
          delete host.env.QUIRKY_E2E_OLDER_LOOP_HOST
        }
      })
      await expect(keep).toBeEnabled({ timeout: 120_000 })
      const answers = async (): Promise<number> =>
        (await readCalls()).filter(({ method }) => method === ADAPTIVE_LOOP_CHANNELS.decide).length
      expect(await answers()).toBe(0)
      expect(await readLoop()).toMatchObject({
        state: 'paused',
        ownerDecisions: { pending: { id: pendingRestore.id } }
      })
      await keep.click()
      await expect(card).toBeHidden({ timeout: 30_000 })
      expect(await answers()).toBe(1)
      expect((await readLoop()).ownerDecisions?.last).toMatchObject({
        id: pendingRestore.id,
        state: 'declined'
      })
    })
  } finally {
    await client?.dispose()
    await host.dispose()
  }
})

const rubric: LoopRubric = {
  rubric: {
    version: 1,
    id: 'readability',
    revision: 1,
    criteria: [
      {
        id: 'clear',
        name: 'Clear',
        role: 'mandatory',
        anchors: [
          { score: 0, observable: 'The change is hard to follow.' },
          { score: 1, observable: 'The change is easy to follow.' }
        ],
        passAt: 1,
        evidence: ['diff']
      }
    ],
    minimumScored: 0
  },
  artifacts: [{ id: 'diff-1', kind: 'diff' }],
  maxSamples: 1,
  pairwise: true
}

test('an older server is never given recovery, reset approval or a rubric', async ({
  testRepoPath
}, testInfo) => {
  test.setTimeout(480_000)
  const rubricFile = testInfo.outputPath('rubric.json')
  await writeFile(rubricFile, JSON.stringify(rubric))
  const { host, worktreeId, hostTabId, loopId, readLoop } = await startPairedLoopRun(
    agent,
    testRepoPath,
    {
      name: 'Older settings',
      kind: 'git',
      adaptive,
      // only a loop that may start over offers to ask before it does
      config: { agents: { version: 1, exploration: 'new-approach', pool: [], maxChanges: 2 } },
      extraEnv: { QUIRKY_E2E_OLDER_LOOP_HOST: '1' }
    }
  )
  let client: PairedElectronClient | null = null
  try {
    const before = (await readLoop()).config
    client = await launchPairedElectronClient(host.offer, testInfo, 'loop-older-settings')
    const { page } = client
    const readCalls = await recordPairedHostCalls(client.app)
    await openTab(client, worktreeId, toWebTerminalSurfaceTabId(hostTabId))
    const rail = page.getByRole('complementary', { name: 'Loop', exact: true })

    await test.step('the desktop names each setting with its reason and no control', async () => {
      await rail.getByRole('button', { name: 'Edit', exact: true }).click({ timeout: 60_000 })
      await rail.getByRole('button', { name: 'Advanced', exact: true }).click()
      const reason = (missing: string) =>
        rail.getByText(`This host's Quirky version ${missing}. Update Quirky on the host.`)
      for (const missing of [
        "can't judge a rubric",
        "can't go back to an earlier result",
        "can't ask before a fresh session"
      ]) {
        await expect(reason(missing)).toHaveCount(1)
      }
      await expect(
        rail.getByRole('combobox', { name: 'Go back to an earlier result' })
      ).toHaveCount(0)
      await expect(
        rail.getByRole('checkbox', { name: 'Ask me before a fresh session' })
      ).toHaveCount(0)
      await expect(rail.getByRole('button', { name: 'Add criterion' })).toHaveCount(0)
      await reason("can't judge a rubric").scrollIntoViewIfNeeded()
      await captureThemes(page, testInfo, 'loop-older-rubric')
      await reason("can't ask before a fresh session").scrollIntoViewIfNeeded()
      await captureThemes(page, testInfo, 'loop-older-settings')
    })

    await test.step('the CLI refuses the same settings for the same reason', async () => {
      for (const [flags, reason] of [
        [['--rubric-file', rubricFile], "can't judge a rubric. Update Quirky on the host"],
        [['--recovery', 'ask'], "doesn't keep loop checkpoints. Update Quirky on the host"],
        [['--ask-before-reset'], "can't ask before a fresh session. Update Quirky on the host"]
      ] as const) {
        const refused = await runCompiledQuirkyCli(host.userDataDir, [
          'loop',
          'edit',
          loopId,
          ...flags
        ])
        expect(refused.code).not.toBe(0)
        expect(`${refused.stdout}${refused.stderr}`).toContain(reason)
      }
      expect((await readLoop()).config).toEqual(before)
    })

    await test.step('both say once that it can not explain the wait, and only ask what it knows', async () => {
      await host.restartServeProcess()
      await expect(rail.getByText(LOOP_RECOVERY_UNSUPPORTED_TEXT)).toHaveCount(1, {
        timeout: 120_000
      })
      const shown = await runCompiledQuirkyCli(host.userDataDir, ['loop', 'show', loopId])
      expect(shown.stdout.split(LOOP_RECOVERY_UNSUPPORTED_TEXT)).toHaveLength(2)
      expect(shown.stdout).not.toContain('--revision')
      const refused = await runCompiledQuirkyCli(host.userDataDir, [
        'loop',
        'stop',
        loopId,
        '--revision',
        '1'
      ])
      expect(refused.code).not.toBe(0)
      expect(`${refused.stdout}${refused.stderr}`).toContain(olderHostExpectation.reasonText)
      expect((await readLoop()).state).toBe('paused')
      await rail.getByText(LOOP_RECOVERY_UNSUPPORTED_TEXT).scrollIntoViewIfNeeded()
      await captureThemes(page, testInfo, 'loop-older-wait')

      await rail.getByRole('button', { name: 'Stop', exact: true }).click()
      await rail.getByRole('button', { name: 'Now', exact: true }).click()
      await expect.poll(async () => (await readLoop()).state, { timeout: 30_000 }).toBe('stopped')
      expect(unsupportedIn(await readCalls())).toEqual([])
    })
  } finally {
    await client?.dispose()
    await host.dispose()
  }
})
