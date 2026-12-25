// Arranges the tabs of a workspace as a person would, and tells what changed about them.
import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import { expect } from './quirky-app'

/** Everything about the tabs of a workspace that someone would notice. */
export async function readTabLayout(page: Page, workspaceId: string) {
  return page.evaluate((id) => {
    const state = window.__store!.getState()
    return {
      tabs: (state.unifiedTabsByWorktree[id] ?? [])
        .map((tab) => ({
          id: tab.id,
          shows: tab.entityId,
          kind: tab.contentType,
          groupId: tab.groupId,
          isPreview: tab.isPreview ?? false,
          isPinned: tab.isPinned ?? false
        }))
        .sort((one, other) => one.id.localeCompare(other.id)),
      groups: (state.groupsByWorktree[id] ?? []).map((group) => ({
        id: group.id,
        order: group.tabOrder,
        activeTabId: group.activeTabId
      })),
      /** The splits with their ratios. */
      splits: state.layoutByWorktree[id] ?? null,
      activeGroupId: state.activeGroupIdByWorktree[id] ?? null
    }
  }, workspaceId)
}

/** The names that the terminal tabs of a workspace were given. */
export const terminalNames = (page: Page, workspaceId: string) =>
  page.evaluate(
    (id) =>
      (window.__store!.getState().tabsByWorktree[id] ?? []).flatMap(({ customTitle }) =>
        customTitle ? [customTitle] : []
      ),
    workspaceId
  )

export type TabLayout = Awaited<ReturnType<typeof readTabLayout>>

export const addedTabs = (before: TabLayout, now: TabLayout) =>
  now.tabs.filter(({ id }) => !before.tabs.some((tab) => tab.id === id))

/** The same layout without the tabs that were added to `before`. */
function withoutAdded(before: TabLayout, now: TabLayout): TabLayout {
  const added = new Set(addedTabs(before, now).map(({ id }) => id))
  return {
    ...now,
    tabs: now.tabs.filter(({ id }) => !added.has(id)),
    groups: now.groups.map((group) => ({
      ...group,
      order: group.order.filter((id) => !added.has(id))
    }))
  }
}

/** Everything that was there is as it was, with exactly these kinds of tabs added. */
export async function expectOnlyAdded(
  page: Page,
  workspaceId: string,
  before: TabLayout,
  kinds: TabLayout['tabs'][number]['kind'][]
) {
  await expect
    .poll(
      async () => {
        const now = await readTabLayout(page, workspaceId)
        const added = addedTabs(before, now)
        return {
          added: added.map(({ kind }) => kind).sort(),
          rest: withoutAdded(before, now)
        }
      },
      { timeout: 30_000 }
    )
    .toEqual({ added: kinds.sort(), rest: before })
}

export const DRAFT = 'export const hello = "not saved yet"\n'

/**
 * Leaves a pinned file and a previewed one on the left, and `src/index.ts` with an unsaved edit in
 * the split on the right. The left side stays the active one.
 */
export async function arrangeTabs(page: Page, workspaceId: string, root: string) {
  const draftId = await page.evaluate(
    ({ workspaceId, root, draft }) => {
      const store = window.__store!
      const open = (
        relativePath: string,
        language: string,
        options: { preview?: boolean; targetGroupId: string }
      ) =>
        store.getState().openFile(
          {
            filePath: `${root}/${relativePath}`,
            relativePath,
            worktreeId: workspaceId,
            language,
            mode: 'edit'
          },
          options
        )
      const left = store.getState().ensureWorktreeRootGroup(workspaceId)
      const right = store.getState().createEmptySplitGroup(workspaceId, left, 'right')
      if (!right) {
        throw new Error('The workspace could not be split')
      }
      const edited = open('src/index.ts', 'typescript', { targetGroupId: right })
      store.getState().setEditorDraft(edited, draft)
      store.getState().markFileDirty(edited, true)
      const pinned = open('CLAUDE.md', 'markdown', { targetGroupId: left })
      const tab = store
        .getState()
        .unifiedTabsByWorktree[workspaceId]?.find(({ entityId }) => entityId === pinned)
      if (!tab) {
        throw new Error('The file that should be pinned has no tab')
      }
      store.getState().pinTab(tab.id)
      open('package.json', 'json', { preview: true, targetGroupId: left })
      store.getState().focusGroup(workspaceId, left)
      return edited
    },
    { workspaceId, root, draft: DRAFT }
  )
  // Main owns the ratios, so one that only the window has is lost with main's next frame.
  await expect
    .poll(
      () =>
        page.evaluate(
          (workspace) =>
            window.api.runtime.call({
              method: 'layout.apply',
              params: {
                command: { type: 'setGroupRatios', workspace, ratios: [{ path: '', ratio: 0.62 }] }
              }
            }),
          workspaceId
        ),
      { timeout: 15_000 }
    )
    .toMatchObject({ ok: true, result: { ok: true } })
  await expect
    .poll(async () => (await readTabLayout(page, workspaceId)).splits)
    .toMatchObject({ type: 'split', ratio: 0.62 })
  const { tabs, groups } = await readTabLayout(page, workspaceId)
  expect(groups).toHaveLength(2)
  expect(tabs.filter(({ isPinned }) => isPinned)).toHaveLength(1)
  expect(tabs.filter(({ isPreview }) => isPreview)).toHaveLength(1)
  return { draftId }
}

export const draftOf = (page: Page, draftId: string) =>
  page.evaluate((id) => {
    const { editorDrafts, openFiles } = window.__store!.getState()
    return {
      text: editorDrafts[id],
      isDirty: openFiles.find((file) => file.id === id)?.isDirty
    }
  }, draftId)

/** Records every workspace that the window showed, and every try to bring the app to the front. */
export async function watchWhatIsShown({ app, page }: { app: ElectronApplication; page: Page }) {
  const reveals = await app.evaluateHandle(({ app: main, BrowserWindow }) => {
    const seen: string[] = []
    // They only take a note, so nothing here ever reaches the screen.
    const record = (owner: object, names: string[]) => {
      for (const name of names) {
        Reflect.set(owner, name, () => void seen.push(name))
      }
    }
    record(main, ['focus', 'show'])
    for (const window of BrowserWindow.getAllWindows()) {
      record(window, ['show', 'showInactive', 'focus', 'moveTop', 'restore'])
      window.on('show', () => seen.push('shown'))
      window.on('focus', () => seen.push('focused'))
    }
    return seen
  })
  const workspaces = await page.evaluateHandle(() => {
    const store = window.__store!
    const seen = [store.getState().activeWorktreeId]
    store.subscribe(({ activeWorktreeId }) => {
      if (seen.at(-1) !== activeWorktreeId) {
        seen.push(activeWorktreeId)
      }
    })
    return seen
  })
  return {
    async expectOnly(workspaceId: string) {
      expect(await workspaces.jsonValue()).toEqual([workspaceId])
      expect(await reveals.jsonValue()).toEqual([])
      expect(
        await app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().every((window) => !window.isVisible())
        )
      ).toBe(true)
    }
  }
}
