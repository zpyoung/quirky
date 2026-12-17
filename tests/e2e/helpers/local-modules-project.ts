import type {} from '../../../src/preload/api-types'
import type { Page } from '@stablyai/playwright-test'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { worktreeRowSurface } from '../worktree-row-locators'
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
