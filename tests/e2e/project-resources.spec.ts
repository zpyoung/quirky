import type { FrameLocator, Page, TestInfo } from '@stablyai/playwright-test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import type {} from '../../src/preload/api-types'
import type { FolderWorkspace } from '../../src/shared/folder-workspace-types'
import type { ProjectGroup } from '../../src/shared/project-group-types'
import { quirkyCliResult, runCompiledQuirkyCli } from './helpers/compiled-quirky-cli'
import { buildIssuePilot, prepareEmptyTracker } from './helpers/issue-plugin-build'
import { captureIssuePanel } from './helpers/issues-pilot'
import { expect, test } from './helpers/quirky-app'
import { createRestartSession } from './helpers/quirky-restart'
import { createSeededTestRepo } from './helpers/seeded-test-repo'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

const resources = 'quirky.project-resources'
const tracker = 'quirky.issues'
const project = 'project:repo:release-app'
const folderId = '7b0f3c0e-8c5d-4d55-9d0c-0a4d4b9f2f61'
const folder = `folder:${folderId}`
const linkUrl = 'https://example.com/plan?tab=2#risks'
const linkName = 'example.com/plan?tab=2#risks'
const itemUrl = 'https://github.com/acme/app/issues/3'
const itemName = 'acme/app#3'
const present = [resources, tracker].every((key) =>
  existsSync(resolve('plugins', key.slice('quirky.'.length), 'quirky-plugin.json'))
)
test.skip(!present, 'Requires both first-party plugin packages')

async function seedProfile(userDataDir: string, base: string, repository: string) {
  const directory = await realpath(userDataDir)
  const now = Date.now()
  const group: ProjectGroup = {
    id: 'notes',
    name: 'Notes',
    parentPath: directory,
    parentGroupId: null,
    createdFrom: 'folder-scan',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: now,
    updatedAt: now
  }
  const workspace: FolderWorkspace = {
    id: folderId,
    name: 'Release desk',
    folderPath: join(directory, 'release-desk'),
    projectGroupId: group.id,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: now,
    createdAt: now,
    updatedAt: now
  }
  await mkdir(workspace.folderPath)
  const devPluginPaths = [
    (await buildIssuePilot(base, 'project-resources')).root,
    await prepareEmptyTracker(base, userDataDir)
  ]
  const file = join(userDataDir, 'quirky-data.json')
  const profile = JSON.parse(await readFile(file, 'utf8'))
  await writeFile(
    file,
    JSON.stringify({
      ...profile,
      repos: [
        {
          id: 'release-app',
          path: repository,
          displayName: 'Release app',
          badgeColor: 'blue',
          addedAt: 1
        }
      ],
      projectGroups: [group],
      folderWorkspaces: [workspace],
      settings: { ...profile.settings, pluginSystemEnabled: true, devPluginPaths }
    })
  )
}

async function approve(page: Page) {
  await page.evaluate(
    async (keys) => {
      for (const pluginKey of keys) {
        const plugin = (await window.api.plugins.list()).find((p) => p.pluginKey === pluginKey)
        if (!plugin?.consentFingerprint) {
          throw new Error(plugin?.error ?? `Missing ${pluginKey}`)
        }
        await window.api.plugins.consent({
          pluginKey,
          reviewedFingerprint: plugin.consentFingerprint,
          decision: 'approve'
        })
      }
    },
    [resources, tracker]
  )
}

const entrySchema = z.object({
  id: z.string(),
  revision: z.number(),
  source: z.object({ kind: z.string(), url: z.string() }),
  user: z.object({ label: z.string().nullable() })
})

async function savedIn(page: Page, projectKey: string) {
  const reply = await page.evaluate(
    ({ pluginKey, projectKey }) =>
      window.api.plugins.invokeCommand({
        pluginKey,
        commandId: 'resources.list',
        args: { projectKey }
      }),
    { pluginKey: resources, projectKey }
  )
  return z.object({ value: z.object({ items: z.array(entrySchema) }) }).parse(reply).value.items
}

async function openResources(page: Page): Promise<FrameLocator> {
  await page.evaluate(() => window.__store!.getState().openModal('worktree-palette'))
  const palette = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'Jump to...' }) })
  await palette.getByRole('combobox').fill('Open Project Resources')
  await palette
    .locator(`[data-value="quick-action:plugin-panel:plugin:${resources}/resources"]`)
    .click({ timeout: 30_000 })
  const frame = page.frameLocator('iframe[title="Project Resources"]')
  await expect(frame.locator('#scope option')).toHaveCount(2, { timeout: 30_000 })
  await settled(frame)
  return frame
}

const settled = (frame: FrameLocator) =>
  expect(frame.locator('main')).not.toHaveAttribute('aria-busy', 'true')

/** Native pointer coordinates in hidden Electron can miss a sandboxed frame. */
async function press(frame: FrameLocator, name: string) {
  const button = frame.getByRole('button', { name, exact: true })
  await expect(button).toBeEnabled()
  await button.dispatchEvent('click')
}

async function showScope(frame: FrameLocator, key: string) {
  await frame.getByLabel('Project or folder').selectOption(key)
  await settled(frame)
}

async function save(frame: FrameLocator, url: string, feedback: string) {
  await frame.getByLabel('Web address').fill(url)
  await press(frame, 'Save')
  await expect(frame.locator('#feedback')).toHaveText(feedback)
}

