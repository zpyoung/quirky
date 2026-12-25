/**
 * What an adaptive loop does when progress stalls: the level is chosen with the keyboard, the loop
 * tries one new approach, then pauses and says why, or hands over to a second CLI. Two CLIs take
 * turns, and a critic's finding holds the work back until it is fixed. Then the Agents section for a
 * handover, a pause nobody can take over from and an open finding, in both themes.
 *
 * Run (CI): dispatch e2e.yml with this spec in test_files.
 */
import type { Locator, Page } from '@stablyai/playwright-test'
import {
  completeObjective,
  makeAdaptiveLoop,
  makeExplanation
} from '../../src/shared/fork-loops/adaptive-loop.test-fixture'
import type { LoopAgentPlan } from '../../src/shared/fork-loops/loop-agent-plan'
import type { LoopAgentsReport } from '../../src/shared/fork-loops/loop-agent-report'
import type { LoopSnapshot } from '../../src/shared/fork-loops/loop-types'
import { setupAskPane } from './helpers/ask-card-page'
import {
  captureThemes,
  choose,
  enterPrompt,
  openLoopSetup,
  press,
  railOnceLoopIs,
  setFakeLoopAgent,
  shownLoop,
  startLoopFromSetup
} from './helpers/loop-setup-dialog'
import { createMeasuredLoopAgent } from './helpers/measured-loop-agent'
import { expect, test } from './helpers/quirky-app'
import { installRuntimeCallStubs, type RuntimeCallStubGlobal } from './helpers/runtime-call-stubs'
import { provideOwnTestRepository } from './helpers/seeded-test-repo'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

async function openAdaptiveSetup(
  page: Page,
  worktreeId: string,
  { prompt, check }: { prompt: string; check: string }
): Promise<Locator> {
  const dialog = await openLoopSetup(page, worktreeId)
  await press(dialog.getByRole('radio', { name: 'Adaptive' }), 'Space')
  await enterPrompt(dialog, prompt)
  await dialog.getByLabel('Required checks', { exact: true }).fill(check)
  await press(dialog.getByRole('button', { name: 'Advanced' }), 'Enter')
  return dialog
}

/** Adds Codex to the agents a loop may use. */
async function addCodex(page: Page, dialog: Locator): Promise<void> {
  const pool = dialog.getByRole('region', { name: 'Other agents this loop may use' })
  await press(pool.getByRole('button', { name: 'Add agent' }), 'Enter')
  await pool.getByRole('button', { name: 'Agent 1', exact: true }).click()
  const picker = page.locator('[data-agent-launch-picker]')
  await picker.getByRole('button', { name: 'Codex', exact: true }).click()
  await picker.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(pool.getByRole('button', { name: 'Remove Codex' })).toBeVisible()
}

/** Reads in the rail which agent did iteration `n`. */
async function expectAgentOfIteration(rail: Locator, n: number, agent: string): Promise<void> {
  await press(rail.getByRole('button', { name: new RegExp(`^Iteration ${n}\\b`) }), 'Enter')
  const iteration = rail.getByRole('region', { name: `Iteration ${n}`, exact: true })
  await expect(iteration.getByText(new RegExp(`^${agent} · `))).toBeVisible({ timeout: 30_000 })
  await press(iteration.getByRole('button', { name: 'Back', exact: true }), 'Enter')
}

