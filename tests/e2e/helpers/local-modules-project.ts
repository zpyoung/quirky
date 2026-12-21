import type {} from '../../../src/preload/api-types'
import type { ElectronApplication, Locator, Page, TestInfo } from '@stablyai/playwright-test'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { LOCAL_MODULE_SCHEME } from '../../../src/shared/local-modules/artifacts'
import type { LocalModuleResult } from '../../../src/shared/local-modules/control'
import { worktreeRowSurface } from '../worktree-row-locators'
import { waitForRichMarkdownEditor } from './markdown-editor-fixture'
import type { LocalModulesProductDriver } from './local-modules-product-driver'
import { expect } from './quirky-app'

export async function addLocalModulesProjects(
  page: Page,
  projects: { path: string; displayName: string; kind?: 'git' | 'folder' }[]
): Promise<string[]> {
  const ids = await page.evaluate(async (inputs) => {
    const worktrees: string[] = []
    for (const project of inputs) {
      const result = await window.api.repos.add(project)
      if ('error' in result) {
        throw new Error(result.error)
      }
      const primary = (await window.api.worktrees.list({ repoId: result.repo.id })).find(
        (worktree) => worktree.isMainWorktree
      )
      if (!primary) {
        throw new Error(`No primary workspace in ${project.path}`)
      }
      worktrees.push(primary.id)
    }
    return worktrees
  }, projects)
  for (const id of ids) {
    await expect(worktreeRowSurface(page, id)).toBeVisible({ timeout: 30_000 })
  }
  return ids
}

export function replaceLocalModuleSource(
  source: string,
  anchor: string,
  replacement: string
): string {
  const index = source.indexOf(anchor)
  if (index === -1 || source.includes(anchor, index + anchor.length)) {
    throw new Error(`Expected one source anchor: ${anchor}`)
  }
  return source.slice(0, index) + replacement + source.slice(index + anchor.length)
}

export type LocalModulesFolder = {
  root: string
  source(id: string): string
  write(id: string, source: string): Promise<void>
  dispose(): Promise<void>
}

export async function createLocalModulesFolder(
  moduleIds: readonly string[]
): Promise<LocalModulesFolder> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'quirky-local-modules-folder-')))
  const originals = new Map<string, string>()
  const write = async (id: string, source: string): Promise<void> => {
    const path = join(root, id)
    const directory = dirname(path)
    // Like an editor's atomic save, publish complete bytes to the real source watcher.
    const staged = join(directory, `.${randomUUID()}.tmp`)
    await mkdir(directory, { recursive: true })
    try {
      await writeFile(staged, source)
      await rename(staged, path)
    } catch (error) {
      await rm(staged, { force: true })
      throw error
    }
  }
  const dispose = () => rm(root, { recursive: true, force: true })
  try {
    for (const id of moduleIds) {
      const source = await readFile(join(process.cwd(), id), 'utf8')
      originals.set(id, source)
      await write(id, source)
    }
  } catch (error) {
    await dispose()
    throw error
  }
  return {
    root,
    write,
    dispose,
    source(id: string): string {
      const source = originals.get(id)
      if (source === undefined) {
        throw new Error(`No installed source fixture for ${id}`)
      }
      return source
    }
  }
}

export const DIRECTORY = 'src/renderer/src/components/right-sidebar/'
export const TOOLBAR = `${DIRECTORY}FileExplorerToolbar.tsx`
export const HELPER = `${DIRECTORY}folder-label.ts`
const BARREL = `${DIRECTORY}folder-labels/index.ts`
const LINKED_STYLE = `${DIRECTORY}folder-label.css`
const LINKED_ICON = `${DIRECTORY}folder-label.svg`
export const SHARED_STYLE = 'src/renderer/src/assets/rich-markdown-editor.css'
export const PROJECT = 'Local notes folder'
export const NOTES = 'notes.md'
export const NOTE_TEXT = 'A note in the ordinary folder.'
export const STYLE_PROPERTY = '--quirky-local-proof-window'
export const LINKED_PROPERTY = '--quirky-local-proof-folder'
export const TIMEOUT = 30_000

export function bindingId(result: LocalModuleResult): string {
  if (!result.bindingId || result.status.error) {
    throw new Error(`Expected an accepted source binding: ${JSON.stringify(result)}`)
  }
  return result.bindingId
}

