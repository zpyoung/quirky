import { existsSync } from 'node:fs'
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { buildPlugin, createPlugin } from '../../src/cli/plugin-build'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import { captureIssuePanel, prepareIssueArchive } from './helpers/issues-pilot'
import { pilotVersion } from './helpers/run-history-pilot'
import { test, expect } from './helpers/quirky-app'
import { z } from 'zod'
import type { Page } from '@stablyai/playwright-test'

const tracker = 'quirky.issues'
const pipelines = 'quirky.pipelines'
const workstreams = 'quirky.workstreams'
const present = existsSync(resolve('plugins/issues/quirky-plugin.json'))
test.skip(!present, 'Optional tracker package is absent')

// A separate API 2 worker under the disposable host's provider key. It allocates once,
// drops the first reply, then confirms its agent only on the second lookup.
async function buildProvider(base: string, version: 1 | 2) {
  const root = await createPlugin(base, 'pipelines', 'quirky')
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
        provides: [
          ['definitions.list', 1],
          ['runs.start', version],
          ['operations.get', version],
          ['runs.preflight', 1]
        ].map(([name, routeVersion]) => ({
          name,
          version: routeVersion,
          handler: name,
          consumers: [tracker]
        }))
      }
    })
  )
  await writeFile(
    join(root, 'src', 'worker.ts'),
    `
    import {definePlugin} from '@quirky/plugin-sdk'
    let starts = 0
    let lookups = 0
    let operation
    export default definePlugin({
      prepare(registry) {
        registry.command('definitions.list', (ctx, input) => {
          if (ctx.invocation.subject !== 'quirky.issues' || ctx.invocation.projectKeys[0] !== 'folder:archive') throw Error('scope')
          const offset = input.cursor === 'build-25' ? 25 : 0
          const items = Array.from({length: offset ? 1 : 25}, (_, i) => ({
            id: 'build-' + (offset+i+1), title: 'Build ' + (offset+i+1), revision: 4, digest: 'f'.repeat(64)
          }))
          return { items, cursor: offset ? null : 'build-25' }
        })
        registry.command('runs.start', (_ctx, input) => {
          starts++
          if (input.definition.id === 'build-26' && input.workspace === 'folder:archive' &&
              input.tracker.id === 'ARC-41' && input.definition.revision === 4 &&
              input.prompt.startsWith('Work on ARC-41: Review the archive')) {
            operation = input.operationId
          }
          throw Error('reply lost')
        })
        registry.command('operations.get', (_ctx, {operationId}) => {
          if (starts !== 1 || operationId !== operation) throw Error('unexpected start')
          const launch = {state: lookups++ ? 'confirmed' : 'unknown'}
          return {status:'committed', operationId, launch, reference:{kind:'pipeline-run', runId:'run-26', scopeId:'scope-26'}}
        })
        registry.command('runs.preflight', () => (
          {activeRunId: null, pipelines: [{id: 'build-26', digest: 'f'.repeat(64), blockedReason: null}]}
        ))
      }
    })
  `
  )
  await buildPlugin(root, pilotVersion)
  return root
}

const scopedProjects = {
  QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
    [tracker]: ['folder:archive'],
    [pipelines]: ['folder:archive'],
    [workstreams]: ['folder:archive']
  })
}
const archiveProfile = (version: 1 | 2) => ({
  prepare: async (directory: string) => {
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
        (await buildIssuePilot(base, 'workstreams')).root,
        await buildProvider(base, version)
      ]
    }
    await writeFile(file, JSON.stringify(profile))
  }
})

test.use({ quirkyAppExtraEnv: scopedProjects, profileSetup: archiveProfile(2) })