test.describe('an agent that gets nowhere', () => {
  // it finishes every turn and changes nothing, so progress stalls
  const agent = createMeasuredLoopAgent([])
  test.use({
    quirkyAppExtraEnv: { PATH: agent.searchPath },
    seededRepoPath: provideOwnTestRepository
  })
  test.afterAll(() => agent.remove())

  test('a stalled loop tries one new approach, then pauses and says why', async ({
    quirkyPage: page
  }, testInfo) => {
    test.setTimeout(480_000)
    await waitForSessionReady(page)
    const worktreeId = await waitForActiveWorktree(page)
    await setFakeLoopAgent(page, agent)
    const dialog = await openAdaptiveSetup(page, worktreeId, {
      prompt: 'Fix the parser',
      check: 'false'
    })
    const start = dialog.getByRole('button', { name: 'Start loop' })

    await test.step('a level that needs other agents asks for one', async () => {
      await choose(dialog, 'Exploration level', 'Bring in other agents')
      await expect(dialog.getByRole('alert')).toHaveText('Add at least one other agent.')
      await expect(start).toBeDisabled()
      await captureThemes(page, testInfo, 'loop-agents-setup-problem')
    })

    await test.step('the level has a limit of its own', async () => {
      await choose(dialog, 'Exploration level', 'Try a new approach')
      await dialog
        .getByLabel('Most changes of session, approach or agent', { exact: true })
        .fill('1')
      await captureThemes(page, testInfo, 'loop-agents-setup')
    })

    await test.step('the started loop changes the approach once, then pauses', async () => {
      await startLoopFromSetup(page, dialog, worktreeId)
      const rail = await railOnceLoopIs(page, worktreeId, 'paused')
      const agents = rail.getByRole('region', { name: 'Agents', exact: true })
      await expect(agents.getByText('1 of 1')).toBeVisible()
      await expect(
        agents.getByText('Claude is asked for a new approach, because progress had stalled')
      ).toBeVisible()
      await expect(
        rail.getByText('All allowed changes of session, approach or agent are used.')
      ).toBeVisible()
      await press(agents.getByRole('button', { name: 'Changes and findings' }), 'Enter')
      const change = agents.getByText(/^No improvement ·/)
      await expect(change).toBeVisible()
      await change.scrollIntoViewIfNeeded()
      await captureThemes(page, testInfo, 'loop-agents-paused')
    })
  })
})

test.describe('two agents that take turns', () => {
  const agent = createMeasuredLoopAgent(
    [{ 'step.txt': '1' }, { 'step.txt': '2' }, { 'step.txt': '3' }],
    {},
    { codex: true }
  )
  test.use({
    quirkyAppExtraEnv: { PATH: agent.searchPath },
    seededRepoPath: provideOwnTestRepository
  })
  test.afterAll(() => agent.remove())

  test('change after every iteration, and each iteration names its agent', async ({
    quirkyPage: page
  }, testInfo) => {
    test.setTimeout(600_000)
    await waitForSessionReady(page)
    const worktreeId = await waitForActiveWorktree(page)
    await setFakeLoopAgent(page, agent)
    const dialog = await openAdaptiveSetup(page, worktreeId, {
      prompt: 'Take three steps',
      check: 'test "$(cat step.txt)" = 3'
    })
    await addCodex(page, dialog)
    await dialog.getByLabel('Iterations before the agent changes', { exact: true }).fill('1')
    await captureThemes(page, testInfo, 'loop-agents-rotation-setup')

    await startLoopFromSetup(page, dialog, worktreeId)
    const rail = await railOnceLoopIs(page, worktreeId, 'completed')
    const agents = rail.getByRole('region', { name: 'Agents', exact: true })
    await expect(agents.getByText('2 of 4')).toBeVisible()
    await expect(
      agents.getByText('Codex hands over to Claude, because its turn had come', { exact: true })
    ).toBeVisible()
    await press(agents.getByRole('button', { name: 'Changes and findings' }), 'Enter')
    for (const change of [
      'After iteration 1: Claude hands over to Codex, because its turn had come',
      'After iteration 2: Codex hands over to Claude, because its turn had come'
    ]) {
      await expect(agents.getByText(change, { exact: true })).toBeVisible({ timeout: 30_000 })
    }
    await agents.getByText(/^After iteration 1:/).scrollIntoViewIfNeeded()
    await captureThemes(page, testInfo, 'loop-agents-rotation')
    await expectAgentOfIteration(rail, 1, 'Claude')
    await expectAgentOfIteration(rail, 2, 'Codex')
    await expectAgentOfIteration(rail, 3, 'Claude')
  })
})

