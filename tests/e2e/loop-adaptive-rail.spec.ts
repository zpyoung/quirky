/**
 * The loop rail for each result an adaptive loop can have, in both themes and in the bottom
 * placement, with a partly measured allowance and one iteration's evidence. A Standard loop shows
 * none of it.
 *
 * Run (CI): dispatch e2e.yml with this spec in test_files.
 */
import { mkdir } from 'node:fs/promises'
import {
  completeObjective,
  improveObjective,
  maintainObjective,
  makeAdaptiveLoop,
  makeExplanation,
  makeReading,
  pendingRestore
} from '../../src/shared/fork-loops/adaptive-loop.test-fixture'
import type { IterationDetail } from '../../src/shared/fork-loops/api'
import type { LoopBudgetSummary } from '../../src/shared/fork-loops/loop-budget-report'
import type { LoopSnapshot } from '../../src/shared/fork-loops/loop-types'
import { setupAskPane } from './helpers/ask-card-page'
import { expect, test } from './helpers/quirky-app'
import { installRuntimeCallStubs, type RuntimeCallStubGlobal } from './helpers/runtime-call-stubs'

const partlyMeasured: LoopBudgetSummary = {
  costMicros: {
    spent: 1_200_000,
    held: 500_000,
    limit: 5_000_000,
    remaining: 3_300_000,
    remainingIsUpperBound: true
  },
  activeMs: {
    spent: 120_000,
    held: 0,
    limit: null,
    remaining: null,
    remainingIsUpperBound: false
  },
  externalWaitMs: 0,
  iterations: { used: 4, limit: 10 },
  resets: { used: 0, limit: null },
  concurrency: { used: 0, limit: 1 },
  quality: 'unavailable',
  counts: { reported: 3, estimated: 0, partial: 0, unavailable: 1 },
  assumedMicros: 0,
  enforcement: [{ limit: 'cost', when: 'before-dispatch' }],
  unmeasured: [{ operationId: 'worker-4', kind: 'worker', n: 4, attempt: 0 }]
}

const settled: IterationDetail = {
  n: 4,
  attempt: 0,
  startedAt: 1_000,
  endedAt: 61_000,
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
  outputTail: null,
  adaptive: {
    observations: [
      {
        seq: 1,
        at: 60_000,
        signalId: 'check-1',
        objectiveRevision: 1,
        value: { kind: 'fail', detail: 'exit 1' },
        reliability: 'deterministic'
      }
    ],
    decision: {
      at: 61_000,
      explanation: makeExplanation({
        unmet: [{ kind: 'signal', id: 'check-1', status: 'failed' }]
      })
    },
    recommendation: { rule: 'B6', granted: false, explanation: '', gainPerDollar: null }
  }
}

const cases: { name: string; loop: LoopSnapshot; shows: string[] }[] = [
  {
    name: 'verified',
    loop: makeAdaptiveLoop(completeObjective, makeExplanation({ outcome: 'succeeded' }), {
      state: 'completed'
    }),
    shows: ['Verified complete', 'Pass']
  },
  {
    name: 'result-unknown',
    loop: makeAdaptiveLoop(completeObjective, null, { state: 'completed' }),
    shows: ['Result unknown', 'Not measured']
  },
  {
    name: 'unknown-reading',
    loop: makeAdaptiveLoop(improveObjective, makeExplanation({ progress: 'unknown' })),
    shows: ['Result unknown', 'No reading']
  },
  {
    name: 'best-effort',
    loop: makeAdaptiveLoop(
      improveObjective,
      makeExplanation({
        outcome: 'best-effort',
        baseline: makeReading(180),
        current: makeReading(140),
        best: makeReading(120)
      }),
      { state: 'paused', pauseReason: 'cap-iterations' }
    ),
    shows: [
      'Best effort, target not met',
      '120 ms',
      'Raise the limit to continue, or stop the loop.'
    ]
  },
  {
    name: 'healthy',
    loop: makeAdaptiveLoop(
      maintainObjective,
      makeExplanation({
        outcome: 'waiting',
        current: makeReading(120),
        nextObservationAt: Date.now() + 86_400_000
      })
    ),
    shows: ['Healthy, waiting', '120 ms']
  },
  {
    name: 'partly-measured',
    loop: makeAdaptiveLoop(
      completeObjective,
      makeExplanation(),
      {
        state: 'paused',
        pauseReason: 'cap-cost',
        pauseDetail: 'usage-unmeasured',
        budget: partlyMeasured
      },
      { config: { caps: { maxIterations: 10, maxCostUsd: 5 } } }
    ),
    shows: [
      'at most $3.30 left · $0.50 held for work',
      'Agent work, iteration 4',
      "Say what to count for the usage that wasn't measured, then resume."
    ]
  },
  {
    name: 'cost-cap-spent',
    loop: makeAdaptiveLoop(
      completeObjective,
      makeExplanation(),
      {
        state: 'paused',
        pauseReason: 'cap-cost',
        costUsd: 5,
        budget: {
          ...partlyMeasured,
          costMicros: { ...partlyMeasured.costMicros, spent: 5_000_000, remaining: 0 }
        }
      },
      { config: { caps: { maxIterations: 10, maxCostUsd: 5 } } }
    ),
    shows: ['Raise the limit to continue, or stop the loop.']
  },
  {
    name: 'decision',
    loop: makeAdaptiveLoop(completeObjective, makeExplanation(), {
      state: 'paused',
      pauseReason: 'ask-before-next',
      ownerDecisions: { pending: pendingRestore }
    }),
    shows: [pendingRestore.title, 'Will restore 1 file · Will remove 1 file']
  }
]

