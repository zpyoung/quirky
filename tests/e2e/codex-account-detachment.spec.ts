import type { ElectronApplication } from '@stablyai/playwright-test'
import { randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { getE2ECompletedOnboardingProfile } from './helpers/e2e-completed-onboarding-profile'
import { expect, test } from './helpers/quirky-app'
import { createRestartSession } from './helpers/quirky-restart'
import { waitForSessionReady } from './helpers/store'

test('detaches Codex without stopping a writer or reviving the retained login after restart', async ({
  testRepoPath
}, testInfo) => {
  test.setTimeout(90_000)
  const session = createRestartSession(testInfo)
  let app: ElectronApplication | undefined
  let writer: number | undefined
  try {
    const id = randomUUID()
    const managedHomePath = join(session.userDataDir, 'codex-accounts', id, 'home')
    const account = {
      id,
      email: 'saved-codex@example.test',
      managedHomePath,
      providerAccountId: 'demo-provider-id',
      workspaceAccountId: 'demo-workspace-id',
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    }
    const profile = getE2ECompletedOnboardingProfile()
    writeFileSync(
      join(session.userDataDir, 'quirky-data.json'),
      JSON.stringify({
        ...profile,
        settings: {
          ...profile.settings,
          codexManagedAccounts: [account],
          activeCodexManagedAccountId: id,
          activeCodexManagedAccountIdsByRuntime: { host: id, wsl: {} }
        }
      })
    )

    const sessionId = randomUUID()
    const name = `rollout-2026-12-11T00-00-00-${sessionId}.jsonl`
    const filePath = join(managedHomePath, 'sessions', '2026', '12', '11', name)
    const archivedPath = join(managedHomePath, 'archived_sessions', name)
    mkdirSync(dirname(filePath), { recursive: true })
    mkdirSync(dirname(archivedPath))
    const archive = '{"type":"archive-fixture"}\n'
    const original = `${JSON.stringify({ type: 'session_meta', payload: { id: sessionId, cwd: testRepoPath } })}\n`
    const authPath = join(managedHomePath, 'auth.json')
    const inertLogin = '{"tokens":null}\n'
    writeFileSync(authPath, inertLogin, { mode: 0o600 })
    writeFileSync(join(managedHomePath, '.quirky-managed-home'), `${id}\n`)
    writeFileSync(archivedPath, archive)
    writer = openSync(filePath, 'a')
    writeFileSync(writer, original)

    const start = await session.launch()
    app = start.app
    await waitForSessionReady(start.page)
    await start.page.evaluate(() => {
      const state = window.__store!.getState()
      state.openSettingsPage()
      state.openSettingsTarget({ pane: 'accounts', repoId: null })
    })
    const codex = start.page.locator('#accounts-codex')
    await expect(codex.getByText(account.email)).toBeVisible()
    await codex.getByRole('button', { name: 'Detach account', exact: true }).click()
    const dialog = start.page.getByRole('dialog', { name: 'Detach Codex account?' })
    await expect(dialog.getByText(/without signing it out/)).toBeVisible()
    await dialog.getByRole('button', { name: 'Detach account', exact: true }).click()
    await expect(codex.getByText(account.email)).toHaveCount(0)
    const appended = '{"type":"writer-continued"}\n'
    writeFileSync(writer, appended)
    expect(readFileSync(filePath, 'utf8')).toBe(original + appended)
    expect(readFileSync(archivedPath, 'utf8')).toBe(archive)
    expect(readFileSync(authPath, 'utf8')).toBe(inertLogin)

    await session.close(start.app)
    app = undefined
    const restarted = await session.launch()
    app = restarted.app
    await waitForSessionReady(restarted.page)
    expect(await restarted.page.evaluate(() => window.api.codexAccounts.list())).toMatchObject({
      accounts: [],
      activeAccountId: null
    })
    const settings = await restarted.page.evaluate(() => window.api.settings.get())
    expect(settings.codexDetachedHomes).toEqual([
      {
        id,
        managedHomePath,
        providerAccountId: account.providerAccountId,
        workspaceAccountId: account.workspaceAccountId
      }
    ])
    await expect(
      restarted.page.evaluate(
        ({ filePath, managedHomePath }) =>
          window.api.aiVault.prepareSessionResume({
            agent: 'codex',
            filePath,
            codexHome: managedHomePath,
            executionHostId: 'local'
          }),
        { filePath, managedHomePath }
      )
    ).rejects.toThrow('no longer has a verified account')
  } finally {
    if (writer !== undefined) {
      closeSync(writer)
    }
    await session.dispose(app)
  }
})