test.describe('a second agent that can do what the first could not', () => {
  const agent = createMeasuredLoopAgent(
    [],
    {},
    { codex: Array.from({ length: 10 }, () => ({ 'result.txt': 'done' })) }
  )
  test.use({
    quirkyAppExtraEnv: { PATH: agent.searchPath },
    seededRepoPath: provideOwnTestRepository
  })
  test.afterAll(() => agent.remove())

  test('takes over once a new approach did not help, and finishes the work', async ({
    quirkyPage: page
  }, testInfo) => {
    test.setTimeout(600_000)
    await waitForSessionReady(page)
    const worktreeId = await waitForActiveWorktree(page)
    await setFakeLoopAgent(page, agent)
    const dialog = await openAdaptiveSetup(page, worktreeId, {
      prompt: 'Write the result',
      check: 'test "$(cat result.txt)" = done'
    })
    await choose(dialog, 'Exploration level', 'Bring in other agents')
    await addCodex(page, dialog)

    await startLoopFromSetup(page, dialog, worktreeId)
    const rail = await railOnceLoopIs(page, worktreeId, 'completed')
    const agents = rail.getByRole('region', { name: 'Agents', exact: true })
    await expect(agents.getByText(/^Codex · .* · since iteration \d+$/)).toBeVisible()
    await expect(
      agents.getByText('Claude hands over to Codex, because progress had stalled', { exact: true })
    ).toBeVisible()
    await press(agents.getByRole('button', { name: 'Changes and findings' }), 'Enter')
    for (const change of [
      /^After iteration \d+: Claude is asked for a new approach, because progress had stalled$/,
      /^After iteration \d+: Claude hands over to Codex, because progress had stalled$/
    ]) {
      await expect(agents.getByText(change)).toBeVisible({ timeout: 30_000 })
    }
    await agents.getByText(/^After iteration \d+: Claude is asked/).scrollIntoViewIfNeeded()
    await captureThemes(page, testInfo, 'loop-agents-stall-handover')
    const { iterationsCompleted } = await shownLoop(page, worktreeId)
    await expectAgentOfIteration(rail, iterationsCompleted, 'Codex')
    await expectAgentOfIteration(rail, iterationsCompleted - 1, 'Claude')
  })
})

