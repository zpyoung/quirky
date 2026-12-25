import type { FrameLocator, Page, TestInfo } from '@stablyai/playwright-test'
import { existsSync } from 'node:fs'
import { cp, mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { profileDataDirectory } from '../../src/main/plugins/plugin-project-scopes'
import { getQuirkyProfileDirectory } from '../../src/main/quirky-profiles/profile-storage-paths'
import type {} from '../../src/preload/api-types'
import { DEFAULT_LOCAL_QUIRKY_PROFILE_ID } from '../../src/shared/quirky-profiles'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import { setDeviceGrants } from './helpers/paired-device-grants'
import { launchPairedElectronClient } from './helpers/paired-electron-client'
import {
  approve,
  capturePanel,
  folder,
  openResources,
  press,
  project,
  resources,
  resourcesSession,
  runFromPalette,
  savedIn,
  seedProfile,
  settled,
  showScope,
  withRepository
} from './helpers/project-resources-profile'
import { expect, test } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

const workstreams = 'quirky.workstreams'
const report = 'Cost report'
const cutover = 'Checkout cutover'
const costs = 'Runner costs'
const grants = {
  QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
    [resources]: [project, folder],
    [workstreams]: [project, folder]
  })
}
const present = ['project-resources', 'workstreams'].every((name) =>
  existsSync(resolve('plugins', name, 'quirky-plugin.json'))
)
test.skip(!present, 'Requires both first-party plugin packages')

const runWorkstreams = (page: Page, commandId: string, args: Record<string, unknown>) =>
  page.evaluate((call) => window.api.plugins.invokeCommand(call), {
    pluginKey: workstreams,
    commandId,
    args
  })

const scopeSchema = z.object({
  id: z.string(),
  revision: z.number(),
  status: z.string(),
  orchestratorSessionId: z.string().nullable(),
  members: z.array(z.unknown()),
  createdResources: z.array(z.unknown())
})

async function listWorkstreams(page: Page) {
  const reply = await runWorkstreams(page, 'panel.read', {
    projectKey: project,
    view: 'overview',
    includeArchived: true
  })
  const { active, archived } = z
    .object({ active: z.array(scopeSchema), archived: z.array(scopeSchema) })
    .parse(reply)
  return [...active, ...archived]
}

/** What each Workstream runs in, and what closing it could remove. */
const scopes = async (page: Page) =>
  Object.fromEntries(
    (await listWorkstreams(page)).map(({ id, members, createdResources }) => [
      id,
      { members, createdResources }
    ])
  )

/** Starting a coordinator changes the revision, so nothing else may change it meanwhile. */
const coordinatorsSettled = (page: Page) =>
  expect
    .poll(
      async () =>
        (await listWorkstreams(page)).every(
          ({ status, orchestratorSessionId }) => status !== 'active' || orchestratorSessionId
        ),
      { timeout: 90_000 }
    )
    .toBe(true)

async function prepare(page: Page) {
  await waitForSessionReady(page)
  const worktree = await waitForActiveWorktree(page)
  await page.evaluate(() =>
    window.__store!.getState().updateSettings({ disabledTuiAgents: ['claude'] })
  )
  await approve(page, [resources, workstreams])
  return worktree
}

async function createWorkstream(page: Page, name: string, projectKey = project) {
  const reply = await runWorkstreams(page, 'panel.action', {
    projectKey,
    action: 'workstream.create',
    payload: { name }
  })
  return z
    .object({ status: z.literal('created'), workstream: z.object({ id: z.string() }) })
    .parse(reply).workstream.id
}

async function saveReport(frame: FrameLocator) {
  await frame.getByLabel('Web address').fill('https://example.com/runner-costs')
  await frame.getByLabel('Name (optional)').fill(report)
  await press(frame, 'Save')
  await expect(frame.locator('#feedback')).toHaveText('Saved.')
}

const linkedWork = (frame: FrameLocator) =>
  frame.getByRole('group', { name: 'Linked work', exact: true })

