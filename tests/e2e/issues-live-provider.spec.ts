import { existsSync } from 'node:fs'
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import { buildPlugin, createPlugin } from '../../src/cli/plugin-build'
import { pilotVersion } from './helpers/run-history-pilot'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import { captureIssuePanel, prepareIssueArchive } from './helpers/issues-pilot'
import { test, expect } from './helpers/quirky-app'

const tracker = 'quirky.issues'
const pipelines = 'quirky.pipelines'
const scopes = 'quirky.workstreams'
const present =
  existsSync(resolve('plugins/pipelines/quirky-plugin.json')) &&
  existsSync(resolve('plugins/issues/quirky-plugin.json'))
test.skip(!present, 'Requires both first-party plugin packages')

// Only the scope boundary is simulated. The actual Pipeline worker persists its
// definition, run and receipt. No fixture has access to either plugin's data.
async function buildScopeFixture(base: string) {
  const root = await createPlugin(base, 'workstreams', 'quirky')
  const modules = join(root, 'node_modules')
  await mkdir(join(modules, '@quirky'), { recursive: true })
  await symlink(join(root, 'sdk'), join(modules, '@quirky', 'plugin-sdk'), 'dir')
  await symlink(resolve('node_modules/esbuild'), join(modules, 'esbuild'), 'dir')
  const manifest = join(root, 'quirky-plugin.json')
  await writeFile(
    manifest,
    JSON.stringify({
      ...JSON.parse(await readFile(manifest, 'utf8')),
      requires: { commands: 1, projects: 1, invocation: 1, requests: 1 },
      capabilities: [{ kind: 'projects:read' }],
      contributes: {
        commands: [{ id: 'inspect', title: 'Inspect fixture' }],
        provides: [
          'scope.acquire',
          'scope.get',
          'scope.startWorker',
          'scope.report',
          'scope.release',
          'workflows.catalog'
        ].map((name) => ({
          name,
          version: 1,
          handler: name,
          consumers: [name === 'workflows.catalog' ? tracker : pipelines]
        }))
      }
    })
  )
  await writeFile(
    join(root, 'src', 'worker.ts'),
    `
    import {definePlugin} from '@quirky/plugin-sdk'
    let acquired = 0
    let reports = 0
    let released = 0
    let snapshot
    const projectKey = 'folder:archive'
    const scope = {scopeId:'archive-scope',lifecycleEpoch:1,membershipRevision:1,restricted:true}
    function verify(ctx) {
      const {subject, projectKeys} = ctx.invocation
      if(subject !== 'quirky.pipelines' || projectKeys.length !== 1 || projectKeys[0] !== projectKey) throw Error('unexpected caller')
    }
    export default definePlugin({
      prepare(registry) {
        registry.command('workflows.catalog',(ctx)=>{
          if(ctx.invocation.subject!=='quirky.issues'||ctx.invocation.projectKeys[0]!==projectKey) throw Error('scope')
          return {workstreams:[],repos:[],agent:'claude',model:null,branchPrefix:'lab'}
        })
        registry.command('inspect', () => ({acquired,reports,released}))
        registry.command('scope.acquire', (ctx,input) => {
          verify(ctx)
          if (++acquired !== 1 || input.mode !== 'restricted-one-off' ||
            input.workspaceId !== projectKey || !(input.goal === 'Verify workflow link' ||
              input.goal === 'Review the archive' ||
              input.goal.startsWith('Work on ARC-41: Review the archive'))) throw Error('unexpected scope')
          snapshot = {
            ...scope,owner:'quirky.pipelines',projectKey,active:true,listedInWorkstreams:false,
            orchestratorSessionId:null,
            members:[{memberKey:'one',workspaceId:projectKey,hostId:'local',repoId:null,
              label:'Archive',kind:'folder',ownership:'attached',remote:false}],
            capabilities:{canExpandMembers:false,canUseLiaison:false,canReopen:false,
              workerLimit:1,supportsRemoteWorkers:false}
          }
          return {
            status:'acquired', operationId:input.operationId,
            lease:{...scope,leaseId:'lease',token:'test-token',expiresAt:Date.now()+60000},
            snapshot
          }
        })
        registry.command('scope.get',(ctx,input)=>{
          verify(ctx)
          return input.scopeId===scope.scopeId ? {found:true,snapshot} : {found:false,reason:'not_found'}
        })
        registry.command('scope.startWorker',(ctx,input)=>{
          verify(ctx)
          return {status:'started',operationId:input.operationId,sessionId:'archive-agent',
            surface:'chat',agent:input.agent,model:input.model,startedAt:new Date().toISOString()}
        })
        registry.command('scope.report',(ctx,input)=>{
          verify(ctx)
          if(input.kind==='pipeline-applied' && input.scopeId===scope.scopeId && input.token==='test-token') reports++
          return {status:'recorded',operationId:input.operationId,receiptId:'received'}
        })
        registry.command('scope.release',(ctx,input)=>{
          verify(ctx)
          released++
          return {status:'released',operationId:input.operationId,workspacePreserved:true}
        })
      }
    })
  `
  )
  await buildPlugin(root, pilotVersion)
  return root
}

