import type { FrameLocator, Page, TestInfo } from '@stablyai/playwright-test'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import type {} from '../../src/preload/api-types'
import { removeWorktreeViaStore } from './helpers/dead-terminal'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import {
  acceptInput,
  approve,
  capturePanel,
  expectKeyboardOn,
  folder,
  press,
  project,
  resources,
  resourcesSession,
  runResources,
  seedProfile,
  settled,
  withRepository
} from './helpers/project-resources-profile'
import { expect, test } from './helpers/quirky-app'
import { createSeededTestRepo } from './helpers/seeded-test-repo'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

const workstreams = 'quirky.workstreams'
const handbook = 'project:repo:handbook'
const present = ['project-resources', 'workstreams'].every((name) =>
  existsSync(resolve('plugins', name, 'quirky-plugin.json'))
)
test.skip(!present, 'Requires both first-party plugin packages')

/** An empty value leaves the choice of projects to the owner's settings. */
const grantedBy = (scopes: Record<string, string[]> | null) => ({
  QUIRKY_PLUGIN_PROJECT_SCOPES: scopes ? JSON.stringify(scopes) : ''
})

const savedReply = z.object({
  ok: z.literal(true),
  value: z.object({ entry: z.object({ id: z.string(), revision: z.number() }) })
})

async function pin(page: Page, projectKey: string, label: string, target: object) {
  const { entry } = savedReply.parse(
    await runResources(page, 'resources.save', {
      projectKey,
      operationId: randomUUID(),
      target,
      label
    })
  ).value
  expect(
    await runResources(page, 'resources.pin', {
      projectKey,
      operationId: randomUUID(),
      id: entry.id,
      expectedRevision: entry.revision,
      pinned: true
    })
  ).toMatchObject({ ok: true })
}

const linkTo = (name: string) => ({ kind: 'url', url: `https://example.com/${name}` })

const sidebarHome = (page: Page, name: string) =>
  page
    .getByRole('region', { name: 'Plugin resources', exact: true })
    .getByRole('button', { name, exact: true })

/** With no workspace open, a home is a page that covers the sidebar until this is pressed. */
const pageBack = (page: Page) => page.getByRole('button', { name: 'Back', exact: true })

/** The sidebar ignores a press while it reads its rows again, so an early one is repeated. */
async function openHome(page: Page, name: string): Promise<FrameLocator> {
  const frame = page.frameLocator('iframe[title="Project Resources"]:visible')
  if (await pageBack(page).isVisible()) {
    await pageBack(page).click()
  }
  await expect(async () => {
    if (!(await pageBack(page).isVisible())) {
      await sidebarHome(page, name).click({ timeout: 5_000 })
    }
    await expect(frame.locator('h1')).toHaveText('Project home', { timeout: 5_000 })
    await expect(frame.locator('#scope option:checked')).toHaveText(name, { timeout: 5_000 })
  }).toPass({ timeout: 60_000 })
  await settled(frame)
  await expect(frame.locator('#home')).toBeVisible()
  return frame
}

const part = (frame: FrameLocator, name: string) => frame.locator(`[data-part="${name}"]`)
const pinned = (frame: FrameLocator, shelf = 'pins') =>
  part(frame, shelf).locator('[data-pin]').locator('a, strong')

async function writeNextStep(frame: FrameLocator, nextStep: string) {
  await press(frame, 'Edit handoff note')
  await frame.getByLabel('Next step').fill(nextStep)
  await frame.locator('[data-control="save-note"]').dispatchEvent('click')
  await expect(frame.locator('#feedback')).toHaveText('Handoff note saved.')
}

const closeEveryWorkspace = (page: Page) =>
  page.evaluate(() => window.__store!.getState().setActiveWorktree(null))

