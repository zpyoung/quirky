import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { hostViewSettingsRead } from '../../mobile/src/host-screen/host-screen-operations'
import { sendViewSave } from '../../mobile/src/host-screen/use-host-view-saving'
import type { RpcClient } from '../../mobile/src/transport/rpc-client'
import type { TagEdit } from '../../mobile/src/worktree/workspace-tag-edit'
import { WorkspaceTagEditQueue } from '../../mobile/src/worktree/workspace-tag-edit-queue'
import { viewAfterSave } from '../../mobile/src/worktree/workspace-view-saving'
import {
  INITIAL_MOBILE_VIEW,
  applyDesktopViewSettings,
  hasUnsavedViewEdits,
  type HostViewReads,
  type MobileViewState
} from '../../mobile/src/worktree/workspace-view-settings'
import type { ProjectGroup } from '../../src/shared/project-group-types'
import { MOBILE_TAG_COLORS_RUNTIME_CAPABILITY } from '../../src/shared/worktree-runtime-capabilities'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { openPhoneRpcClient } from './helpers/phone-rpc-client'
import { test, expect } from './helpers/quirky-app'
import {
  waitForActiveWorktree,
  waitForSessionReady,
  waitForSettledWorktreeRecords
} from './helpers/store'

test.use({ quirkyAppExtraEnv: { QUIRKY_BACKGROUND_LAUNCH: '1' } })

async function ready(page: Page): Promise<string> {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await waitForSettledWorktreeRecords(page)
  await page.setViewportSize({ width: 1600, height: 1000 })
  return page.evaluate(() => {
    const store = window.__store!
    const state = store.getState()
    state.setSidebarOpen(true)
    state.setShowSleepingWorkspaces(true)
    state.setHideDefaultBranchWorkspace(false)
    store.setState({ workspaceActivityWindow: 'all' })
    const worktree = state.allWorktrees().find((entry) => entry.branch.endsWith('/e2e-secondary'))
    if (!worktree) {
      throw new Error('expected the seeded secondary worktree')
    }
    return worktree.id
  })
}

async function createFolderWorkspace(page: Page, folderPath: string): Promise<string> {
  return page.evaluate(async (parentPath) => {
    const state = window.__store!.getState()
    const reply = await window.api.runtime.call({
      method: 'projectGroup.create',
      params: { name: 'Team', parentPath, createdFrom: 'folder-scan' }
    })
    const team = (reply as { result: { group: ProjectGroup } }).result.group
    await state.fetchProjectGroups({ runtimeEnvironmentId: null, throwOnError: true })
    const folder = await state.createFolderWorkspace(
      { projectGroupId: team.id, name: 'Team notes', folderPath: parentPath },
      { runtimeEnvironmentId: null }
    )
    if (!folder) {
      throw new Error('creating the folder workspace failed')
    }
    return folder.id
  }, folderPath)
}

/** What the desktop holds: each workspace's own tags, sorted, and each tag's color. */
function desktopTags(page: Page, worktreeId: string, folderId: string) {
  return page.evaluate(
    async (ids) => {
      const state = window.__store!.getState()
      const reply = await window.api.runtime.call({ method: 'worktreeTag.list' })
      const { tags } = (reply as { result: { tags: { name: string; color: string | null }[] } })
        .result
      const worktree = state.allWorktrees().find((entry) => entry.id === ids.worktreeId)
      const folder = state.folderWorkspaces.find((entry) => entry.id === ids.folderId)
      return {
        worktree: [...(worktree?.tags ?? [])].sort(),
        folder: [...(folder?.tags ?? [])].sort(),
        colors: Object.fromEntries(tags.map((tag) => [tag.name, tag.color]))
      }
    },
    { worktreeId, folderId }
  )
}

async function readPhoneView(client: RpcClient, current: MobileViewState) {
  const read = hostViewSettingsRead.interpret(await hostViewSettingsRead.request(client))
  if (!read.accepted) {
    throw new Error('the desktop refused ui.get')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: use-host-view-settings.ts reads ui.get the same way.
  return applyDesktopViewSettings(current, read.value as HostViewReads)
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  const screenshot = await cdp.send('Page.captureScreenshot')
  const file = testInfo.outputPath('appearance-screenshots', `${name}.png`)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, Buffer.from(screenshot.data, 'base64'))
  await testInfo.attach(`${name}.png`, { path: file, contentType: 'image/png' })
  await cdp.detach()
}

