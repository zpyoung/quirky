/**
 * The loop rail for each result an adaptive loop can have, in both themes and in the bottom
 * placement. A Standard loop shows none of it.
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
import type { LoopSnapshot } from '../../src/shared/fork-loops/loop-types'
import { setupAskPane } from './helpers/ask-card-page'
import { expect, test } from './helpers/quirky-app'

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
  quirkyPage: page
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

  await test.step('the bottom rail keeps the decision above everything it scrolls', async () => {
    await page.setViewportSize({ width: 760, height: 700 })
    await expect(rail).toHaveAttribute('data-placement', 'bottom')
    await expect(rail.getByRole('button', { name: 'Keep current work' })).toBeInViewport()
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