test.describe('a critic', () => {
  const DEFECT = 'The parser drops every trailing comma.'
  const CORRECTION = 'The parser keeps every trailing comma.'
  const agent = createMeasuredLoopAgent(
    [{ 'parser.txt': DEFECT }, { 'parser.txt': CORRECTION }],
    {},
    {
      answers: {
        critic: [
          {
            objections: [
              {
                claim: 'Trailing commas are lost.',
                requirement: 'Keep every trailing comma',
                artifact: 'diff',
                quote: DEFECT
              }
            ]
          },
          { objections: [], fixed: { artifact: 'diff', quote: CORRECTION } }
        ]
      }
    }
  )
  test.use({
    quirkyAppExtraEnv: { PATH: agent.searchPath },
    seededRepoPath: provideOwnTestRepository
  })
  test.afterAll(() => agent.remove())

  test('holds back work whose checks pass until the defect is fixed', async ({
    quirkyPage: page
  }, testInfo) => {
    test.setTimeout(600_000)
    await waitForSessionReady(page)
    const worktreeId = await waitForActiveWorktree(page)
    await setFakeLoopAgent(page, agent)
    const dialog = await openAdaptiveSetup(page, worktreeId, {
      prompt: 'Keep every trailing comma',
      check: 'test -s parser.txt'
    })
    await press(dialog.getByRole('switch', { name: 'Independent critic' }), 'Space')
    await choose(dialog, 'Claude model', 'Opus')
    await expect(dialog.getByRole('checkbox', { name: 'The changes' })).toBeChecked()
    await press(dialog.getByRole('checkbox', { name: 'Ask before each new iteration' }), 'Space')
    await captureThemes(page, testInfo, 'loop-critic-setup')
    await startLoopFromSetup(page, dialog, worktreeId)

    await test.step('the finding stays open although the checks pass', async () => {
      const rail = await railOnceLoopIs(page, worktreeId, 'paused')
      const agents = rail.getByRole('region', { name: 'Agents', exact: true })
      await expect(
        agents.getByText(
          'The critic has 1 open finding. The loop finishes only without open findings.'
        )
      ).toBeVisible()
      await press(agents.getByRole('button', { name: 'Changes and findings' }), 'Enter')
      await expect(agents.getByText('Trailing commas are lost.')).toBeVisible({ timeout: 30_000 })
      await expect(
        agents.getByText('Review 1, iteration 1: Sent back', { exact: true })
      ).toBeVisible()
      await agents.getByText('Trailing commas are lost.').scrollIntoViewIfNeeded()
      await captureThemes(page, testInfo, 'loop-critic-open-finding')
      await press(rail.getByRole('button', { name: 'Resume', exact: true }), 'Enter')
    })

    await test.step('the next iteration fixes it, and the loop finishes', async () => {
      const rail = await railOnceLoopIs(page, worktreeId, 'completed')
      await expect(rail.getByText('Verified complete').first()).toBeVisible()
      const agents = rail.getByRole('region', { name: 'Agents', exact: true })
      await press(agents.getByRole('button', { name: 'Changes and findings' }), 'Enter')
      await expect(agents.getByText('Fixed, says review 2')).toBeVisible({ timeout: 30_000 })
      await expect(
        agents.getByText('Review 2, iteration 2: Nothing open', { exact: true })
      ).toBeVisible()
      await agents.getByText('Fixed, says review 2').scrollIntoViewIfNeeded()
      await captureThemes(page, testInfo, 'loop-critic-fixed')
      expect(agent.answered()).toEqual(['critic', 'critic'])
      expect(await shownLoop(page, worktreeId)).toMatchObject({ iterationsCompleted: 2 })
    })
  })
})

const plan: LoopAgentPlan = {
  version: 1,
  exploration: 'other-agents',
  pool: [
    { id: 'codex', agent: 'codex' },
    { id: 'gemini', agent: 'gemini' }
  ],
  maxChanges: 4,
  critic: {
    agent: 'claude',
    model: 'opus',
    artifacts: [{ id: 'diff', kind: 'diff' }],
    maxRounds: 3
  }
}

const report: LoopAgentsReport = {
  plan,
  summary: {
    level: 'other-agents',
    builder: { member: 'codex', agent: 'codex', model: null, isMain: false, sinceIteration: 4 },
    changesUsed: 1,
    maxChanges: 4,
    changing: null,
    next: { kind: 'if-stalled', step: 'rotate', to: 'gemini', afterIterations: 2 },
    lastChange: { step: 'rotate', from: 'main', to: 'codex', trigger: 'stalled', at: 2_000 },
    openFindings: 1
  },
  members: [
    {
      id: 'main',
      agent: 'claude',
      model: null,
      effort: null,
      permission: null,
      eligibility: { eligible: true, notes: [] }
    },
    {
      id: 'codex',
      agent: 'codex',
      model: null,
      effort: null,
      permission: null,
      eligibility: { eligible: true, notes: [] }
    },
    {
      id: 'gemini',
      agent: 'gemini',
      model: null,
      effort: null,
      permission: null,
      eligibility: { eligible: false, reasons: ['turned-off'] }
    }
  ],
  sessions: [
    {
      seq: 1,
      member: 'main',
      agent: 'claude',
      model: null,
      effort: null,
      permission: null,
      state: 'released',
      detail: null,
      startedAt: 1_000,
      endedAt: 2_500
    },
    {
      seq: 2,
      member: 'codex',
      agent: 'codex',
      model: null,
      effort: null,
      permission: null,
      state: 'active',
      detail: null,
      startedAt: 2_100,
      endedAt: null
    }
  ],
  changes: [
    {
      seq: 1,
      step: 'rotate',
      from: 'main',
      to: 'codex',
      trigger: { kind: 'stalled', attempts: [{ n: 3, attempt: 0 }], signals: [] },
      skipped: [{ step: 'reset', reason: 'already-tried' }],
      state: 'done',
      detail: null,
      outcome: 'none-yet',
      afterIteration: 3,
      at: 2_000,
      endedAt: 2_600
    }
  ],
  reviews: [],
  findings: [
    {
      id: 'finding-1',
      scope: 'loop',
      objectiveRevision: 1,
      raised: { review: 1, subject: 'digest', n: 4, attempt: 0, builderSession: 2 },
      claim: 'The parser drops trailing commas.',
      requirement: 'Keep every token.',
      artifact: 'diff',
      quote: '-  tokens.push(comma)',
      state: 'open',
      closed: null
    }
  ]
}