test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
      [tracker]: ['folder:archive'],
      [pipelines]: ['folder:archive'],
      [scopes]: ['folder:archive']
    })
  },
  profileSetup: {
    prepare: async (directory) => {
      if (!present) {
        return
      }
      await prepareIssueArchive(directory, 'history')
      const base = join(directory, 'authors')
      const folderPath = join(directory, 'archive')
      await mkdir(base)
      await mkdir(folderPath)
      const file = join(directory, 'quirky-data.json')
      const profile = JSON.parse(await readFile(file, 'utf8'))
      profile.projectGroups = [
        {
          id: 'root',
          name: 'History',
          parentPath: directory,
          parentGroupId: null,
          createdFrom: 'folder-scan',
          tabOrder: 0,
          isCollapsed: false,
          color: null,
          createdAt: 1,
          updatedAt: 1
        }
      ]
      profile.folderWorkspaces = [
        {
          id: 'archive',
          projectGroupId: 'root',
          name: 'Archive',
          folderPath,
          linkedTask: null,
          comment: '',
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 1,
          createdAt: 1,
          updatedAt: 1
        }
      ]
      profile.settings = {
        ...profile.settings,
        pluginSystemEnabled: true,
        devPluginPaths: [
          (await buildIssuePilot(base)).root,
          (await buildIssuePilot(base, 'pipelines')).root,
          await buildScopeFixture(base)
        ]
      }
      await writeFile(file, JSON.stringify(profile))
    }
  }
})

async function openTracker(page: Page, withScope: boolean) {
  test.setTimeout(150000)
  await page.evaluate(
    async (keys) => {
      for (const pluginKey of keys) {
        const plugin = (await window.api.plugins.list()).find((p) => p.pluginKey === pluginKey)
        if (!plugin?.consentFingerprint) {
          throw new Error(`Missing ${pluginKey} fixture`)
        }
        await window.api.plugins.consent({
          pluginKey,
          reviewedFingerprint: plugin.consentFingerprint,
          decision: 'approve'
        })
      }
      await window.api.plugins.invokeCommand({
        pluginKey: 'quirky.pipelines',
        commandId: 'panel.action',
        args: {
          projectKey: 'folder:archive',
          action: 'definition.create',
          payload: { id: 'triage-review', name: 'Archive review', starter: 'blank' }
        }
      })
      window.__store?.getState().openModal('worktree-palette')
    },
    withScope ? [tracker, pipelines, scopes] : [tracker, pipelines]
  )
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
    await expect(button).toBeVisible({ timeout: 15000 })
    await expect(frame.locator('main')).not.toHaveAttribute('aria-busy', 'true')
    await button.dispatchEvent('click')
  }
  return { frame, click }
}

async function reviewPipeline(page: Page) {
  const { frame, click } = await openTracker(page, true)
  await click(/ARC-41.*Review the archive/)
  await click('Start work…')
  await expect(frame.getByText(/Workstreams unavailable/)).toBeVisible()
  await expect(frame.getByLabel('Start with')).toHaveCount(0)
  await expect(frame.getByRole('button', { name: 'Review start', exact: true })).toBeEnabled()
  await frame.getByLabel('Pipeline', { exact: true }).selectOption('triage-review')
  await click('Review start')
  await expect(frame.getByText('Start a pipeline in Archive for ARC-41.')).toBeVisible()
  await expect(frame.getByText('Pipeline: Archive review')).toBeVisible()
  await expect(
    frame.locator('.prose').filter({ hasText: 'Work on ARC-41: Review the archive' })
  ).toBeVisible()
  return { frame, click }
}

test('offers no Pipeline without Workstreams and keeps local tracking available', async ({
  quirkyPage: page
}) => {
  const { frame, click } = await openTracker(page, false)
  const open = /ARC-41.*Review the archive/
  await click(open)
  await click('Start work…')
  await expect(
    frame.getByText('Pipelines unavailable. Enable Workstreams on this host.')
  ).toBeVisible()
  await expect(frame.getByRole('button', { name: 'Review start', exact: true })).toHaveCount(0)
  const cdp = await page.context().newCDPSession(page)
  try {
    await captureIssuePanel(page, cdp, 'issues-scope-unavailable')
    await click('Close')
    await frame.getByLabel('Comment', { exact: true }).fill('Can still triage with Workstreams off')
    await click('Add comment')
    await expect(
      frame.getByText('Can still triage with Workstreams off', { exact: true })
    ).toBeVisible()
    await page.evaluate(
      (pluginKey) => window.api.plugins.setEnabled({ pluginKey, enabled: false }),
      pipelines
    )
    await click('Start work…')
    await expect(
      frame.getByText('Pipelines unavailable. Enable the provider on this host.')
    ).toBeVisible()
    await expect(frame.getByText(/Workstreams unavailable/)).toBeVisible()
    await captureIssuePanel(page, cdp, 'issues-both-providers-off')
    await page.evaluate(
      (pluginKey) => window.api.plugins.setEnabled({ pluginKey, enabled: false }),
      tracker
    )
    await expect(page.locator('iframe[title="Issues"]')).toHaveCount(0)
  } finally {
    await cdp.detach()
  }
})