async function saveBothTwice(frame: FrameLocator) {
  await save(frame, linkUrl, 'Saved.')
  await save(frame, linkUrl, `Already saved as “${linkName}”.`)
  await save(frame, itemUrl, 'Saved.')
  await save(frame, `${itemUrl}/`, `Already saved as “${itemName}”.`)
  await expect(frame.locator('#resources a')).toHaveText([itemName, linkName])
}

async function capture(page: Page, frame: FrameLocator, name: string) {
  const cdp = await page.context().newCDPSession(page)
  try {
    await captureIssuePanel(page, cdp, name, frame)
  } finally {
    await cdp.detach()
  }
}

async function exercise(testInfo: TestInfo, base: string, repository: string) {
  const session = createRestartSession(testInfo, {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
      [resources]: [project, folder],
      [tracker]: [project]
    })
  })
  let running: Awaited<ReturnType<typeof session.launch>> | undefined
  try {
    await seedProfile(session.userDataDir, base, repository)
    running = await session.launch()
    let { page } = running
    await waitForSessionReady(page)
    const worktree = `id:${await waitForActiveWorktree(page)}`
    await approve(page)

    let frame = await openResources(page)
    for (const key of [folder, project]) {
      await showScope(frame, key)
      await expect(frame.locator('#feedback')).toContainText('Nothing saved yet.')
      await saveBothTwice(frame)
    }
    await capture(page, frame, 'project-resources-list')

    await press(frame, `Rename ${linkName}`)
    const name = frame.getByLabel('Name', { exact: true })
    await name.fill('Release plan')
    const link = (await savedIn(page, project)).find(({ source }) => source.kind === 'link')
    expect(link).toBeDefined()
    await page.evaluate(
      ({ pluginKey, args }) =>
        window.api.plugins.invokeCommand({ pluginKey, commandId: 'resources.rename', args }),
      {
        pluginKey: resources,
        args: {
          projectKey: project,
          operationId: 'another-window',
          id: link?.id,
          expectedRevision: link?.revision,
          label: 'Plan from another window'
        }
      }
    )
    const saveName = frame.locator('#resources').getByRole('button', { name: 'Save', exact: true })
    await saveName.dispatchEvent('click')
    await expect(frame.getByRole('alert')).toContainText('Plan from another window')
    await expect(name).toHaveValue('Release plan')
    await capture(page, frame, 'project-resources-conflict')
    await saveName.dispatchEvent('click')
    await expect(frame.locator('#resources a')).toHaveText([itemName, 'Release plan'])

    await quirkyCliResult(session.userDataDir, [
      'reference',
      'add',
      itemUrl,
      '--worktree',
      worktree
    ])
    const issue = (action: string, input: object) =>
      runCompiledQuirkyCli(session.userDataDir, [
        'plugin',
        'call',
        tracker,
        action,
        '--project',
        project,
        '--input',
        JSON.stringify(input),
        '--json'
      ])
    const filed = await issue('create', { kind: 'bug', title: 'Plan is out of date' })
    expect(filed.json, filed.stderr).toMatchObject({ ok: true })
    const before = {
      project: await savedIn(page, project),
      folder: await savedIn(page, folder)
    }

    await session.close(running.app)
    running = undefined
    running = await session.launch()
    page = running.page
    await waitForSessionReady(page)
    await waitForActiveWorktree(page)
    frame = await openResources(page)
    await showScope(frame, project)
    await expect(frame.locator('#resources a')).toHaveText([itemName, 'Release plan'])
    await showScope(frame, folder)
    await expect(frame.locator('#resources a')).toHaveText([itemName, linkName])
    expect({
      project: await savedIn(page, project),
      folder: await savedIn(page, folder)
    }).toEqual(before)

    const outside = async () => ({
      references: await quirkyCliResult(session.userDataDir, [
        'reference',
        'list',
        '--worktree',
        worktree
      ]),
      issues: (await issue('list', { text: 'Plan is out of date' })).json,
      source: await readFile(join(repository, 'src', 'index.ts'), 'utf8')
    })
    const enabled = await outside()
    expect(JSON.stringify(enabled.references)).toContain(itemUrl)
    expect(JSON.stringify(enabled.issues)).toContain('Plan is out of date')
    const setEnabled = (value: boolean) =>
      page.evaluate(
        ({ pluginKey, enabled }) => window.api.plugins.setEnabled({ pluginKey, enabled }),
        { pluginKey: resources, enabled: value }
      )
    await setEnabled(false)
    await expect(page.locator('iframe[title="Project Resources"]')).toHaveCount(0)
    await expect(savedIn(page, project)).rejects.toThrow()
    expect(await outside()).toEqual(enabled)

    await setEnabled(true)
    await expect(async () => {
      expect(await savedIn(page, project)).toEqual(before.project)
    }).toPass({ timeout: 30_000 })
  } finally {
    await session.dispose(running?.app)
  }
}

test('keeps saved resources per project and folder across a restart, a conflict and a disabled plugin', async () => {
  test.setTimeout(300_000)
  const base = await mkdtemp(join(tmpdir(), 'project-resources-'))
  const repository = createSeededTestRepo({ publishPath: false })
  try {
    await exercise(test.info(), base, repository)
  } finally {
    await rm(repository, { recursive: true, force: true })
    await rm(base, { recursive: true, force: true })
  }
})