test('the rail says who works, what comes next and what the critic found', async ({
  quirkyPage: page,
  electronApp
}, testInfo) => {
  test.setTimeout(180_000)
  const { paneKey, worktreeId } = await setupAskPane(page)
  const rail = page.getByRole('complementary', { name: 'Loop', exact: true })
  const agents = rail.getByRole('region', { name: 'Agents', exact: true })
  const apply = (overrides: Partial<LoopSnapshot>): Promise<void> =>
    page.evaluate((snapshot) => window.__store?.getState().applyLoopSnapshot(snapshot), {
      ...makeAdaptiveLoop(completeObjective, makeExplanation(), overrides, {
        config: { agents: plan }
      }),
      worktreeId,
      tab: { tabId: paneKey.split(':')[0], paneKey }
    })
  await installRuntimeCallStubs(electronApp)
  await electronApp.evaluate((_electron, initial) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installRuntimeCallStubs set this global just above.
    const stubs = (globalThis as RuntimeCallStubGlobal).__quirkyE2eRuntimeStubs!
    let current = initial
    stubs['loops:agents'] = () => current
    stubs['loops:dismissFinding'] = ({ reason }) => {
      current = {
        ...current,
        findings: current.findings.map((finding) => ({
          ...finding,
          state: 'dismissed',
          closed: { by: { person: true, reason: String(reason) }, at: 3_000 }
        }))
      }
      return current
    }
  }, report)

  await test.step('a handover names both agents and what would follow', async () => {
    await apply({ agents: report.summary })
    for (const text of [
      'Codex · default model · since iteration 4',
      'Claude hands over to Codex, because progress had stalled',
      'If the next 2 iterations bring no improvement: Gemini takes over'
    ]) {
      await expect(agents.getByText(text, { exact: true })).toBeVisible()
    }
    await agents.scrollIntoViewIfNeeded()
    await captureThemes(page, testInfo, 'loop-agents-handover')
  })

  await test.step('a finding is dismissed with a reason, by keyboard', async () => {
    await press(agents.getByRole('button', { name: 'Changes and findings' }), 'Enter')
    await expect(agents.getByText('New session: Already tried')).toBeVisible()
    await captureThemes(page, testInfo, 'loop-agents-finding')
    await press(agents.getByRole('button', { name: 'Dismiss', exact: true }), 'Enter')
    await agents.getByLabel('Why this should not hold the work back').fill('Out of scope')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await expect(agents.getByText(/Dismissed: Out of scope$/)).toBeVisible()
  })

  await test.step('a pause nobody can take over from says why', async () => {
    await apply({
      agents: { ...report.summary, next: null, openFindings: 0 },
      state: 'paused',
      pauseReason: 'no-progress',
      pauseDetail: 'no-eligible-agent'
    })
    await expect(
      rail.getByText('None of the other agents can take over. Open Agents to see why.')
    ).toBeVisible()
    await expect(agents.getByText('Turned off in Settings')).toBeVisible()
    await captureThemes(page, testInfo, 'loop-agents-no-agent')
  })
})
