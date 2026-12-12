import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Locator, Page, TestInfo } from '@stablyai/playwright-test'
import type { TerminalPaneLayoutNode } from '../../src/shared/terminal-tab-types'
import { test, expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

const tempRoots: string[] = []
const TAGS_IN_ASSIGNMENT_ORDER = ['urgent', 'release-2.4', 'flaky-ci', 'needs-design']
const TAGS_STORED_ALPHABETICALLY = ['flaky-ci', 'needs-design', 'release-2.4', 'urgent']
const SIDEBAR_WIDTHS = [340, 240]

test.afterAll(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

async function openSidebarAtWidth(page: Page, sidebarWidth: number): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 900 })
  await waitForSessionReady(page)
  await page.evaluate(async (width) => {
    await window.api.ui.set({ sidebarWidth: width })
  }, sidebarWidth)
  await page.reload()
  await waitForSessionReady(page)
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const screenshot = testInfo.outputPath('appearance-screenshots', `${name}.png`)
    await mkdir(path.dirname(screenshot), { recursive: true })
    await writeFile(screenshot, Buffer.from(data, 'base64'))
    await testInfo.attach(name, { path: screenshot, contentType: 'image/png' })
  } finally {
    await cdp.detach()
  }
}

async function seedGroupNeedingYou(page: Page, folderPath: string): Promise<string> {
  return page.evaluate(async (folder) => {
    const state = window.__store?.getState()
    if (!state) {
      throw new Error('window.__store is not available')
    }
    state.setActiveView('terminal')
    state.setSidebarOpen(true)
    state.setGroupBy('repo')
    const group = await window.api.projectGroups.create({
      name: 'Attention group',
      parentPath: folder,
      createdFrom: 'folder-scan'
    })
    await state.fetchProjectGroups({ runtimeEnvironmentId: null, throwOnError: true })
    const folderWorkspace = await state.createFolderWorkspace(
      { projectGroupId: group.id, name: 'Needs you folder', folderPath: folder },
      { runtimeEnvironmentId: null }
    )
    if (!folderWorkspace) {
      throw new Error('Could not seed the folder workspace')
    }
    window.__store?.setState((current) => ({
      folderWorkspaces: current.folderWorkspaces.map((candidate) =>
        candidate.id === folderWorkspace.id ? { ...candidate, isUnread: true } : candidate
      )
    }))
    return group.id
  }, folderPath)
}

/** A same-named group on another owner host is what makes the sidebar label both owners. */
async function ensureSameNamedGroupOnOtherHost(page: Page, localGroupId: string): Promise<void> {
  await page.evaluate((id) => {
    window.__store?.setState((current) => {
      const local = current.projectGroups.find((candidate) => candidate.id === id)
      const folder = current.folderWorkspaces.find((candidate) => candidate.projectGroupId === id)
      if (!local || !folder) {
        return {}
      }
      return {
        projectGroups: current.projectGroups.some((group) => group.id === 'e2e-remote-group')
          ? current.projectGroups
          : [
              ...current.projectGroups,
              { ...local, id: 'e2e-remote-group', executionHostId: 'ssh:scratch-host' }
            ],
        folderWorkspaces: current.folderWorkspaces.some(
          (candidate) => candidate.id === 'e2e-remote-folder'
        )
          ? current.folderWorkspaces
          : [
              ...current.folderWorkspaces,
              { ...folder, id: 'e2e-remote-folder', projectGroupId: 'e2e-remote-group' }
            ]
      }
    })
  }, localGroupId)
}

async function expectCountClearOfActions(header: Locator, mode: string): Promise<void> {
  const count = header.locator('[data-folded-attention]')
  const actions = header.locator('[data-repo-header-actions]')
  await expect(count, `${mode}: attention count`).toBeVisible()
  await expect(actions, `${mode}: actions revealed`).toHaveCSS('opacity', '1')
  const countBox = await count.boundingBox()
  const actionsBox = await actions.boundingBox()
  if (!countBox || !actionsBox) {
    throw new Error(`${mode}: count or actions have no box`)
  }
  expect(countBox.width, `${mode}: count keeps its width`).toBeGreaterThanOrEqual(16)
  expect(
    countBox.x + countBox.width,
    `${mode}: count ends left of the actions`
  ).toBeLessThanOrEqual(actionsBox.x + 0.5)
  expect(await actions.getByRole('button').count(), `${mode}: actions stay`).toBeGreaterThanOrEqual(
    2
  )
  await expect(header.locator('[data-repo-header-collapse-affordance]')).toHaveCount(1)
}

