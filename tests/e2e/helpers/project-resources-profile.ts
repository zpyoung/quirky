// Starts Quirky with Project Resources and Issues in one project and one plain folder.
import type {
  ElectronApplication,
  FrameLocator,
  Locator,
  Page,
  TestInfo
} from '@stablyai/playwright-test'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import type {} from '../../../src/preload/api-types'
import type { FolderWorkspace } from '../../../src/shared/folder-workspace-types'
import type { ProjectGroup } from '../../../src/shared/project-group-types'
import { paintHiddenWindow } from './hidden-window-paint'
import { buildIssuePilot, prepareEmptyTracker } from './issue-plugin-build'
import { captureIssuePanel } from './issues-pilot'
import { expect } from './quirky-app'
import { createRestartSession } from './quirky-restart'
import { createSeededTestRepo } from './seeded-test-repo'

export const resources = 'quirky.project-resources'
export const tracker = 'quirky.issues'
export const project = 'project:repo:release-app'
const folderId = '7b0f3c0e-8c5d-4d55-9d0c-0a4d4b9f2f61'
export const folder = `folder:${folderId}`

export async function seedProfile(
  userDataDir: string,
  base: string,
  repository: string,
  otherPlugins: string[] = [],
  otherRepos: { id: string; path: string; displayName: string }[] = []
) {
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
    await prepareEmptyTracker(base, userDataDir),
    ...otherPlugins
  ]
  const file = join(userDataDir, 'quirky-data.json')
  const profile = JSON.parse(await readFile(file, 'utf8'))
  await writeFile(
    file,
    JSON.stringify({
      ...profile,
      repos: [
        { id: 'release-app', path: repository, displayName: 'Release app' },
        ...otherRepos
      ].map((repo) => ({ ...repo, badgeColor: 'blue', addedAt: 1 })),
      projectGroups: [group],
      folderWorkspaces: [workspace],
      settings: { ...profile.settings, pluginSystemEnabled: true, devPluginPaths }
    })
  )
}

export async function approve(page: Page, pluginKeys = [resources, tracker]) {
  await page.evaluate(async (keys) => {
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
  }, pluginKeys)
}

const entrySchema = z.object({
  id: z.string(),
  revision: z.number(),
  source: z.object({ kind: z.string(), name: z.string(), url: z.string().optional() }),
  user: z.object({ label: z.string().nullable() })
})

export const runResources = (
  page: Page,
  commandId: string,
  args: Record<string, unknown>
): Promise<unknown> =>
  page.evaluate((call) => window.api.plugins.invokeCommand(call), {
    pluginKey: resources,
    commandId,
    args
  })

export async function savedIn(page: Page, projectKey: string) {
  const reply = await runResources(page, 'resources.list', { projectKey })
  return z.object({ value: z.object({ items: z.array(entrySchema) }) }).parse(reply).value.items
}

export async function searchPalette(page: Page, query: string): Promise<Locator> {
  await page.evaluate(() => window.__store!.getState().openModal('worktree-palette'))
  const palette = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'Jump to...' }) })
  await palette.getByRole('combobox').fill(query)
  return palette
}

/** What a palette search found among saved resources. */
export const savedRows = (palette: Locator) =>
  palette.locator(`[data-value^="plugin-search:"][data-value*=":${resources}:"]`)

export async function runFromPalette(page: Page, title: string, action: string) {
  const palette = await searchPalette(page, title)
  await palette.locator(`[data-value="quick-action:${action}"]`).click({ timeout: 30_000 })
}

export async function openResources(page: Page): Promise<FrameLocator> {
  await runFromPalette(page, 'Open Project Resources', `plugin-panel:plugin:${resources}/resources`)
  const frame = page.frameLocator('iframe[title="Project Resources"]')
  await expect(frame.locator('#scope option')).toHaveCount(2, { timeout: 30_000 })
  await settled(frame)
  return frame
}

export const settled = (frame: FrameLocator) =>
  expect(frame.locator('main')).not.toHaveAttribute('aria-busy', 'true')

/** Native pointer coordinates in hidden Electron can miss a sandboxed frame. */
export async function press(part: Pick<FrameLocator, 'getByRole'>, name: string) {
  const button = part.getByRole('button', { name, exact: true })
  await expect(button).toBeEnabled()
  await button.dispatchEvent('click')
}

/** A hidden window's frame drops real input until it has painted. */
export async function acceptInput(page: Page, target: Locator) {
  await paintHiddenWindow(page)
  await expect
    .poll(async () => {
      await target.hover()
      return target.evaluate((element) => element.matches(':hover'))
    })
    .toBe(true)
}

/** A hidden window's frame can hold the keyboard while its document has no window focus. */
export const expectKeyboardOn = (target: Locator) =>
  expect.poll(() => target.evaluate((element) => element === document.activeElement)).toBe(true)

export async function showScope(frame: FrameLocator, key: string) {
  await frame.getByLabel('Project or folder').selectOption(key)
  await settled(frame)
}

export async function capturePanel(page: Page, frame: FrameLocator, name: string) {
  const cdp = await page.context().newCDPSession(page)
  try {
    await captureIssuePanel(page, cdp, name, frame)
  } finally {
    await cdp.detach()
  }
}

export const hostGrants = {
  QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
    [resources]: [project, folder],
    [tracker]: [project]
  })
}
export const resourcesSession = (testInfo: TestInfo, env: Record<string, string> = {}) =>
  createRestartSession(testInfo, { ...hostGrants, ...env })

/** Records what Finder would show instead of opening it. */
export const recordFinder = (app: ElectronApplication) =>
  app.evaluateHandle(({ shell }) => {
    const shown: string[] = []
    shell.showItemInFolder = (path) => {
      shown.push(path)
    }
    return shown
  })

export async function withRepository(run: (base: string, repository: string) => Promise<void>) {
  const base = await mkdtemp(join(tmpdir(), 'project-resources-'))
  const repository = createSeededTestRepo({ publishPath: false })
  try {
    await run(base, repository)
  } finally {
    await rm(repository, { recursive: true, force: true })
    await rm(base, { recursive: true, force: true })
  }
}