test('the rail tells each result apart and never overstates one', async ({
  quirkyPage: page,
  electronApp
}, testInfo) => {
  test.setTimeout(180_000)
  const { paneKey, worktreeId } = await setupAskPane(page)
  await mkdir(testInfo.outputPath('appearance-screenshots'), { recursive: true })
  const rail = page.getByRole('complementary', { name: 'Loop', exact: true })
  const apply = (loop: LoopSnapshot): Promise<void> =>
    page.evaluate((snapshot) => window.__store?.getState().applyLoopSnapshot(snapshot), {
      ...loop,
      worktreeId,
      tab: { tabId: paneKey.split(':')[0], paneKey }
    })

  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate(
      (value) =>
        window.__store?.getState().updateSettingsOrThrow({ theme: value, uiLanguage: 'en' }),
      theme
    )
    for (const { name, loop, shows } of cases) {
      await apply(loop)
      for (const text of shows) {
        await expect(rail.getByText(text, { exact: true }).first()).toBeVisible()
      }
      if (name !== 'verified') {
        await expect(rail.getByText('Verified complete')).toHaveCount(0)
      }
      await page.screenshot({
        path: testInfo.outputPath('appearance-screenshots', `loop-rail-${name}-${theme}.png`)
      })
    }
  }

  await test.step('an unmeasured amount waits for a person and is never a zero', async () => {
    await apply(cases.find(({ name }) => name === 'partly-measured')!.loop)
    const allowance = rail.getByRole('region', { name: 'Allowance' })
    const unmeasured = allowance.getByRole('form', { name: 'Agent work, iteration 4' })
    await expect(unmeasured.getByRole('button', { name: 'Count it' })).toBeDisabled()
    await expect(rail.getByText('$0.00')).toHaveCount(0)
  })

  await test.step('a spent cost cap offers no plain resume, only the way to raise it', async () => {
    await apply(cases.find(({ name }) => name === 'cost-cap-spent')!.loop)
    await expect(rail.getByRole('button', { name: 'Resume' })).toBeDisabled()
    await expect(rail.getByRole('button', { name: 'Edit' })).toBeEnabled()
  })

  await test.step('an iteration shows its evidence, the advice and the action apart', async () => {
    await installRuntimeCallStubs(electronApp)
    await electronApp.evaluate((_electron, detail) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installRuntimeCallStubs set this global just above.
      const stubs = (globalThis as RuntimeCallStubGlobal).__quirkyE2eRuntimeStubs!
      stubs['loops:iterations'] = () => [detail]
    }, settled)
    await apply(
      makeAdaptiveLoop(completeObjective, makeExplanation(), {
        recentIterations: [
          {
            n: 4,
            attempt: 0,
            startedAt: 1_000,
            endedAt: 61_000,
            endReason: 'settled',
            checkPass: null,
            evaluatorVerdict: null,
            added: null,
            removed: null,
            costUsd: null
          }
        ]
      })
    )
    await rail.getByRole('button', { name: 'Iteration 4 · Not yet' }).press('Enter')
    const evidence = rail.getByRole('region', { name: 'Evidence' })
    for (const text of [
      'Parser tests: Fail · exit 1',
      "Don't start another attempt. The last measured attempts used one approach and gained nothing.",
      'Started another iteration',
      'The parser tests still fail.'
    ]) {
      await expect(evidence.getByText(text, { exact: true })).toBeVisible()
    }
    await evidence.scrollIntoViewIfNeeded()
    await page.screenshot({
      path: testInfo.outputPath('appearance-screenshots', 'loop-rail-iteration-evidence.png')
    })
    await rail.getByRole('button', { name: 'Back' }).press('Enter')
    await apply(cases.find(({ name }) => name === 'decision')!.loop)
  })

  await test.step('the bottom rail puts the decision before the goal', async () => {
    await page.setViewportSize({ width: 760, height: 700 })
    await expect(rail).toHaveAttribute('data-placement', 'bottom')
    // the evidence step left the rail scrolled down
    await rail.evaluate((element) => element.scrollTo({ top: 0 }))
    const decision = rail.getByRole('region', { name: 'Decision needed' })
    await expect(decision).toBeInViewport()
    const [first, next] = await Promise.all([
      decision.boundingBox(),
      rail.getByRole('region', { name: 'Goal' }).boundingBox()
    ])
    expect(first!.y).toBeLessThan(next!.y)
    await page.screenshot({
      path: testInfo.outputPath('appearance-screenshots', 'loop-rail-decision-bottom.png')
    })
  })

  await test.step('a Standard loop has no goal, allowance or decision', async () => {
    const standard = makeAdaptiveLoop(completeObjective, null)
    delete standard.config.adaptive
    delete standard.objective
    await apply(standard)
    await expect(rail.getByRole('region', { name: 'Goal' })).toHaveCount(0)
    await expect(rail.getByRole('region', { name: 'Allowance' })).toHaveCount(0)
    await expect(rail.getByRole('region', { name: 'Decision needed' })).toHaveCount(0)
  })
})
