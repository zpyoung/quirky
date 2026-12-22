import { openSidebarProjectDialog } from './helpers/sidebar-project-dialog'
import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

const tempRoots: string[] = []

async function createCloneFixture(): Promise<{
  sourcePath: string
  destinationParent: string
}> {
  // Why: realpathSync so the path the test asserts on matches the store's
  // repo.path on macOS, where os.tmpdir() (/var/...) symlinks to /private/var/...
  // and the app canonicalizes repo.path via `git rev-parse --show-toplevel`.
  const rootPath = realpathSync(
    await mkdtemp(path.join(os.tmpdir(), 'quirky-e2e-add-project-clone-'))
  )
  tempRoots.push(rootPath)

  const sourcePath = path.join(rootPath, 'default-checkout-source')
  const destinationParent = path.join(rootPath, 'clones')

  mkdirSync(sourcePath, { recursive: true })
  mkdirSync(destinationParent, { recursive: true })
  execFileSync('git', ['init'], { cwd: sourcePath, stdio: 'pipe' })
  execFileSync('git', ['config', 'user.email', 'e2e@test.local'], {
    cwd: sourcePath,
    stdio: 'pipe'
  })
  execFileSync('git', ['config', 'user.name', 'E2E Test'], { cwd: sourcePath, stdio: 'pipe' })
  writeFileSync(path.join(sourcePath, 'README.md'), '# Default checkout source\n')
  execFileSync('git', ['add', 'README.md'], { cwd: sourcePath, stdio: 'pipe' })
  execFileSync('git', ['commit', '-m', 'Initial commit'], { cwd: sourcePath, stdio: 'pipe' })
  execFileSync('git', ['branch', '-M', 'main'], { cwd: sourcePath, stdio: 'pipe' })

  return { sourcePath, destinationParent }
}

async function createLinkedWorktreeFixture(): Promise<{
  mainPath: string
  siblingPath: string
}> {
  // Why: realpathSync so mainPath matches the store's repo.path on macOS, where
  // os.tmpdir() (/var/...) symlinks to /private/var/... and the app canonicalizes
  // repo.path via `git rev-parse --show-toplevel` on add.
  const rootPath = realpathSync(
    await mkdtemp(path.join(os.tmpdir(), 'quirky-e2e-add-project-linked-'))
  )
  tempRoots.push(rootPath)

  const mainPath = path.join(rootPath, 'linked-source')
  const siblingPath = path.join(rootPath, 'linked-feature')

  mkdirSync(mainPath, { recursive: true })
  execFileSync('git', ['init'], { cwd: mainPath, stdio: 'pipe' })
  execFileSync('git', ['config', 'user.email', 'e2e@test.local'], {
    cwd: mainPath,
    stdio: 'pipe'
  })
  execFileSync('git', ['config', 'user.name', 'E2E Test'], { cwd: mainPath, stdio: 'pipe' })
  writeFileSync(path.join(mainPath, 'README.md'), '# Linked source\n')
  execFileSync('git', ['add', 'README.md'], { cwd: mainPath, stdio: 'pipe' })
  execFileSync('git', ['commit', '-m', 'Initial commit'], { cwd: mainPath, stdio: 'pipe' })
  execFileSync('git', ['branch', '-M', 'main'], { cwd: mainPath, stdio: 'pipe' })
  execFileSync('git', ['worktree', 'add', '-b', 'feature', siblingPath], {
    cwd: mainPath,
    stdio: 'pipe'
  })

  return { mainPath, siblingPath }
}

test.afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