/** The folder's home, from the first control to a saved note, without a pointer. */
async function arrangeWithKeyboard(page: Page, frame: FrameLocator) {
  const feedback = frame.locator('#feedback')
  const control = (name: string) => frame.getByRole('button', { name, exact: true })
  await acceptInput(page, frame.locator('#refresh'))
  await frame.locator('#refresh').press('Tab')
  await expectKeyboardOn(frame.locator('#go-home'))
  await frame.locator('#go-home').press('Tab')
  await expectKeyboardOn(control('Start work'))
  await control('Start work').press('Tab')
  await expectKeyboardOn(control('Compact'))
  await control('Compact').press('Enter')
  await expect(frame.locator('#home')).toHaveClass(/compact/)
  await control('Compact').press('Tab')
  await expectKeyboardOn(control('Keep pins updated'))
  await control('Keep pins updated').press('Tab')
  await expectKeyboardOn(control('Arrange pins'))
  await control('Arrange pins').press('Enter')

  await control('Move Report up').press('Enter')
  await expect(feedback).toHaveText('Moved.')
  await expect(pinned(frame)).toHaveText(['Report', 'Plan', 'Runbook'])
  await expectKeyboardOn(control('Move Report down'))
  await frame.getByLabel('Where to show Runbook').selectOption('documentation')
  await expect(pinned(frame, 'documentation')).toHaveText(['Runbook'])
  await expect(pinned(frame)).toHaveText(['Report', 'Plan'])

  await control('Edit handoff note').press('Enter')
  const nextStep = frame.getByLabel('Next step')
  await expectKeyboardOn(nextStep)
  await nextStep.fill('Ask for the budget')
  await frame.getByLabel('Last outcome').fill('The report is approved')
  await frame.getByLabel('Last outcome').press('ControlOrMeta+Enter')
  await expect(feedback).toHaveText('Handoff note saved.')
  await expectKeyboardOn(control('Edit handoff note'))

  const sessions = control('Open sessions')
  await sessions.press('Enter')
  await expect(sessions).toHaveAttribute('aria-expanded', 'false')
  await capturePanel(page, frame, 'project-home-folder-keyboard')
}

async function expectFolderHome(frame: FrameLocator) {
  await expect(pinned(frame)).toHaveText(['Report', 'Plan'])
  await expect(pinned(frame, 'documentation')).toHaveText(['Runbook'])
  await expect(frame.locator('#handoff')).toContainText('The report is approved')
  await expect(frame.locator('#handoff')).toContainText('Ask for the budget')
  await expect(frame.locator('#home')).toHaveClass(/compact/)
  await expect(frame.getByRole('button', { name: 'Open sessions', exact: true })).toHaveAttribute(
    'aria-expanded',
    'false'
  )
}

async function expectProjectHome(frame: FrameLocator) {
  await expect(pinned(frame)).toHaveText(['Release checklist', 'Error rate'])
  await expect(frame.locator('#handoff')).toContainText('Tag the release')
  await expect(frame.locator('#home')).not.toHaveClass(/compact/)
}

async function expectHandbookHome(frame: FrameLocator) {
  await expect(pinned(frame)).toHaveText(['Style guide'])
  await expect(frame.locator('#handoff')).toContainText('Clone it again')
}

async function keepScoped(testInfo: TestInfo, base: string, repository: string) {
  const scopes = { [resources]: [project, handbook, folder] }
  const session = resourcesSession(testInfo, grantedBy(scopes))
  let running: Awaited<ReturnType<typeof session.launch>> | undefined
  try {
    const gone = { id: 'handbook', path: join(base, 'handbook'), displayName: 'Handbook' }
    await seedProfile(session.userDataDir, base, repository, [], [gone])
    running = await session.launch()
    let page = running.page
    await waitForSessionReady(page)
    const worktree = await waitForActiveWorktree(page)
    await approve(page, [resources])
    for (const name of ['Plan', 'Report', 'Runbook']) {
      await pin(page, folder, name, linkTo(name))
    }
    for (const name of ['Release checklist', 'Error rate']) {
      await pin(page, project, name, linkTo(name))
    }
    await pin(page, handbook, 'Style guide', linkTo('style'))

    await closeEveryWorkspace(page)
    await arrangeWithKeyboard(page, await openHome(page, 'Release desk'))

    const temporary = await page.evaluate(async (repoId) => {
      const state = window.__store!.getState()
      const { id } = (await state.createWorktree(repoId, 'home-temporary', undefined, 'skip'))
        .worktree
      await state.fetchWorktrees(repoId)
      state.setActiveWorktree(id)
      return id
    }, worktree.split('::')[0]!)
    let frame = await openHome(page, 'Release app')
    await writeNextStep(frame, 'Tag the release')
    await expectProjectHome(frame)
    frame = await openHome(page, 'Handbook')
    await writeNextStep(frame, 'Clone it again')
    await expectHandbookHome(frame)
    await expect(part(frame, 'sessions').locator('[data-state="empty"]')).toBeVisible()
    await capturePanel(page, frame, 'project-home-no-checkout')

    await closeEveryWorkspace(page)
    await removeWorktreeViaStore(page, temporary)
    expect(existsSync(temporary.slice(temporary.indexOf('::') + 2))).toBe(false)
    await expectProjectHome(await openHome(page, 'Release app'))
    await expectFolderHome(await openHome(page, 'Release desk'))

    await session.close(running.app)
    running = undefined
    running = await session.launch()
    page = running.page
    await waitForSessionReady(page)
    await closeEveryWorkspace(page)
    await expectHandbookHome(await openHome(page, 'Handbook'))
    await expectFolderHome(await openHome(page, 'Release desk'))
    await expectProjectHome(await openHome(page, 'Release app'))
    await expect(page.locator('iframe[title="Project Resources"]')).toHaveCount(1)
    await pageBack(page).click()
    await expect(sidebarHome(page, 'Release desk')).toBeVisible()
  } finally {
    await session.dispose(running?.app)
  }
}

