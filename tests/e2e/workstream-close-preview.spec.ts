/// <reference lib="es2024.promise" />

import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { ElectronApplication, Locator, Page, TestInfo } from '@stablyai/playwright-test'
import type {
  ClosePreview,
  Member,
  Workstream
} from '../../src/shared/fork-workstreams/workstream-types'
import { RUNTIME_PROTOCOL_VERSION } from '../../src/shared/protocol-version'
import type { WorkspaceKey } from '../../src/shared/folder-workspace-types'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

const NORTH = 'fixture-north'
const SOUTH = 'fixture-south'
const AT = '2026-12-01T00:00:00.000Z'

type PreviewControls = {
  requests: string[]
  releases: Map<string, () => void>
}
type FixtureGlobal = typeof globalThis & { closePreviewFixture?: PreviewControls }

function response(name: string, keys: readonly WorkspaceKey[], runtimeId?: string): ClosePreview {
  return {
    ...(runtimeId
      ? {
          review: {
            version: 1 as const,
            runtimeId,
            token: 'cedb85da-6af8-4a5e-9a43-000000000001',
            workstreamId: runtimeId,
            workstreamName: `${name} fixture`,
            removableWorkspaceKeys: []
          }
        }
      : {}),
    members: keys.map((workspaceKey, index) => ({
      member: {
        workspaceKey,
        hostId: 'local',
        ownership: 'attached',
        repoIdentity: index === 0 ? 'fixture.invalid/hidden-repo-identity' : null,
        branch: index === 0 ? 'refs/heads/hidden-recorded-branch' : null,
        addedAt: AT,
        addedBy: 'user'
      },
      ...(name ? { displayName: `${name} ${index === 0 ? 'checkout' : 'notes'}` } : {}),
      ...(name && index === 0 ? { repoLabel: `${name} repository` } : {}),
      exists: true,
      dirtyFileCount: 0,
      unpushedCommitCount: 0,
      review: 'none',
      preselectRemove: false
    }))
  }
}

function record(id: string, name: string, members: Member[]): Workstream {
  return {
    id,
    schemaVersion: 1,
    name,
    slug: id,
    ownerHostId: 'local',
    createdAt: AT,
    updatedAt: AT,
    archivedAt: null,
    tracker: null,
    branchBase: 'fixture',
    settings: { workerCap: 3, defaultWorkerAgent: null, liaisonEnabled: false },
    home: { hostId: 'local', workspaceKey: 'folder:home', folderPath: '/fixture/home' },
    orchestrator: {
      agent: 'codex',
      model: null,
      agentSessionId: null,
      providerSessionId: null,
      state: 'stopped',
      restarts: []
    },
    runId: id,
    members,
    todos: [],
    activity: []
  }
}

async function installOwners(app: ElectronApplication, keys: readonly WorkspaceKey[]) {
  await app.evaluate(
    ({ ipcMain }, { north, south, legacy, northReply, southReply, protocol }) => {
      const requests: string[] = []
      const releases = new Map<string, () => void>()
      Object.defineProperty(globalThis, 'closePreviewFixture', { value: { requests, releases } })
      const channel = 'runtimeEnvironments:call'
      ipcMain.removeHandler(channel)
      ipcMain.handle(
        channel,
        async (
          _event,
          args: {
            selector: string
            method: string
            params?: { id?: string; reviewVersion?: number }
          }
        ) => {
          const { selector, method, params } = args
          const ok = (result: unknown) => ({
            id: 'fixture',
            ok: true,
            result,
            _meta: { runtimeId: selector }
          })
          if (method === 'status.get') {
            return ok({
              protocolVersion: protocol,
              minCompatibleMobileVersion: protocol,
              capabilities: []
            })
          }
          if (
            method !== 'workstream.closePreview' ||
            selector !== params?.id ||
            params.reviewVersion !== 1 ||
            (selector !== north && selector !== south)
          ) {
            requests.push(`unexpected:${selector}:${method}:${params?.id}`)
            throw new Error('Unexpected workstream fixture operation')
          }
          requests.push(selector)
          const count = requests.filter((request) => request === selector).length
          if (count === 2) {
            const { promise, resolve } = Promise.withResolvers<void>()
            releases.set(selector, resolve)
            await promise
          }
          return ok(selector === north ? northReply : count === 3 ? legacy : southReply)
        }
      )
      if (!('_invokeHandlers' in ipcMain) || !(ipcMain._invokeHandlers instanceof Map)) {
        throw new Error('Local runtime fixture boundary is unavailable')
      }
      const local = ipcMain._invokeHandlers.get('runtime:call')
      if (typeof local !== 'function') {
        throw new Error('Local runtime handler is unavailable')
      }
      ipcMain.removeHandler('runtime:call')
      ipcMain.handle('runtime:call', (event, args: { method: string }) => {
        if (
          [
            'workstream.closePreview',
            'workstream.closeCommit',
            'workstream.closeReviewed'
          ].includes(args.method)
        ) {
          requests.push(`unexpected:local:${args.method}`)
          throw new Error('No local workstream operation is allowed in this fixture')
        }
        return local(event, args)
      })
    },
    {
      north: NORTH,
      south: SOUTH,
      northReply: response('North', keys, NORTH),
      southReply: response('South', keys, SOUTH),
      legacy: response('', keys),
      protocol: RUNTIME_PROTOCOL_VERSION
    }
  )
}