export async function expectPackagedEntry(app: ElectronApplication, page: Page, name: string) {
  const { packaged, appPath } = await app.evaluate(({ app }) => ({
    packaged: app.isPackaged,
    appPath: app.getAppPath()
  }))
  expect(packaged).toBe(true)
  expect(appPath).toMatch(/\/Contents\/Resources\/app\.asar$/)
  const url = pathToFileURL(join(appPath, 'out', 'renderer', name)).href
  await expect(page).toHaveURL(url, { timeout: TIMEOUT })
  return url
}

export async function expectHidden(app: ElectronApplication) {
  expect(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every((window) => !window.isVisible() && !window.isFocused())
    )
  ).toBe(true)
}

export async function activateWorkspace(page: Page, id: string) {
  // The active tab strip also carries data-worktree-id, but only the list option marks selection.
  const row = page
    .getByRole('listbox', { name: 'Worktrees', exact: true })
    .getByRole('option')
    .and(page.locator(`[data-worktree-id=${JSON.stringify(id)}]`))
  await row.locator('[data-worktree-card-surface]').click({ timeout: TIMEOUT })
  await expect(row).toHaveAttribute('aria-current', 'page', { timeout: TIMEOUT })
}

const pagesWithNotificationHandlers = new WeakSet()

export async function dismissObstructingNotifications(page: Page) {
  if (pagesWithNotificationHandlers.has(page)) {
    return
  }
  // The packaged updater can appear after startup or a reload. Let Playwright
  // dismiss the real cards before actions, including when retrying an obstructed click.
  for (const name of ['Dismiss tip', 'Dismiss update']) {
    await page.addLocatorHandler(page.getByRole('button', { name, exact: true }), (button) =>
      button.click({ timeout: TIMEOUT })
    )
  }
  pagesWithNotificationHandlers.add(page)
}

export async function addNotesFolder(page: Page, folder: LocalModulesFolder) {
  await dismissObstructingNotifications(page)
  await folder.write(NOTES, `${NOTE_TEXT}\n`)
  const [id] = await addLocalModulesProjects(page, [
    {
      path: folder.root,
      displayName: PROJECT,
      kind: 'folder'
    }
  ])
  if (!id) {
    throw new Error('The note folder was not registered as a workspace')
  }
  await activateWorkspace(page, id)
  return id
}

export function fileRow(page: Page, name: string): Locator {
  return page.locator('[data-file-explorer-row]').filter({ hasText: name })
}

export function toolbarTitle(page: Page): Locator {
  return page.locator('[data-explorer-toolbar] > span[title]')
}

