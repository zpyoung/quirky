import { mkdirSync } from 'node:fs'
import type { Page } from '@stablyai/playwright-test'
import type { AppState } from '../../src/renderer/src/store/types'
import type { Worktree } from '../../src/shared/worktree/types'
import { getHostedReviewCacheKey } from '../../src/renderer/src/store/slices/hosted-review-cache-identity'
import { test, expect } from './helpers/quirky-app'
import { installRuntimeCallStubs, type RuntimeCallStubGlobal } from './helpers/runtime-call-stubs'
import {
  waitForActiveWorktree,
  waitForSessionReady,
  waitForSettledWorktreeRecords,
  waitForStartupWorktreeRefresh
} from './helpers/store'

const SEEDED_WORKSPACE_COUNT = 300
const MARQUEE_WORKSPACE_COUNT = 102
const MANY_LANE_COUNT = 21
const CARDS_PER_LANE = 100

/** Any later worktree event would replace the seeded rows with the ones on disk. */
async function holdWorktreeRefetches(page: Page): Promise<void> {
  await page.evaluate(() => {
    const store = window.__store
    if (!store) {
      throw new Error('window.__store is not available')
    }
    const { fetchWorktrees }: Pick<AppState, 'fetchWorktrees'> = store.getState()
    // a new action identity reruns startup, so refetches are held only once that has finished
    store.setState({
      startupWorktreeRefreshCompleted: false,
      fetchWorktrees: (...args: Parameters<AppState['fetchWorktrees']>) =>
        store.getState().startupWorktreeRefreshCompleted
          ? new Promise<never>(() => {})
          : // SAFETY: passes the original's own result through; the overloads differ only in its type
            (fetchWorktrees(...args) as Promise<never>)
    })
  })
  await waitForStartupWorktreeRefresh(page)
}

/**
 * Why: the board used to mount every workspace card in every lane in one
 * commit, which blocked the sheet open for seconds on a large workspace set.
 * These assert the lane renders a window instead, and that each rendered card
 * still carries its true lane index so drop targeting stays correct.
 */
