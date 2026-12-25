/**
 * What an adaptive loop does when progress stalls: the level is chosen with the keyboard, the loop
 * tries one new approach, then pauses and says why. Then the Agents section for a handover, a pause
 * nobody can take over from and an open finding, in both themes.
 *
 * Skipped until the host announces loops.agents.v1 and loops.agent-rotation.v1.
 *
 * Run (CI): dispatch e2e.yml with this spec in test_files.
 */
import { mkdir } from 'node:fs/promises'
import type { Locator, Page, TestInfo } from '@stablyai/playwright-test'
import {
  completeObjective,
  makeAdaptiveLoop,
  makeExplanation
} from '../../src/shared/fork-loops/adaptive-loop.test-fixture'
import {
  LOOPS_AGENTS_RUNTIME_CAPABILITY,
  LOOPS_AGENT_ROTATION_RUNTIME_CAPABILITY
} from '../../src/shared/fork-loops/capability'
import type { LoopAgentPlan } from '../../src/shared/fork-loops/loop-agent-plan'
import type { LoopAgentsReport } from '../../src/shared/fork-loops/loop-agent-report'
import type { LoopSnapshot } from '../../src/shared/fork-loops/loop-types'
import { RUNTIME_CAPABILITIES, type RuntimeCapability } from '../../src/shared/protocol-version'
import { setupAskPane } from './helpers/ask-card-page'
import { createMeasuredLoopAgent } from './helpers/measured-loop-agent'
import { expect, test } from './helpers/quirky-app'
import { installRuntimeCallStubs, type RuntimeCallStubGlobal } from './helpers/runtime-call-stubs'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

const announced: readonly RuntimeCapability[] = RUNTIME_CAPABILITIES
test.skip(
  !announced.includes(LOOPS_AGENTS_RUNTIME_CAPABILITY) ||
    !announced.includes(LOOPS_AGENT_ROTATION_RUNTIME_CAPABILITY),
  'This host does not run agent plans yet'
)

// it finishes every turn and changes nothing, so progress stalls
const agent = createMeasuredLoopAgent([])
test.use({ quirkyAppExtraEnv: { PATH: agent.searchPath } })
test.afterAll(() => agent.remove())

async function captureThemes(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await mkdir(testInfo.outputPath('appearance-screenshots'), { recursive: true })
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate(
      (value) =>
        window.__store?.getState().updateSettingsOrThrow({ theme: value, uiLanguage: 'en' }),
      theme
    )
    const root = expect(page.locator('html'))
    await (theme === 'dark' ? root : root.not).toHaveClass(/\bdark\b/)
    await page.screenshot({
      path: testInfo.outputPath('appearance-screenshots', `${name}-${theme}.png`),
      animations: 'disabled'
    })
  }
}

async function press(control: Locator, key: string): Promise<void> {
  await control.focus()
  await control.press(key)
}

async function chooseLevel(page: Page, dialog: Locator, level: string): Promise<void> {
  await press(dialog.getByRole('combobox', { name: 'Exploration level' }), 'Enter')
  await press(page.getByRole('option', { name: level, exact: true }), 'Enter')
}

test('a stalled loop tries one new approach, then pauses and says why', async ({
  quirkyPage: page
}, testInfo) => {
  test.setTimeout(480_000)
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(
    (command) =>
      window.__store?.getState().updateSettingsOrThrow({
        uiLanguage: 'en',
        defaultTuiAgent: 'claude',
        agentCmdOverrides: { claude: command }
      }),
    agent.command
  )
  await page.evaluate(
    (id) => window.__store?.getState().openLoopSetup({ worktreeId: id }),
    worktreeId
  )
  const dialog = page.getByRole('dialog', { name: 'New loop' })
  const start = dialog.getByRole('button', { name: 'Start loop' })
  await press(dialog.getByRole('radio', { name: 'Adaptive' }), 'Space')
  await dialog.getByRole('textbox', { name: 'Prompt', exact: true }).fill('Fix the parser')
  await dialog.getByLabel('Required checks', { exact: true }).fill('false')
  await press(dialog.getByRole('button', { name: 'Advanced' }), 'Enter')

  await test.step('a level that needs other agents asks for one', async () => {
    await chooseLevel(page, dialog, 'Bring in other agents')
    await expect(dialog.getByRole('alert')).toHaveText('Add at least one other agent.')
    await expect(start).toBeDisabled()
    await captureThemes(page, testInfo, 'loop-agents-setup-problem')
  })

  await test.step('the loop starts with the level and its limit', async () => {
    await chooseLevel(page, dialog, 'Try a new approach')
    await dialog.getByLabel('Most changes of session, approach or agent', { exact: true }).fill('1')
    await captureThemes(page, testInfo, 'loop-agents-setup')
    await press(start, 'Enter')
    await expect(dialog).toBeHidden({ timeout: 60_000 })
  })

  await test.step('it changes the approach once, then pauses', async () => {
    // a new loop opens its tab in the background
    await page.getByRole('button', { name: /^Fix the parser/ }).click()
    const rail = page.getByRole('complementary', { name: 'Loop', exact: true })
    const agents = rail.getByRole('region', { name: 'Agents', exact: true })
    await expect(agents.getByText('1 of 1')).toBeVisible({ timeout: 180_000 })
    await expect(
      agents.getByText('Claude is asked for a new approach, because progress had stalled')
    ).toBeVisible()
    await expect(
      rail.getByText('All allowed changes of session, approach or agent are used.')
    ).toBeVisible({ timeout: 180_000 })
    await press(agents.getByRole('button', { name: 'Changes and findings' }), 'Enter')
    await expect(agents.getByText(/^No improvement ·/)).toBeVisible()
    await captureThemes(page, testInfo, 'loop-agents-paused')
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