async function openStartWork(page: Page) {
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
      window.__store?.getState().openModal('worktree-palette')
    },
    [tracker, pipelines, workstreams]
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
  const open = /ARC-41.*Review the archive/
  await click(open)
  await click('Start work…')
  await expect(frame.getByRole('heading', { name: 'Workstream or pipeline' })).toBeVisible()
  const command = (name: string, input: Record<string, unknown> = {}) =>
    page.evaluate(
      ({ tracker, name, input }) =>
        window.api.plugins.invokeCommand({
          pluginKey: tracker,
          commandId: 'panel.action',
          args: { projectKey: 'folder:archive', name, input }
        }),
      { tracker, name, input }
    )
  return { frame, click, open, command }
}

const shownIssue = z.object({
  value: z.object({ issue: z.object({ uid: z.string(), revision: z.number() }) })
})
const definitions = z.object({
  value: z.object({
    items: z.array(z.object({ id: z.string(), revision: z.number(), digest: z.string() })),
    cursor: z.string().nullable()
  })
})
const stageNote =
  'Claude starts on each stage it can run. A stage that needs your approval or a different agent waits in Needs you.'

test('an owner picks a Pipeline, then cancels and reconciles saved requests', async ({
  quirkyPage: page
}) => {
  test.setTimeout(150000)
  const { frame, click, open, command } = await openStartWork(page)
  const cdp = await page.context().newCDPSession(page)
  const capture = (name: string) => captureIssuePanel(page, cdp, name)
  await expect(frame.getByLabel('Start with')).toHaveValue(workstreams)
  await frame.getByLabel('Start with').selectOption(pipelines)
  const picker = frame.getByLabel('Pipeline', { exact: true })
  await expect(picker.locator('option')).toHaveCount(25)
  await click('More pipelines')
  await expect(picker.locator('option')).toHaveCount(26)
  await picker.selectOption('build-26')
  await capture('issue-pipeline-picker')
  await click('Review start')
  await expect(frame.getByText('Start a pipeline in Archive for ARC-41.')).toBeVisible()
  await expect(frame.getByText(stageNote)).toBeVisible()
  await capture('issue-pipeline-review')
  await click('Cancel start')
  await expect(frame.getByText('Start canceled.')).toBeVisible()
  await click('Close')
  const shown = shownIssue.parse(await command('show', { id: 'ARC-41' })).value.issue
  const first = definitions.parse(await command('pipeline.list')).value
  const second = definitions.parse(await command('pipeline.list', { cursor: first.cursor })).value
  const definition = second.items[0]
  expect(definition.id).toBe('build-26')
  const plan = async () => {
    expect(
      await command('start.plan', {
        ...shown,
        operationId: crypto.randomUUID(),
        workspace: 'folder:archive',
        provider: 'quirky.pipelines',
        definition
      })
    ).toMatchObject({ ok: true })
  }
  await plan()
  await click('Reviews')
  await click('Cancel start')
  await expect(frame.getByText('Nothing needs review.')).toBeVisible()
  await plan()
  await click('Refresh')
  await expect(frame.getByText('Start a pipeline in Archive for ARC-41.')).toBeVisible()
  await expect(frame.getByText(stageNote)).toBeVisible()
  await expect(
    frame.locator('.prose').filter({ hasText: 'Work on ARC-41: Review the archive' })
  ).toBeVisible()
  try {
    await frame.getByRole('button', { name: 'Approve start' }).scrollIntoViewIfNeeded()
    await capture('issues-review-start')
    await click('Approve start')
    await expect(frame.getByRole('button', { name: 'Check outcome', exact: true })).toBeVisible()
    await expect(frame.getByText(stageNote)).toBeVisible()
    await expect(frame.getByRole('button', { name: 'Cancel start' })).toHaveCount(0)
    await click('Check outcome')
    await expect(frame.getByText(/could not confirm the agent started/)).toBeVisible()
    await capture('issue-pipeline-unconfirmed')
    await click('Check outcome')
    await expect(frame.getByText('Nothing needs review.')).toBeVisible()
    await click(/^Issues/)
    await click(open)
    await frame.getByText('Relationships and linked work').dispatchEvent('click')
    await frame.getByText('Pipeline run · run-26').dispatchEvent('click')
    const reference = frame.locator('details details pre').filter({ hasText: 'scope-26' })
    await expect(reference).toBeVisible()
    await reference.scrollIntoViewIfNeeded()
    await expect(frame.getByRole('button', { name: 'Unlink' })).toHaveCount(1)
    await capture('issues-reconciled-run')
  } finally {
    await cdp.detach()
  }
})

