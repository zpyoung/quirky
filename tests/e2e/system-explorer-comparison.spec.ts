/**
 * One comparison of two versions, read in the System Explorer from a review on this computer, from a
 * paired browser and from a phone. Each of them must say the same, and only while it has the grant.
 */

import type { FrameLocator, Page } from '@stablyai/playwright-test'
import type {} from '../../src/preload/api-types'
import { PLUGIN_CATALOG_V2_CAPABILITY } from '../../src/shared/host-runtime-capabilities'
import {
  GIT_REVIEW_BEHAVIOR_METHOD,
  GitReviewBehaviorResultSchema
} from '../../src/shared/rpc-contract/review-behavior-params'
import { MOBILE_RUNTIME_CLIENT_CAPABILITIES } from '../../mobile/src/transport/mobile-runtime-client-capabilities'
import { BEHAVIOR_ANALYZER, turnOnAnalyzer } from './helpers/behavior-analyzer'
import {
  behaviorList,
  behaviorToggle,
  COMPARED,
  createReviewRepo,
  diffLine,
  gitIn,
  LIMIT_LINE,
  openBranchDiff,
  openRepo,
  RETRY_FILE,
  SHOW_RETRY
} from './helpers/branch-review'
import { setDeviceProjects } from './helpers/paired-device-grants'
import {
  createDesktopMobilePairingOffer,
  createRuntimeDesktopPairingOffer,
  launchPairedWebClient
} from './helpers/paired-electron-client'
import { expect, test } from './helpers/quirky-app'
import { createRestartSession } from './helpers/quirky-restart'
import {
  capture,
  expectNoSidewaysScroll,
  explorerFrame,
  goTo,
  item,
  itemsOf,
  key,
  names,
  openExplorerOnPhone,
  openPhone,
  question,
  returnToExplorer,
  settled,
  showTab
} from './helpers/system-explorer-panel'
import type { TurnChangesRepo } from './helpers/turn-changes-repo'
import { worktreeRow, worktreeRowSurface } from './worktree-row-locators'

const CHANGE = 'Retry limit changed'
const DRAFT = 'Why may this go on forever?'
const LIMIT = LIMIT_LINE.trim()
/** Where the earlier version has the limit. The first change also cites the constant and the retry. */
const LIMIT_PLACE = `${RETRY_FILE}:5`
/** The panel looks at its grant every 15 seconds, or once a minute in a hidden window. */
const TAKEN_AWAY = { timeout: 90_000 }

/** Opens the list beside the diff and goes on from there to the explorer. */
async function openFromReview(page: Page): Promise<FrameLocator> {
  await behaviorToggle(page).click()
  const open = behaviorList(page).getByRole('button', { name: 'Show in System Explorer' })
  await expect(open).toBeVisible(COMPARED)
  await open.click()
  return explorerFrame(page)
}

/** Opens every item from the first one down with the keyboard, and says what they all say. */
async function readWithKeyboard(frame: FrameLocator) {
  await expect(names(frame).first()).toHaveText(CHANGE, { timeout: 30_000 })
  await settled(frame)
  await expect(frame.getByRole('tree', { name: 'Behavioral changes', exact: true })).toBeVisible()
  await question(frame).press('ArrowDown')
  const selected = frame.locator('[role="treeitem"][aria-selected="true"]')
  for (let moves = 0; moves < 80; moves += 1) {
    if ((await selected.getAttribute('aria-expanded')) === 'false') {
      await key(frame, 'ArrowRight')
    }
    const at = await selected.getAttribute('data-id')
    await key(frame, 'ArrowDown')
    if ((await selected.getAttribute('data-id')) === at) {
      return itemsOf(frame)
    }
  }
  throw new Error('The comparison has no last item')
}

/** Goes to the lines of the earlier version, and reads them. */
async function readEarlierLines(frame: FrameLocator) {
  await question(frame).press('ArrowDown')
  await key(frame, 'Home')
  await goTo(frame, LIMIT_PLACE)
  await key(frame, 'Enter')
  await expect(frame.locator('#source .cited')).toContainText(LIMIT)
}

async function writeDraft(page: Page) {
  const line = diffLine(page, 'queue05 = 500')
  await line.scrollIntoViewIfNeeded()
  await line.hover({ position: { x: 4, y: 8 } })
  await page.locator('.quirky-diff-comment-add-btn:visible').click()
  await draftOf(page).fill(DRAFT)
}

const draftOf = (page: Page) => page.locator('.quirky-diff-comment-draft-card textarea')

const reviewed = (repo: TurnChangesRepo, workspaceId: string) => ({
  member: { workspaceId },
  provider: 'git',
  comparison: {
    mode: 'merge-base',
    base: gitIn(repo, 'rev-parse', 'main'),
    head: gitIn(repo, 'rev-parse', 'feature')
  }
})

