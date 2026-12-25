/**
 * The phone's own Auto card layout in the built phone page: chosen in Workspace options, kept off
 * the host, fitted by priority, and still while agents work, the list scrolls and the phone turns.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { openPhonePage, type PhonePage } from './helpers/phone-page-window'
import { test, expect } from './helpers/quirky-app'
import { SIDEBAR_INPUTS_BUILD } from './helpers/sidebar-inputs-build'

test.use({ quirkyAppExtraEnv: { QUIRKY_BACKGROUND_LAUNCH: '1' } })
test.skip(SIDEBAR_INPUTS_BUILD, 'the scripted host answers worktree.ps, not the sidebar feed')

const PORTRAIT = { width: 390, height: 844 }
const LANDSCAPE = { width: 844, height: 390 }
// Few enough to leave this phone some room, too many for every card to expand.
const CARDS = 12
const AUTO_KEY = 'quirky:autoCardLayout'

type Row = { name: string; status: string; isActive: boolean; agents: unknown[] }

const label = (index: number) => `w${String(index).padStart(2, '0')}`

/** w00 and w05 need the user, w01 and w04 are working, w03 is selected, the rest are quiet. */
function row(index: number): Row {
  const status = [0, 5].includes(index)
    ? 'permission'
    : [1, 4].includes(index)
      ? 'working'
      : 'inactive'
  const agent = {
    paneKey: `pane-${index}`,
    parentPaneKey: null,
    state: 'working',
    agentType: 'codex',
    prompt: 'Fix the flaky test',
    taskTitle: null,
    displayName: null,
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: 1,
    updatedAt: 1
  }
  return {
    name: label(index),
    status,
    isActive: index === 3,
    agents: status === 'working' ? [agent] : []
  }
}

const rows = (count: number) => Array.from({ length: count }, (_, index) => row(index))

const worktreeList = (list: Row[]) => ({
  worktrees: list.map(({ name, ...rest }) => ({
    ...rest,
    worktreeId: `repo-1::${name}`,
    repoId: 'repo-1',
    repo: 'quirky',
    path: `/work/${name}`,
    branch: `feature/${name}`,
    displayName: name,
    liveTerminalCount: rest.status === 'inactive' ? 0 : 1,
    hasAttachedPty: rest.status !== 'inactive',
    unread: false,
    isPinned: false,
    linkedPR: null
  }))
})

/** The Auto priority order for any list these rows build. */
function priority(count: number): string[] {
  const first = [3, 0, 5, 1, 4]
  return [...first, ...rows(count).keys()]
    .filter((index, at, all) => all.indexOf(index) === at)
    .map(label)
}

/** Only an expanded card shows its branch. */
async function expandedCards(page: Page): Promise<string[]> {
  const branches = await page.getByText(/^feature\/w\d\d$/).allTextContents()
  return branches.map((branch) => branch.slice('feature/'.length)).sort()
}

const cardTops = (page: Page) =>
  page
    .getByText(/^w\d\d$/)
    .evaluateAll((titles) => titles.map((title) => title.getBoundingClientRect().top))

/** The list's scroller, found from its first card. */
function listScroll(page: Page, scrollTo?: number) {
  return page.getByText('w00', { exact: true }).evaluate((title, top) => {
    let scroller = title.parentElement
    while (scroller && getComputedStyle(scroller).overflowY !== 'auto') {
      scroller = scroller.parentElement
    }
    if (!scroller) {
      throw new Error('the list has no scroller')
    }
    if (top !== undefined) {
      scroller.scrollTop = top
    }
    return {
      top: scroller.scrollTop,
      height: scroller.clientHeight,
      contentHeight: scroller.scrollHeight
    }
  }, scrollTo)
}

/** Lets the page's own poll read the host again, twice so one read began after the change. */
async function waitForReread(phone: PhonePage): Promise<void> {
  const reads = async () =>
    (await phone.requests()).filter(({ method }) => method === 'worktree.ps').length
  const before = await reads()
  await expect.poll(reads, { timeout: 20_000 }).toBeGreaterThanOrEqual(before + 2)
}

/** A correction needs the cards drawn, then 150 ms; a hidden window may draw only once a second. */
const waitForCorrection = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(() => resolve(), 700)))
  )

/** Reads until two agree with time for a correction between them. */
async function settledCards(page: Page): Promise<string[]> {
  let cards = await expandedCards(page)
  await expect
    .poll(
      async () => {
        const previous = cards
        await waitForCorrection(page)
        cards = await expandedCards(page)
        return cards.join() === previous.join()
      },
      { timeout: 20_000 }
    )
    .toBe(true)
  return cards
}

function expectPriorityFit(expanded: string[], count: number): void {
  expect(expanded).toEqual(priority(count).slice(0, expanded.length).sort())
}

