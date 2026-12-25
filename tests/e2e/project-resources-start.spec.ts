import type { FrameLocator, Page, TestInfo } from '@stablyai/playwright-test'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { z } from 'zod'
import type {} from '../../src/preload/api-types'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import {
  approve,
  capturePanel,
  folder,
  openResources,
  press,
  project,
  resources,
  resourcesSession,
  runResources,
  savedIn,
  seedProfile,
  showScope,
  withRepository
} from './helpers/project-resources-profile'
import { expect, test } from './helpers/quirky-app'
import { createRecordingAgents, promptsOf } from './helpers/recording-agent'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

const workstreams = 'quirky.workstreams'
const present = ['project-resources', 'workstreams'].every((name) =>
  existsSync(resolve('plugins', name, 'quirky-plugin.json'))
)
test.skip(!present, 'Requires both first-party plugin packages')

// OpenCode opens in a terminal, so its task is a process here. Claude is the only investigator.
const agents = createRecordingAgents(['opencode', 'claude'])
test.afterAll(() => agents.remove())

const guide = 'Runner guide'
const renamed = 'Runner guide for July'
const releasePlan = 'Release plan'
const STARTED = /^Agent started\./

async function save(page: Page, projectKey: string, label: string) {
  const target = { kind: 'url', url: `https://example.com/${label.length}` }
  expect(
    await runResources(page, 'resources.save', {
      projectKey,
      operationId: `save-${label.replaceAll(' ', '-')}`,
      target,
      label
    })
  ).toMatchObject({ ok: true })
}

const started = async () => (await agents.launches()).length
/** How often each process was given these instructions, oldest process first. */
const timesGiven = async (instructions: string) =>
  (await agents.launches()).map(
    (launch) => promptsOf(launch).filter((prompt) => prompt.includes(instructions)).length
  )

const feedback = (frame: FrameLocator) => frame.locator('#feedback')
const row = (frame: FrameLocator, name: string) =>
  frame.locator('#resources > li').filter({ hasText: name })
const statusOf = (frame: FrameLocator, goal: string, state: string) =>
  frame
    .locator(`li[data-start][data-state="${state}"]`)
    .filter({ hasText: goal })
    .locator('[data-status]')

/** Chooses one resource and what to start with it, and returns the instructions that are shown. */
async function preview(
  frame: FrameLocator,
  { name, target, goal, agent }: { name: string; target: string; goal: string; agent?: string }
): Promise<string> {
  // The form is drawn again when its choices arrive, which would drop a click that comes first.
  await expect(frame.getByRole('button', { name: 'Preview', exact: true })).toBeEnabled({
    timeout: 30_000
  })
  const resource = frame.getByRole('checkbox', { name, exact: true })
  await resource.dispatchEvent('click')
  await expect(resource).toBeChecked()
  const kind = frame.getByRole('radio', { name: target, exact: true })
  await kind.dispatchEvent('click')
  await expect(kind).toBeChecked()
  await frame.getByLabel('Goal', { exact: true }).fill(goal)
  if (agent) {
    await frame.locator('[data-control="agent"]').selectOption(agent)
  }
  return showPreview(frame)
}

async function showPreview(frame: FrameLocator): Promise<string> {
  await press(frame, 'Preview')
  const instructions = frame.getByRole('region', {
    name: /^(Exact instructions|Goal sent to the coordinator\.)/
  })
  await expect(instructions).toBeVisible({ timeout: 30_000 })
  return (await instructions.textContent()) ?? ''
}

/** Goes back to the list, which names what was started from each resource. */
async function backToList(frame: FrameLocator) {
  await press(frame, 'Cancel')
  await expect(frame.locator('#start')).toBeHidden()
}

const workstreamsSchema = z.object({
  active: z.array(
    z.looseObject({
      goal: z.string(),
      tracker: z.unknown(),
      orchestratorSessionId: z.string().nullable()
    })
  )
})
const listWorkstreams = async (page: Page) =>
  workstreamsSchema.parse(
    await page.evaluate((call) => window.api.plugins.invokeCommand(call), {
      pluginKey: workstreams,
      commandId: 'panel.read',
      args: { projectKey: project, view: 'overview', includeArchived: false }
    })
  ).active