const cutover = 'Checkout cutover'
const costs = 'Runner costs'
const question = 'May I delete the old runners?'

const runWorkstreams = (page: Page, commandId: string, args: Record<string, unknown>) =>
  page.evaluate((call) => window.api.plugins.invokeCommand(call), {
    pluginKey: workstreams,
    commandId,
    args: { projectKey: project, ...args }
  })
const act = (page: Page, action: string, payload: Record<string, unknown>) =>
  runWorkstreams(page, 'panel.action', { action, payload })

const activeWorkstreams = async (page: Page) =>
  z
    .object({
      active: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          revision: z.number(),
          status: z.string(),
          orchestratorSessionId: z.string().nullable(),
          members: z.array(z.object({ workspaceId: z.string() })),
          decisions: z.array(z.object({ id: z.string(), state: z.string() }))
        })
      )
    })
    .parse(await runWorkstreams(page, 'panel.read', { view: 'overview' })).active

const named = async (page: Page, name: string) => {
  const found = (await activeWorkstreams(page)).find((workstream) => workstream.name === name)
  if (!found) {
    throw new Error(`${name} is not open`)
  }
  return found
}

const grant = (page: Page, pluginKey: string, projectKeys: string[]) =>
  page.evaluate((input) => window.api.plugins.grantProjects!(input), { pluginKey, projectKeys })

async function firstWorktreeOf(page: Page, repoId: string): Promise<string> {
  const read = () =>
    page.evaluate(async (id) => {
      const state = window.__store!.getState()
      await state.fetchWorktrees(id)
      return window.__store!.getState().worktreesByRepo[id]?.[0]?.id ?? ''
    }, repoId)
  await expect.poll(read, { timeout: 30_000 }).not.toBe('')
  return read()
}

async function createAcrossRepos(page: Page, worktrees: string[]) {
  for (const name of [cutover, costs]) {
    expect(await act(page, 'workstream.create', { name })).toMatchObject({ status: 'created' })
  }
  // Starting a coordinator changes the revision even when it is refused, as it is with no agent here.
  await expect
    .poll(
      async () =>
        (await activeWorkstreams(page)).every(
          ({ status, orchestratorSessionId }) => status !== 'active' || orchestratorSessionId
        ),
      { timeout: 90_000 }
    )
    .toBe(true)
  for (const worktree of worktrees) {
    const { id, revision } = await named(page, cutover)
    expect(
      await act(page, 'member.attach', {
        workstreamId: id,
        expectedRevision: revision,
        workspaceId: `worktree:${worktree}`,
        label: worktree
      })
    ).toMatchObject({ ok: true })
  }
  expect((await named(page, cutover)).members.map(({ workspaceId }) => workspaceId)).toEqual(
    expect.arrayContaining(worktrees.map((worktree) => `worktree:${worktree}`))
  )
}

async function followOwners(testInfo: TestInfo, base: string, repository: string, other: string) {
  const session = resourcesSession(testInfo, grantedBy(null))
  let running: Awaited<ReturnType<typeof session.launch>> | undefined
  try {
    const { root } = await buildIssuePilot(base, 'workstreams')
    const docs = { id: 'docs-site', path: other, displayName: 'Docs site' }
    await seedProfile(session.userDataDir, base, repository, [root], [docs])
    running = await session.launch()
    let page = running.page
    await waitForSessionReady(page)
    const worktree = await waitForActiveWorktree(page)
    await page.evaluate(() =>
      window.__store!.getState().updateSettings({ disabledTuiAgents: ['claude'] })
    )
    await grant(page, resources, [project, folder])
    await grant(page, workstreams, [project])
    await approve(page, [resources, workstreams])
    await pin(page, project, 'Checkout plan', linkTo('checkout'))
    await pin(page, folder, 'Budget', linkTo('budget'))
    await createAcrossRepos(page, [worktree, await firstWorktreeOf(page, docs.id)])

    let frame = await openHome(page, 'Release app')
    await writeNextStep(frame, 'Watch the errors')
    await expect(part(frame, 'workstreams').locator('[data-item]')).toHaveCount(2)
    await expect(part(frame, 'runs').locator('[data-state="unavailable"]')).toBeVisible()
    await capturePanel(page, frame, 'project-home-multi-repo-workstream')
    await press(frame, `Open ${cutover}`)
    const panel = page.frameLocator('iframe[title="Workstreams"]')
    await expect(panel.locator('.ws-detail')).toContainText(`${cutover} (r`, { timeout: 30_000 })

    await session.close(running.app)
    running = undefined
    running = await session.launch()
    page = running.page
    await waitForSessionReady(page)
    await waitForActiveWorktree(page)
    frame = await openHome(page, 'Release desk')
    await expect(pinned(frame)).toHaveText(['Budget'])
    await expect(part(frame, 'workstreams').locator('[data-state="unavailable"]')).toBeVisible()
    frame = await openHome(page, 'Release app')
    await expect(pinned(frame)).toHaveText(['Checkout plan'])
    await expect(frame.locator('#handoff')).toContainText('Watch the errors')
    await expect(part(frame, 'workstreams')).toContainText(cutover)

    await answerWhereItWasAsked(page)
    await loseProviderAndGrant(page)
  } finally {
    await session.dispose(running?.app)
  }
}