for (const sidebarWidth of SIDEBAR_WIDTHS) {
  for (const ownerHostLabelled of [false, true]) {
    const hostNote = ownerHostLabelled ? 'with an owner host label' : 'without a host label'
    test(`a collapsed group's attention count stays clear of its hover actions at ${sidebarWidth}px ${hostNote}`, async ({
      quirkyPage: page
    }, testInfo) => {
      const folderPath = realpathSync(
        mkdtempSync(path.join(os.tmpdir(), 'quirky-e2e-group-count-'))
      )
      tempRoots.push(folderPath)
      await openSidebarAtWidth(page, sidebarWidth)

      const groupId = await seedGroupNeedingYou(page, folderPath)
      const header = page.locator(
        `[data-worktree-sidebar] [data-project-group-header-id="${groupId}"]`
      )
      await expect(header).toBeVisible()
      if (ownerHostLabelled) {
        try {
          await expect
            .poll(
              async () => {
                await ensureSameNamedGroupOnOtherHost(page, groupId)
                return header.getAttribute('aria-label')
              },
              { timeout: 15_000 }
            )
            .toMatch(/^Attention group — /)
        } catch (error) {
          const dump = await page.evaluate(() => ({
            groups: window.__store
              ?.getState()
              .projectGroups.map((group) => ({ id: group.id, host: group.executionHostId })),
            headers: [...document.querySelectorAll('[data-project-group-header-id]')].map(
              (element) => element.getAttribute('data-project-group-header-id')
            )
          }))
          throw new Error(`no host label: ${JSON.stringify(dump)}`, { cause: error })
        }
      }
      if ((await header.getAttribute('aria-expanded')) === 'true') {
        await header.click()
      }
      await expect(header).toHaveAttribute('aria-expanded', 'false')
      try {
        await expect
          .poll(
            async () => {
              await page.evaluate((id) => {
                window.__store?.setState((current) => ({
                  folderWorkspaces: current.folderWorkspaces.map((candidate) =>
                    candidate.projectGroupId === id ? { ...candidate, isUnread: true } : candidate
                  )
                }))
              }, groupId)
              return header.locator('[data-folded-attention]').count()
            },
            { timeout: 15_000 }
          )
          .toBe(1)
      } catch (error) {
        const dump = await page.evaluate((id) => {
          const state = window.__store?.getState()
          return {
            headers: [...document.querySelectorAll('[data-project-group-header-id]')].map(
              (element) => ({
                id: element.getAttribute('data-project-group-header-id'),
                label: element.getAttribute('aria-label'),
                text: element.textContent
              })
            ),
            folders: state?.folderWorkspaces
              .filter((candidate) => candidate.projectGroupId === id)
              .map((candidate) => ({ unread: candidate.isUnread }))
          }
        }, groupId)
        throw new Error(`no attention count: ${JSON.stringify(dump)}`, { cause: error })
      }

      await header.hover()
      await expectCountClearOfActions(header, 'pointer hover')
      await capture(page, testInfo, `group-${sidebarWidth}-${ownerHostLabelled ? 'host' : 'plain'}`)

      await page.mouse.move(640, 880)
      await expect(header.locator('[data-repo-header-actions]')).toHaveCSS('opacity', '0')
      await header.focus()
      await page.keyboard.press('Tab')
      await expectCountClearOfActions(header, 'keyboard focus')
    })
  }
}