async function startTask(page: Page, frame: FrameLocator) {
  const goal = 'Find out why the runners got slower'
  await showScope(frame, folder)
  await press(frame, 'Start work')
  // Only people could use it until now, so it can't be chosen for an agent.
  await expect(frame.getByRole('checkbox', { name: guide, exact: true })).toBeDisabled({
    timeout: 30_000
  })
  await capturePanel(page, frame, 'project-resources-start-chooser')
  await press(frame, `Let agents use ${guide}`)
  await expect(feedback(frame)).toHaveText(/^Agents can use it now/)
  await preview(frame, { name: guide, target: 'Task', goal, agent: 'opencode' })

  const [entry] = await savedIn(page, folder)
  expect(
    await runResources(page, 'resources.rename', {
      projectKey: folder,
      operationId: 'rename-after-preview',
      id: entry?.id,
      expectedRevision: entry?.revision,
      label: renamed
    })
  ).toMatchObject({ ok: true })
  await press(frame, 'Start agent')
  await expect(feedback(frame)).toHaveText(
    'Something changed after you reviewed this. Preview it again.'
  )
  await expect(frame.getByRole('checkbox', { name: renamed, exact: true })).toBeChecked()
  expect(await started()).toBe(0)

  const instructions = await showPreview(frame)
  expect(instructions).toContain(goal)
  expect(instructions).toContain(renamed)
  await expect(frame.locator('[data-effect]')).toHaveText('Starts one agent in Release desk.')
  await capturePanel(page, frame, 'project-resources-start-preview-task')
  expect(await started()).toBe(0)
  const confirm = frame.getByRole('button', { name: 'Start agent', exact: true })
  await confirm.evaluate((button: HTMLElement) => {
    button.click()
    button.click()
  })
  await expect(statusOf(frame, goal, 'applied')).toHaveText(STARTED, { timeout: 90_000 })
  await expect
    .poll(async () => (await agents.launches()).map(promptsOf), { timeout: 30_000 })
    .toEqual([[instructions]])
  expect((await agents.launches()).map(({ agent }) => agent)).toEqual(['opencode'])
  await backToList(frame)
  await expect(row(frame, renamed).locator('[data-started]')).toHaveText(
    'Used in Agent in Release desk'
  )
}

async function startInvestigation(page: Page, frame: FrameLocator) {
  const goal = 'Compare the plan with the last release'
  await showScope(frame, project)
  await press(frame, 'Start work')
  await press(frame, `Let agents use ${releasePlan}`)
  await expect(feedback(frame)).toHaveText(/^Agents can use it now/)
  const instructions = await preview(frame, {
    name: releasePlan,
    target: 'Read-only investigation',
    goal
  })
  await capturePanel(page, frame, 'project-resources-start-preview-investigation')
  await press(frame, 'Start investigation')
  await expect(statusOf(frame, goal, 'applied')).toHaveText(STARTED, { timeout: 90_000 })
  await expect
    .poll(async () => (await agents.launches()).slice(1).map(promptsOf), { timeout: 30_000 })
    .toEqual([[instructions]])
  const launch = (await agents.launches())[1]
  expect(launch?.agent).toBe('claude')
  expect(launch?.args.join(' ')).toContain('--permission-mode plan')
  expect(launch?.args.join(' ')).not.toContain('--dangerously-skip-permissions')
}

