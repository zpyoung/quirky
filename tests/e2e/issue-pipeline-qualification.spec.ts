import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import { DefinitionLibrary } from '../../plugins/pipelines/src/library/definition-library'
import { PipelinesDb } from '../../plugins/pipelines/src/store/pipelines-db'
import { getQuirkyProfileDirectory } from '../../src/main/quirky-profiles/profile-storage-paths'
import { mobilePluginPanelFrameSchema } from '../../src/shared/plugins/mobile-plugin-panel-wire'
import { DEFAULT_LOCAL_QUIRKY_PROFILE_ID } from '../../src/shared/quirky-profiles'
import type { NeedsYouSnapshotResult } from '../../src/shared/rpc-contract/needs-you-params'
import { prepareArchiveFolderProfile } from './helpers/archive-folder-profile'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import { captureIssuePanel } from './helpers/issues-pilot'
import { openMobilePanelView, panelRequests } from './helpers/mobile-panel-view'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { setDeviceProjects } from './helpers/paired-device-grants'
import { expect } from './helpers/quirky-app'
import { createRestartSession } from './helpers/quirky-restart'
import { test } from './helpers/structured-claude-stub'
import { installTerminalClaudeStub } from './helpers/terminal-claude-stub'

const tracker = 'quirky.issues'
const workstreams = 'quirky.workstreams'
const pipelines = 'quirky.pipelines'
const pluginKeys = [tracker, workstreams, pipelines]
const projectKey = 'folder:archive'
const definitionId = 'one-stage'
const approvalWait = 'is waiting for your approval'
const pluginEnv = {
  QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify(
    Object.fromEntries(pluginKeys.map((key) => [key, [projectKey]]))
  )
}

test.skip(!existsSync(resolve('plugins/issues/quirky-plugin.json')), 'Optional packages are absent')

const toolReply = z.object({ ok: z.literal(true), value: z.unknown() })
const runList = z.object({ runs: z.array(z.object({ runId: z.string(), status: z.string() })) })
const runDetail = z.object({
  run: z.object({ status: z.string() }),
  stages: z.array(z.object({ status: z.string(), sessions: z.array(z.unknown()) }))
})
type Tool = (name: string, input?: Record<string, unknown>) => Promise<unknown>

/** One stage an owner approves, in a terminal so the stub can stand in for its agent. */
function saveOneStagePipeline(directory: string) {
  const profile = getQuirkyProfileDirectory(DEFAULT_LOCAL_QUIRKY_PROFILE_ID, directory)
  const db = new PipelinesDb(join(profile, 'plugin-data', pipelines))
  try {
    const library = new DefinitionLibrary(db)
    library.create(projectKey, {
      id: definitionId,
      name: 'One stage',
      starter: 'blank',
      actor: 'owner'
    })
    const { definition, revision } = library.get(projectKey, definitionId)!
    library.saveDefinition(projectKey, {
      definition: {
        ...definition!,
        stages: definition!.stages.map((stage) => ({ ...stage, interactive: true }))
      },
      expectedRevision: revision,
      actor: 'owner'
    })
  } finally {
    db.db.close()
  }
}

async function prepareProfile(directory: string, claude: string) {
  await prepareArchiveFolderProfile(
    directory,
    async (base) => {
      const roots: string[] = []
      for (const name of ['issues', 'workstreams', 'pipelines'] as const) {
        roots.push((await buildIssuePilot(base, name)).root)
      }
      return roots
    },
    { agentCmdOverrides: { claude }, disabledTuiAgents: [] }
  )
  saveOneStagePipeline(directory)
}

/** What the route has done so far; every number must stay at one. */
async function counts(tool: Tool, agentStarts: () => Promise<number>) {
  const { runs } = runList.parse(toolReply.parse(await tool('runs_list')).value)
  const detail = runDetail.parse(
    toolReply.parse(await tool('runs_get', { runId: runs[0]?.runId })).value
  )
  return {
    runs: runs.length,
    status: detail.run.status,
    stagesPassed: detail.stages.filter((stage) => stage.status === 'passed').length,
    sessions: detail.stages.flatMap((stage) => stage.sessions).length,
    agentStarts: await agentStarts()
  }
}

const completedOnce = { runs: 1, status: 'completed', stagesPassed: 1, sessions: 1, agentStarts: 1 }