test('one comparison reads the same from a review, a paired browser and a phone, while each may read it', async () => {
  test.setTimeout(600_000)
  const repo = createReviewRepo()
  const session = createRestartSession(test.info())
  let running: Awaited<ReturnType<typeof session.launch>> | undefined
  try {
    running = await session.launch()
    const { app, page } = running
    const host = { app, env: { ...process.env }, userDataDir: session.userDataDir }
    const worktreeId = await openRepo(page, repo)
    await turnOnAnalyzer(page)
    await openBranchDiff(page, repo, worktreeId)
    await writeDraft(page)
    const frame = await openFromReview(page)
    const shown = await readWithKeyboard(frame)

    await test.step('the review and its comment are there after a look at the source', async () => {
      await readEarlierLines(frame)
      await capture(page, frame, 'explorer-comparison-desktop')
      await showTab(page, 'diff')
      await expect(draftOf(page)).toHaveValue(DRAFT)
      const toggle = behaviorToggle(page)
      if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
        await toggle.click()
      }
      await behaviorList(page).getByRole('button', { name: SHOW_RETRY }).click()
      await expect(page.locator('.behavior-cited-line').first()).toBeInViewport()
      await expect(draftOf(page)).toHaveValue(DRAFT)
      await returnToExplorer(page)
      await expect(item(frame, LIMIT_PLACE).first()).toHaveAttribute('aria-selected', 'true', {
        timeout: 30_000
      })
      expect(await itemsOf(frame)).toEqual(shown)
    })

    const browser = await launchPairedWebClient(app, await createRuntimeDesktopPairingOffer(page))
    const offer = await createDesktopMobilePairingOffer(page)
    const phone = await openPhone(offer)
    const older = await openPhone(
      offer,
      MOBILE_RUNTIME_CLIENT_CAPABILITIES.filter((one) => one !== PLUGIN_CATALOG_V2_CAPABILITY)
    )
    try {
      const versions = reviewed(repo, worktreeId)
      const ask = async ({ request }: typeof phone) =>
        GitReviewBehaviorResultSchema.parse(await request(GIT_REVIEW_BEHAVIOR_METHOD, versions))
          .behavior
      const refused = { state: 'unavailable', reason: 'not-enabled' }
      expect(await ask(phone)).toEqual(refused)

      const projects = await page.evaluate(async () =>
        ((await window.api.plugins.listProjectChoices?.()) ?? []).map(({ key }) => key)
      )
      // The phone, the browser's pairing code and the key the browser signs in with.
      await setDeviceProjects(host, BEHAVIOR_ANALYZER, projects, 3)
      const found = await ask(phone)
      if (found.state !== 'ready' || !found.explorer) {
        throw new Error('The phone got no comparison to open')
      }
      const { review, summary, explorer } = found
      const [change] = review.changes
      expect(shown[0]).toMatchObject({ id: `change:${change?.id}` })
      expect(shown.filter(({ id }) => id?.includes('/unknown:'))).toHaveLength(
        review.changes.flatMap(({ unknowns }) => unknowns).length
      )

      const mobile = await openExplorerOnPhone(app, phone.request, explorer)
      try {
        await test.step('a phone that was opened at the comparison shows the same items', async () => {
          expect(await readWithKeyboard(mobile.frame)).toEqual(shown)
          await readEarlierLines(mobile.frame)
          await expect(mobile.frame.locator('#source .state')).toHaveText(
            'Open this on the computer that has the workspace.'
          )
          await expectNoSidewaysScroll(mobile.frame)
          await capture(mobile.page, mobile.frame, 'explorer-comparison-phone')
        })

        await test.step('an older phone reads the same summary, and its explorer still opens', async () => {
          expect(await ask(older)).toMatchObject({ state: 'ready', review, summary })
          const plain = await openExplorerOnPhone(app, older.request)
          try {
            await expect(plain.frame.locator('#feedback')).toContainText('not indexed yet', {
              timeout: 30_000
            })
          } finally {
            await plain.page.close()
          }
        })

        const paired = await test.step('a paired browser shows the same items', async () => {
          await expect(worktreeRow(browser.page, worktreeId)).toBeVisible({ timeout: 30_000 })
          await worktreeRowSurface(browser.page, worktreeId).click()
          await openBranchDiff(browser.page, repo, worktreeId)
          const web = await openFromReview(browser.page)
          expect(await readWithKeyboard(web)).toEqual(shown)
          await readEarlierLines(web)
          await expect(web.getByRole('button', { name: 'Open file', exact: true })).toHaveCount(0)
          await capture(browser.page, web, 'explorer-comparison-browser')
          return web
        })

        await test.step('without the grant both lose it, though nobody touches them', async () => {
          await setDeviceProjects(host, BEHAVIOR_ANALYZER, [])
          for (const device of [mobile.frame, paired]) {
            await expect(names(device)).toHaveCount(0, TAKEN_AWAY)
            await expect(device.locator('#source')).toBeHidden()
            await expect(device.locator('main')).not.toContainText('reconnect')
          }
          expect(await ask(phone)).toEqual(refused)
          expect(await ask(older)).toEqual(refused)
          expect(await itemsOf(frame)).toEqual(shown)
        })
      } finally {
        await mobile.page.close()
      }
    } finally {
      phone.dispose()
      older.dispose()
      await browser.dispose()
    }
  } finally {
    await session.dispose(running?.app)
    repo.dispose()
  }
})