/** Links the report from Project Resources and leaves its links open. */
async function linkReport(frame: FrameLocator, name: string, purpose: string, note: string) {
  await press(frame, `What ${report} is linked to`)
  await press(frame, 'Link to work')
  const links = linkedWork(frame)
  await links.getByRole('combobox').selectOption({ label: name })
  await links.getByLabel('Why it matters for this work').fill(purpose)
  await links.getByLabel('Note for this work (optional)').fill(note)
  await links.getByRole('button', { name: 'Save', exact: true }).dispatchEvent('click')
  await expect(frame.locator('#feedback')).toHaveText('Link saved.')
}

/** Searches the resources of one Workstream, which leaves the search open. */
async function searchWorkstream(frame: FrameLocator, name: string, query: string, found: string) {
  await frame.getByLabel('Where to search').selectOption('workstream')
  await frame.getByLabel('Workstream to search').selectOption({ label: name })
  await frame.locator('#query').fill(query)
  await expect(frame.locator('#feedback')).toHaveText(found)
}

const workstreamsFrame = (page: Page) => page.frameLocator('iframe[title="Workstreams"]')
const section = (frame: FrameLocator) =>
  frame.getByRole('region', { name: 'Resources', exact: true })
const linkedIn = (frame: FrameLocator) =>
  section(frame).getByRole('group', { name: 'Linked', exact: true })

async function openWorkstreams(page: Page) {
  await runFromPalette(page, 'Open Workstreams', `plugin-panel:plugin:${workstreams}/workstreams`)
  const frame = workstreamsFrame(page)
  await expect(frame.locator('#ws-project option')).toHaveCount(2, { timeout: 30_000 })
  await frame.locator('#ws-project').selectOption(project)
  await expect(section(frame)).toBeVisible({ timeout: 30_000 })
  return frame
}

async function showWorkstream(frame: FrameLocator, name: string) {
  const choice = frame.getByRole('button', { name: new RegExp(`^${name}`) }).first()
  await choice.dispatchEvent('click')
  await expect(frame.locator('.ws-detail')).toContainText(`${name} (r`)
}