/** The stage's agent hands over with the launch named in the brief it was given. */
async function handOver(tool: Tool, received: () => Promise<string>) {
  await expect.poll(received, { timeout: 60000 }).toContain('stage_advance')
  const launch = /"launch":"([^"]+)"/.exec(await received())?.[1]
  const { runs } = runList.parse(toolReply.parse(await tool('runs_list')).value)
  await expect(async () => {
    expect(
      await tool('stage_advance', { runId: runs[0]?.runId, stageId: 'work', launch })
    ).toMatchObject({ ok: true })
  }).toPass({ timeout: 90000 })
}

function invoke(page: Page, pluginKey: string, commandId: string, args: Record<string, unknown>) {
  return page.evaluate(
    ({ pluginKey, commandId, args }) =>
      window.api.plugins.invokeCommand({ pluginKey, commandId, args }),
    { pluginKey, commandId, args }
  )
}

const shownIssue = z.object({
  value: z.object({ issue: z.object({ status: z.string() }) })
})
const pendingStarts = z.object({
  value: z.object({ records: z.array(z.object({ request: z.object({ prompt: z.string() }) })) })
})

test('a reviewed Pipeline start reaches one agent, one answer and one advancement', async ({
  claudeStub
}, testInfo) => {
  test.setTimeout(420000)
  const agent = await installTerminalClaudeStub(claudeStub)
  const session = createRestartSession(testInfo, pluginEnv)
  let app: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
  try {
    await prepareProfile(session.userDataDir, agent.command)
    const first = await session.launch()
    app = first.app
    let page = first.page
    await page.evaluate(async (keys) => {
      for (const pluginKey of keys) {
        const plugin = (await window.api.plugins.list()).find((p) => p.pluginKey === pluginKey)
        if (!plugin?.consentFingerprint) {
          throw new Error(`Missing ${pluginKey}`)
        }
        await window.api.plugins.consent({
          pluginKey,
          reviewedFingerprint: plugin.consentFingerprint,
          decision: 'approve'
        })
      }
      // a fresh launch has no active workspace, and the palette opens a panel only in one
      window.__store?.getState().setActiveFolderWorkspace('archive')
      window.__store?.getState().openModal('worktree-palette')
    }, pluginKeys)
    const action = (name: string, input: Record<string, unknown> = {}) =>
      invoke(page, tracker, 'panel.action', { projectKey, name, input })
    const tool: Tool = (name, input = {}) =>
      invoke(page, pipelines, 'tools.dispatch', { method: 'call', projectKey, name, input })

    const palette = page
      .getByRole('dialog')
      .filter({ has: page.getByRole('heading', { name: 'Jump to...' }) })
    await palette.getByRole('combobox').fill('Open Issues')
    await palette
      .locator('[data-value="quick-action:plugin-panel:plugin:quirky.issues/tracker"]')
      .click()
    const frame = page.frameLocator('iframe[title="Issues"]')
    const click = async (name: string | RegExp) => {
      const button = frame.getByRole('button', { name, exact: typeof name === 'string' })
      await expect(button).toBeEnabled({ timeout: 30000 })
      await expect(frame.locator('main')).not.toHaveAttribute('aria-busy', 'true')
      await button.dispatchEvent('click')
    }
    await click(/ARC-41.*Review the archive/)
    await click('Start work…')
    await frame.getByLabel('Start with').selectOption(pipelines)
    await frame.getByLabel('Pipeline', { exact: true }).selectOption(definitionId)
    await click('Review start')
    await expect(frame.getByText('Start a pipeline in Archive for ARC-41.')).toBeVisible()
    const { prompt } = pendingStarts.parse(await action('start.pending')).value.records[0]!.request
    const cdp = await page.context().newCDPSession(page)
    try {
      await captureIssuePanel(page, cdp, 'issue-pipeline-reviewed-start')
    } finally {
      await cdp.detach()
    }
    expect(await agent.agentStarts()).toBe(0)
    await click('Approve start')
    await expect
      .poll(async () => shownIssue.parse(await action('show', { id: 'ARC-41' })).value.issue, {
        timeout: 90000
      })
      .toMatchObject({ status: 'in_progress' })
    await expect.poll(agent.received, { timeout: 30000 }).toContain(prompt)
    expect(await agent.agentStarts()).toBe(1)

    await handOver(tool, agent.received)
    await page.locator('[data-rail-tool="needs-you"]').click()
    const card = page
      .getByTestId('needs-you-panel')
      .locator('[data-needs-you-row]')
      .filter({ hasText: approvalWait })
    await expect(card).toHaveCount(1, { timeout: 90000 })
    await card.getByRole('button', { name: 'Approve', exact: true }).click()
    // Workstreams takes the answer on its 60 s tick
    await expect(async () => {
      expect(await counts(tool, agent.agentStarts)).toEqual(completedOnce)
    }).toPass({ timeout: 150000, intervals: [2000] })

    await session.close(app)
    app = undefined
    const second = await session.launch()
    app = second.app
    page = second.page
    await expect(async () => {
      expect(await counts(tool, agent.agentStarts)).toEqual(completedOnce)
      expect(shownIssue.parse(await action('show', { id: 'ARC-41' })).value.issue.status).toBe(
        'in_progress'
      )
    }).toPass({ timeout: 90000, intervals: [2000] })
  } finally {
    await session.dispose(app)
  }
})

