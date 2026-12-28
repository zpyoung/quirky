import type { CDPSession } from '@stablyai/playwright-test'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile, cp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildPlugin, createPlugin } from '../../src/cli/plugin-build'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import { withPresetApp } from './helpers/preset-workspaces'
import {
  capturePanel,
  folder,
  press,
  project,
  resources,
  runFromPalette,
  withRepository
} from './helpers/project-resources-profile'
import { test, expect } from './helpers/quirky-app'
import { linkPilot, pilotVersion } from './helpers/run-history-pilot'
import { deleteExactCopy, saveExactCopy } from './helpers/saved-exact-copy'
import { waitForActiveWorktree } from './helpers/store'

const pluginKey = 'lab.pipeline-launch'
const projectKey = 'project:shopscout'
test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({ [pluginKey]: [projectKey, 'project:digest'] })
  }
})

async function captureWindow(cdp: CDPSession, name: string) {
  const dir = test.info().outputPath('appearance-screenshots')
  await mkdir(dir, { recursive: true })
  await cdp.send('Page.captureScreenshot', { format: 'png' })
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(dir, name), Buffer.from(data, 'base64'))
}

test('explains workspace launch support and applies Feature to a held workstream', async ({
  quirkyPage: page,
  electronApp,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(120000)
  const base = await mkdtemp(join(tmpdir(), 'pipeline-launch-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  const root = await createPlugin(base, 'pipeline-launch', 'lab')
  await mkdir(join(root, 'node_modules', '@quirky'), { recursive: true })
  await symlink(join(root, 'sdk'), join(root, 'node_modules', '@quirky', 'plugin-sdk'), 'dir')
  await symlink(resolve('node_modules/esbuild'), join(root, 'node_modules', 'esbuild'), 'dir')
  await cp(resolve('plugins/pipelines/src/ui'), join(root, 'src/ui'), { recursive: true })
  const manifestPath = join(root, 'quirky-plugin.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  manifest.requires['panels.project'] = 1
  manifest.requires['panels.slots'] = 1
  manifest.requires.projects = 1
  manifest.requires.invocation = 1
  manifest.capabilities.push({ kind: 'projects:read' })
  manifest.contributes.panels = [
    { id: 'pipelines', title: 'Pipelines', location: 'main', clientApi: 1, entry: 'pipelines.html' }
  ]
  manifest.contributes.commands = ['slot.open', 'panel.projects', 'panel.read', 'panel.action'].map(
    (id) => ({
      id,
      title: id,
      internal: true
    })
  )
  manifest.contributes.panelCommands = [
    { id: 'panel.projects', access: 'projects' },
    { id: 'panel.read', access: 'project' },
    { id: 'panel.action', access: 'project' }
  ]
  manifest.contributes.slots = [
    {
      id: 'workspace-run-pipeline',
      title: 'Run pipeline…',
      location: 'workspace',
      when: 'workspace',
      icon: 'play',
      command: 'slot.open',
      panel: 'pipelines'
    }
  ]
  manifest.requires['ui.slots'] = 1
  await writeFile(manifestPath, JSON.stringify(manifest))
  await writeFile(
    join(root, 'src/worker.ts'),
    `
import { definePlugin } from '@quirky/plugin-sdk'
let run = null
export default definePlugin({ prepare(registry) {
  registry.command('slot.open', async () => ({ panelId: 'pipelines' }))
  registry.command('panel.projects', async () => ({ projects: [
    { key: 'project:digest', label: 'workday-digest-service' },
    { key: 'project:shopscout', label: 'workday-shopscout' }
  ] }))
  registry.command('panel.read', async (_context, input) => {
    if (input.view === 'run-detail') {
      const stage = (name, completion, outcome, diagnostic) => ({ stageId: name, name, status: 'passed', attempts: 0, completion, checks: [{ memberKey: 'workday-digest-service', outcome, diagnostic }] })
      return { run, launch: run && (run.status === 'running' ? { state: 'unknown' } : { state: 'saved', reason: 'stopped before its agent was confirmed' }), stages: run && run.status === 'stopped' ? [
        stage('Implement', { kind: 'approved' }, 'unavailable', 'vitest: command not found'),
        stage('Simplify', { kind: 'verified' }, 'verified', 'all tests passed'),
        stage('Build', { kind: 'fails-now' }, 'failed', 'week-goal.test.ts failed')
      ] : [], rechecks: [
        { stageId: 'Build', member: { key: 'workday-digest-service' }, neededBy: { stageId: 'Simplify' }, from: 'a1b2c3d4e5f6', to: 'b2c3d4e5f6a1', reasons: ['input_changed'], outcome: 'failed', strategy: 'evidence-only', elapsedMs: 4200 }
      ], requirements: [{ id: 'WEEK-1', state: 'missing' }, { id: 'WEEK-2', state: 'met' }] }
    }
    return {
      definitions: ['bug-fix', 'feature'].map(id => ({ id, name: id === 'feature' ? 'Feature' : 'Bug fix', revision: 1, valid: true, archivedAt: null, definition: { id, name: id === 'feature' ? 'Feature' : 'Bug fix', stages: (id === 'feature' ? ['Discovery', 'Tech spec', 'Implement', 'Simplify', 'Review', 'Draft PR'] : ['Reproduce', 'Fix', 'Simplify', 'Review', 'Draft PR']).map(name => ({ id: name.toLowerCase().replaceAll(' ', '-'), name, prompt: name, gate: name === 'Discovery' ? {kind:'approval'} : {kind:'evidence', check:'tests-pass', attempts:3, timeoutSeconds:600} })) } })),
      scopes: input.projectKey === 'project:digest' ? [{ scopeId: 'ws_fea51022d66d', name: 'Mute a repository' }] : [],
      workstreams: { available: true }, runs: { runs: run ? [run] : [] }
    }
  })
  registry.command('panel.action', async (_context, input) => {
    if (input.action === 'oneOff.preflight') {
      return { workspaceKind: 'git', activeRunId: null, warnings: [], pipelines: ['bug-fix', 'feature'].map(id => ({ id, available: true })) }
    }
    if (input.action === 'oneOff.start') {
      if (input.projectKey !== 'project:shopscout' || input.payload.pipelineId !== 'feature' || input.payload.workspaceId !== 'worktree:shopscout::/workspaces/used-near-me' || input.payload.workspaceLabel !== 'used-near-me' || !input.payload.goal) {
        throw new Error('A workspace launch must carry Feature, the workspace and what I want')
      }
      return { status: 'refused', code: 'one_off_run_active', reason: 'Workspace already has an active one-off run.' }
    }
    if (input.action === 'run.stop') {
      if (!run || input.projectKey !== 'project:digest' || input.payload.runId !== run.runId) {
        throw new Error('Stop must target the displayed run')
      }
      run = { ...run, status: 'stopped' }
      return run
    }
    if (input.action !== 'run.apply' || input.projectKey !== 'project:digest' || input.payload.pipelineId !== 'feature' || input.payload.scopeId !== 'ws_fea51022d66d') {
      throw new Error('Launch must use Feature in the requested project')
    }
    run = { runId: 'run-1', pipelineName: 'Feature', status: 'running', scopeId: input.payload.scopeId || 'one-off' }
    return { status: 'started', run }
  })
} })
`
  )
  await buildPlugin(root, pilotVersion)
  await linkPilot(page, root)
  await page.evaluate(async (key) => {
    const plugin = (await window.api.plugins.list()).find((p) => p.pluginKey === key)
    if (!plugin?.consentFingerprint) {
      throw new Error('Missing pipeline launch fixture')
    }
    await window.api.plugins.consent({
      pluginKey: key,
      reviewedFingerprint: plugin.consentFingerprint,
      decision: 'approve'
    })
  }, pluginKey)
  await electronApp.evaluate(({ BrowserWindow }, key) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send('plugins:openPanel', {
      pluginKey: key,
      panelId: 'pipelines'
    })
  }, pluginKey)
  const frame = page.frameLocator('iframe[title="Pipelines"]')
  await expect(frame.getByRole('button', { name: 'Feature (r1)' })).toBeVisible()
  await page.evaluate(() => {
    document
      .querySelector<HTMLIFrameElement>('iframe[title="Pipelines"]')
      ?.contentWindow?.postMessage(
        {
          type: 'quirky-panel-push',
          pushes: [
            {
              kind: 'panel-slot',
              slotId: 'workspace-run-pipeline',
              projectKey: 'project:shopscout',
              workspaceKey: 'worktree:shopscout::/workspaces/used-near-me'
            }
          ]
        },
        '*'
      )
  })
  await expect(frame.getByLabel('Project or folder')).toHaveValue(projectKey)
  await frame.getByRole('button', { name: 'Feature (r1)' }).click()
  await expect(frame.getByLabel('Run on')).toHaveValue('workspace')
  await expect(frame.getByLabel('Run on').locator('option[value="workspace"]')).toHaveText(
    'used-near-me'
  )
  await expect(frame.getByRole('button', { name: 'Run pipeline', exact: true })).toBeDisabled()
  await frame
    .getByLabel('What you want')
    .fill('a button that copies an answer, with its links and prices')
  await expect(frame.getByRole('button', { name: 'Run pipeline', exact: true })).toBeEnabled()
  const cdp = await page.context().newCDPSession(page)
  const capture = async (name: string) => {
    await frame.locator('main').evaluate(async () => {
      await document.fonts.ready
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 1500)
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            clearTimeout(timer)
            resolve()
          })
        )
      })
    })
    await captureWindow(cdp, name)
  }
  try {
    await capture('shopscout-pipeline-launch.png')
    await frame.getByRole('button', { name: 'Run pipeline', exact: true }).click()
    await expect(frame.getByRole('alert')).toHaveText(
      'A pipeline is already running in used-near-me. Open Run History to see it.'
    )
    await expect(frame.getByRole('tab', { name: 'Library' })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    await frame.getByLabel('Project or folder').selectOption('project:digest')
    await frame.getByRole('button', { name: 'Feature (r1)' }).click()
    await frame.getByLabel('Run on').selectOption('ws_fea51022d66d')
    await expect(frame.getByLabel('Run on')).toHaveValue('ws_fea51022d66d')
    await expect(frame.getByLabel('What do you want done?')).toHaveCount(0)
    await expect(frame.getByRole('button', { name: 'Feature (r1)' })).toHaveAttribute(
      'aria-current',
      'true'
    )
    await capture('held-workstream-pipeline-launch.png')
    await frame.getByRole('button', { name: 'Run pipeline', exact: true }).click()
    await expect(frame.getByRole('tab', { name: 'Run History' })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    await expect(
      frame.getByText(
        'Quirky could not confirm the agent started. Check Agent sessions, or stop this run.'
      )
    ).toBeVisible()
    await capture('pipeline-launch-unconfirmed.png')
    await frame.getByRole('button', { name: 'Stop pipeline', exact: true }).click()
    await expect(frame.getByRole('button', { name: 'Stop pipeline', exact: true })).toHaveCount(0)
    await expect(frame.getByRole('button', { name: /Feature · stopped/ })).toBeVisible()
    await expect(
      frame.getByText('This run is stopped, but its agent may still be open. Check Agent sessions.')
    ).toBeVisible()
    await expect(
      frame.getByText(/^Implement · passed · approved by you, not verified · /)
    ).toBeVisible()
    await expect(frame.getByText(/^Simplify · passed · verified · /)).toBeVisible()
    await expect(frame.getByText(/^Build · passed · its check fails now · /)).toBeVisible()
    await expect(
      frame.getByText(
        'Checked again for Simplify · workday-digest-service · a1b2c3d4 → b2c3d4e5 · failed · Why: input changed · Took 4.2 s, with no agent cost · Repaired by an agent started with: Evidence only'
      )
    ).toBeVisible()
    await expect(frame.getByRole('region', { name: 'Requirements' })).toContainText(
      'WEEK-1 · not met'
    )
    await capture('pipeline-history-approved-and-verified.png')
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate(
        (theme) => window.__store?.getState().updateSettingsOrThrow({ theme }),
        theme
      )
      await expect(frame.locator('html')).toHaveClass(theme)
      // A theme change reloads the panel, which closes the opened run, and it can do so after a click.
      const recheck = frame.getByText(/^Checked again for Simplify/)
      await expect(async () => {
        await frame.getByRole('tab', { name: 'Run History' }).dispatchEvent('click')
        await frame
          .getByRole('button', { name: /Feature · stopped/ })
          .dispatchEvent('click', undefined, { timeout: 5_000 })
        await expect(recheck).toBeVisible({ timeout: 2_000 })
      }).toPass({ timeout: 30_000 })
      await recheck.scrollIntoViewIfNeeded()
      await capture(`pipeline-history-rechecks-${theme}.png`)
    }
  } finally {
    await cdp.detach()
  }
})