/** The home only shows the question. Pressing it twice opens its Workstream once, still unanswered. */
async function answerWhereItWasAsked(page: Page) {
  const { id: workstreamId } = await named(page, costs)
  expect(
    await act(page, 'decision.request', {
      workstreamId,
      question,
      floor: 'irreversible',
      options: [
        { id: 'yes', label: 'Delete them' },
        { id: 'no', label: 'Keep them' }
      ]
    })
  ).toMatchObject({ ok: true })
  let frame = await openHome(page, 'Release app')
  const waiting = () => part(frame, 'decisions').locator('[data-item]')
  await expect(waiting()).toHaveCount(1)
  await expect(waiting()).toContainText(question)
  await capturePanel(page, frame, 'project-home-decision')
  await frame
    .getByRole('button', { name: `Open ${question}`, exact: true })
    .evaluate((opener) =>
      ['first', 'second'].forEach(() => opener.dispatchEvent(new Event('click')))
    )
  const responder = page.frameLocator('iframe[title="Workstreams"]:visible')
  await expect(responder.locator('.ws-detail')).toContainText(`${costs} (r`, { timeout: 30_000 })
  await expect(responder.locator('.ws-detail')).toContainText(question)
  await expect(page.locator('iframe[title="Workstreams"]')).toHaveCount(1)
  const { decisions } = await named(page, costs)
  expect(decisions.map(({ state }) => state)).toEqual(['waiting-on-you'])

  const decisionId = decisions[0]!.id
  expect(
    await act(page, 'decision.answer', { workstreamId, decisionId, optionId: 'no' })
  ).toMatchObject({ ok: true })
  await expect(async () => {
    frame = await openHome(page, 'Release app')
    await expect(part(frame, 'decisions').locator('[data-state="empty"]')).toBeVisible()
  }).toPass({ timeout: 60_000 })
  await expect(waiting()).toHaveCount(0)
}

async function loseProviderAndGrant(page: Page) {
  await page.evaluate((input) => window.api.plugins.setEnabled(input), {
    pluginKey: workstreams,
    enabled: false
  })
  let frame = await openHome(page, 'Release app')
  await expect(part(frame, 'workstreams').locator('[data-state="unavailable"]')).toBeVisible()
  await expect(part(frame, 'workstreams').locator('[data-item]')).toHaveCount(0)
  await expect(pinned(frame)).toHaveText(['Checkout plan'])
  await expect(frame.getByRole('link', { name: 'Checkout plan', exact: true })).toBeVisible()
  await capturePanel(page, frame, 'project-home-provider-off')

  await grant(page, resources, [folder])
  await expect(sidebarHome(page, 'Release app')).toHaveCount(0, { timeout: 30_000 })
  await expect(frame.getByText('Checkout plan')).toHaveCount(0)
  await expect(frame.getByText('Watch the errors')).toHaveCount(0)
  const refused = await runResources(page, 'home.read', { projectKey: project }).catch(String)
  expect(JSON.stringify(refused)).not.toContain('Checkout plan')
  frame = await openHome(page, 'Release desk')
  await expect(frame.locator('#scope option')).toHaveText(['Release desk'])
  await expect(pinned(frame)).toHaveText(['Budget'])
  await capturePanel(page, frame, 'project-home-grant-revoked')

  await grant(page, resources, [project, folder])
  frame = await openHome(page, 'Release app')
  await expect(pinned(frame)).toHaveText(['Checkout plan'])
  await expect(frame.locator('#handoff')).toContainText('Watch the errors')
}

test('keeps pins, order and handoff note with a folder, a project and one without a checkout', async () => {
  test.setTimeout(300_000)
  await withRepository((base, repository) => keepScoped(test.info(), base, repository))
})

test('keeps its pins usable when an owner is off and opens a decision where it was asked', async () => {
  test.setTimeout(420_000)
  await withRepository(async (base, repository) => {
    const other = createSeededTestRepo({ publishPath: false })
    try {
      await followOwners(test.info(), base, repository, other)
    } finally {
      await rm(other, { recursive: true, force: true })
    }
  })
})
