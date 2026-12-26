/**
 * An adaptive loop with a cost limit whose agent starts a pipeline and a Pi-Bolt chat from its own
 * terminal: both count in the loop's allowance, a spent limit starts no next stage, and neither
 * stopping the loop nor a restart charges again or starts a replacement.
 *
 * The agents are scripted and their prices invented. A Pi correction needs Pi-Bolt's own module, so
 * src/main/fork-loops/loop-nested-work.test.ts covers it.
 *
 * Run (CI): dispatch e2e.yml with this spec in test_files.
 */
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import { DefinitionLibrary } from '../../plugins/pipelines/src/library/definition-library'
import { PipelinesDb } from '../../plugins/pipelines/src/store/pipelines-db'
import { getQuirkyProfileDirectory } from '../../src/main/quirky-profiles/profile-storage-paths'
import type { LoopBudgetReport } from '../../src/shared/fork-loops/loop-budget-report'
import { PI_BOLT_AGENT_ID } from '../../src/shared/plugins/pi-bolt-agent-id'
import { DEFAULT_LOCAL_QUIRKY_PROFILE_ID } from '../../src/shared/quirky-profiles'
import { prepareArchiveFolderProfile } from './helpers/archive-folder-profile'
import { quirkyCliResult, runCompiledQuirkyCli } from './helpers/compiled-quirky-cli'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import {
  captureThemes,
  enterPrompt,
  openLoopRail,
  openLoopSetup,
  press,
  setFakeLoopAgent,
  shownLoop,
  startLoopFromSetup
} from './helpers/loop-setup-dialog'
import { createMeasuredLoopAgent } from './helpers/measured-loop-agent'
import { allowAgent } from './helpers/plugin-agent-chat-steps'
import { createPiBoltStandIn } from './helpers/plugin-agent-stub'
import { expect, test } from './helpers/quirky-app'
import { createRestartSession } from './helpers/quirky-restart'
import { waitForSessionReady } from './helpers/store'

const WORKSPACE = 'folder:archive'
const PIPELINES = 'quirky.pipelines'
const PLUGINS = ['quirky.workstreams', PIPELINES]
const PIPELINE = 'two-stages'
const STAGE_COST_USD = 1.25
const CHAT_COST_USD = 0.5
// more than the stage alone costs and less than both together
const COST_LIMIT_USD = 1.5

test.skip(!existsSync(path.resolve('plugins/pi-bolt/quirky-plugin.json')), 'Plugins are absent')

const agent = createMeasuredLoopAgent([{}], {}, { costsUsd: [0.1], stageCostUsd: STAGE_COST_USD })
const piBolt = createPiBoltStandIn({ replyCostUsd: CHAT_COST_USD })
test.afterAll(() => {
  piBolt.dispose()
  agent.remove()
})

const toolReply = z.object({ ok: z.literal(true), value: z.unknown() })
const runList = z.object({ runs: z.array(z.object({ runId: z.string(), status: z.string() })) })

/** Two stages in terminals, each approved by the owner. */
function saveTwoStagePipeline(directory: string): void {
  const profile = getQuirkyProfileDirectory(DEFAULT_LOCAL_QUIRKY_PROFILE_ID, directory)
  const db = new PipelinesDb(path.join(profile, 'plugin-data', PIPELINES))
  try {
    const library = new DefinitionLibrary(db)
    library.create(WORKSPACE, {
      id: PIPELINE,
      name: 'Two stages',
      starter: 'blank',
      actor: 'owner'
    })
    const saved = library.get(WORKSPACE, PIPELINE)
    const work = saved?.definition?.stages[0]
    if (!saved?.definition || !work) {
      throw new Error('The blank pipeline has no stage')
    }
    library.saveDefinition(WORKSPACE, {
      definition: {
        ...saved.definition,
        stages: [
          { ...work, interactive: true },
          { ...work, id: 'polish', name: 'Polish', interactive: true }
        ]
      },
      expectedRevision: saved.revision,
      actor: 'owner'
    })
  } finally {
    db.db.close()
  }
}

async function allowPlugins(page: Page): Promise<void> {
  await page.evaluate(async (keys) => {
    for (const pluginKey of keys) {
      const plugin = (await window.api.plugins.list()).find((row) => row.pluginKey === pluginKey)
      if (!plugin?.consentFingerprint) {
        throw new Error(`Missing ${pluginKey}`)
      }
      await window.api.plugins.consent({
        pluginKey,
        reviewedFingerprint: plugin.consentFingerprint,
        decision: 'approve'
      })
    }
  }, PLUGINS)
  await expect(() => allowAgent(page, piBolt)).toPass({ timeout: 60_000 })
}

