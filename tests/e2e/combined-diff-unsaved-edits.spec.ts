import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Locator, Page, TestInfo } from '@stablyai/playwright-test'
import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'
import { installGitStatusReader } from './helpers/desktop-git-status'

const DRAFT = '// unsaved note'

function git(repoPath: string, ...args: string[]): void {
  execFileSync('git', args, { cwd: repoPath, stdio: 'pipe' })
}

function write(repoPath: string, name: string, value: string): void {
  writeFileSync(path.join(repoPath, name), `export const ${path.parse(name).name} = '${value}'\n`)
}

function createRepo(): string {
  const repoPath = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'quirky-unsaved-diff-edits-')))
  git(repoPath, 'init')
  git(repoPath, 'config', 'user.email', 'e2e@test.local')
  git(repoPath, 'config', 'user.name', 'E2E Test')
  const names = ['alpha.ts', 'bravo.ts', 'charlie.ts']
  names.forEach((name) => write(repoPath, name, 'before'))
  git(repoPath, 'add', '-A')
  git(repoPath, 'commit', '-m', 'Initial')
  write(repoPath, 'bravo.ts', 'after')
  write(repoPath, 'charlie.ts', 'after')
  return repoPath
}

async function activateRepo(page: Page, repoPath: string): Promise<string> {
  const repoId = await page.evaluate(async (target) => {
    const repo = await window.__store?.getState().addRepoPath(target)
    if (!repo) {
      throw new Error(`repo not added: ${target}`)
    }
    return repo.id
  }, repoPath)
  const readWorktreeId = (): Promise<string | null> =>
    page.evaluate(async (id) => {
      await window.__store?.getState().fetchWorktrees(id)
      return window.__store?.getState().worktreesByRepo[id]?.[0]?.id ?? null
    }, repoId)
  await expect.poll(readWorktreeId, { timeout: 30_000 }).not.toBeNull()
  const worktreeId = await readWorktreeId()
  if (!worktreeId) {
    throw new Error('worktree did not load')
  }
  await page.evaluate(
    (ids) => {
      window.__store?.getState().setActiveRepo(ids.repoId)
      window.__store?.getState().setActiveWorktree(ids.worktreeId)
    },
    { repoId, worktreeId }
  )
  return worktreeId
}

async function refreshStatus(page: Page, worktreeId: string, repoPath: string): Promise<void> {
  await page.evaluate(
    async (target) => {
      const status = await window.__readGitStatus(target.repoPath)
      window.__store?.getState().setGitStatus(target.worktreeId, status)
    },
    { worktreeId, repoPath }
  )
}

async function viewAllChanges(page: Page, worktreeId: string, repoPath: string): Promise<void> {
  await page.evaluate(
    (target) => window.__store?.getState().openAllDiffs(target.worktreeId, target.repoPath),
    { worktreeId, repoPath }
  )
}

function row(page: Page, key: string): Locator {
  return page.locator(`[data-combined-diff-section-key="${key}"]`)
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const directory = testInfo.outputPath('appearance-screenshots')
  mkdirSync(directory, { recursive: true })
  await page.screenshot({ path: path.join(directory, `${name}.png`) })
}

test.use({ seedTestRepo: false })

test('View all changes keeps an unsaved edit when its file list changes', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  const repoPath = createRepo()
  try {
    const worktreeId = await activateRepo(page, repoPath)
    await installGitStatusReader(page)
    await refreshStatus(page, worktreeId, repoPath)
    await viewAllChanges(page, worktreeId, repoPath)

    const edited = row(page, 'unstaged:charlie.ts')
    const editor = edited.locator('.editor.modified')
    await editor.locator('.view-line').filter({ hasText: "'after'" }).click()
    await page.keyboard.press('End')
    await page.keyboard.type(` ${DRAFT}`)
    await expect(editor).toContainText(DRAFT)

    await test.step('another file joins the list', async () => {
      write(repoPath, 'alpha.ts', 'after')
      await refreshStatus(page, worktreeId, repoPath)
      await viewAllChanges(page, worktreeId, repoPath)
      await expect(row(page, 'unstaged:alpha.ts').locator('.editor.modified')).toContainText(
        "'after'"
      )
      await expect(editor).toContainText(DRAFT)
      await capture(page, testInfo, 'unsaved-edit-file-joined')
    })

    await test.step('the edited file is staged', async () => {
      git(repoPath, 'add', 'charlie.ts')
      await refreshStatus(page, worktreeId, repoPath)
      await viewAllChanges(page, worktreeId, repoPath)
      await expect(row(page, 'staged:charlie.ts')).toBeVisible()
      await expect(editor).toContainText(DRAFT)
      await capture(page, testInfo, 'unsaved-edit-file-staged')
    })

    await test.step('saving writes the edit to its own file', async () => {
      await editor.locator('.view-line').filter({ hasText: DRAFT }).click()
      await page.keyboard.press('ControlOrMeta+S')
      await expect
        .poll(() => readFileSync(path.join(repoPath, 'charlie.ts'), 'utf8'))
        .toBe(`export const charlie = 'after' ${DRAFT}\n`)
      expect(readFileSync(path.join(repoPath, 'alpha.ts'), 'utf8')).not.toContain(DRAFT)
      expect(readFileSync(path.join(repoPath, 'bravo.ts'), 'utf8')).not.toContain(DRAFT)
    })
  } finally {
    rmSync(repoPath, { recursive: true, force: true })
  }
})