test.describe('Add project default checkout', () => {
  test('clones a repo and opens the default checkout without the setup-choice modal', async ({
    quirkyPage
  }) => {
    await waitForSessionReady(quirkyPage)
    const fixture = await createCloneFixture()

    await openSidebarProjectDialog(quirkyPage)
    const addDialog = quirkyPage.getByRole('dialog', { name: /Add a project/i })
    await expect(addDialog).toBeVisible()
    await addDialog.getByRole('button', { name: /Clone from URL/i }).click()

    const cloneDialog = quirkyPage.getByRole('dialog', { name: /Clone from URL/i })
    await expect(cloneDialog).toBeVisible()
    await cloneDialog.getByPlaceholder('https://github.com/user/repo.git').fill(fixture.sourcePath)
    await cloneDialog.getByPlaceholder('/path/to/destination').fill(fixture.destinationParent)
    await cloneDialog.getByRole('button', { name: /^Clone$/ }).click()

    await expect(quirkyPage.getByRole('dialog', { name: /Repo added/i })).toBeHidden()
    await expect(quirkyPage.getByText('Use existing worktrees')).toBeHidden()
    await expect(quirkyPage.getByText('Create a new worktree')).toBeHidden()

    await expect
      .poll(
        () =>
          quirkyPage.evaluate((cloneName) => {
            const state = window.__store?.getState()
            if (!state) {
              return null
            }
            const repo = state.repos.find((candidate) => candidate.displayName === cloneName)
            if (!repo) {
              return null
            }
            const worktrees = state.worktreesByRepo[repo.id] ?? []
            const defaultCheckout = worktrees.find((worktree) => worktree.isMainWorktree)
            const normalizedDefaultCheckoutPath = defaultCheckout?.path.replace(/\\/g, '/') ?? null
            return {
              activeCheckoutIsDefault: state.activeWorktreeId === defaultCheckout?.id,
              defaultCheckoutLooksCloned:
                normalizedDefaultCheckoutPath?.endsWith(`/clones/${cloneName}`) ?? false,
              oldSetupModalOpen: state.activeModal === 'project-added'
            }
          }, path.basename(fixture.sourcePath)),
        {
          timeout: 30_000,
          message: 'cloned repo default checkout was not opened'
        }
      )
      .toEqual({
        activeCheckoutIsDefault: true,
        defaultCheckoutLooksCloned: true,
        oldSetupModalOpen: false
      })
  })

  test('keeps sibling git worktrees hidden when opening the default checkout', async ({
    quirkyPage
  }) => {
    await waitForSessionReady(quirkyPage)
    const fixture = await createLinkedWorktreeFixture()

    await quirkyPage.evaluate((folderPath) => {
      window.__store?.getState().openModal('confirm-add-project-from-folder', { folderPath })
    }, fixture.mainPath)
    const addProjectDialog = quirkyPage.getByRole('dialog', { name: /^Add Project$/i })
    await expect(addProjectDialog).toBeVisible()
    await addProjectDialog.getByRole('button', { name: /^Add Project$/ }).click()

    await expect(addProjectDialog).toBeHidden()
    await expect(quirkyPage.getByRole('dialog', { name: /Repo added/i })).toBeHidden()
    await expect(quirkyPage.getByText('Use existing worktrees')).toBeHidden()

    await expect
      .poll(
        () =>
          quirkyPage.evaluate((mainPath) => {
            const state = window.__store?.getState()
            if (!state) {
              return null
            }
            const repo = state.repos.find((candidate) => candidate.path === mainPath)
            if (!repo) {
              return null
            }
            const worktrees = state.worktreesByRepo[repo.id] ?? []
            const defaultCheckout = worktrees.find((worktree) => worktree.isMainWorktree)
            const detected = state.detectedWorktreesByRepo[repo.id]?.worktrees ?? []
            return {
              activeCheckoutIsDefault: state.activeWorktreeId === defaultCheckout?.id,
              linkedRepoVisibility: repo.externalWorktreeVisibility,
              visibleBranches: worktrees.map((worktree) => worktree.branch).sort(),
              hiddenBranches: detected
                .filter((worktree) => !worktree.visible)
                .map((worktree) => worktree.branch)
            }
          }, fixture.mainPath),
        {
          timeout: 30_000,
          message: 'the default checkout did not open with linked worktrees left hidden'
        }
      )
      .toEqual({
        activeCheckoutIsDefault: true,
        linkedRepoVisibility: undefined,
        visibleBranches: ['refs/heads/main'],
        hiddenBranches: ['refs/heads/feature']
      })
  })
})