// Only the owning desktop can start from the picker, so this run is started by a tool.
test('a phone cannot start work, answers the card once, and the answer survives a host restart', async ({
  claudeStub
}) => {
  test.setTimeout(420000)
  const agent = await installTerminalClaudeStub(claudeStub)
  const host = await launchHeadlessPairedRuntimeHost({
    pairingScope: 'mobile',
    pinnedServePort: true,
    extraEnv: pluginEnv,
    prepareProfile: (directory) => prepareProfile(directory, agent.command)
  })
  const phone = pairMobileClient(host.offer)
  try {
    const installed = async () =>
      (
        await host.client.call<
          { pluginKey: string; consentFingerprint?: string; generation?: string }[]
        >('plugins.list')
      ).result
    for (const pluginKey of pluginKeys) {
      const reviewedFingerprint = (await installed()).find(
        (plugin) => plugin.pluginKey === pluginKey
      )?.consentFingerprint
      if (!reviewedFingerprint) {
        throw new Error(`Missing ${pluginKey}`)
      }
      await host.client.call('plugins.consent', {
        pluginKey,
        reviewedFingerprint,
        decision: 'approve'
      })
    }
    // a restarted host has a new generation, so it is read for every call
    const tool: Tool = async (name, input = {}) => {
      const generation = (await installed()).find(
        (plugin) => plugin.pluginKey === pipelines
      )?.generation
      return (
        await host.client.call('plugins.tools', {
          pluginKey: pipelines,
          generation,
          request: { method: 'call', name, projectKey, input }
        })
      ).result
    }
    await expect(async () => {
      expect(
        await tool('one_off_start', {
          operationId: randomUUID(),
          workspaceId: projectKey,
          pipelineId: definitionId,
          goal: 'Check the migration'
        })
      ).toMatchObject({ ok: true })
    }).toPass({ timeout: 60000 })
    await handOver(tool, agent.received)

    await setDeviceProjects(host, tracker, [projectKey])
    const socket = await phone.openSocket()
    const request = panelRequests(socket)
    const handle = randomUUID()
    const ready = mobilePluginPanelFrameSchema.parse(
      await request('plugins.mobile.panelOpen', { handle, pluginKey: tracker, panelId: 'tracker' })
    )
    if (ready.type !== 'ready') {
      throw new Error('Tracker panel did not open')
    }
    const view = await openMobilePanelView(host.app, request, handle, ready, 'Issues')
    try {
      const panel = view.frameLocator('iframe[title="Issues"]')
      await panel.getByRole('combobox', { name: 'Project or folder' }).selectOption(projectKey)
      await panel.getByRole('button', { name: /ARC-41.*Review the archive/ }).dispatchEvent('click')
      await expect(panel.getByText('Start work from the owning desktop.')).toBeVisible()
      await expect(panel.getByRole('button', { name: 'Start work…' })).toHaveCount(0)
      expect(
        await panel.locator('html').evaluate((root) => root.scrollWidth <= root.clientWidth)
      ).toBe(true)
      const cdp = await view.context().newCDPSession(view)
      try {
        await captureIssuePanel(view, cdp, 'issue-pipeline-start-mobile', panel)
      } finally {
        await cdp.detach()
      }
    } finally {
      await view.close()
      socket.close()
    }

    const waiting = async () =>
      (await phone.call<NeedsYouSnapshotResult>('needsYou.snapshot')).items.find((item) =>
        item.originalText.includes(approvalWait)
      )
    await expect.poll(waiting, { timeout: 90000 }).toBeTruthy()
    const answer = { itemId: (await waiting())!.id, optionId: 'approve', surface: 'phone' }
    expect(await phone.request('needsYou.answer', answer)).toMatchObject({ ok: true })
    await host.restartServeProcess()
    expect(await phone.request('needsYou.answer', answer)).toMatchObject({ ok: false })
    await expect(async () => {
      expect(await counts(tool, agent.agentStarts)).toEqual(completedOnce)
    }).toPass({ timeout: 180000, intervals: [2000] })
  } finally {
    phone.dispose()
    await host.dispose()
  }
})