async function select(page: Page, id: string) {
  await page.evaluate(
    (id) => window.__store?.getState().openModal('close-workstream', { workstreamId: id }),
    id
  )
}

async function release(app: ElectronApplication, page: Page, owner: string) {
  await app.evaluate((_electron, owner) => {
    // SAFETY: this property is installed on this isolated Electron app by installOwners.
    const release = (globalThis as FixtureGlobal).closePreviewFixture?.releases.get(owner)
    if (!release) {
      throw new Error(`No delayed reply for ${owner}`)
    }
    release()
  }, owner)
  await page.evaluate(async (selector) => {
    // Drain the earlier Electron IPC reply before inspecting the renderer.
    await window.api.runtimeEnvironments.call({ selector, method: 'status.get' })
  }, owner)
}

async function capture(page: Page, dialog: Locator, testInfo: TestInfo, name: string) {
  await expect(dialog).toHaveCSS('opacity', '1')
  const box = await dialog.boundingBox()
  if (!box) {
    throw new Error('Close preview is not visible')
  }
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      clip: { ...box, scale: 1 }
    })
    const path = testInfo.outputPath('workstream-close-preview-screenshots', `${name}.png`)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, Buffer.from(data, 'base64'))
  } finally {
    await cdp.detach()
  }
}

test('close preview uses only the selected owner’s labels and ignores late replies', async ({
  electronApp,
  quirkyPage: page,
  seededRepoPath
}, testInfo) => {
  await waitForSessionReady(page)
  const home = await electronApp.evaluate(({ app }) => app.getPath('home'))
  const folderPath = join(home, 'local-catalog-folder')
  await mkdir(folderPath)
  const { worktreeId, localName, localRepo, folder } = await page.evaluate(
    async ({ repoPath, folderPath }) => {
      const store = window.__store
      const state = store?.getState()
      const repo = state?.repos.find((candidate) => candidate.path === repoPath)
      const worktree =
        repo && state?.worktreesByRepo[repo.id]?.find((candidate) => candidate.isMainWorktree)
      if (!store || !repo || !worktree) {
        throw new Error('Local collision fixture is not ready')
      }
      const group = await window.api.projectGroups.create({ name: 'Local catalog group' })
      const folder = await window.api.folderWorkspaces.create({
        projectGroupId: group.id,
        folderPath
      })
      store.setState({ folderWorkspaces: [folder] })
      return {
        worktreeId: worktree.id,
        localName: worktree.displayName,
        localRepo: repo.displayName,
        folder
      }
    },
    { repoPath: seededRepoPath, folderPath }
  )
  const keys = [`worktree:${worktreeId}`, `folder:${folder.id}`] as const
  const members = response('', keys).members.map(({ member }) => member)
  await installOwners(electronApp, keys)
  await page.evaluate(
    ({ north, south }) => {
      window.__store?.setState({
        workstreamsById: { [north.id]: north, [south.id]: south },
        workstreamOwnerEnvironmentById: { [north.id]: north.id, [south.id]: south.id }
      })
    },
    {
      north: record(NORTH, 'North fixture', members),
      south: record(SOUTH, 'Stale South catalog title', members)
    }
  )

  const dialog = page.getByRole('dialog')
  const cancel = dialog.getByRole('button', { name: 'Cancel' })
  const confirm = dialog.getByRole('button', { name: 'Close workstream', exact: true })
  const requests = () =>
    electronApp.evaluate(() => {
      // SAFETY: this property is installed on this isolated Electron app by installOwners.
      return (globalThis as FixtureGlobal).closePreviewFixture?.requests
    })
  const assertLabels = async (name: string) => {
    const gitRow = dialog.getByRole('listitem').filter({ hasText: `${name} checkout` })
    const folderRow = dialog.getByRole('listitem').filter({ hasText: `${name} notes` })
    await expect(gitRow.locator('[data-slot="badge"]')).toHaveText(`${name} repository`)
    await expect(folderRow.locator('[data-slot="badge"]')).toHaveText('Folder')
    await expect(dialog.getByRole('checkbox', { name: `Remove ${name} notes` })).toBeDisabled()
  }

  await select(page, NORTH)
  await assertLabels('North')
  await cancel.click()
  await expect(dialog).toBeHidden()

  await select(page, NORTH)
  await expect.poll(requests).toEqual([NORTH, NORTH])
  await expect(dialog.getByRole('status')).toContainText('Checking each worktree')
  await expect(confirm).toBeDisabled()
  await select(page, SOUTH)
  await assertLabels('South')
  await release(electronApp, page, NORTH)
  await assertLabels('South')
  await expect(dialog.getByText('North checkout', { exact: true })).toHaveCount(0)
  await expect(dialog.getByRole('heading', { name: 'Close South fixture' })).toBeVisible()
  await expect(confirm).toBeEnabled()
  await capture(page, dialog, testInfo, 'selected-owner')
  await cancel.click()
  await expect(dialog).toBeHidden()

  await select(page, SOUTH)
  await expect.poll(requests).toEqual([NORTH, NORTH, SOUTH, SOUTH])
  await cancel.click()
  await expect(dialog).toBeHidden()
  await select(page, SOUTH)
  await expect(dialog.getByText('Workspace name unavailable', { exact: true })).toHaveCount(2)
  await release(electronApp, page, SOUTH)
  await expect(dialog.getByText('Workspace name unavailable', { exact: true })).toHaveCount(2)
  await expect(dialog.getByText('Repository unavailable', { exact: true })).toBeVisible()
  await expect(dialog.getByText('Folder', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('alert')).toContainText('Update the owning host')
  await expect(confirm).toBeDisabled()
  for (const text of [
    'South checkout',
    'South notes',
    'South repository',
    folder.name,
    localName,
    localRepo,
    ...keys,
    'hidden-recorded-branch',
    'hidden-repo-identity'
  ]) {
    await expect(dialog).not.toContainText(text)
  }
  await capture(page, dialog, testInfo, 'older-owner')

  await page.evaluate((id) => {
    window.__store?.setState({ workstreamOwnerEnvironmentById: { [id]: id } })
  }, NORTH)
  await expect(dialog.getByRole('alert')).toHaveText('Couldn’t check the worktrees.')
  await expect(dialog.getByRole('listitem')).toHaveCount(0)
  await expect(confirm).toBeDisabled()
  await cancel.click()
  await expect(dialog).toBeHidden()
  expect(await requests()).toEqual([NORTH, NORTH, SOUTH, SOUTH, SOUTH])
})

test('standing rules explain the owner’s manual review path even with legacy readiness enabled', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  const saved = record('ws_manual_review', 'Manual review fixture', [])
  saved.settings.markReadyAfterQa = true
  await page.evaluate((workstream) => {
    const store = window.__store
    if (!store) {
      throw new Error('Workstream store is unavailable')
    }
    store.setState({ workstreamsById: { [workstream.id]: workstream } })
    store.getState().openWorkstreamDashboard(workstream.id)
  }, saved)

  await page.getByRole('button', { name: 'Standing rules (0)' }).click()
  const sheet = page.getByTestId('standing-rules-sheet')
  await expect(sheet.getByRole('switch', { name: 'Start workers without asking' })).toBeVisible()
  await expect(
    sheet.getByRole('switch', { name: 'Mark PRs ready for review after QA' })
  ).toHaveCount(0)
  await expect(
    sheet.getByText(
      'After QA, mark the draft ready from its review page. Workstreams do not do this automatically.',
      { exact: true }
    )
  ).toBeVisible()
  await sheet.evaluate(async (node) => {
    await Promise.all(node.getAnimations().map((animation) => animation.finished))
  })
  await capture(page, sheet, testInfo, 'manual-review-guidance')
})
