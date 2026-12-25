/**
 * A loop whose result a separate model judges: a pass/fail rubric from the form, the judgment of a
 * failing and a passing iteration, and a pause for a person when repeated judgments disagree.
 *
 * Run (CI): dispatch e2e.yml with this spec in test_files.
 */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import type { LoopRubric } from '../../src/shared/fork-loops/loop-rubric'
import type { LoopSnapshot } from '../../src/shared/fork-loops/loop-types'
import { quirkyCliResult } from './helpers/compiled-quirky-cli'
import {
  captureThemes,
  choose,
  enterPrompt,
  openLoopRail,
  openLoopSetup,
  railOnceLoopIs,
  press,
  setFakeLoopAgent,
  shownLoop,
  startLoopFromSetup
} from './helpers/loop-setup-dialog'
import { createMeasuredLoopAgent } from './helpers/measured-loop-agent'
import { expect, test } from './helpers/quirky-app'
import { provideOwnTestRepository } from './helpers/seeded-test-repo'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

const PLAIN_TEXT = 'The parser reads one line at a time.'
const GREETING_TEXT = 'Hello there, dear reader of this file.'
const ASKED_ONCE = /rubric version 1, judge prompt version \d+ · 1 model call · /
const cited = (quote: string) => ({ artifact: 'text-1', quote })

test.describe('a rubric from the form', () => {
  const agent = createMeasuredLoopAgent(
    [{ 'greeting.txt': PLAIN_TEXT }, { 'greeting.txt': GREETING_TEXT }],
    {},
    {
      answers: {
        rubric: [
          {
            'criterion-1': {
              score: 0,
              rationale: 'The text does not address the reader.',
              ...cited(PLAIN_TEXT)
            }
          },
          {
            'criterion-1': {
              score: 1,
              rationale: 'The text opens with a greeting.',
              ...cited(GREETING_TEXT)
            }
          }
        ]
      }
    }
  )
  test.use({
    quirkyAppExtraEnv: { PATH: agent.searchPath },
    seededRepoPath: provideOwnTestRepository
  })
  test.afterAll(() => agent.remove())

  test('sends failing work back and finishes once the judge passes it', async ({
    quirkyPage: page
  }, testInfo) => {
    test.setTimeout(480_000)
    await waitForSessionReady(page)
    const worktreeId = await waitForActiveWorktree(page)
    await setFakeLoopAgent(page, agent)
    const dialog = await openLoopSetup(page, worktreeId)
    await press(dialog.getByRole('radio', { name: 'Adaptive' }), 'Space')
    await enterPrompt(dialog, 'Greet the reader')

    await test.step('a criterion says what passes, what fails and what it is judged from', async () => {
      const rubric = dialog.getByRole('region', { name: 'Rubric', exact: true })
      await press(rubric.getByRole('button', { name: 'Add criterion' }), 'Enter')
      const criterion = rubric.getByRole('group', { name: 'Criterion 1' })
      await criterion.getByLabel('What is judged', { exact: true }).fill('Greeting')
      await expect(dialog.getByRole('button', { name: 'Start loop' })).toBeDisabled()
      await criterion.getByLabel('What a pass looks like').fill('The file greets the reader.')
      await criterion.getByLabel('What a failure looks like').fill('The file has no greeting.')
      await choose(criterion, 'Judged from', 'A file')
      await criterion.getByLabel('File path in the workspace').fill('greeting.txt')
      await captureThemes(page, testInfo, 'loop-rubric-setup')
    })

    await startLoopFromSetup(page, dialog, worktreeId)
    const rail = await railOnceLoopIs(page, worktreeId, 'completed')
    await expect(rail.getByText('Verified complete').first()).toBeVisible()
    expect(agent.answered()).toEqual(['rubric', 'rubric'])
    expect(await shownLoop(page, worktreeId)).toMatchObject({
      state: 'completed',
      iterationsCompleted: 2
    })

    await test.step('each iteration keeps its own judgment', async () => {
      for (const [n, result, rationale] of [
        [1, 'Fail', 'The text does not address the reader.'],
        [2, 'Pass', 'The text opens with a greeting.']
      ] as const) {
        await press(rail.getByRole('button', { name: new RegExp(`^Iteration ${n}\\b`) }), 'Enter')
        const judgment = rail.getByRole('region', { name: 'Rubric judgment', exact: true })
        await expect(judgment.getByText(rationale)).toBeVisible({ timeout: 30_000 })
        await expect(judgment.getByText(result, { exact: true }).first()).toBeVisible()
        await expect(judgment.getByText('Based on: greeting.txt')).toBeVisible()
        await expect(judgment.getByText(ASKED_ONCE)).toBeVisible()
        await judgment.scrollIntoViewIfNeeded()
        await captureThemes(page, testInfo, `loop-rubric-iteration-${n}`)
        await press(rail.getByRole('button', { name: 'Back', exact: true }), 'Enter')
      }
    })
  })
})

