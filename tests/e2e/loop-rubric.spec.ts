/**
 * A loop whose result a separate model judges: a pass/fail rubric, one with several scores and one
 * for a screenshot from the form, and a pause for a person when repeated judgments disagree, after
 * which the form changes one word of a rubric that came from a file.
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
// one blue pixel; the fake judge reads only the picture the host adds
const PAGE_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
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
        const evidence = rail.getByRole('region', { name: 'Evidence', exact: true })
        await expect(evidence.getByText(`Greeting: ${result}`, { exact: true })).toBeVisible()
        await expect(evidence.getByText(/mandatory_|criterion-1/)).toHaveCount(0)
        await judgment.scrollIntoViewIfNeeded()
        await captureThemes(page, testInfo, `loop-rubric-iteration-${n}`)
        await press(rail.getByRole('button', { name: 'Back', exact: true }), 'Enter')
      }
    })
  })
})

test.describe('a rubric on a Codex loop', () => {
  const agent = createMeasuredLoopAgent(
    [{ 'greeting.txt': PLAIN_TEXT }, { 'greeting.txt': GREETING_TEXT }],
    {},
    {
      codex: true,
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

  test('is judged by the tool-free judge and finishes once it passes', async ({
    quirkyPage: page
  }, testInfo) => {
    test.setTimeout(480_000)
    await waitForSessionReady(page)
    const worktreeId = await waitForActiveWorktree(page)
    await setFakeLoopAgent(page, agent)
    await page.evaluate(() =>
      window.__store?.getState().updateSettingsOrThrow({ defaultTuiAgent: 'codex' })
    )
    const dialog = await openLoopSetup(page, worktreeId)
    await press(dialog.getByRole('radio', { name: 'Adaptive' }), 'Space')
    await enterPrompt(dialog, 'Greet the reader')
    const rubric = dialog.getByRole('region', { name: 'Rubric', exact: true })
    await press(rubric.getByRole('button', { name: 'Add criterion' }), 'Enter')
    const criterion = rubric.getByRole('group', { name: 'Criterion 1' })
    await criterion.getByLabel('What is judged', { exact: true }).fill('Greeting')
    await criterion.getByLabel('What a pass looks like').fill('The file greets the reader.')
    await criterion.getByLabel('What a failure looks like').fill('The file has no greeting.')
    await choose(criterion, 'Judged from', 'A file')
    await criterion.getByLabel('File path in the workspace').fill('greeting.txt')
    await choose(rubric, 'Separate judge', 'Claude — runs without tools')
    await captureThemes(page, testInfo, 'loop-rubric-codex-setup')
    await startLoopFromSetup(page, dialog, worktreeId)
    const rail = await railOnceLoopIs(page, worktreeId, 'completed')
    await expect(rail.getByText('Verified complete').first()).toBeVisible()
    // the judge answers came through the Claude CLI stand-in, not the Codex worker's own CLI
    expect(agent.answered()).toEqual(['rubric', 'rubric'])
    expect(await shownLoop(page, worktreeId)).toMatchObject({
      agent: 'codex',
      state: 'completed',
      iterationsCompleted: 2
    })
  })
})

test.describe('a rubric with several scores', () => {
  const judged = (score: number, rationale: string, quote: string) => ({
    score,
    rationale,
    ...cited(quote)
  })
  const agent = createMeasuredLoopAgent(
    [{ 'greeting.txt': PLAIN_TEXT }, { 'greeting.txt': GREETING_TEXT }],
    {},
    {
      answers: {
        rubric: [
          {
            'criterion-1': judged(0, 'There is no greeting.', PLAIN_TEXT),
            'criterion-2': judged(0, 'Nobody signed it.', PLAIN_TEXT)
          },
          {
            'criterion-1': judged(1, 'It greets, but by no name.', GREETING_TEXT),
            'criterion-2': judged(0, 'Still nobody signed it.', GREETING_TEXT)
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

  test('is built in the form and met by a middle score on one of two criteria', async ({
    quirkyPage: page
  }, testInfo) => {
    test.setTimeout(480_000)
    await waitForSessionReady(page)
    const worktreeId = await waitForActiveWorktree(page)
    await setFakeLoopAgent(page, agent)
    const dialog = await openLoopSetup(page, worktreeId)
    await press(dialog.getByRole('radio', { name: 'Adaptive' }), 'Space')
    await enterPrompt(dialog, 'Greet the reader warmly')
    const rubric = dialog.getByRole('region', { name: 'Rubric', exact: true })

    await test.step('a criterion gets a third score and a lower one that passes', async () => {
      await press(rubric.getByRole('button', { name: 'Add criterion' }), 'Enter')
      const greeting = rubric.getByRole('group', { name: 'Criterion 1' })
      await greeting.getByLabel('What is judged', { exact: true }).fill('Greeting')
      await choose(greeting, 'Judged from', 'A file')
      await greeting.getByLabel('File path in the workspace').fill('greeting.txt')
      await press(greeting.getByRole('button', { name: 'More options' }), 'Enter')
      await press(greeting.getByRole('button', { name: 'Add a score' }), 'Enter')
      await greeting.getByLabel('Score 2, the best').fill('It greets the reader by name.')
      await greeting.getByLabel('Score 1', { exact: true }).fill('It greets the reader.')
      await greeting.getByLabel('Score 0, the worst').fill('It has no greeting.')
      await choose(greeting, 'Passes from', 'Score 1')
      await choose(greeting, 'Weight', 'Counts toward the result')
      await greeting.scrollIntoViewIfNeeded()
      await captureThemes(page, testInfo, 'loop-rubric-scores')
    })

    await test.step('one of two criteria is enough', async () => {
      await press(rubric.getByRole('button', { name: 'Add criterion' }), 'Enter')
      const signature = rubric.getByRole('group', { name: 'Criterion 2' })
      await signature.getByLabel('What is judged', { exact: true }).fill('Signature')
      await signature.getByLabel('What a pass looks like').fill('It ends with a name.')
      await signature.getByLabel('What a failure looks like').fill('It ends without a name.')
      await choose(signature, 'Judged from', 'A file')
      await signature.getByLabel('File path in the workspace').fill('greeting.txt')
      await choose(signature, 'Weight', 'Counts toward the result')
      await choose(rubric, 'How many must pass', 'At least 1')
      await rubric.getByRole('combobox', { name: 'How many must pass' }).scrollIntoViewIfNeeded()
      await captureThemes(page, testInfo, 'loop-rubric-minimum')
    })

    await startLoopFromSetup(page, dialog, worktreeId)
    const rail = await railOnceLoopIs(page, worktreeId, 'completed')
    expect(agent.answered()).toEqual(['rubric', 'rubric'])
    expect(await shownLoop(page, worktreeId)).toMatchObject({ iterationsCompleted: 2 })
    await press(rail.getByRole('button', { name: /^Iteration 2\b/ }), 'Enter')
    const judgment = rail.getByRole('region', { name: 'Rubric judgment', exact: true })
    await expect(judgment.getByText('Pass · score 1')).toBeVisible({ timeout: 30_000 })
    await expect(judgment.getByText('Fail · score 0')).toBeVisible()
    await judgment.scrollIntoViewIfNeeded()
    await captureThemes(page, testInfo, 'loop-rubric-scores-judged')
  })
})

test.describe('a rubric for a screenshot', () => {
  const agent = createMeasuredLoopAgent(
    [{ 'notes.txt': 'The page looks perfect, honestly.' }, { 'page.png': { base64: PAGE_PNG } }],
    {},
    {
      answers: {
        rubric: [
          {
            'criterion-1': {
              score: 1,
              artifact: 'screenshot-1',
              quote: 'a legend under the chart',
              rationale: 'The chart has a legend.'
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

  test('is not met without the picture, and asks a model only once there is one', async ({
    quirkyPage: page
  }, testInfo) => {
    test.setTimeout(480_000)
    await waitForSessionReady(page)
    const worktreeId = await waitForActiveWorktree(page)
    await setFakeLoopAgent(page, agent)
    const dialog = await openLoopSetup(page, worktreeId)
    await press(dialog.getByRole('radio', { name: 'Adaptive' }), 'Space')
    await enterPrompt(dialog, 'Give the chart a legend')
    const rubric = dialog.getByRole('region', { name: 'Rubric', exact: true })
    await press(rubric.getByRole('button', { name: 'Add criterion' }), 'Enter')
    const criterion = rubric.getByRole('group', { name: 'Criterion 1' })
    await criterion.getByLabel('What is judged', { exact: true }).fill('Legend')
    await criterion.getByLabel('What a pass looks like').fill('The chart has a legend.')
    await criterion.getByLabel('What a failure looks like').fill('The chart has no legend.')
    await choose(criterion, 'Judged from', 'A screenshot')
    await criterion.getByLabel('File path in the workspace').fill('page.png')
    await expect(criterion.getByText(/Quirky can't remove secrets from a picture\./)).toBeVisible()
    await criterion.scrollIntoViewIfNeeded()
    await captureThemes(page, testInfo, 'loop-rubric-screenshot-setup')

    await startLoopFromSetup(page, dialog, worktreeId)
    const rail = await railOnceLoopIs(page, worktreeId, 'completed')
    expect(await shownLoop(page, worktreeId)).toMatchObject({ iterationsCompleted: 2 })
    // the first iteration left no picture, so there was nothing to pay a judge for
    expect(agent.answered()).toEqual(['rubric'])

    for (const [n, text] of [
      [1, 'Missing: page.png'],
      [2, 'Based on: page.png']
    ] as const) {
      await press(rail.getByRole('button', { name: new RegExp(`^Iteration ${n}\\b`) }), 'Enter')
      const judgment = rail.getByRole('region', { name: 'Rubric judgment', exact: true })
      await expect(judgment.getByText(text)).toBeVisible({ timeout: 30_000 })
      await judgment.scrollIntoViewIfNeeded()
      await captureThemes(page, testInfo, `loop-rubric-screenshot-${n}`)
      await press(rail.getByRole('button', { name: 'Back', exact: true }), 'Enter')
    }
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
    await expect(rail.getByText(/The judge gave different answers/).first()).toBeVisible()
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

    await test.step('the form changes one word of the file and keeps the rest', async () => {
      await press(rail.getByRole('button', { name: 'Back', exact: true }), 'Enter')
      await press(rail.getByRole('button', { name: 'Edit', exact: true }), 'Enter')
      const criterion = rail.getByRole('group', { name: 'Criterion 1' })
      const name = criterion.getByLabel('What is judged', { exact: true })
      await expect(name).toHaveValue('Greeting')
      await name.fill('Welcome')
      await expect(
        rail.getByRole('checkbox', { name: 'Ask up to three times when the answer is unclear' })
      ).toBeChecked()
      await criterion.scrollIntoViewIfNeeded()
      await captureThemes(page, testInfo, 'loop-rubric-edit')
      await press(rail.getByRole('button', { name: 'Save', exact: true }), 'Enter')
      await expect(name).toBeHidden({ timeout: 30_000 })
      const [criterionBefore] = rubric.rubric.criteria
      const { config } = await shownLoop(page, worktreeId)
      expect(config.adaptive?.objective).toMatchObject({
        signals: [
          {
            probe: {
              rubric: {
                ...rubric,
                rubric: {
                  ...rubric.rubric,
                  revision: 2,
                  criteria: [{ ...criterionBefore, name: 'Welcome' }]
                }
              }
            }
          }
        ]
      })
    })
  })
})