test.describe('a Pipelines release without the start routes Issues needs', () => {
  test.use({ profileSetup: archiveProfile(1) })

  test('keeps Workstream on offer, says why Pipeline is not and refuses a plan', async ({
    quirkyPage: page
  }) => {
    test.setTimeout(150000)
    const { frame, command } = await openStartWork(page)
    await expect(
      frame.getByText(
        'Pipelines unavailable. Update Pipelines to start with the full issue instructions.'
      )
    ).toBeVisible()
    await expect(frame.getByLabel('Start with')).toHaveCount(0)
    await expect(frame.getByLabel('Pipeline', { exact: true })).toHaveCount(0)
    await expect(frame.getByRole('button', { name: 'Review start', exact: true })).toBeEnabled()
    const cdp = await page.context().newCDPSession(page)
    try {
      await captureIssuePanel(page, cdp, 'issue-pipeline-unavailable')
    } finally {
      await cdp.detach()
    }
    const shown = shownIssue.parse(await command('show', { id: 'ARC-41' })).value.issue
    const [definition] = definitions.parse(await command('pipeline.list')).value.items
    expect(
      await command('start.plan', {
        ...shown,
        operationId: crypto.randomUUID(),
        workspace: 'folder:archive',
        provider: 'quirky.pipelines',
        definition
      })
    ).toMatchObject({ ok: false })
    expect(await command('start.pending')).toMatchObject({ value: { records: [] } })
  })
})

