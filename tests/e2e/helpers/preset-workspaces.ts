// Starts Quirky with a folder and a new worktree whose setup and default tabs are approved.
import type { ElectronApplication, Page, TestInfo } from '@stablyai/playwright-test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {} from '../../../src/preload/api-types'
import { encodePaletteIdentity } from '../../../src/renderer/src/lib/palette-match/palette-ranking'
import type { GlobalSettings } from '../../../src/shared/global-settings-types'
import { getSetupTrustContent } from '../../../src/shared/quirky-hook-setup-config'
import type { CreateWorktreeResult } from '../../../src/shared/worktree/create-types'
import {
  approve,
  folder,
  resources,
  resourcesSession,
  searchPalette,
  seedProfile
} from './project-resources-profile'
import { expect } from './quirky-app'
import {
  ensureTerminalVisible,
  getActiveWorktreeId,
  waitForActiveWorktree,
  waitForSessionReady
} from './store'

export const FOLDER_NAME = 'Release desk'
/** The files that both workspaces have at the same paths. */
export const FILES = {
  'src/index.ts': 'export const hello = "world"\n',
  'src/notes.ts': 'export const notes = "what to tell"\n',
  'CLAUDE.md': '# CLAUDE.md\n\nTest instructions for E2E.\n',
  'package.json': '{ "name": "release-desk", "private": true }\n'
}

export type PresetApp = {
  base: string
  userDataDir: string
  folderPath: string
  readonly app: ElectronApplication
  readonly page: Page
  /** Quits and starts it again, or lets `end` make it end in another way. */
  relaunch: (end?: () => Promise<void>) => Promise<void>
}

type Options = {
  env?: Record<string, string>
  settings?: Partial<GlobalSettings>
  plugins?: { pluginKey: string; root: string }[]
}

export async function writeFiles(root: string) {
  await mkdir(join(root, 'src'), { recursive: true })
  for (const [path, text] of Object.entries(FILES)) {
    await writeFile(join(root, path), text)
  }
}

export async function withPresetApp(
  testInfo: TestInfo,
  { base, repository }: { base: string; repository: string },
  { env = {}, settings = {}, plugins = [] }: Options,
  run: (host: PresetApp) => Promise<void>
) {
  const session = resourcesSession(testInfo, env)
  const { userDataDir } = session
  let running: Awaited<ReturnType<typeof session.launch>> | undefined
  const current = () => {
    if (!running) {
      throw new Error('Quirky is not running')
    }
    return running
  }
  const launch = async () => {
    running = await session.launch()
    await waitForSessionReady(running.page)
    return waitForActiveWorktree(running.page)
  }
  try {
    await seedProfile(
      userDataDir,
      base,
      repository,
      plugins.map(({ root }) => root)
    )
    const folderPath = join(await realpath(userDataDir), 'release-desk')
    await writeFiles(folderPath)
    const file = join(userDataDir, 'quirky-data.json')
    const profile = JSON.parse(await readFile(file, 'utf8'))
    // An empty workspace then opens a shell, so nothing but the test starts an agent.
    const chosen: Partial<GlobalSettings> = {
      uiLanguage: 'en',
      defaultTuiAgent: 'blank',
      workspaceDir: join(await realpath(base), 'workspaces'),
      ...settings
    }
    await writeFile(
      file,
      JSON.stringify({ ...profile, settings: { ...profile.settings, ...chosen } })
    )
    const first = await launch()
    // Its shell would otherwise count as one that a preset started.
    await ensureTerminalVisible(current().page)
    await expectShells(current().page, first, 1)
    await approve(current().page, [resources, ...plugins.map(({ pluginKey }) => pluginKey)])
    await run({
      base,
      userDataDir,
      folderPath,
      get app() {
        return current().app
      },
      get page() {
        return current().page
      },
      relaunch: async (end) => {
        const { app } = current()
        const exited = new Promise<void>((resolve) => app.process().once('exit', () => resolve()))
        await (end ? end() : session.close(app))
        await exited
        running = undefined
        await launch()
      }
    })
  } finally {
    await session.dispose(running?.app)
  }
}

const git = (repository: string, args: string[]) =>
  execFileSync('git', ['-C', repository, ...args], { stdio: 'pipe' })

/** Commits a setup and two default tabs that each leave one line in `record` when they run. */
export async function commitSetup(repository: string, record: string) {
  const leave = (line: string) => `echo ${line} >> '${record}'`
  const setup = leave('setup')
  const defaultTabs = ['server', 'tests'].map((title) => ({ title, command: leave(title) }))
  await writeFiles(repository)
  // A JSON string is a YAML string too.
  await writeFile(
    join(repository, 'quirky.yaml'),
    [
      'scripts:',
      `  setup: ${JSON.stringify(setup)}`,
      'defaultTabs:',
      ...defaultTabs.flatMap(({ title, command }) => [
        `  - title: ${title}`,
        `    command: ${JSON.stringify(command)}`
      ]),
      ''
    ].join('\n')
  )
  git(repository, ['add', '-A'])
  git(repository, ['commit', '-m', 'Add a setup'])
  const reviewed = getSetupTrustContent({ scripts: { setup }, defaultTabs })
  return createHash('sha256').update(reviewed).digest('hex')
}