async function seedMonitoringCard(page: Page): Promise<string> {
  return page.evaluate(
    async ({ assignmentOrder }) => {
      const store = window.__store
      if (!store) {
        throw new Error('window.__store is not available')
      }
      const state = store.getState()
      state.setActiveView('terminal')
      state.setSidebarOpen(true)
      state.setGroupBy('none')
      const worktree = Object.values(state.worktreesByRepo)
        .flat()
        .find((candidate) => !candidate.isArchived)
      if (!worktree) {
        throw new Error('The scratch profile has no workspace')
      }
      if ((state.tabsByWorktree[worktree.id] ?? []).length === 0) {
        state.createTab(worktree.id)
      }
      const tab = store.getState().tabsByWorktree[worktree.id]?.[0]
      if (!tab) {
        throw new Error('Could not create a terminal tab')
      }
      const leafOf = (node: TerminalPaneLayoutNode | null | undefined): string | null =>
        !node
          ? null
          : node.type === 'leaf'
            ? node.leafId
            : (leafOf(node.first) ?? leafOf(node.second))
      const ptyId = store.getState().ptyIdsByTabId[tab.id]?.[0] ?? `e2e-${tab.id}`
      const leafId =
        leafOf(store.getState().terminalLayoutsByTabId[tab.id]?.root) ?? crypto.randomUUID()
      store.setState((current) => {
        const layout = current.terminalLayoutsByTabId[tab.id]
        return {
          ptyIdsByTabId: {
            ...current.ptyIdsByTabId,
            [tab.id]: current.ptyIdsByTabId[tab.id]?.length
              ? current.ptyIdsByTabId[tab.id]
              : [ptyId]
          },
          terminalLayoutsByTabId: {
            ...current.terminalLayoutsByTabId,
            [tab.id]: {
              root: layout?.root ?? { type: 'leaf', leafId },
              activeLeafId: layout?.activeLeafId ?? leafId,
              expandedLeafId: layout?.expandedLeafId ?? null,
              ptyIdsByLeafId: { ...layout?.ptyIdsByLeafId, [leafId]: ptyId }
            }
          }
        }
      })
      const now = Date.now()
      store.getState().setAgentStatus(
        `${tab.id}:${leafId}`,
        {
          state: 'working',
          workingMode: 'monitoring',
          prompt: 'Watching builds',
          agentType: 'codex'
        },
        'codex',
        { updatedAt: now, stateStartedAt: now - 1_000 }
      )
      // The sidebar sends its optimistic list sorted and the additions in the order they were picked.
      const written = await store.getState().updateWorktreeMeta(worktree.id, {
        tags: [...assignmentOrder].sort((left, right) => left.localeCompare(right)),
        addTags: assignmentOrder
      })
      if (!written.ok) {
        throw new Error(`Could not assign tags: ${written.error}`)
      }
      await store.getState().fetchWorktrees(worktree.repoId)
      return worktree.id
    },
    { assignmentOrder: TAGS_IN_ASSIGNMENT_ORDER }
  )
}

for (const sidebarWidth of SIDEBAR_WIDTHS) {
  test(`a worktree card shows the monitoring ring and alphabetical chips at ${sidebarWidth}px`, async ({
    quirkyPage: page
  }, testInfo) => {
    await openSidebarAtWidth(page, sidebarWidth)
    await waitForActiveWorktree(page)
    const worktreeId = await seedMonitoringCard(page)
    const row = page
      .locator(
        `[data-worktree-sidebar] [role="option"][data-worktree-id=${JSON.stringify(worktreeId)}]`
      )
      .first()
    await expect(row).toBeVisible()

    await expect(row).toHaveAccessibleName(/Monitoring background tasks/)
    const ring = row.locator('svg.animate-pulse').first()
    await expect(ring).toBeVisible()
    await expect(ring.locator('circle')).toHaveCount(1)
    await expect(ring).toHaveClass(/text-agent-working/)

    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect
      .poll(() => ring.evaluate((element) => getComputedStyle(element).animationName))
      .toBe('pulse')
    await capture(page, testInfo, `card-${sidebarWidth}-motion`)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect
      .poll(() => ring.evaluate((element) => getComputedStyle(element).animationName))
      .toBe('none')
    await capture(page, testInfo, `card-${sidebarWidth}-reduced-motion`)

    await expect
      .poll(() =>
        page.evaluate(
          (id) =>
            Object.values(window.__store?.getState().worktreesByRepo ?? {})
              .flat()
              .find((candidate) => candidate.id === id)?.tags,
          worktreeId
        )
      )
      .toEqual(TAGS_STORED_ALPHABETICALLY)
    const chips = row.locator('[data-tag-chip-row] > [data-tag-chip]')
    await expect.poll(() => chips.count()).toBeGreaterThan(0)
    const shown = await chips.allInnerTexts()
    expect(shown).toEqual(TAGS_STORED_ALPHABETICALLY.slice(0, shown.length))
  })
}