const pipelines = 'quirky.pipelines'
const workstreams = 'quirky.workstreams'

test('gives a reviewer an exact copy, and asks its owner once that copy is deleted', async () => {
  test.setTimeout(300_000)
  const grants = JSON.stringify({
    [resources]: [project, folder],
    [pipelines]: [project],
    [workstreams]: [project]
  })
  await withRepository(async (base, repository) => {
    const plugins = [
      { pluginKey: workstreams, root: (await buildIssuePilot(base, 'workstreams')).root },
      { pluginKey: pipelines, root: (await buildIssuePilot(base, 'pipelines')).root }
    ]
    const options = { env: { QUIRKY_PLUGIN_PROJECT_SCOPES: grants }, plugins }
    await withPresetApp(test.info(), { base, repository }, options, async ({ page }) => {
      const worktree = await waitForActiveWorktree(page)
      const run = (commandId: string, args: Record<string, unknown>) =>
        page.evaluate((call) => window.api.plugins.invokeCommand(call), {
          pluginKey: pipelines,
          commandId,
          args: { projectKey: project, ...args }
        })
      const copyId = await saveExactCopy(
        page,
        project,
        'Release rules',
        'Ship on Tuesday after the review.'
      )
      const id = 'release-review'
      await run('panel.action', {
        action: 'definition.create',
        payload: { id, name: 'Release review', starter: 'blank' }
      })
      const review = {
        id: 'review',
        name: 'Review',
        gate: { kind: 'reviewer' },
        rounds: {
          mode: 'check-then-fix',
          max: 2,
          stopOnNoProgress: false,
          check: { prompt: 'Review it.' },
          fix: { prompt: 'Fix it.' }
        }
      }
      await run('panel.action', {
        action: 'definition.saveDefinition',
        payload: {
          expectedRevision: 1,
          definition: { id, name: 'Release review', stages: [review] }
        }
      })

      await runFromPalette(page, 'Open Pipelines', `plugin-panel:plugin:${pipelines}/pipelines`)
      const frame = page.frameLocator('iframe[title="Pipelines"]')
      await expect(
        frame.getByRole('button', { name: 'Release review (r2)', exact: true })
      ).toBeVisible({ timeout: 30_000 })
      await press(frame, 'Release review (r2)')
      await frame.getByRole('combobox', { name: /^Review: reviewer/ }).selectOption('clean')
      await expect(
        frame.getByRole('button', { name: 'Release review (r3)', exact: true })
      ).toBeVisible({ timeout: 30_000 })
      const copies = frame.getByRole('group', {
        name: 'Review: reviewer: Exact copies to give each new agent session',
        exact: true
      })
      const copy = copies.getByRole('checkbox', { name: 'Release rules', exact: true })
      await expect(copy).not.toBeChecked({ timeout: 30_000 })
      await copy.dispatchEvent('click')
      await expect(copy).toBeChecked()
      await press(copies, 'Save exact copies')
      await expect(
        frame.getByRole('button', { name: 'Release review (r4)', exact: true })
      ).toBeVisible({ timeout: 30_000 })
      await expect(copy).toBeChecked()
      await expect(
        copies.getByRole('checkbox', { name: 'Required: Release rules', exact: true })
      ).toBeChecked()
      await copies.scrollIntoViewIfNeeded()
      await capturePanel(page, frame, 'pipeline-reviewer-exact-copy')

      await deleteExactCopy(page, project, copyId)
      // The same operation ID each time, so a slow first answer can't start two runs.
      const operationId = randomUUID()
      await expect(async () => {
        expect(
          await run('tools.dispatch', {
            method: 'call',
            name: 'one_off_start',
            input: {
              operationId,
              workspaceId: `worktree:${worktree}`,
              pipelineId: id,
              goal: 'Check the release'
            }
          })
        ).toHaveProperty('value.run.runId')
      }).toPass({ timeout: 90_000 })
      await page.locator('[data-rail-tool="needs-you"]').click()
      const card = page
        .getByTestId('needs-you-panel')
        .locator('[data-needs-you-row]')
        .filter({ hasText: 'Review: handoff-paused' })
      await expect(card).toHaveCount(1, { timeout: 90_000 })
      await card.getByRole('button', { name: /Review: handoff-paused$/ }).click()
      await expect(card).toContainText('No new agent was started on Review.')
      await expect(card).toContainText('Exact copy 1 was deleted.')
      const cdp = await page.context().newCDPSession(page)
      try {
        await captureWindow(cdp, 'pipeline-exact-copy-pause-card.png')
      } finally {
        await cdp.detach()
      }
    })
  })
})