const pipelineCommand = (name: string, input: Record<string, unknown>): string[] => [
  'plugin',
  'call',
  PIPELINES,
  name,
  '--project',
  WORKSPACE,
  '--input',
  JSON.stringify(input),
  '--json'
]

/** The work of each agent that the loop pays for, by how it was started. */
function nestedCosts(report: LoopBudgetReport) {
  return report.operations
    .filter(({ kind }) => kind === 'nested-run')
    .map(({ operationId, costMicros }) => ({
      startedAs: report.nestedWork?.agents[operationId]?.startedAs,
      costMicros
    }))
    .sort((a, b) => String(a.startedAs).localeCompare(String(b.startedAs)))
}

const BOTH_CHARGED_ONCE = [
  { startedAs: 'chat', costMicros: CHAT_COST_USD * 1e6 },
  { startedAs: 'pipeline-stage', costMicros: STAGE_COST_USD * 1e6 }
]

test("a pipeline and a chat that a loop's agent starts count in the loop's allowance", async (// oxlint-disable-next-line no-empty-pattern -- Playwright's second fixture arg is testInfo; the first must be an object destructure to opt out of the default fixture set.
{}, testInfo) => {
  test.setTimeout(600_000)
  const session = createRestartSession(testInfo, {
    PATH: [piBolt.binDir, agent.searchPath].join(path.delimiter),
    PI_CODING_AGENT_DIR: piBolt.agentDir,
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify(
      Object.fromEntries(PLUGINS.map((key) => [key, [WORKSPACE]]))
    )
  })
  const { userDataDir } = session
  const budget = (loopId: string) =>
    quirkyCliResult<LoopBudgetReport>(userDataDir, ['loop', 'budget', loopId])
  const pipelineTool = async (name: string, input: Record<string, unknown> = {}) => {
    const run = await runCompiledQuirkyCli(userDataDir, pipelineCommand(name, input))
    expect(run.stdout, run.stderr).not.toBe('')
    return toolReply.parse(JSON.parse(run.stdout)).value
  }
  let app: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
  try {
    await prepareArchiveFolderProfile(
      userDataDir,
      async (base) => [
        (await buildIssuePilot(base, 'workstreams')).root,
        (await buildIssuePilot(base, 'pipelines')).root,
        piBolt.pluginDir
      ],
      { disabledTuiAgents: [] }
    )
    saveTwoStagePipeline(userDataDir)
    agent.setCommands(userDataDir, [
      pipelineCommand('one_off_start', {
        operationId: randomUUID(),
        workspaceId: WORKSPACE,
        pipelineId: PIPELINE,
        goal: 'Sort the archive'
      }),
      ['agent', 'launch', '--agent', 'chat', '--prompt', 'Read the archive', '--json']
    ])
    const first = await session.launch()
    app = first.app
    let { page } = first
    await waitForSessionReady(page)
    await setFakeLoopAgent(page, agent)
    await allowPlugins(page)
    await page.evaluate(async (engine) => {
      // a cost limit needs a cost, and Quirky reads Claude's usage only once a person allows it
      await window.api.claudeUsage.setEnabled({ enabled: true })
      await window.__store?.getState().updateSettingsOrThrow({ newChatEngine: { agent: engine } })
      window.__store?.getState().setActiveFolderWorkspace('archive')
    }, PI_BOLT_AGENT_ID)

    const dialog = await openLoopSetup(page, WORKSPACE)
    await press(dialog.getByRole('radio', { name: 'Adaptive' }), 'Space')
    await enterPrompt(dialog, 'Sort the archive')
    await dialog.getByLabel('Required checks', { exact: true }).fill('test -s sorted.txt')
    await press(dialog.getByRole('button', { name: 'Advanced' }), 'Enter')
    await dialog.getByLabel('Maximum cost (USD)', { exact: true }).fill(String(COST_LIMIT_USD))
    let rail = await startLoopFromSetup(page, dialog, WORKSPACE)
    const { id: loopId } = await shownLoop(page, WORKSPACE)

    await test.step('both agents start, and the loop waits for the one at work', async () => {
      await expect.poll(() => agent.commandResults().length, { timeout: 240_000 }).toBe(2)
      expect(agent.commandResults()).toEqual([
        expect.objectContaining({ code: 0 }),
        expect.objectContaining({ code: 0 })
      ])
      await expect
        .poll(async () => nestedCosts(await budget(loopId)), { timeout: 120_000 })
        .toEqual(BOTH_CHARGED_ONCE)
      // the chat's cost is there a moment before its turn is over
      await expect
        .poll(async () => (await budget(loopId)).nestedWork, { timeout: 30_000 })
        .toMatchObject({ working: 1, unverified: 0 })
      await expect
        .poll(() => shownLoop(page, WORKSPACE), { timeout: 60_000 })
        .toMatchObject({ state: 'running', iterationsCompleted: 1 })
    })

    await test.step('the allowance names them, in the app and in the terminal', async () => {
      const allowance = rail.getByRole('region', { name: 'Allowance', exact: true })
      await expect(
        allowance.getByText(
          '1 agent this loop started is still working. Its cost so far is a minimum.'
        )
      ).toBeVisible({ timeout: 30_000 })
      await press(allowance.getByRole('button', { name: 'Spending history' }), 'Enter')
      await expect(allowance.getByText('Pipeline stage, Claude', { exact: true })).toBeVisible({
        timeout: 30_000
      })
      const chat = allowance.getByText('Pi-Bolt chat', { exact: true })
      await expect(chat).toBeVisible()
      await chat.scrollIntoViewIfNeeded()
      await captureThemes(page, testInfo, 'loop-nested-work-allowance')
      const text = (await runCompiledQuirkyCli(userDataDir, ['loop', 'budget', loopId])).stdout
      expect(text).toContain('1 agent this loop started is still working.')
      expect(text).toContain('pipeline stage: Claude')
      expect(text).toContain('chat: pi-bolt')
    })

    await test.step("an approved stage doesn't start the next one once the limit is spent", async () => {
      const launch = /"launch":"([^"]+)"/.exec(agent.stagePrompts()[0] ?? '')?.[1]
      const { runs } = runList.parse(await pipelineTool('runs_list'))
      expect(runs).toHaveLength(1)
      await expect(() =>
        pipelineTool('stage_advance', { runId: runs[0]?.runId, stageId: 'work', launch })
      ).toPass({ timeout: 90_000 })
      await page.locator('[data-rail-tool="needs-you"]').click()
      const card = page
        .getByTestId('needs-you-panel')
        .locator('[data-needs-you-row]')
        .filter({ hasText: 'is waiting for your approval' })
      await expect(card).toHaveCount(1, { timeout: 90_000 })
      await card.getByRole('button', { name: 'Approve', exact: true }).click()
      // Workstreams takes the answer on its 60 s tick
      await expect
        .poll(async () => (await budget(loopId)).events.map(({ detail }) => detail), {
          timeout: 180_000
        })
        .toContainEqual(expect.stringContaining('refused another agent'))
      expect(agent.stagePrompts()).toHaveLength(1)
      expect((await budget(loopId)).summary.iterations.used).toBe(1)
      rail = await openLoopRail(page, WORKSPACE)
      const allowance = rail.getByRole('region', { name: 'Allowance', exact: true })
      const history = allowance.getByRole('button', { name: 'Spending history' })
      if ((await history.getAttribute('aria-expanded')) !== 'true') {
        await press(history, 'Enter')
      }
      // the first stage is closed before the next is asked for, and the loop may pause in between
      const refusal = allowance
        .getByRole('list', { name: 'Limit changes' })
        .getByText(/^Refused: Work in another agent · (Cost cap reached|This loop is paused\.) \(/)
        .first()
      await expect(refusal).toBeVisible({ timeout: 30_000 })
      // every cost is known in the end, so nobody may be asked for one
      await expect
        .poll(() => shownLoop(page, WORKSPACE), { timeout: 90_000 })
        .toMatchObject({ state: 'paused', pauseReason: 'cap-cost' })
      await refusal.scrollIntoViewIfNeeded()
      await captureThemes(page, testInfo, 'loop-nested-work-refused')
    })

    await test.step('stopping the loop leaves nothing at work and keeps what was spent', async () => {
      await quirkyCliResult(userDataDir, ['loop', 'stop', loopId, '--now'])
      await expect
        .poll(async () => (await budget(loopId)).nestedWork, { timeout: 60_000 })
        .toMatchObject({ working: 0, unverified: 0 })
      expect(nestedCosts(await budget(loopId))).toEqual(BOTH_CHARGED_ONCE)
    })

    await test.step('a restart charges nothing again and starts no replacement', async () => {
      const before = (await budget(loopId)).summary.costMicros
      const chats = piBolt.prompts().length
      if (app) {
        await session.close(app)
        app = undefined
      }
      const second = await session.launch()
      app = second.app
      page = second.page
      await waitForSessionReady(page)
      // longer than the tick on which Pipelines asks for a stage's agent again
      await page.waitForTimeout(75_000)
      const after = await budget(loopId)
      expect(nestedCosts(after)).toEqual(BOTH_CHARGED_ONCE)
      expect(after.summary.costMicros).toEqual(before)
      expect(agent.stagePrompts()).toHaveLength(1)
      expect(piBolt.prompts()).toHaveLength(chats)
    })
  } finally {
    await session.dispose(app)
  }
})
