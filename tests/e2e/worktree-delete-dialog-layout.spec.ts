import { expect, test } from './helpers/quirky-app'
import {
  addRepoWithWorkspaces,
  linkWorkspaces,
  writeWorkspaceMeta
} from './helpers/repo-with-workspaces'
import { waitForSessionReady } from './helpers/store'

test.use({ seedTestRepo: false })

for (const scenario of ['single', 'children', 'batch', 'known-dirty'] as const) {
  test(`keeps deletion geometry stable while checking ${scenario} workspaces`, async ({
    quirkyPage: page,
    electronApp
  }, testInfo) => {
    await waitForSessionReady(page)
    if (scenario === 'batch') {
      await page.emulateMedia({ reducedMotion: 'reduce' })
    }
    const { ids } = await addRepoWithWorkspaces(
      page,
      testInfo,
      scenario === 'children' ? 32 : scenario === 'batch' ? 4 : 1
    )
    const [parentId, ...childIds] = ids
    if (!parentId) {
      throw new Error('Missing parent workspace fixture')
    }
    await writeWorkspaceMeta(
      page,
      ids.map((worktreeId, index) => ({
        worktreeId,
        updates: {
          displayName: index === 0 ? 'workspace-with-pending-work' : `child-workspace-${index - 1}`
        }
      }))
    )
    if (scenario === 'children') {
      await linkWorkspaces(
        page,
        childIds.map((childId) => ({ childId, parentId }))
      )
    }
    await electronApp.evaluate(({ ipcMain }, knownDirty) => {
      type RuntimeCall = (
        event: unknown,
        args: { method: string; params?: { worktree?: string } }
      ) => unknown
      const registry: unknown = Reflect.get(ipcMain, '_invokeHandlers')
      const original: unknown = registry instanceof Map ? registry.get('runtime:call') : undefined
      if (typeof original !== 'function') {
        throw new Error('Missing runtime:call IPC handler')
      }
      ipcMain.removeHandler('runtime:call')
      ipcMain.handle('runtime:call', async (event, args: Parameters<RuntimeCall>[1]) => {
        if (args.method !== 'git.status') {
          return original(event, args)
        }
        const workspaceIndex = Number(args.params?.worktree?.match(/workspace-(\d+)$/)?.[1] ?? 0)
        const delay = Promise.withResolvers<void>()
        setTimeout(delay.resolve, 1800 + (workspaceIndex % 3) * 180)
        await delay.promise
        const envelope = { id: 'desktop-ipc', _meta: { runtimeId: 'e2e' } }
        if (workspaceIndex === 3 || (knownDirty && workspaceIndex === 0)) {
          return {
            ...envelope,
            ok: false,
            error: { code: 'runtime_error', message: 'Simulated disconnected execution host' }
          }
        }
        return {
          ...envelope,
          ok: true,
          result: {
            entries:
              workspaceIndex === 2
                ? []
                : [{ path: 'src/pending-work.ts', status: 'modified', area: 'unstaged' }],
            conflictOperation: 'unknown'
          }
        }
      })
    }, scenario === 'known-dirty')
    await page.evaluate(
      ({ mode, parentId, childIds }) => {
        const store = window.__store
        const state = store?.getState()
        const parent = state?.getKnownWorktreeById(parentId)
        if (!store || !state || !parent) {
          throw new Error('Missing registered parent workspace')
        }
        store.setState({
          ...(state.settings
            ? {
                settings: { ...state.settings, theme: mode === 'children' ? 'dark' : 'light' }
              }
            : {}),
          gitStatusByWorktree: {},
          ...(mode === 'known-dirty'
            ? {
                deleteStateByWorktreeId: {
                  [parentId]: {
                    isDeleting: false,
                    error: null,
                    canForceDelete: true,
                    forceDeleteReason: 'dirty',
                    executionHostId: parent.hostId
                  }
                }
              }
            : {})
        })
        state.openModal(
          'delete-worktree',
          mode === 'batch'
            ? { worktreeIds: childIds, allowSkipConfirm: false }
            : { worktreeId: parentId, allowSkipConfirm: false }
        )
      },
      { mode: scenario, parentId, childIds }
    )
    const dialog = page.getByRole('dialog', {
      name: scenario === 'batch' ? 'Delete 3 workspaces?' : 'Delete workspace-with-pending-work?',
      exact: true
    })
    await expect(dialog).toBeVisible()
    await page.waitForTimeout(250)
    await expect(
      dialog.getByText(scenario === 'known-dirty' ? '· Checking…' : 'Checking for changes…').first()
    ).toBeVisible()
    await expect(dialog.getByText(/will be permanently deleted/)).toHaveCount(1)
    await page.screenshot({ path: testInfo.outputPath('checking.png') })
    await dialog.screenshot({ path: testInfo.outputPath('checking-dialog.png') })
    const frames = await page.evaluate(async () => {
      const samples: {
        dialog: number[]
        button: number[]
        targets: number[]
        confirmFocused: boolean
      }[] = []
      const started = performance.now()
      // Why a frame floor too: a loaded runner paints fewer than 21 frames in 2.4 s.
      while (performance.now() - started < 2400 || samples.length <= 20) {
        const dialog = document.querySelector('[data-slot="dialog-content"]')
        // Why not the last button: force delete is a split button whose menu chevron comes last.
        const button = Array.from(
          dialog?.querySelectorAll('[data-slot="dialog-footer"] button:not([aria-haspopup])') ?? []
        ).at(-1)
        if (!(dialog instanceof HTMLElement) || !(button instanceof HTMLElement)) {
          throw new Error('Missing dialog')
        }
        const bounds = (element: Element): number[] => {
          const rect = element.getBoundingClientRect()
          return [rect.x, rect.y, rect.width, rect.height]
        }
        samples.push({
          dialog: bounds(dialog),
          button: bounds(button),
          confirmFocused: document.activeElement === button,
          targets: Array.from(dialog.querySelectorAll('[role="listitem"], [role="region"], div'))
            .filter(
              (element) =>
                element.matches('[role="listitem"], [role="region"]') ||
                /^child-workspace-\d+$/.test(element.textContent ?? '')
            )
            .flatMap(bounds)
        })
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      }
      return samples
    })
    await expect(
      dialog
        .getByText(
          scenario === 'known-dirty'
            ? 'Uncommitted or untracked changes'
            : '1 uncommitted or untracked change',
          { exact: true }
        )
        .first()
    ).toBeVisible()
    if (scenario === 'known-dirty') {
      await expect(dialog.getByText('· Details unavailable')).toBeVisible()
    } else if (scenario !== 'single') {
      await expect(dialog.getByText('No uncommitted or untracked changes')).toBeVisible()
      await expect(dialog.getByText('Changes could not be checked')).toBeVisible()
    }
    await page.screenshot({ path: testInfo.outputPath('loaded.png') })
    await dialog.screenshot({ path: testInfo.outputPath('loaded-dialog.png') })
    expect(frames[0]?.confirmFocused).toBe(true)
    for (const frame of frames) {
      expect(frame).toEqual(frames[0])
    }
    if (scenario === 'known-dirty') {
      await expect(dialog.getByRole('button', { name: /Show loaded paths/ })).toHaveCount(0)
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(dialog).toBeHidden()
      return
    }
    const beforeDetails = await dialog.boundingBox()
    const detailsToggle = dialog.getByRole('button', { name: /Show loaded paths/ }).first()
    const loadedPath = dialog
      .getByRole('region', { name: 'Loaded changed paths' })
      .getByText('src/pending-work.ts', { exact: true })
    await detailsToggle.click()
    await expect(loadedPath).toBeVisible()
    await page.waitForTimeout(250)
    await page.screenshot({ path: testInfo.outputPath('details.png') })
    await dialog.screenshot({ path: testInfo.outputPath('details-dialog.png') })
    if (scenario !== 'single') {
      expect(await dialog.boundingBox()).toEqual(beforeDetails)
    }
    await detailsToggle.click()
    await expect(loadedPath).toBeHidden()
    await expect.poll(() => dialog.boundingBox()).toEqual(beforeDetails)
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(dialog).toBeHidden()
  })
}