export async function openExplorer(page: Page, surface: 'desktop' | 'web' = 'desktop') {
  const title = toolbarTitle(page)
  if (await title.isVisible()) {
    return
  }
  if (surface === 'desktop') {
    const files = page
      .getByRole('navigation', { name: 'Right stripe', exact: true })
      .getByRole('button', { name: 'Files', exact: true })
    // The button toggles the dock slot. Do not close it if its contents are still mounting.
    if ((await files.getAttribute('aria-pressed', { timeout: TIMEOUT })) !== 'true') {
      await files.click({ timeout: TIMEOUT })
    }
    await expect(files).toHaveAttribute('aria-pressed', 'true', { timeout: TIMEOUT })
  } else {
    const toggle = page.getByRole('button', { name: 'Toggle right sidebar', exact: true })
    const close = toggle.and(page.locator('.right-sidebar-header-drag button'))
    await expect(toggle).toBeVisible({ timeout: TIMEOUT })
    // The activity tabs can have bounding boxes even while clipped by the closed sidebar.
    // The close control, unlike the open control, lives in the sidebar header itself.
    if (!(await close.isVisible())) {
      await toggle.click({ timeout: TIMEOUT })
    }
    const explorerName = /^Explorer(?:\s|\(|$)/
    const explorer = page.getByRole('button', { name: explorerName }).filter({ visible: true })
    const overflow = page
      .getByRole('button', { name: /^More sidebar tabs/ })
      .filter({ visible: true })
    await expect(title.or(explorer).or(overflow).filter({ visible: true }).first()).toBeVisible({
      timeout: TIMEOUT
    })
    if (!(await title.isVisible())) {
      if (await explorer.isVisible()) {
        await explorer.click({ timeout: TIMEOUT })
      } else {
        await overflow.click({ timeout: TIMEOUT })
        await page.getByRole('menuitem', { name: explorerName }).click({ timeout: TIMEOUT })
      }
    }
  }
  await expect(title, `the ${surface} file explorer toolbar should be rendered`).toBeVisible({
    timeout: TIMEOUT
  })
}

export function noteRow(page: Page): Locator {
  return fileRow(page, NOTES).filter({ has: page.getByText(NOTES, { exact: true }) })
}

export async function expectNotesEditor(page: Page, text: string) {
  const editor = await waitForRichMarkdownEditor(page)
  await expect(page.locator('.editor-header-path-file')).toHaveText(NOTES, { timeout: TIMEOUT })
  await expect(editor).toContainText(text, { timeout: TIMEOUT })
  return editor
}

export function titleEdit(folder: LocalModulesFolder, expression: string): string {
  // Keep the original title attribute; the child is the text users see.
  return replaceLocalModuleSource(
    folder.source(TOOLBAR),
    '\n        {repoName}\n',
    `\n        {${expression}}\n`
  )
}

export function rootStyle(page: Page): Locator {
  return page.locator('html')
}

export function editSharedStyle(source: LocalModulesFolder, value: string) {
  return source.write(
    SHARED_STYLE,
    `${source.source(SHARED_STYLE)}\n.native-shell { ${STYLE_PROPERTY}: ${value}; }\n`
  )
}

type Entry = 'index' | 'popout' | 'space'

export async function expectConvergence(driver: LocalModulesProductDriver, entries: Entry[]) {
  await expect
    .poll(
      async () => {
        const { revision, windows } = await driver.status()
        return windows
          .map((window) => ({
            entry: window.entry,
            current: window.activeRevision === revision && window.error === undefined
          }))
          .sort((a, b) => (a.entry ?? '').localeCompare(b.entry ?? ''))
      },
      { timeout: TIMEOUT }
    )
    .toEqual(
      entries
        .map((entry) => ({ entry, current: true }))
        .sort((a, b) => a.entry.localeCompare(b.entry))
    )
}

export async function screenshot(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(`${name}.png`)
  await page.screenshot({ path, animations: 'disabled' })
  await info.attach(name, { path, contentType: 'image/png' })
}

export function folderLabelSource(label: string): string {
  return `export function folderLabel(name: string): string { return name + ${JSON.stringify(` · ${label}`)} }\n`
}

export function writeFolderIcon(source: LocalModulesFolder, width: number) {
  return source.write(
    LINKED_ICON,
    `\u003csvg xmlns="http://www.w3.org/2000/svg" width="${width}" height="12"\u003e\u003crect width="${width}" height="12" fill="#227788"/\u003e\u003c/svg\u003e\n`
  )
}

export async function writeFolderExplorerModules(source: LocalModulesFolder, label: string) {
  await source.write(HELPER, folderLabelSource(label))
  await source.write(BARREL, "export { folderLabel } from '../folder-label'\n")
  await writeFolderIcon(source, 12)
  await source.write(
    LINKED_STYLE,
    `[data-explorer-toolbar] { ${LINKED_PROPERTY}: linked; }\n` +
      '[data-explorer-toolbar] > span[title] { background: url("./folder-label.svg") no-repeat right center; }\n'
  )
  const styled = replaceLocalModuleSource(
    titleEdit(source, 'folderLabel(repoName)'),
    'min-w-0 flex-1 truncate text-xs font-medium text-foreground',
    'min-w-0 flex-1 truncate text-xs font-medium text-foreground z-[31415]'
  )
  await source.write(
    TOOLBAR,
    `import { folderLabel } from './folder-labels'\nimport './folder-label.css'\n${styled}`
  )
}

export async function expectFolderIcon(page: Page, width: number) {
  await expect
    .poll(
      () =>
        toolbarTitle(page).evaluate(async (element, scheme) => {
          const url = getComputedStyle(element).backgroundImage.match(/^url\("([^"]+)"\)$/)?.[1]
          if (!url?.startsWith(`${scheme}://artifact/`)) {
            return null
          }
          const image = new Image()
          image.src = url
          await image.decode()
          return { width: image.naturalWidth, height: image.naturalHeight }
        }, LOCAL_MODULE_SCHEME),
      { timeout: TIMEOUT, message: 'Files should use and decode the current local SVG asset' }
    )
    .toEqual({ width, height: 12 })
}
