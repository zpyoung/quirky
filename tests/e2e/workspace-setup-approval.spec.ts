import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { RuntimeClient } from '../../src/cli/runtime-client'
import type { CreateWorktreeResult } from '../../src/shared/worktree/create-types'
import { createRuntimeDesktopPairingOffer } from './helpers/paired-electron-client'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

const SETUP = 'printf setup > .setup-ran'
const TAB = 'printf tab > .tab-ran'
const REVIEWED = `${SETUP}\n\n# defaultTabs[2] Review\n${TAB}`
const CHANGED = `${SETUP}\n\n# defaultTabs[2] Changed\n${TAB}`

function initRepo(path: string): void {
  mkdirSync(path, { recursive: true })
  const git = (...args: string[]) => execFileSync('git', ['-C', path, ...args], { stdio: 'pipe' })
  git('init', '-b', 'main')
  for (const title of ['Review', 'Changed']) {
    if (title === 'Changed') {
      git('switch', '-c', 'changed')
    }
    writeFileSync(
      join(path, 'quirky.yaml'),
      `scripts:\n  setup: ${SETUP}\ndefaultTabs:\n  - title: Shell\n  - title: ${title}\n    command: ${TAB}\n`
    )
    git('add', 'quirky.yaml')
    git('-c', 'user.name=Quirky E2E', '-c', 'user.email=e2e@test.local', 'commit', '-m', title)
  }
  git('switch', 'main')
}

test('only the execution host’s exact saved setup runs for local and paired CLI creates', async ({
  quirkyPage: page,
  electronApp
}, testInfo) => {
  test.setTimeout(120_000)
  const repoPath = testInfo.outputPath('setup-repo')
  initRepo(repoPath)
  await waitForSessionReady(page)
  const repoId = await page.evaluate(async (path) => {
    const repo = await window.__store?.getState().addRepoPath(path)
    if (!repo) {
      throw new Error('Could not register the fixture repository')
    }
    return repo.id
  }, repoPath)
  const userDataDir = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const local = new RuntimeClient(userDataDir, 30_000, null, null)
  const remoteProfile = testInfo.outputPath('cli-profile')
  mkdirSync(remoteProfile, { recursive: true })
  const offer = await createRuntimeDesktopPairingOffer(page)
  const paired = new RuntimeClient(remoteProfile, 30_000, offer.pairingUrl, null)
  const reviewedHash = createHash('sha256').update(REVIEWED).digest('hex')
  const changedHash = createHash('sha256').update(CHANGED).digest('hex')

  const create = async (
    client: RuntimeClient,
    name: string,
    baseBranch: string,
    setupDecision: 'run' | 'skip',
    approvedSetupHash?: string
  ) =>
    (
      await client.call<CreateWorktreeResult>('worktree.create', {
        repo: `id:${repoId}`,
        repoHostId: 'local',
        name,
        baseBranch,
        setupDecision,
        approvedSetupHash,
        cliProvenanceRequest: {}
      })
    ).result

  const noGrant = await create(local, 'unapproved', 'main', 'run', reviewedHash)
  expect(noGrant.setupTrustMismatch).toEqual({ contentHash: reviewedHash, scriptContent: REVIEWED })
  expect(noGrant.setup).toBeUndefined()
  expect(noGrant.defaultTabs?.tabs.map(({ title }) => title)).toEqual(['Shell'])

  await page.evaluate(
    async ({ id, contentHash }) => {
      await window.api.ui.set({
        trustedQuirkyHooks: { [id]: { setup: { contentHash, approvedAt: Date.now() } } }
      })
    },
    { id: repoId, contentHash: reviewedHash }
  )

  for (const [client, name] of [
    [local, 'local-approved'],
    [paired, 'paired-approved']
  ] as const) {
    const created = await create(client, name, 'main', 'run')
    expect(created.setupTrustMismatch).toBeUndefined()
    expect(created.defaultTabs?.runCommands).toBe(true)
    await expect.poll(() => existsSync(join(created.worktree.path, '.setup-ran'))).toBe(true)
    await expect.poll(() => existsSync(join(created.worktree.path, '.tab-ran'))).toBe(true)
  }

  await paired.call('ui.set', {
    trustedQuirkyHooks: {
      [repoId]: { setup: { contentHash: changedHash, approvedAt: Date.now() } }
    }
  })
  const changed = await create(paired, 'changed-config', 'changed', 'run', changedHash)
  expect(changed.setupTrustMismatch).toEqual({ contentHash: changedHash, scriptContent: CHANGED })
  expect(changed.setup).toBeUndefined()
  expect(changed.defaultTabs?.tabs.map(({ title }) => title)).toEqual(['Shell'])

  const skipped = await create(paired, 'explicit-skip', 'main', 'skip')
  expect(skipped.setup).toBeUndefined()
  expect(skipped.setupTrustMismatch).toBeUndefined()
  expect(skipped.defaultTabs?.runCommands).toBe(false)
  for (const { worktree } of [noGrant, changed, skipped]) {
    expect(existsSync(join(worktree.path, '.setup-ran'))).toBe(false)
    expect(existsSync(join(worktree.path, '.tab-ran'))).toBe(false)
  }
})

test('folder projects reuse their exact setup grant without launching YAML default tabs', async ({
  quirkyPage: page,
  electronApp
}, testInfo) => {
  const folder = testInfo.outputPath('setup-folder')
  mkdirSync(folder, { recursive: true })
  writeFileSync(
    join(folder, 'quirky.yaml'),
    `scripts:\n  setup: ${SETUP}\ndefaultTabs:\n  - title: Review\n    command: ${TAB}\n`
  )
  await waitForSessionReady(page)
  const repoId = await page.evaluate(async (path) => {
    const result = await window.api.repos.add({ path, kind: 'folder' })
    if ('error' in result) {
      throw new Error(result.error)
    }
    return result.repo.id
  }, folder)
  const userDataDir = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const client = new RuntimeClient(userDataDir, 30_000, null, null)
  const contentHash = createHash('sha256').update(SETUP).digest('hex')
  const create = (name: string) =>
    client.call<CreateWorktreeResult>('worktree.create', {
      repo: `id:${repoId}`,
      name,
      setupDecision: 'run',
      cliProvenanceRequest: {}
    })
  const unapproved = await create('folder-unapproved')
  expect(unapproved.result.setupTrustMismatch).toEqual({ contentHash, scriptContent: SETUP })
  expect(existsSync(join(folder, '.setup-ran'))).toBe(false)
  await page.evaluate(
    async ({ id, hash }) => {
      await window.api.ui.set({
        trustedQuirkyHooks: { [id]: { setup: { contentHash: hash, approvedAt: Date.now() } } }
      })
    },
    { id: repoId, hash: contentHash }
  )
  const approved = await create('folder-approved')
  expect(approved.result.setupTrustMismatch).toBeUndefined()
  await expect.poll(() => existsSync(join(folder, '.setup-ran'))).toBe(true)
  expect(existsSync(join(folder, '.tab-ran'))).toBe(false)
})