async function linkBothAndRemoveOne(testInfo: TestInfo, base: string, repository: string) {
  const session = resourcesSession(testInfo, grants)
  let running: Awaited<ReturnType<typeof session.launch>> | undefined
  try {
    const { root } = await buildIssuePilot(base, 'workstreams')
    await seedProfile(session.userDataDir, base, repository, [root])
    running = await session.launch()
    let { page } = running
    const worktree = await prepare(page)

    const first = await createWorkstream(page, cutover)
    await createWorkstream(page, costs)
    await coordinatorsSettled(page)
    const expectedRevision = (await listWorkstreams(page)).find(({ id }) => id === first)?.revision
    expect(
      await runWorkstreams(page, 'panel.action', {
        projectKey: project,
        action: 'member.attach',
        payload: {
          workstreamId: first,
          expectedRevision,
          workspaceId: `worktree:${worktree}`,
          label: 'Release app'
        }
      })
    ).toMatchObject({ ok: true })
    const before = await scopes(page)

    let frame = await openResources(page)
    await showScope(frame, project)
    await saveReport(frame)
    await linkReport(frame, cutover, 'Rollback plan', 'Step four')
    await expect(linkedWork(frame)).toContainText('Step four')
    await capturePanel(page, frame, 'project-resources-linked-work')

    let panel = await openWorkstreams(page)
    await showWorkstream(panel, costs)
    await expect(linkedIn(panel)).toContainText('Nothing is linked yet.')
    await press(panel, 'Link a resource')
    await section(panel)
      .getByLabel('Resource or collection', { exact: true })
      .selectOption({ label: `${report} · Link` })
    await section(panel).getByLabel('Why it matters for this work').fill('July baseline')
    await section(panel).getByLabel('Note for this work (optional)').fill('Page two')
    await press(panel, 'Link')
    await expect(section(panel).getByRole('status')).toHaveText('Linked.')
    await expect(linkedIn(panel)).toContainText('Page two')
    await expect(section(panel)).toContainText('No use by an agent is recorded.')
    await expect(section(panel)).toContainText('No input is recorded as verified.')
    await section(panel).scrollIntoViewIfNeeded()
    await capturePanel(page, panel, 'workstreams-linked-resources')

    frame = await openResources(page)
    await press(frame, 'Refresh')
    await settled(frame)
    await searchWorkstream(frame, costs, 'july baseline', '1 of 1 results')
    await searchWorkstream(frame, cutover, 'july baseline', '0 of 0 results')
    await frame.locator('#query').fill('')

    panel = await openWorkstreams(page)
    await showWorkstream(panel, cutover)
    await expect(linkedIn(panel)).toContainText('Step four')
    await expect(linkedIn(panel)).not.toContainText('Page two')
    await press(panel, 'Safe close preview')
    await press(panel, 'Archive workstream')
    await expect(panel.locator('.ws-detail')).toContainText(`${costs} (r`)
    await panel.getByRole('tab', { name: 'Archive', exact: true }).dispatchEvent('click')
    await press(panel, `Resources: ${cutover}`)
    await expect(linkedIn(panel)).toContainText('Step four')
    await expect(panel.getByRole('button', { name: 'Link a resource', exact: true })).toHaveCount(0)
    await capturePanel(page, panel, 'workstreams-archived-resources')
    await press(panel, 'Reopen')
    await expect(panel.locator('.ws-detail')).toContainText(`${cutover} (r`)
    await expect(linkedIn(panel)).toContainText('Step four')
    expect(await scopes(page)).toEqual(before)

    await press(panel, `Remove link to ${report}`)
    await press(panel, 'Remove link')
    await expect(linkedIn(panel)).toContainText('Nothing is linked yet.')
    expect(await scopes(page)).toEqual(before)
    expect((await savedIn(page, project)).map(({ user }) => user.label)).toEqual([report])

    await session.close(running.app)
    running = undefined
    running = await session.launch()
    page = running.page
    await waitForSessionReady(page)
    await waitForActiveWorktree(page)
    frame = await openResources(page)
    await showScope(frame, project)
    await expect(frame.locator('[data-links]')).toHaveText(`Linked to ${costs}`)
    await searchWorkstream(frame, costs, 'july baseline', '1 of 1 results')
    await expect(frame.locator('#results > li')).toHaveCount(1)
    await expect(frame.locator('#results > li')).toContainText(`Linked to ${costs}`)
    await capturePanel(page, frame, 'project-resources-search-workstream')
    // Nothing is linked to the other Workstream any more, so there is nothing in it to search.
    await expect(frame.getByLabel('Workstream to search').locator('option')).toHaveText([costs])
    await searchWorkstream(frame, costs, 'rollback plan', '0 of 0 results')
    await searchWorkstream(frame, costs, 'july baseline', '1 of 1 results')
    await press(frame, costs)
    panel = workstreamsFrame(page)
    await expect(panel.locator('.ws-detail')).toContainText(`${costs} (r`, { timeout: 30_000 })

    await page.evaluate((input) => window.api.plugins.setEnabled(input), {
      pluginKey: resources,
      enabled: false
    })
    await press(panel, 'Refresh')
    await expect(section(panel)).toContainText('turn on Project Resources')
    await capturePanel(page, panel, 'workstreams-resources-off')
  } finally {
    await session.dispose(running?.app)
  }
}

const pluginData = (userDataDir: string, pluginKey: string) =>
  profileDataDirectory(
    getQuirkyProfileDirectory(DEFAULT_LOCAL_QUIRKY_PROFILE_ID, userDataDir),
    pluginKey
  )