test('tags the phone creates, colors, assigns and removes reach the desktop, offline edits on reconnect', async ({
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}, testInfo) => {
  const folderPath = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'quirky-phone-tags-')))
  registerPostElectronShutdownCleanup(async () =>
    rmSync(folderPath, { recursive: true, force: true })
  )
  const worktreeId = await ready(page)
  const folderId = await createFolderWorkspace(page, folderPath)
  const phone = pairMobileClient(await createDesktopMobilePairingOffer(page))
  try {
    expect(await phone.call('status.get')).toMatchObject({
      capabilities: expect.arrayContaining([MOBILE_TAG_COLORS_RUNTIME_CAPABILITY])
    })
    const wire = await openPhoneRpcClient(phone)
    const queue = new WorkspaceTagEditQueue()
    const detach = queue.attach(wire.client)
    const assign = (
      target: 'worktree' | 'folder',
      name: string,
      assigned: boolean,
      createColor?: 'blue' | 'green'
    ): TagEdit => ({
      kind: 'assign',
      host: undefined,
      rowIdentity: target,
      target: target === 'worktree' ? { worktreeId } : { folderWorkspaceId: folderId },
      name,
      assigned,
      ...(createColor ? { createColor } : {})
    })

    queue.add(assign('worktree', 'Backend', true, 'blue'))
    queue.add(assign('folder', 'Backend', true))
    await expect
      .poll(() => queue.getStatus(), { timeout: 30_000 })
      .toEqual({ pending: [], failure: null })
    await expect
      .poll(() => desktopTags(page, worktreeId, folderId), { timeout: 30_000 })
      .toEqual({ worktree: ['Backend'], folder: ['Backend'], colors: { Backend: 'blue' } })
    const chips = page
      .locator('[data-worktree-sidebar]')
      .locator(`[data-worktree-id="${worktreeId}"]`)
      .locator('[data-tag-chip]')
    await expect(chips.filter({ hasText: 'Backend' }).first()).toBeVisible()
    await capture(page, testInfo, 'phone-tag-on-desktop')

    detach()
    wire.disconnect()
    queue.add({ kind: 'recolor', host: undefined, name: 'Backend', color: 'red' })
    queue.add(assign('folder', 'Backend', false))
    // Short, so both chips fit on the row and neither folds into +N.
    queue.add(assign('worktree', 'Docs', true, 'green'))
    expect(queue.getStatus().pending).toHaveLength(3)
    expect(await desktopTags(page, worktreeId, folderId)).toEqual({
      worktree: ['Backend'],
      folder: ['Backend'],
      colors: { Backend: 'blue' }
    })

    await wire.connect()
    queue.attach(wire.client)
    await expect
      .poll(() => desktopTags(page, worktreeId, folderId), { timeout: 30_000 })
      .toEqual({
        worktree: ['Backend', 'Docs'],
        folder: [],
        colors: { Backend: 'red', Docs: 'green' }
      })
    await expect.poll(() => queue.getStatus()).toEqual({ pending: [], failure: null })
    await expect(chips.filter({ hasText: 'Docs' }).first()).toBeVisible()
    await capture(page, testInfo, 'phone-tags-after-reconnect')

    // Only the desktop can tell every server about a delete, so the phone may not.
    expect(await phone.request('worktreeTag.delete', { name: 'Backend' })).toMatchObject({
      ok: false,
      error: { code: 'forbidden' }
    })
  } finally {
    phone.dispose()
  }
})

test('a view the phone saves shows on the desktop without changing the view open there', async ({
  quirkyPage: page
}, testInfo) => {
  await ready(page)
  const phone = pairMobileClient(await createDesktopMobilePairingOffer(page))
  try {
    const { client } = await openPhoneRpcClient(phone)
    const { capabilities } = await phone.call<{ capabilities: string[] }>('status.get')
    let view = await readPhoneView(client, INITIAL_MOBILE_VIEW)
    view = { ...view, groupBy: 'none', filters: { ...view.filters, tags: ['backend'] } }
    const create = {
      kind: 'new',
      id: 'view-from-phone',
      name: 'From phone',
      starred: true,
      createdAt: 1
    } as const
    const saved = await sendViewSave(client, create, view, capabilities)
    if (!saved.ok) {
      throw new Error(saved.error)
    }
    view = viewAfterSave(view, view, saved.views, create)
    expect(view.activeViewId).toBe(create.id)

    const strip = page.locator('[data-workspace-view-strip]')
    await expect(strip.locator(`[data-view-tab="${create.id}"]`)).toContainText('From phone')
    await expect(strip.locator('[data-view-tab="all"]')).toHaveAttribute('aria-selected', 'true')
    await capture(page, testInfo, 'phone-view-on-desktop')

    // An edit to the view on the desktop shows on the phone that has it open.
    await page.evaluate((id) => {
      const state = window.__store!.getState()
      state.setSavedWorkspaceViews(
        state.savedWorkspaceViews.map((entry) =>
          entry.id === id ? { ...entry, sortBy: 'name' } : entry
        )
      )
    }, create.id)
    await expect
      .poll(async () => (view = await readPhoneView(client, view)).sortBy, { timeout: 30_000 })
      .toBe('name')
    expect(hasUnsavedViewEdits(view)).toBe(false)

    view = { ...view, groupBy: 'repo' }
    const changes = { kind: 'changes' } as const
    expect(await sendViewSave(client, changes, view, capabilities)).toMatchObject({
      ok: true
    })
    await expect
      .poll(() =>
        page.evaluate((id) => {
          const entry = window
            .__store!.getState()
            .savedWorkspaceViews.find((candidate) => candidate.id === id)
          return entry && [entry.groupBy, entry.sortBy, entry.filters.tags]
        }, create.id)
      )
      .toEqual(['repo', 'name', ['backend']])
  } finally {
    phone.dispose()
  }
})