/** Scales every px text size the page has styled, as Android's text zoom does to a page. */
async function scaleText(page: Page, factor: number): Promise<void> {
  await page.evaluate((scale) => {
    for (const sheet of document.styleSheets) {
      for (const rule of sheet.cssRules) {
        if (!(rule instanceof CSSStyleRule)) {
          continue
        }
        for (const property of ['font-size', 'line-height']) {
          const value = rule.style.getPropertyValue(property)
          if (value.endsWith('px')) {
            rule.style.setProperty(property, `${Number.parseFloat(value) * scale}px`)
          }
        }
      }
    }
  }, factor)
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

const hostReplies = (count: number) => ({
  'status.get': {
    protocolVersion: 5,
    minCompatibleMobileVersion: 1,
    appVersion: '1.4.200',
    capabilities: []
  },
  'worktree.ps': worktreeList(rows(count)),
  'ui.get': { ui: { groupBy: 'repo', sortBy: 'name' } },
  'settings.get': { settings: { compactWorktreeCards: false } }
})

test.beforeAll(() => {
  expect(existsSync(path.join(process.cwd(), 'out', 'mobile-web', 'index.html'))).toBe(true)
})

test('Auto is this phone’s own choice and fits cards by priority without moving them under the user', async ({
  electronApp
}, testInfo) => {
  test.setTimeout(180_000)
  const phone = await openPhonePage(electronApp, { size: PORTRAIT, replies: hostReplies(CARDS) })
  const { page } = phone
  try {
    // Off by default: the host's Detailed layout, every card expanded.
    await expect.poll(() => expandedCards(page), { timeout: 30_000 }).toHaveLength(CARDS)
    await capture(page, testInfo, 'phone-card-layout-detailed')

    await page.getByRole('button', { name: 'Workspace options' }).click()
    await page.getByRole('button', { name: 'Card layout, Detailed' }).click()
    await expect(page.getByText(/^On this phone only\./)).toBeVisible()
    await page.getByRole('radio', { name: 'Auto', exact: true }).click()
    await capture(page, testInfo, 'phone-card-layout-auto-choice')
    await page.getByLabel('Back to Workspace options').click()
    await expect(page.getByRole('button', { name: 'Card layout, Auto' })).toBeVisible()
    expect(await phone.notices()).toContainEqual(
      expect.objectContaining({ name: 'storage', key: AUTO_KEY, value: 'true' })
    )
    const sent = (await phone.requests()).map(({ method }) => method)
    expect(sent).not.toContain('settings.update')
    expect(sent).not.toContain('ui.set')
    await page.mouse.click(PORTRAIT.width / 2, 8)
    await expect(page.getByLabel('Dismiss drawer')).toHaveCount(0)

    // The selected card first, then the ones that need the user; everything still fits.
    const fitted = await settledCards(page)
    expect(fitted).toContain(label(3))
    expect(fitted.length).toBeLessThan(CARDS)
    expectPriorityFit(fitted, CARDS)
    const list = await listScroll(page)
    expect(list.contentHeight).toBeLessThanOrEqual(list.height)
    await capture(page, testInfo, 'phone-card-layout-auto-portrait')

    // An agent that starts asking changes its dot and moves nothing.
    const tops = await cardTops(page)
    const asking = rows(CARDS).map((entry, index) =>
      index === CARDS - 1 ? { ...entry, status: 'permission' } : entry
    )
    await phone.answer('worktree.ps', worktreeList(asking))
    await waitForReread(phone)
    expect(await settledCards(page)).toEqual(fitted)
    expect(await cardTops(page)).toEqual(tops)

    // A new workspace takes its room from the lowest-priority cards only.
    await phone.answer('worktree.ps', worktreeList(rows(CARDS + 1)))
    await expect(page.getByText(label(CARDS), { exact: true })).toBeVisible({ timeout: 20_000 })
    const crowded = await settledCards(page)
    expect(crowded.length).toBeLessThan(fitted.length)
    expect(crowded).toContain(label(3))
    expectPriorityFit(crowded, CARDS + 1)

    // Turned on its side the compact list already scrolls; turned back, the same cards return.
    await page.setViewportSize(LANDSCAPE)
    await expect.poll(() => expandedCards(page)).toEqual([])
    await capture(page, testInfo, 'phone-card-layout-auto-landscape')
    await page.setViewportSize(PORTRAIT)
    await expect.poll(() => expandedCards(page)).toEqual(crowded)

    // Larger text needs more room per card, so fewer expand.
    await scaleText(page, 1.5)
    await expect.poll(async () => (await expandedCards(page)).length).toBeLessThan(crowded.length)
    const enlarged = await settledCards(page)
    expect(enlarged.length).toBeLessThan(crowded.length)
    expectPriorityFit(enlarged, CARDS + 1)
    await capture(page, testInfo, 'phone-card-layout-auto-large-text')
  } finally {
    await phone.close()
  }
})

test('Auto keeps the scroll position of a list too long to fit', async ({
  electronApp
}, testInfo) => {
  test.setTimeout(120_000)
  const phone = await openPhonePage(electronApp, {
    size: PORTRAIT,
    replies: hostReplies(30),
    laterStorage: { [AUTO_KEY]: 'true' }
  })
  const { page } = phone
  try {
    await expect(page.getByText('w00', { exact: true })).toBeVisible({ timeout: 30_000 })
    await expect.poll(() => expandedCards(page)).toEqual([])
    await expect.poll(async () => (await listScroll(page)).contentHeight).toBeGreaterThan(1000)
    const { top } = await listScroll(page, 200)
    expect(top).toBe(200)

    await phone.answer('worktree.ps', worktreeList(rows(31)))
    await waitForReread(phone)
    expect(await settledCards(page)).toEqual([])
    expect((await listScroll(page)).top).toBe(top)
    await capture(page, testInfo, 'phone-card-layout-auto-scrolled')
  } finally {
    await phone.close()
  }
})