/** A paired device can't create or link work, so the desktop does it before the host starts. */
async function readOnPairedDevice(testInfo: TestInfo, base: string, repository: string) {
  const { root } = await buildIssuePilot(base, 'workstreams')
  const session = resourcesSession(testInfo, grants)
  let author: Awaited<ReturnType<typeof session.launch>> | undefined
  let host: Awaited<ReturnType<typeof launchHeadlessPairedRuntimeHost>> | undefined
  try {
    await seedProfile(session.userDataDir, base, repository, [root])
    author = await session.launch()
    await prepare(author.page)
    await createWorkstream(author.page, cutover)
    await createWorkstream(author.page, 'Unannounced', folder)
    const frame = await openResources(author.page)
    await showScope(frame, folder)
    await saveReport(frame)
    await linkReport(frame, 'Unannounced', 'Budget', 'Not shared')
    await showScope(frame, project)
    await saveReport(frame)
    await linkReport(frame, cutover, 'Rollback plan', 'Step four')
    await session.close(author.app)
    author = undefined

    host = await launchHeadlessPairedRuntimeHost({
      pairingScope: 'runtime',
      pinnedServePort: true,
      extraEnv: grants,
      prepareProfile: async (directory) => {
        const pilots = join(base, 'paired')
        await mkdir(pilots)
        await seedProfile(directory, pilots, repository, [root])
        for (const pluginKey of [resources, workstreams]) {
          await cp(pluginData(session.userDataDir, pluginKey), pluginData(directory, pluginKey), {
            recursive: true
          })
        }
      }
    })
    const { result } =
      await host.client.call<{ pluginKey: string; consentFingerprint: string | null }[]>(
        'plugins.list'
      )
    for (const pluginKey of [resources, workstreams]) {
      await host.client.call('plugins.consent', {
        pluginKey,
        reviewedFingerprint: result.find((plugin) => plugin.pluginKey === pluginKey)
          ?.consentFingerprint,
        decision: 'approve'
      })
    }
    await host.client.call('terminal.create', {
      worktree: `path:${repository}`,
      title: 'Release workspace'
    })
    const client = await launchPairedElectronClient(host.offer, testInfo, 'paired linked work')
    try {
      const { page } = client
      await expect
        .poll(() =>
          page.evaluate(
            ({ path, env }) => {
              const state = window.__store!.getState()
              const repo = state.repos.find((row) => row.path === path)
              const id = repo && state.worktreesByRepo[repo.id]?.[0]?.id
              if (id) {
                state.setActiveWorktree(id, `runtime:${env}`)
              }
              return Boolean(id)
            },
            { path: repository, env: client.environmentId }
          )
        )
        .toBe(true)
      await setDeviceGrants(host, { [resources]: [project], [workstreams]: [project] })
      await page.getByRole('button', { name: 'New tab', exact: true }).first().click()
      await page.getByRole('menuitem', { name: 'Host plugin: Project Resources' }).click()
      const shown = page.frameLocator('iframe[title="Project Resources"]')
      const links = linkedWork(shown)
      await expect(shown.locator('[data-links]')).toHaveText(`Linked to ${cutover}`, {
        timeout: 30_000
      })
      await press(shown, `What ${report} is linked to`)
      await expect(links).toContainText('Step four')
      await expect(links.getByRole('button')).toHaveText(['Close'])
      await expect(shown.locator('main')).not.toContainText('Unannounced')
      await capturePanel(page, shown, 'project-resources-paired-linked-work')

      await host.restartServeProcess()
      await expect(async () => {
        await press(shown, 'Refresh')
        await settled(shown)
        await expect(shown.locator('[data-links]')).toHaveText(`Linked to ${cutover}`, {
          timeout: 5_000
        })
      }).toPass({ timeout: 60_000 })

      await setDeviceGrants(host, {})
      await press(shown, 'Refresh')
      await expect(shown.locator('#feedback')).toHaveAttribute('role', 'alert')
      await expect(shown.locator('main')).not.toContainText(cutover)
    } finally {
      await client.dispose()
    }
  } finally {
    await host?.dispose()
    await session.dispose(author?.app)
  }
}

test('links one resource to two Workstreams and removes it from one after an archive and a reopen', async () => {
  test.setTimeout(300_000)
  await withRepository((base, repository) => linkBothAndRemoveOne(test.info(), base, repository))
})

test('shows a paired device the linked work of its own projects, also after the host restarts', async () => {
  test.setTimeout(420_000)
  await withRepository((base, repository) => readOnPairedDevice(test.info(), base, repository))
})