test.describe('a rubric judged three times', () => {
  const agent = createMeasuredLoopAgent(
    [{ 'greeting.txt': GREETING_TEXT }],
    {},
    {
      answers: {
        rubric: [
          { greeting: { score: null, rationale: 'It is hard to tell.', ...cited(GREETING_TEXT) } },
          { greeting: { score: 1, rationale: 'It greets the reader.', ...cited(GREETING_TEXT) } },
          { greeting: { score: 0, rationale: 'It greets nobody.', ...cited(GREETING_TEXT) } }
        ]
      }
    }
  )
  test.use({
    quirkyAppExtraEnv: { PATH: agent.searchPath },
    seededRepoPath: provideOwnTestRepository
  })
  test.afterAll(() => agent.remove())

  // the form judges once, so only a rubric file can ask for more opinions
  const rubric: LoopRubric = {
    rubric: {
      version: 1,
      id: 'greeting-rubric',
      revision: 1,
      criteria: [
        {
          id: 'greeting',
          name: 'Greeting',
          role: 'mandatory',
          anchors: [
            { score: 0, observable: 'The file has no greeting.' },
            { score: 1, observable: 'The file greets the reader.' }
          ],
          passAt: 1,
          evidence: ['text']
        }
      ],
      minimumScored: 0
    },
    artifacts: [{ id: 'text-1', kind: 'text', path: 'greeting.txt' }],
    maxSamples: 3,
    pairwise: false
  }

  test('pauses for a person when the answers disagree', async ({
    electronApp,
    quirkyPage: page
  }, testInfo) => {
    test.setTimeout(480_000)
    await waitForSessionReady(page)
    const worktreeId = await waitForActiveWorktree(page)
    await setFakeLoopAgent(page, agent)
    const rubricFile = path.join(agent.directory, 'rubric.json')
    writeFileSync(rubricFile, JSON.stringify(rubric))
    const userDataDir = await electronApp.evaluate(({ app }) => app.getPath('userData'))
    const created = await quirkyCliResult<LoopSnapshot>(userDataDir, [
      'loop',
      'create',
      '--agent',
      'claude',
      '--worktree',
      `id:${worktreeId}`,
      '--name',
      'Greeting loop',
      '--prompt',
      'Greet the reader',
      '--objective',
      'complete',
      '--rubric-file',
      rubricFile,
      '--max-iterations',
      '5'
    ])
    const rail = await openLoopRail(page, worktreeId)
    await expect(rail.getByText('The goal could not be measured').first()).toBeVisible({
      timeout: 240_000
    })
    expect(agent.answered()).toEqual(['rubric', 'rubric', 'rubric'])
    expect(await shownLoop(page, worktreeId)).toMatchObject({
      id: created.id,
      state: 'paused',
      pauseReason: 'measurement-unavailable',
      iterationsCompleted: 1
    })
    await press(rail.getByRole('button', { name: /^Iteration 1\b/ }), 'Enter')
    const judgment = rail.getByRole('region', { name: 'Rubric judgment', exact: true })
    await expect(judgment.getByText('Repeated calls disagreed.')).toBeVisible({ timeout: 30_000 })
    await expect(judgment.getByText('Could not judge').first()).toBeVisible()
    await expect(
      judgment.getByText(/rubric version 1, judge prompt version \d+ · 3 model calls · /)
    ).toBeVisible()
    await judgment.scrollIntoViewIfNeeded()
    await captureThemes(page, testInfo, 'loop-rubric-disagreement')
  })
})