test.describe('Workspace board lane virtualization', () => {
  test.beforeEach(async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
    await waitForActiveWorktree(quirkyPage)
    await waitForSettledWorktreeRecords(quirkyPage)
    await holdWorktreeRefetches(quirkyPage)
  })

  test('shows merged work in Done and live work before old worktrees', async ({
    quirkyPage
  }, testInfo) => {
    await quirkyPage.setViewportSize({ width: 1600, height: 1000 })
    const repo = await quirkyPage.evaluate(() => window.__store!.getState().repos[0])
    if (!repo) {
      throw new Error('Expected a seeded e2e repo')
    }
    const reviewKey = getHostedReviewCacheKey(
      repo.path,
      'board-digest',
      null,
      repo.id,
      repo.connectionId,
      repo.executionHostId,
      true
    )
    await quirkyPage.evaluate(
      ({ repoId, reviewKey }) => {
        const store = window.__store!
        const state = store.getState()
        const original = state.worktreesByRepo[repoId]?.[0]
        if (!original) {
          throw new Error('Expected a seeded e2e workspace')
        }
        const merged: Worktree = {
          ...original,
          id: `${repoId}::/board-digest`,
          displayName: 'Daily digest already merged',
          branch: 'refs/heads/board-digest',
          workspaceStatus: 'in-review',
          isMainWorktree: false,
          isArchived: false,
          isPinned: false,
          linkedPR: 7,
          linkedGitLabMR: null
        }
        const live: Worktree = {
          ...merged,
          id: `${repoId}::/board-live`,
          displayName: 'Live job needing you',
          branch: 'refs/heads/board-live',
          workspaceStatus: 'in-progress',
          linkedPR: null,
          smartTier: 'needs-you',
          smartAt: 20,
          lastActivityAt: 10
        }
        const old: Worktree = {
          ...live,
          id: `${repoId}::/board-old`,
          displayName: 'Old retained worktree',
          branch: 'refs/heads/board-old',
          smartTier: undefined,
          lastActivityAt: 100
        }
        state.setShowSleepingWorkspaces(true)
        state.setHideDefaultBranchWorkspace(false)
        state.setFilterRepoIds([])
        store.setState({
          sortBy: 'smart',
          workspaceActivityWindow: 'all',
          hideCompletedReviewWorkspaces: false,
          hidePassingCheckWorkspaces: false,
          fetchHostedReviewForBranch: async () => null,
          worktreesByRepo: { [repoId]: [old, merged, live] },
          prCache: {},
          hostedReviewCache: {
            [reviewKey]: {
              fetchedAt: Date.now(),
              linkedReviewHintKey: 'github:7',
              data: {
                provider: 'github',
                number: 7,
                title: 'Daily digest',
                state: 'merged',
                url: 'https://github.com/example/repo/pull/7',
                status: 'success',
                updatedAt: '',
                mergeable: 'MERGEABLE',
                headSha: merged.head
              }
            }
          }
        })
      },
      { repoId: repo.id, reviewKey }
    )

    await quirkyPage.getByRole('button', { name: 'Workspace board' }).click()
    const done = quirkyPage.locator('[data-workspace-status="completed"]')
    const progress = quirkyPage.locator('[data-workspace-status="in-progress"]')
    await expect(done.getByText('Daily digest already merged', { exact: true })).toBeVisible()
    await expect(progress.getByText('Daily digest already merged', { exact: true })).toHaveCount(0)
    const cards = progress.locator('[data-workspace-board-card-id]')
    await expect(cards).toHaveCount(2)
    await expect(cards.nth(0)).toContainText('Live job needing you')
    await expect(cards.nth(1)).toContainText('Old retained worktree')
    const screenshotDirectory = testInfo.outputPath('appearance-screenshots')
    mkdirSync(screenshotDirectory, { recursive: true })
    const screenshot = testInfo.outputPath('appearance-screenshots/workspace-board-progress.png')
    await quirkyPage.screenshot({ path: screenshot, animations: 'disabled' })
    await testInfo.attach('workspace-board-progress', {
      path: screenshot,
      contentType: 'image/png'
    })

    const source = await done.locator('[data-workspace-board-card-id]').boundingBox()
    const target = await progress.locator('[data-workspace-board-lane-scroll]').boundingBox()
    if (!source || !target) {
      throw new Error('Expected the merged card and In progress drop target')
    }
    await quirkyPage.mouse.move(source.x + source.width / 2, source.y + source.height / 2)
    await quirkyPage.mouse.down()
    await quirkyPage.mouse.move(target.x + target.width / 2, target.y + 30, { steps: 8 })
    await quirkyPage.mouse.up()
    await expect(progress.getByText('Daily digest already merged', { exact: true })).toBeVisible()
    await expect(done.getByText('Daily digest already merged', { exact: true })).toHaveCount(0)
    await expect
      .poll(() =>
        quirkyPage.evaluate((repoId) => {
          const worktree = window
            .__store!.getState()
            .worktreesByRepo[repoId]?.find((item) => item.id === `${repoId}::/board-digest`)
          return {
            status: worktree?.workspaceStatus,
            overridden: Boolean(worktree?.workspaceStatusReviewOverride)
          }
        }, repo.id)
      )
      .toEqual({ status: 'in-progress', overridden: true })
    const movedScreenshot = testInfo.outputPath(
      'appearance-screenshots/workspace-board-merged-move.png'
    )
    await quirkyPage.screenshot({ path: movedScreenshot, animations: 'disabled' })
    await testInfo.attach('workspace-board-merged-move', {
      path: movedScreenshot,
      contentType: 'image/png'
    })
  })

  test('learns a sleeping workspace was merged while its sidebar lane is collapsed', async ({
    quirkyPage,
    electronApp
  }, testInfo) => {
    await quirkyPage.setViewportSize({ width: 1600, height: 1000 })
    const workspace = await quirkyPage.evaluate(async () => {
      await window.api.ui.set({
        groupBy: 'workspace-status',
        collapsedGroups: ['workspace-status:in-review'],
        worktreeCardProperties: ['status', 'unread']
      })
      const store = window.__store!
      const state = store.getState()
      const repo = state.repos[0]
      const original = state.worktreesByRepo[repo.id]?.[0]
      if (!original) {
        throw new Error('Expected a seeded e2e workspace')
      }
      const sleeping: Worktree = {
        ...original,
        id: `${repo.id}::/board-auto-merge`,
        displayName: 'Sleeping API client already merged',
        branch: 'refs/heads/board-auto-merge',
        workspaceStatus: 'in-review',
        isMainWorktree: false,
        isArchived: false,
        isPinned: false,
        linkedPR: null,
        linkedGitLabMR: 7
      }
      state.setShowSleepingWorkspaces(true)
      state.setHideDefaultBranchWorkspace(false)
      state.setFilterRepoIds([])
      store.setState({
        sortBy: 'smart',
        sidebarOpen: true,
        groupBy: 'workspace-status',
        // keep sidebar cards from warming the cache before the board opens
        collapsedGroups: new Set(['workspace-status:in-review']),
        worktreeCardProperties: ['status', 'unread'],
        rightSidebarOpen: false,
        workspaceActivityWindow: 'all',
        hideCompletedReviewWorkspaces: false,
        hidePassingCheckWorkspaces: false,
        worktreesByRepo: { [repo.id]: [original, sleeping] },
        prCache: {},
        hostedReviewCache: {}
      })
      return sleeping
    })
    const sidebar = quirkyPage.getByRole('listbox', { name: 'Worktrees', exact: true })
    const sidebarLane = sidebar.getByRole('button', { name: 'In review', exact: true })
    await expect(sidebarLane).toHaveAttribute('aria-expanded', 'false')
    await expect(sidebar.getByText(workspace.displayName, { exact: true })).toHaveCount(0)
    await expect
      .poll(() =>
        quirkyPage.evaluate(() => window.__store!.getState().visibleReviewCardWorktreeIds)
      )
      .not.toContain(workspace.id)
    await installRuntimeCallStubs(electronApp)
    await electronApp.evaluate((_electron, headSha) => {
      // SAFETY: installRuntimeCallStubs creates this main-process registry before evaluation
      const stubs = (globalThis as RuntimeCallStubGlobal).__quirkyE2eRuntimeStubs!
      const requests: Record<string, unknown>[] = []
      stubs['test.boardReviewRequests'] = () => requests
      stubs['hostedReview.forBranch'] = (params) => {
        requests.push(params)
        if (params.branch !== 'board-auto-merge') {
          return null
        }
        return {
          provider: 'gitlab',
          number: 7,
          title: 'Fix API client',
          state: 'merged',
          url: 'https://gitlab.example.test/team/repo/-/merge_requests/7',
          status: 'success',
          updatedAt: '',
          mergeable: 'MERGEABLE',
          headSha
        }
      }
    }, workspace.head)
    await quirkyPage.evaluate(() => {
      // exercise foreground refresh without revealing the hidden test window
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible'
      })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    const reviewKey = getHostedReviewCacheKey(
      '',
      'board-auto-merge',
      null,
      workspace.repoId,
      null,
      workspace.hostId,
      true
    )
    expect(
      await quirkyPage.evaluate(
        (key) => window.__store!.getState().hostedReviewCache[key],
        reviewKey
      )
    ).toBeUndefined()

    await quirkyPage.getByRole('button', { name: 'Workspace board', exact: true }).click()
    const board = quirkyPage.locator('[data-workspace-board-sheet]')
    const done = board.locator('[data-workspace-status="completed"]')
    const review = board.locator('[data-workspace-status="in-review"]')
    try {
      await expect(done.getByText(workspace.displayName, { exact: true })).toBeVisible()
      await expect(review.getByText(workspace.displayName, { exact: true })).toHaveCount(0)
    } finally {
      const state = await quirkyPage.evaluate(() => {
        const state = window.__store!.getState()
        return {
          ready: state.workspaceSessionReady,
          location: window.location.href,
          visible: document.visibilityState,
          board: state.visibleReviewBoardWorktreeIds,
          reviews: state.visibleReviewWorktreeIds,
          hosts: state.visibleWorkspaceHostIds,
          scope: state.workspaceHostScope,
          repos: state.repos,
          cache: state.hostedReviewCache,
          collapsedGroups: [...state.collapsedGroups],
          cards: state.visibleReviewCardWorktreeIds
        }
      })
      const requests = await electronApp.evaluate(() => {
        // SAFETY: installRuntimeCallStubs creates this main-process registry before evaluation
        const stubs = (globalThis as RuntimeCallStubGlobal).__quirkyE2eRuntimeStubs!
        return stubs['test.boardReviewRequests']({})
      })
      await testInfo.attach('board-review-refresh', {
        body: JSON.stringify({ state, requests }),
        contentType: 'application/json'
      })
    }
    await expect(sidebarLane).toHaveAttribute('aria-expanded', 'false')
    await expect(sidebar.getByText(workspace.displayName, { exact: true })).toHaveCount(0)
    const saved = await quirkyPage.evaluate((id) => {
      const state = window.__store!.getState()
      const worktree = Object.values(state.worktreesByRepo)
        .flat()
        .find((item) => item.id === id)
      return {
        status: worktree?.workspaceStatus,
        tabs: state.tabsByWorktree[id] ?? [],
        boardDemand: state.visibleReviewBoardWorktreeIds.includes(id),
        sidebarDemand: state.visibleReviewCardWorktreeIds.includes(id)
      }
    }, workspace.id)
    expect(saved).toEqual({
      status: 'in-review',
      tabs: [],
      boardDemand: false,
      sidebarDemand: false
    })
    const directory = testInfo.outputPath('appearance-screenshots')
    mkdirSync(directory, { recursive: true })
    const screenshot = testInfo.outputPath(
      'appearance-screenshots/workspace-board-merge-discovery.png'
    )
    await quirkyPage.screenshot({ path: screenshot, animations: 'disabled' })
    await testInfo.attach('workspace-board-merge-discovery', {
      path: screenshot,
      contentType: 'image/png'
    })
  })

  test('mounts a window of cards for a large lane and keeps lane indexes', async ({
    quirkyPage
  }) => {
    await quirkyPage.evaluate((count) => {
      const store = window.__store
      if (!store) {
        throw new Error('window.__store is not available')
      }
      const state = store.getState()
      const repo = state.repos[0]
      if (!repo) {
        throw new Error('Expected a seeded e2e repo')
      }

      const now = Date.now()
      const seeded = state.worktreesByRepo[repo.id] ?? []
      const synthetic = Array.from({ length: count }, (_, index) => {
        const suffix = String(index).padStart(3, '0')
        return {
          id: `${repo.id}::/virtual-board-${suffix}`,
          instanceId: `virtual-board-${suffix}`,
          repoId: repo.id,
          path: `${repo.path}/../virtual-board-${suffix}`,
          displayName: `Virtual board ${suffix}`,
          comment: '',
          linkedIssue: null,
          linkedPR: null,
          linkedLinearIssue: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 10_000 - index,
          lastActivityAt: now - index - 100,
          head: '0000000000000000000000000000000000000000',
          branch: `virtual-board-${suffix}`,
          isBare: false,
          isMainWorktree: false,
          workspaceStatus: 'in-progress'
        }
      })

      state.setSidebarOpen(true)
      state.setShowSleepingWorkspaces(true)
      state.setHideDefaultBranchWorkspace(false)
      state.setFilterRepoIds([])
      store.setState({
        sortBy: 'manual',
        worktreesByRepo: { ...state.worktreesByRepo, [repo.id]: [...seeded, ...synthetic] }
      })
    }, SEEDED_WORKSPACE_COUNT)

    await quirkyPage.getByRole('button', { name: 'Workspace board' }).click()

    const cards = quirkyPage.locator('[data-workspace-board-card-id]')
    // Why: an empty window would also satisfy "fewer than seeded"; the point of
    // the change is a filled window, not a blank board.
    await expect.poll(() => cards.count(), { timeout: 15_000 }).toBeGreaterThan(3)
    expect(await cards.count()).toBeLessThan(SEEDED_WORKSPACE_COUNT / 2)

    const indexes = await cards.evaluateAll((elements) =>
      elements.map((element) =>
        Number((element as HTMLElement).dataset.workspaceBoardCardIndex ?? -1)
      )
    )
    expect(indexes.every((index) => Number.isInteger(index) && index >= 0)).toBe(true)
    expect(new Set(indexes).size).toBe(indexes.length)
  })

  test('renders later lane indexes after the lane scrolls', async ({ quirkyPage }) => {
    await quirkyPage.evaluate((count) => {
      const store = window.__store
      if (!store) {
        throw new Error('window.__store is not available')
      }
      const state = store.getState()
      const repo = state.repos[0]
      if (!repo) {
        throw new Error('Expected a seeded e2e repo')
      }
      const now = Date.now()
      const seeded = state.worktreesByRepo[repo.id] ?? []
      const synthetic = Array.from({ length: count }, (_, index) => ({
        id: `${repo.id}::/virtual-scroll-${index}`,
        instanceId: `virtual-scroll-${index}`,
        repoId: repo.id,
        path: `${repo.path}/../virtual-scroll-${index}`,
        displayName: `Virtual scroll ${index}`,
        comment: '',
        linkedIssue: null,
        linkedPR: null,
        linkedLinearIssue: null,
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 10_000 - index,
        lastActivityAt: now - index - 100,
        head: '0000000000000000000000000000000000000000',
        branch: `virtual-scroll-${index}`,
        isBare: false,
        isMainWorktree: false,
        workspaceStatus: 'in-progress'
      }))
      state.setSidebarOpen(true)
      state.setShowSleepingWorkspaces(true)
      state.setFilterRepoIds([])
      store.setState({
        sortBy: 'manual',
        worktreesByRepo: { ...state.worktreesByRepo, [repo.id]: [...seeded, ...synthetic] }
      })
    }, SEEDED_WORKSPACE_COUNT)

    await quirkyPage.getByRole('button', { name: 'Workspace board' }).click()

    const cards = quirkyPage.locator('[data-workspace-board-card-id]')
    await expect.poll(() => cards.count(), { timeout: 15_000 }).toBeGreaterThan(3)

    const readMaxIndex = (): Promise<number> =>
      cards.evaluateAll((elements) =>
        Math.max(
          ...elements.map((element) =>
            Number((element as HTMLElement).dataset.workspaceBoardCardIndex ?? -1)
          )
        )
      )
    const before = await readMaxIndex()

    await quirkyPage
      .locator('[data-workspace-status="in-progress"] [data-workspace-board-lane-scroll]')
      .first()
      .evaluate((element) => {
        element.scrollTop = element.scrollHeight
        element.dispatchEvent(new Event('scroll', { bubbles: true }))
      })

    await expect.poll(readMaxIndex, { timeout: 15_000 }).toBeGreaterThan(before)
  })

  test('bounds mounted lanes and cards while preserving a 21-status workflow', async ({
    quirkyPage
  }) => {
    const statusIds = Array.from(
      { length: MANY_LANE_COUNT },
      (_, index) => `state-${String(index + 1).padStart(2, '0')}`
    )
    await quirkyPage.evaluate(
      ({ cardsPerLane, ids }) => {
        const store = window.__store
        if (!store) {
          throw new Error('window.__store is not available')
        }
        const state = store.getState()
        const repo = state.repos[0]
        if (!repo) {
          throw new Error('Expected a seeded e2e repo')
        }
        const now = Date.now()
        const synthetic = ids.flatMap((status, statusIndex) =>
          Array.from({ length: cardsPerLane }, (_, cardIndex) => {
            const suffix = `${String(statusIndex + 1).padStart(2, '0')}-${String(
              cardIndex + 1
            ).padStart(3, '0')}`
            return {
              id: `${repo.id}::/virtual-lane-${suffix}`,
              instanceId: `virtual-lane-${suffix}`,
              repoId: repo.id,
              path: `${repo.path}/../virtual-lane-${suffix}`,
              displayName: `Virtual lane ${suffix}`,
              comment: '',
              linkedIssue: null,
              linkedPR: null,
              linkedLinearIssue: null,
              isArchived: false,
              isUnread: false,
              isPinned: false,
              sortOrder: 20_000 - statusIndex * cardsPerLane - cardIndex,
              manualOrder: 20_000 - statusIndex * cardsPerLane - cardIndex,
              lastActivityAt: now - statusIndex * cardsPerLane - cardIndex,
              head: '0000000000000000000000000000000000000000',
              branch: `virtual-lane-${suffix}`,
              isBare: false,
              isMainWorktree: false,
              workspaceStatus: status
            }
          })
        )

        state.setSidebarOpen(true)
        state.setShowSleepingWorkspaces(true)
        state.setHideDefaultBranchWorkspace(false)
        state.setFilterRepoIds([])
        state.setWorkspaceBoardColumnWidth(308)
        state.setWorkspaceStatuses(
          ids.map((id, index) => ({
            id,
            label: `State ${index + 1}`
          }))
        )
        store.setState({
          sortBy: 'manual',
          worktreesByRepo: { ...state.worktreesByRepo, [repo.id]: synthetic }
        })
      },
      { cardsPerLane: CARDS_PER_LANE, ids: statusIds }
    )

    await quirkyPage.getByRole('button', { name: 'Workspace board' }).click()

    const board = quirkyPage.locator('[data-workspace-board-selection-surface]')
    const scroller = board.locator('[data-workspace-board-lane-grid]').locator('..')
    const lanes = board.locator('[data-workspace-status]')
    const cards = board.locator('[data-workspace-board-card-id]')
    await expect.poll(() => cards.count(), { timeout: 15_000 }).toBeGreaterThan(3)

    const laneBudget = await scroller.evaluate(
      (element) => Math.ceil(element.clientWidth / 320) + 3
    )
    const initialLaneCount = await lanes.count()
    expect(initialLaneCount).toBeLessThanOrEqual(laneBudget)
    expect(await cards.count()).toBeLessThan(initialLaneCount * 40)
    expect(await board.locator('*').count()).toBeLessThan(initialLaneCount * 550 + 200)
    await expect(board.locator('[data-workspace-status="state-01"]')).toBeVisible()
    expect(await board.locator('[data-workspace-status="state-21"]').count()).toBe(0)

    await scroller.evaluate((element) => {
      element.scrollLeft = element.scrollWidth
      element.dispatchEvent(new Event('scroll', { bubbles: true }))
    })

    await expect(board.locator('[data-workspace-status="state-21"]')).toBeVisible()
    await expect.poll(() => board.locator('[data-workspace-status="state-01"]').count()).toBe(0)
    const finalIds = await lanes.evaluateAll((elements) =>
      elements.map((element) => (element as HTMLElement).dataset.workspaceStatus ?? '')
    )
    expect(finalIds).toEqual([...finalIds].sort())
    expect(finalIds).toContain('state-21')
    expect(await lanes.count()).toBeLessThanOrEqual(laneBudget)
    expect(await cards.count()).toBeLessThan((await lanes.count()) * 40)
    expect(
      await quirkyPage.evaluate(() =>
        window.__store?.getState().workspaceStatuses.map((status) => status.id)
      )
    ).toEqual(statusIds)

    const finalLane = board.locator('[data-workspace-status="state-21"]')
    const resizeHandle = finalLane.getByRole('separator', {
      name: 'Resize workspace board columns'
    })
    await resizeHandle.focus()
    await resizeHandle.press('ArrowRight')
    await expect
      .poll(() => quirkyPage.evaluate(() => window.__store?.getState().workspaceBoardColumnWidth))
      .toBe(328)
    await expect(resizeHandle).toHaveAttribute('aria-valuenow', '328')
    await scroller.evaluate((element) => {
      element.scrollLeft = element.scrollWidth
      element.dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    await expect(finalLane).toBeVisible()

    const sourceCard = board
      .locator('[data-workspace-status="state-20"] [data-workspace-board-card-id]')
      .first()
    const sourceId = await sourceCard.getAttribute('data-workspace-board-worktree-id')
    const sourceBox = await sourceCard.boundingBox()
    const targetBox = await finalLane
      .locator('[data-workspace-board-lane-scroll]')
      .first()
      .boundingBox()
    if (!sourceId || !sourceBox || !targetBox) {
      throw new Error('Expected visible source card and final lane drop target')
    }
    await quirkyPage.mouse.move(
      sourceBox.x + sourceBox.width / 2,
      sourceBox.y + sourceBox.height / 2
    )
    await quirkyPage.mouse.down()
    await quirkyPage.mouse.move(
      targetBox.x + targetBox.width / 2,
      targetBox.y + Math.min(80, targetBox.height / 2),
      { steps: 8 }
    )
    await quirkyPage.mouse.up()
    await expect
      .poll(() =>
        quirkyPage.evaluate(
          (worktreeId) =>
            window.__store?.getState().getKnownWorktreeById(worktreeId)?.workspaceStatus,
          sourceId
        )
      )
      .toBe('state-21')
  })

  test('selects the full lane across a single large marquee scroll jump', async ({
    quirkyPage
  }) => {
    const statusId = 'virtual-marquee'
    const emptyStatusId = 'virtual-marquee-start'
    await quirkyPage.evaluate(
      ({ count, emptyStatus, status }) => {
        const store = window.__store
        if (!store) {
          throw new Error('window.__store is not available')
        }
        const state = store.getState()
        const repo = state.repos[0]
        if (!repo) {
          throw new Error('Expected a seeded e2e repo')
        }
        const now = Date.now()
        const seeded = state.worktreesByRepo[repo.id] ?? []
        const synthetic = Array.from({ length: count }, (_, index) => ({
          id: `${repo.id}::/virtual-marquee-${index}`,
          instanceId: `virtual-marquee-${index}`,
          repoId: repo.id,
          path: `${repo.path}/../virtual-marquee-${index}`,
          displayName: `Virtual marquee ${index}`,
          comment: '',
          linkedIssue: null,
          linkedPR: null,
          linkedLinearIssue: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 10_000 - index,
          manualOrder: 10_000 - index,
          lastActivityAt: now - index - 100,
          head: '0000000000000000000000000000000000000000',
          branch: `virtual-marquee-${index}`,
          isBare: false,
          isMainWorktree: false,
          workspaceStatus: status
        }))

        state.setSidebarOpen(true)
        state.setShowSleepingWorkspaces(true)
        state.setFilterRepoIds([])
        store.setState({
          sortBy: 'manual',
          worktreesByRepo: { ...state.worktreesByRepo, [repo.id]: [...seeded, ...synthetic] }
        })
        state.setWorkspaceStatuses([
          { id: status, label: 'Virtual marquee' },
          { id: emptyStatus, label: 'Marquee start' },
          ...state.workspaceStatuses.filter(
            (entry) => entry.id !== status && entry.id !== emptyStatus
          )
        ])
      },
      { count: MARQUEE_WORKSPACE_COUNT, emptyStatus: emptyStatusId, status: statusId }
    )

    await quirkyPage.getByRole('button', { name: 'Workspace board' }).click()

    const lane = quirkyPage.locator(`[data-workspace-status="${statusId}"]`)
    await expect(lane.getByText(String(MARQUEE_WORKSPACE_COUNT), { exact: true })).toBeVisible()
    const laneCards = lane.locator('[data-workspace-board-card-id]')
    await expect.poll(() => laneCards.count(), { timeout: 15_000 }).toBeGreaterThan(3)
    const laneScroll = lane.locator('[data-workspace-board-lane-scroll]')
    const emptyLaneScroll = quirkyPage.locator(
      `[data-workspace-status="${emptyStatusId}"] [data-workspace-board-lane-scroll]`
    )
    const box = await laneScroll.boundingBox()
    if (!box) {
      throw new Error('Expected the marquee lane to have a bounding box')
    }

    // Why: CI can overlay individual lane pixels, so choose a live board-owned point.
    const findStartPoint = () =>
      emptyLaneScroll.evaluate((element) => {
        const ignored = [
          '[data-workspace-board-card-id]',
          'a',
          'button',
          'input',
          'select',
          'textarea',
          '[role="button"]',
          '[role="menu"]',
          '[role="menuitem"]'
        ].join(',')
        const rect = element.getBoundingClientRect()
        for (let y = Math.ceil(rect.top) + 6; y <= Math.floor(rect.top) + 40; y += 6) {
          for (let x = Math.ceil(rect.left) + 8; x <= Math.floor(rect.right) - 8; x += 8) {
            const target = document.elementFromPoint(x, y)
            if (
              target?.closest('[data-workspace-board-selection-surface]') &&
              !target.closest(ignored)
            ) {
              return { x, y }
            }
          }
        }
        return null
      })
    // The board's clip animation can expose cards before the empty lane accepts pointer hits.
    await expect.poll(findStartPoint).not.toBeNull()
    const startPoint = await findStartPoint()
    expect(startPoint, 'the empty start lane must expose board-owned space').not.toBeNull()
    if (!startPoint) {
      throw new Error('Expected empty board space for the marquee start')
    }

    await quirkyPage.mouse.move(startPoint.x, startPoint.y)
    await quirkyPage.mouse.down()
    await quirkyPage.mouse.move(box.x + box.width - 18, box.y + 80, { steps: 4 })

    // Why: proves the board accepted the gesture. Without it a rejected
    // pointerdown only shows up 15s later as "0 cards previewed", which reads as
    // a virtualization bug rather than a marquee that never started.
    await expect(quirkyPage.locator('[data-workspace-board-selection-rect]')).toBeVisible()
    await expect
      .poll(() => lane.locator('[data-workspace-board-card-area-selected="true"]').count(), {
        timeout: 15_000
      })
      .toBeGreaterThan(0)
    // Why: a measured card is much taller than the lane's row estimate, so each
    // jump to the bottom re-measures the window and grows the spacer past the
    // scrollTop the jump just landed on. A fixed pass budget commits the marquee
    // mid-growth on a loaded machine — short of the last cards — so jump until
    // the virtualizer stops moving the bottom instead.
    const laneScrollSettle = await laneScroll.evaluate(async (element) => {
      let settledPasses = 0
      let passes = 0
      while (settledPasses < 2 && passes < 40) {
        passes += 1
        element.scrollTop = element.scrollHeight
        element.dispatchEvent(new Event('scroll', { bubbles: true }))
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        })
        const maxScrollTop = element.scrollHeight - element.clientHeight
        settledPasses = element.scrollTop >= maxScrollTop - 1 ? settledPasses + 1 : 0
      }
      return {
        passes,
        scrollTop: element.scrollTop,
        maxScrollTop: element.scrollHeight - element.clientHeight
      }
    })
    expect(
      laneScrollSettle.scrollTop,
      `lane scroll never settled at its bottom: ${JSON.stringify(laneScrollSettle)}`
    ).toBeGreaterThanOrEqual(laneScrollSettle.maxScrollTop - 1)

    await quirkyPage.mouse.move(box.x + box.width - 18, box.y + box.height - 12)
    await quirkyPage.mouse.up()

    // Why: assert the badge's text, not its presence — a marquee that stopped
    // short reports the count it did commit instead of a bare locator timeout.
    await expect(quirkyPage.getByText(/^\d+ selected$/)).toHaveText(
      `${MARQUEE_WORKSPACE_COUNT} selected`
    )
  })
})