/** Every line that a setup or a default tab left, in a fixed order. */
export const linesIn = async (record: string) =>
  (await readFile(record, 'utf8').catch(() => '')).split('\n').filter(Boolean).sort()

type Created = Pick<CreateWorktreeResult, 'worktree' | 'setup' | 'defaultTabs'>

/** A new worktree with its setup approved, which nobody has opened yet. */
export async function createUnopenedWorktree(
  page: Page,
  approvedSetupHash: string
): Promise<Created> {
  const created = await page.evaluate(async (approvedSetupHash) => {
    const result = await window.api.worktrees.create({
      repoId: 'release-app',
      name: 'july-release',
      setupDecision: 'run',
      approvedSetupHash
    })
    await window.__store!.getState().fetchWorktrees('release-app')
    return result
  }, approvedSetupHash)
  expect(created.setupTrustMismatch).toBeUndefined()
  expect(created.setup).toBeTruthy()
  expect(created.defaultTabs?.tabs).toHaveLength(2)
  return created
}

/** Opens it the way a create does, with what the create handed over. */
export async function openCreatedWorktree(
  { app, page }: Pick<PresetApp, 'app' | 'page'>,
  { worktree, setup, defaultTabs }: Created
) {
  await app.evaluate(
    ({ BrowserWindow }, payload) => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send('ui:activateWorktree', payload)
      }
    },
    { repoId: worktree.repoId, worktreeId: worktree.id, setup, defaultTabs }
  )
  await expect.poll(() => getActiveWorktreeId(page), { timeout: 30_000 }).toBe(worktree.id)
}

/** Opens the folder from the palette, which starts its first shell. */
export async function openFolder(page: Page) {
  const palette = await searchPalette(page, FOLDER_NAME)
  const row = encodePaletteIdentity(['worktree', `local|${folder}`])
  await palette.locator(`[cmdk-item][data-value=${JSON.stringify(row)}]`).click({ timeout: 30_000 })
  await expect.poll(() => getActiveWorktreeId(page), { timeout: 30_000 }).toBe(folder)
  await expectShells(page, folder, 1)
}

const processesIn = (page: Page) =>
  page.evaluate(async () => (await window.api.pty.listSessions()).map(({ id }) => id).sort())

/** Adds terminals to the workspace that is shown until it has this many. */
export async function addShells(page: Page, workspaceId: string, count: number) {
  await page.evaluate(
    ({ id, count }) => {
      const state = window.__store!.getState()
      const missing = count - (state.tabsByWorktree[id] ?? []).length
      for (let added = 0; added < missing; added += 1) {
        state.createTab(id)
      }
    },
    { id: workspaceId, count }
  )
  await expectShells(page, workspaceId, count)
}

/** Ends the processes of a workspace that isn't shown, and keeps its terminal tabs. */
export async function endShells(page: Page, workspaceId: string, count: number) {
  const processes = await watchProcesses(page)
  await page.evaluate(
    (id) => window.__store!.getState().shutdownWorktreeTerminals(id, { keepIdentifiers: true }),
    workspaceId
  )
  await expect.poll(processes.ended, { timeout: 30_000 }).toBe(count)
}

/** The processes that each terminal tab of the workspace is connected to. */
export const connectedTo = (page: Page, workspaceId: string) =>
  page.evaluate((id) => {
    const { ptyIdsByTabId, tabsByWorktree } = window.__store!.getState()
    return (tabsByWorktree[id] ?? []).map((tab) => ptyIdsByTabId[tab.id] ?? [])
  }, workspaceId)

/** Waits until each terminal tab of the workspace has its process. */
export async function expectShells(page: Page, workspaceId: string, count: number) {
  await expect
    .poll(
      () =>
        page.evaluate(
          (id) =>
            (window.__store!.getState().tabsByWorktree[id] ?? []).map(({ ptyId }) =>
              Boolean(ptyId)
            ),
          workspaceId
        ),
      { timeout: 60_000 }
    )
    .toEqual(Array.from({ length: count }, () => true))
}

/** Tells which processes Quirky started since, in any workspace. */
export async function watchProcesses(page: Page) {
  const before = await processesIn(page)
  return {
    started: async () => (await processesIn(page)).filter((id) => !before.includes(id)).length,
    ended: async () => {
      const now = await processesIn(page)
      return before.filter((id) => !now.includes(id)).length
    }
  }
}