test.describe('workspace selection', () => {
  test.use({
    quirkyAppExtraEnv: {
      QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
        [tracker]: ['folder:archive', 'folder:reserve'],
        [pipelines]: ['folder:archive']
      })
    }
  })

  test('opens scoped panel actions at the requested folder and its settings', async ({
    quirkyPage: page
  }) => {
    test.setTimeout(120000)
    await page.evaluate(async (pluginKey) => {
      const plugin = (await window.api.plugins.list()).find((p) => p.pluginKey === pluginKey)
      if (!plugin?.consentFingerprint) {
        throw new Error('Missing tracker')
      }
      await window.api.plugins.consent({
        pluginKey,
        reviewedFingerprint: plugin.consentFingerprint,
        decision: 'approve'
      })
    }, tracker)
    const badge = page.getByRole('button', { name: 'Issues, 1 to triage', exact: true })
    await expect(badge).toHaveCount(0)
    const moved = await page.evaluate(async (pluginKey) => {
      return window.api.plugins.invokeCommand({
        pluginKey,
        commandId: 'panel.action',
        args: {
          projectKey: 'folder:archive',
          name: 'update',
          input: { id: 'ARC-41', ifRevision: 7, status: 'triage' }
        }
      })
    }, tracker)
    expect(moved).toMatchObject({ ok: true })
    const status = page.locator('button[title="Issues · Issues"]')
    await expect(status).toHaveCount(0)
    await page.evaluate(() => window.__store!.getState().setActiveFolderWorkspace('archive'))
    await expect(status).toBeVisible({ timeout: 15000 })
    await expect(badge).toBeVisible({ timeout: 15000 })
    await badge.click()
    const dock = page.locator('[data-dock-tool="plugin:quirky.issues/tracker"]')
    await expect(
      dock.frameLocator('iframe').getByLabel('Project or folder', { exact: true })
    ).toHaveValue('folder:archive', { timeout: 15000 })
    await dock.getByRole('button', { name: 'Open as page' }).click()
    const full = page.locator('[data-dock-page]').frameLocator('iframe[title="Issues"]')
    await expect(full.getByLabel('Project or folder', { exact: true })).toHaveValue(
      'folder:archive',
      { timeout: 15000 }
    )
    await expect(full.getByRole('button', { name: /ARC-41.*Review the archive/ })).toBeVisible()
    await expect(full.getByRole('main')).not.toHaveAttribute('aria-busy', 'true')
    await full.getByRole('button', { name: 'New issue', exact: true }).dispatchEvent('click')
    await full.getByLabel('Title', { exact: true }).fill('Improve workspace notes')
    await full.getByRole('button', { name: 'File issue', exact: true }).dispatchEvent('click')
    await expect(full.getByRole('heading', { name: /ARC-42/ })).toBeVisible()
    const railCapture = await page.context().newCDPSession(page)
    try {
      await captureIssuePanel(page, railCapture, 'issues-rail', full)
    } finally {
      await railCapture.detach()
    }
    await page.locator('[data-rail-window-bar]').getByRole('button', { name: 'Go back' }).click()
    await badge.click()
    await expect(dock).toHaveCount(0)
    await status.dispatchEvent('click')
    const frame = page.frameLocator('iframe[title="Issues"]')
    const scope = frame.getByLabel('Project or folder', { exact: true })
    await expect(scope).toHaveValue('folder:archive', { timeout: 15000 })
    await expect(scope.locator('option[value="folder:reserve"]')).toHaveCount(1)
    await scope.selectOption('folder:reserve')
    await expect(scope).toHaveValue('folder:reserve')
    await status.dispatchEvent('click')
    await expect(scope).toHaveValue('folder:archive')
    await expect(frame.getByRole('button', { name: /ARC-41.*Review the archive/ })).toBeVisible()
    await page.locator('[data-project-group-header-id="root"]').hover()
    const groupActions = page.getByRole('button', {
      name: 'Group actions for History',
      exact: true
    })
    await groupActions.click()
    await page.getByRole('menuitem', { name: 'Issues', exact: true }).click()
    // Leave the sidebar after closing its menu so the underlying worktree hover card stays closed.
    await page.mouse.move(630, 20)
    await expect(scope).toHaveValue('group:root')
    await expect(frame.getByRole('heading', { name: 'History' })).toBeVisible()
    await expect(frame.getByRole('heading', { name: 'Archive' })).toBeVisible()
    await expect(frame.getByRole('heading', { name: 'folder:reserve' })).toHaveCount(0)
    await expect(frame.getByRole('button', { name: 'New issue', exact: true })).toBeDisabled()
    const capture = await page.context().newCDPSession(page)
    try {
      await captureIssuePanel(page, capture, 'issues-group')
    } finally {
      await capture.detach()
    }
    await frame.getByRole('button', { name: /ARC-41.*Review the archive/ }).click()
    await expect(scope).toHaveValue('folder:archive')
    await expect(frame.getByRole('heading', { name: /ARC-41/ })).toBeVisible()
    await page.evaluate(() => {
      const store = window.__store!.getState()
      store.openSettingsTarget({ pane: 'plugins', repoId: null })
      store.openSettingsPage()
    })
    await page.getByRole('tab', { name: /^Installed/ }).click()
    await page
      .locator('[data-plugin-key="quirky.issues"]')
      .getByRole('button', { name: 'Issues', exact: true })
      .click()
    await expect(frame.getByRole('heading', { name: 'Project settings' })).toBeVisible({
      timeout: 15000
    })
    await expect(frame.getByLabel('Issue prefix')).toHaveValue('ARC')
    const cdp = await page.context().newCDPSession(page)
    try {
      await captureIssuePanel(page, cdp, 'issues-slot-settings')
    } finally {
      await cdp.detach()
    }
    await page.evaluate(
      (pluginKey) => window.api.plugins.setEnabled({ pluginKey, enabled: false }),
      tracker
    )
    await expect(badge).toHaveCount(0)
    await expect(status).toHaveCount(0)
  })
})
