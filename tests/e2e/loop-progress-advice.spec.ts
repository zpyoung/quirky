import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import type { IterationDetail } from '../../src/shared/fork-loops/api'
import type { IterationSummary, LoopSnapshot } from '../../src/shared/fork-loops/loop-types'
import { setupAskPane } from './helpers/ask-card-page'
import { expect, test } from './helpers/quirky-app'

const ITERATIONS: IterationSummary[] = [1, 2, 3].map((n) => ({
  n,
  attempt: 0,
  startedAt: n * 60_000,
  endedAt: n * 60_000 + 45_000,
  endReason: 'settled',
  checkPass: null,
  evaluatorVerdict: null,
  added: 4,
  removed: 1,
  costUsd: null
}))

const ADVISED: IterationDetail[] = [
  {
    n: 3,
    attempt: 0,
    startedAt: 180_000,
    endedAt: 225_000,
    endReason: 'settled',
    check: null,
    evaluator: null,
    diff: null,
    treeBefore: null,
    treeAfter: null,
    costUsd: null,
    markers: [],
    protectedPathHits: [],
    checkpointCommit: null,
    outputTail: 'Edited parser.ts',
    handoff: {
      version: 1,
      id: 'advice:3.0',
      start: 'new-attempt',
      policy: {
        requested: 'evidence-only',
        effective: 'evidence-only',
        reason: 'requested',
        revision: 1
      },
      isolation: { session: 'fresh', workspace: 'shared', memory: 'unverified', gaps: [] },
      input: null,
      checkpoint: null,
      parentAttempt: '2.0',
      inputs: [],
      authority: { permissions: [], approvals: [], authors: [] },
      allowance: {
        attempts: { limit: 10, spent: 2 },
        activeMs: { limit: null, spent: null },
        costUsd: { limit: null, spent: null }
      },
      effects: [],
      audit: {
        previousAttempts: ['1.0', '2.0'],
        withheld: [
          { id: 'resource-0', reason: 'policy' },
          { id: 'resource-1', reason: 'deleted' }
        ]
      }
    },
    referee: {
      version: 1,
      policyRevision: 1,
      at: 226_000,
      basis: { subject: 'loop:advice', objective: 'objective:1', attempt: '3.0' },
      mode: 'advise',
      source: 'rules',
      recommendation: {
        version: 1,
        basis: { subject: 'loop:advice', objective: 'objective:1', attempt: '3.0' },
        action: 'reset',
        reason: 'approach_repeated',
        evidence: ['1.0', '2.0', '3.0'],
        confidence: 0.9,
        checkpoint: null,
        wake: null,
        issuedAt: 226_000,
        expiresAt: 826_000
      },
      veto: { reason: 'advisory_only', subject: null },
      effective: null,
      cost: { ms: 0, usd: 0 },
      outcome: null
    }
  }
]

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('Page.captureScreenshot', { format: 'png' })
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const directory = testInfo.outputPath('appearance-screenshots')
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, `${name}.png`), Buffer.from(data, 'base64'))
  } finally {
    await cdp.detach()
  }
}

test('shows what an iteration went without and its progress advice, and lets the loop follow it', async ({
  electronApp,
  quirkyPage: page
}, testInfo) => {
  const { paneKey, worktreeId } = await setupAskPane(page)
  await electronApp.evaluate(({ ipcMain }, iterations) => {
    if (!('_invokeHandlers' in ipcMain) || !(ipcMain._invokeHandlers instanceof Map)) {
      throw new Error('Missing Electron invoke registry')
    }
    const original = ipcMain._invokeHandlers.get('runtime:call')
    if (typeof original !== 'function') {
      throw new Error('Missing runtime:call handler')
    }
    ipcMain.removeHandler('runtime:call')
    ipcMain.handle('runtime:call', (event, args: { method?: string }) =>
      args?.method === 'loops:iterations'
        ? { id: 'advice', ok: true, result: iterations, _meta: { runtimeId: 'fixture' } }
        : original(event, args)
    )
  }, ADVISED)
  await page.evaluate((loop) => window.__store?.getState().applyLoopSnapshot(loop), {
    id: 'advice',
    worktreeId,
    name: 'Fix the parser',
    agent: 'claude',
    preset: 'until-done',
    config: {
      promptSource: { kind: 'repeat', body: 'Fix the parser.' },
      pacing: { kind: 'on-idle' },
      sessionPolicy: 'fresh',
      done: {},
      caps: { maxIterations: 10 },
      noProgress: false,
      checkpointCommits: false,
      askBeforeNext: false,
      resumeAtLimitReset: false,
      referee: { version: 1, mode: 'advise' },
      adaptive: {
        version: 1,
        evidenceScope: 'loop',
        objective: {
          kind: 'complete',
          signals: [
            {
              id: 'tests',
              required: true,
              runWhen: 'every-iteration',
              probe: { kind: 'command', command: 'pnpm test', timeoutSeconds: 60 }
            }
          ]
        }
      }
    },
    state: 'paused',
    tab: { tabId: paneKey.split(':')[0] ?? '', paneKey },
    iterationsCompleted: 3,
    detached: false,
    skippedTicks: 0,
    activeMs: 135_000,
    recentIterations: ITERATIONS
  } satisfies LoopSnapshot)

  const rail = page.getByRole('complementary', { name: 'Loop', exact: true })
  await rail.getByRole('button', { name: 'Iteration 3 · Result unknown', exact: true }).click()
  await expect(
    rail.getByText('Exact copy 1 was left out because this policy passes required copies only.')
  ).toBeVisible()
  const deleted = rail.getByText('Exact copy 2 was left out because it had been deleted.')
  await expect(deleted).toBeVisible()
  await deleted.scrollIntoViewIfNeeded()
  await capture(page, testInfo, 'loop-iteration-exact-copies')
  await expect(
    rail.getByText(
      'Start again in a new session: the same approach keeps ending in the same failure.'
    )
  ).toBeVisible()
  await expect(rail.getByText('Nothing changed: this loop only shows advice.')).toBeVisible()
  await rail.getByText('Progress advice').scrollIntoViewIfNeeded()
  await capture(page, testInfo, 'loop-progress-advice')
  await rail.getByRole('button', { name: 'Back', exact: true }).click()

  await rail.getByRole('button', { name: 'Edit', exact: true }).click()
  await rail.getByRole('button', { name: 'Advanced', exact: true }).click()
  const advice = rail.getByRole('combobox').filter({ hasText: /change nothing|Follow the advice/ })
  await expect(advice).toHaveText('Show advice, change nothing')
  await advice.click()
  await page.getByRole('option', { name: 'Follow the advice', exact: true }).click()
  await expect(advice).toHaveText('Follow the advice')
  await expect(rail.getByRole('button', { name: 'Save', exact: true })).toBeEnabled()
  await rail.getByText('When the approach stops paying off').scrollIntoViewIfNeeded()
  await capture(page, testInfo, 'loop-progress-advice-setting')
})