async function startLoop(page: Page, frame: FrameLocator, testInfo: TestInfo) {
  const goal = 'Keep the release notes complete'
  const instructions = await preview(frame, { name: releasePlan, target: 'Loop', goal })
  await expect(frame.locator('[data-effect]')).toContainText('Nothing runs until you press')
  await capturePanel(page, frame, 'project-resources-start-preview-loop')
  await press(frame, 'Open in New loop')
  const dialog = page.getByRole('dialog', { name: 'New loop' })
  await expect(dialog.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(goal, {
    timeout: 30_000
  })
  await expect(statusOf(frame, goal, 'opened')).toHaveText('Sent to New loop. Not started.')
  // One iteration is one process, however soon this agent seems to be done.
  await dialog.getByLabel('Maximum iterations', { exact: true }).fill('1')
  const start = dialog.getByRole('button', { name: 'Start loop', exact: true })
  await expect(start).toBeEnabled({ timeout: 30_000 })
  await mkdir(testInfo.outputPath('appearance-screenshots'), { recursive: true })
  await page.screenshot({
    path: testInfo.outputPath('appearance-screenshots', 'project-resources-start-new-loop.png'),
    animations: 'disabled'
  })
  expect(await started()).toBe(2)
  await start.click()
  await expect(dialog).toBeHidden({ timeout: 60_000 })
  await expect(statusOf(frame, goal, 'applied')).toHaveText('Loop started.', { timeout: 90_000 })
  await expect.poll(() => timesGiven(instructions), { timeout: 90_000 }).toEqual([0, 0, 1])
}

async function startWorkstream(page: Page, frame: FrameLocator) {
  const goal = 'Ship the July release'
  const instructions = await preview(frame, { name: releasePlan, target: 'Workstream', goal })
  await expect(frame.getByRole('region', { name: 'Preview', exact: true })).toContainText(
    'This name and the goal sent to the coordinator are visible on paired devices.'
  )
  await capturePanel(page, frame, 'project-resources-start-preview-workstream')
  expect(await listWorkstreams(page)).toEqual([])
  await press(frame, 'Create Workstream')
  await expect(statusOf(frame, goal, 'applied')).toHaveText(
    'Workstream created. Its coordinator started.',
    { timeout: 120_000 }
  )
  const [created, ...others] = await listWorkstreams(page)
  expect(others).toEqual([])
  expect(created).toMatchObject({ goal: instructions, tracker: null })
  expect(created?.orchestratorSessionId).toBeTruthy()
  await expect
    .poll(async () => (await timesGiven(instructions)).filter((times) => times > 0), {
      timeout: 30_000
    })
    .toEqual([1])
}

async function startEachKind(testInfo: TestInfo, base: string, repository: string) {
  const session = resourcesSession(testInfo, {
    PATH: agents.searchPath,
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
      [resources]: [project, folder],
      [workstreams]: [project]
    })
  })
  let running: Awaited<ReturnType<typeof session.launch>> | undefined
  try {
    const { root } = await buildIssuePilot(base, 'workstreams')
    await seedProfile(session.userDataDir, base, repository, [root])
    running = await session.launch()
    const { page } = running
    await waitForSessionReady(page)
    await waitForActiveWorktree(page)
    await page.evaluate(
      (agentCmdOverrides) =>
        window.__store!.getState().updateSettings({
          uiLanguage: 'en',
          defaultTuiAgent: 'claude',
          disabledTuiAgents: [],
          agentCmdOverrides
        }),
      { opencode: agents.commandOf('opencode'), claude: agents.commandOf('claude') }
    )
    await approve(page, [resources, workstreams])
    await save(page, folder, guide)
    await save(page, project, releasePlan)
    const frame = await openResources(page)

    await test.step('a task runs once in a folder, and only as it was reviewed', () =>
      startTask(page, frame))
    await test.step('an investigation starts in Plan mode in a worktree', () =>
      startInvestigation(page, frame))
    await test.step('a loop starts when Start loop is pressed', () =>
      startLoop(page, frame, testInfo))
    await test.step('a Workstream without a tracker starts its coordinator', () =>
      startWorkstream(page, frame))

    await capturePanel(page, frame, 'project-resources-start-history')
    await backToList(frame)
    const used = row(frame, releasePlan)
    await expect(used.locator('[data-started]').getByText(/^Agent in /)).toHaveCount(1)
    await expect(used.locator('[data-started]').getByText(/^Loop in /)).toHaveCount(1)
    await expect(used.locator('[data-links]')).toHaveText('Linked to Ship the July release')
  } finally {
    await session.dispose(running?.app)
  }
}

test('starts a task, an investigation, a loop and a Workstream from saved resources, once each', async () => {
  test.setTimeout(480_000)
  await withRepository((base, repository) => startEachKind(test.info(), base, repository))
})