test('links a persisted Pipeline run with one acquisition and one milestone from the scope fixture', async ({
  quirkyPage: page
}) => {
  const { frame, click } = await reviewPipeline(page)
  const review = await page.context().newCDPSession(page)
  try {
    await frame.getByRole('button', { name: 'Approve start' }).scrollIntoViewIfNeeded()
    await captureIssuePanel(page, review, 'issues-pipeline-review')
  } finally {
    await review.detach()
  }
  await click('Approve start')
  const details = frame.getByRole('region', { name: 'Issue details' })
  await expect(details.getByText('quirky.pipelines session')).toBeVisible({ timeout: 15000 })
  await click('Start work…')
  await expect(frame.getByRole('heading', { name: 'Start work on ARC-41' })).toBeVisible()
  await expect(frame.getByRole('heading', { name: 'Workstream or pipeline' })).toHaveCount(0)
  await click('Close')
  await frame.getByText('Relationships and linked work').dispatchEvent('click')
  await frame.getByText(/^Pipeline run · run_/).dispatchEvent('click')
  const receipt = frame.locator('details details pre').filter({ hasText: 'archive-scope' })
  await expect(receipt).toBeVisible()
  await expect(frame.getByRole('button', { name: 'Unlink' })).toHaveCount(1)
  const result = await page.evaluate(
    (pluginKey) => window.api.plugins.invokeCommand({ pluginKey, commandId: 'inspect' }),
    scopes
  )
  expect(result).toEqual({ acquired: 1, reports: 1, released: 0 })
  const cdp = await page.context().newCDPSession(page)
  try {
    await receipt.scrollIntoViewIfNeeded()
    await captureIssuePanel(page, cdp, 'issues-real-run-link')
  } finally {
    await cdp.detach()
  }
})

test('runs a reviewed automation step through the Pipeline worker and records its one-off scope', async ({
  quirkyPage: page
}) => {
  const { frame, click } = await openTracker(page, true)
  await expect(frame.getByRole('button', { name: /ARC-41.*Review the archive/ })).toBeVisible({
    timeout: 15000
  })
  const workflow = 'archive-check'
  const yaml = `id: archive-check
name: Archive check
claims_issue: true
approval: ask
max_active: 1
trigger:
  type: issue
  match: { kind: [bug] }
  accept_automation_filed: false
start: verify
steps:
  verify:
    action: worktree_run
    pipeline: triage-review
    done: end
    failed: end
`
  const command = (name: string, input: Record<string, unknown>) =>
    page.evaluate(
      (args) =>
        window.api.plugins.invokeCommand({
          pluginKey: 'quirky.issues',
          commandId: 'panel.action',
          args
        }),
      { name, input, projectKey: 'folder:archive' }
    )
  const change = async (name: string, input: Record<string, unknown>) => {
    const result = await command(name, input)
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true })
  }
  await change('workflow.save', { workflow, yaml, ifRevision: 0 })
  await change('workflow.setEnabled', { workflow, enabled: true })
  await change('create', { title: 'Verify workflow link', kind: 'bug', status: 'todo' })
  const history = () => command('workflow.runs.list', { issue: 'ARC-42' })
  await expect
    .poll(history, { timeout: 55000, intervals: [1000, 2000] })
    .toMatchObject({ ok: true, value: { runs: [{ state: 'pending' }] } })
  await click('Runs')
  await click('Archive check · ARC-42')
  await expect(frame.getByText(/^Worktree run · Archive review · /)).toBeVisible()
  await click('Approve')
  await expect
    .poll(history, { timeout: 45000, intervals: [1000, 2000] })
    .toMatchObject({ ok: true, value: { runs: [{ state: 'active' }] } })
  await click('ARC-42')
  await frame.getByText('Relationships and linked work').dispatchEvent('click')
  const reference = frame.getByText(/quirky.pipelines.*archive-scope/)
  await expect(reference).toBeVisible()
  await expect(frame.getByRole('button', { name: 'Unlink' })).toHaveCount(1)
  const result = await page.evaluate(
    (pluginKey) => window.api.plugins.invokeCommand({ pluginKey, commandId: 'inspect' }),
    scopes
  )
  expect(result).toEqual({ acquired: 1, reports: 1, released: 0 })
  const cdp = await page.context().newCDPSession(page)
  try {
    await reference.scrollIntoViewIfNeeded()
    await captureIssuePanel(page, cdp, 'issues-pipeline-automation')
  } finally {
    await cdp.detach()
  }
})
