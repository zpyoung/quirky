/**
 * Requirements that an owner approved in Heimdall, read in the System Explorer beside the code that an
 * agent and a person link them to. The desktop part needs only a keyboard, and a phone does the same.
 */

import type { FrameLocator, Page } from '@stablyai/playwright-test'
import {
  NOTES_FILE,
  UNDO_FILE,
  UNDO_WORKSPACE
} from '../../plugins/code-intelligence/src/fixtures/undo-turn-workspace'
import type {} from '../../src/preload/api-types'
import { BEHAVIOR_ANALYZER, turnOnAnalyzer } from './helpers/behavior-analyzer'
import { gitIn, openRepo } from './helpers/branch-review'
import {
  buttonOf,
  NEXT_LOOK,
  read,
  requirements,
  rowOf,
  showOnly
} from './helpers/explorer-requirements'
import { setDeviceProjects } from './helpers/paired-device-grants'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pluginToolCaller } from './helpers/plugin-tool-call'
import { expect, test } from './helpers/quirky-app'
import { createRestartSession } from './helpers/quirky-restart'
import {
  build,
  capture,
  chosenWorkspace,
  expectKeyboardOn,
  expectNoSidewaysScroll,
  explorerFrame,
  failureView,
  goTo,
  item,
  key,
  names,
  openExplorerOnPhone,
  openPhone,
  press,
  question,
  returnToExplorer,
  search,
  settled
} from './helpers/system-explorer-panel'
import { createTurnChangesRepo } from './helpers/turn-changes-repo'
import { approveUndoTurn, scenariosForAgent } from './helpers/undo-turn-objective'
import { worktreeRow } from './worktree-row-locators'

/** Chooses between two places, follows the one that was chosen, and comes back. */
async function chooseWithKeyboard(page: Page, frame: FrameLocator) {
  const row = rowOf(frame, 'SC-2')
  await expect(row).toContainText('Unresolved · More than one place fits')
  await row.press('Enter')
  await expect(row).toHaveAttribute('aria-expanded', 'true')
  await expectKeyboardOn(row)
  const places = requirements(frame).getByRole('radio')
  await expect(places).toHaveCount(2)
  await expect(requirements(frame).getByRole('radio', { checked: true })).toHaveCount(0)
  const confirm = buttonOf(frame, 'Confirm: 2 possible places')
  await confirm.press('Enter')
  await expect(frame.getByRole('alert')).toHaveText('Choose which place is meant first.')
  await capture(page, frame, 'system-explorer-requirements-choice')

  await places.nth(1).press('Space')
  await expect(places.nth(1)).toBeChecked()
  await confirm.press('Enter')
  await expect(frame.locator('#feedback')).toHaveText('Link confirmed.', { timeout: 30_000 })
  await expect(row).toHaveCount(0)
  await expectKeyboardOn(requirements(frame).getByRole('heading', { level: 2 }))

  await showOnly(frame, 'all')
  await expect(row).toContainText('Linked · Not verified · Links: 1')
  await row.press('Enter')
  await buttonOf(frame, 'Show path: restoreDraft (src/main/tasks/task-drafts.ts)').press('Enter')
  await expect(names(frame)).toHaveText(['restoreDraft', 'Used by', 'Leads to'])
  await expect(frame.locator('#context')).toContainText('Opened from a requirement link.')
  await expectKeyboardOn(item(frame, 'restoreDraft'))
  await key(frame, 'Escape')
  await expect(frame.locator('#context')).toBeHidden()
  await expectKeyboardOn(question(frame))
}

/** Suggests the call that is selected in the tree for a scenario, and confirms it. */
async function linkSelectedStep(page: Page, frame: FrameLocator) {
  await search(frame, 'undo:file')
  await question(frame).press('ArrowDown')
  await goTo(frame, 'undo:file')
  await key(frame, 'ArrowRight')
  await goTo(frame, 'Leads to')
  await key(frame, 'ArrowRight')
  await goTo(frame, 'undoFile')

  await rowOf(frame, 'SC-6').press('Enter')
  await buttonOf(frame, /^Link the selected step: SC-6 /).press('Enter')
  const reason = requirements(frame).getByLabel('Why this code does it', { exact: true })
  await expectKeyboardOn(reason)
  await reason.fill('It reads the file again before it writes.')
  await capture(page, frame, 'system-explorer-requirements-link')
  await buttonOf(frame, 'Suggest link').press('Enter')
  await expect(frame.locator('#feedback')).toContainText('Link suggested.', { timeout: 30_000 })
  const confirm = buttonOf(frame, /^Confirm: /)
  await expectKeyboardOn(confirm)
  await confirm.press('Enter')
  await expect(rowOf(frame, 'SC-6')).toContainText('Linked · Not verified · Links: 1', {
    timeout: 30_000
  })
  await expectKeyboardOn(rowOf(frame, 'SC-6'))
  await capture(page, frame, 'system-explorer-requirements')
}

const approvedFor = (frame: FrameLocator, scenario: string) =>
  failureView(frame).getByRole('button', { name: new RegExp(`^Show requirement: ${scenario} `) })

/** Asks what happens when the linked step fails, and goes from a check to its scenario and back. */
async function followCheckToScenario(page: Page, frame: FrameLocator) {
  await frame.locator('#fault').selectOption('rejection')
  await frame.getByRole('button', { name: 'Show what happens', exact: true }).press('Enter')
  const scenario = approvedFor(frame, 'SC-6').first()
  await expect(scenario).toBeVisible({ timeout: 30_000 })
  await expect(failureView(frame)).toContainText('Approved for this code')
  await expect(failureView(frame)).toContainText('Nobody approved them')
  // An agent suggested this one for the same function, and nobody confirmed it.
  await expect(approvedFor(frame, 'SC-3')).toHaveCount(0)
  await scenario.scrollIntoViewIfNeeded()
  await capture(page, frame, 'system-explorer-check-scenario')

  const row = rowOf(frame, 'SC-6')
  await scenario.press('Enter')
  await read(frame)
  await expectKeyboardOn(row)
  await expect(row).toHaveAttribute('aria-expanded', 'true')
  await row.press('Escape')
  await expect(row).toHaveAttribute('aria-expanded', 'false')
  await row.press('Escape')
  await expect(requirements(frame)).toBeHidden()
  await expectKeyboardOn(scenario)
  await scenario.press('Enter')
  await read(frame)
  await expectKeyboardOn(row)
}

async function decideOnPhone(
  host: Parameters<typeof setDeviceProjects>[0],
  desktop: Page,
  project: string
) {
  const phone = await openPhone(await createDesktopMobilePairingOffer(desktop))
  try {
    await setDeviceProjects(host, BEHAVIOR_ANALYZER, [project])
    const { page, frame } = await openExplorerOnPhone(host.app, phone.request)
    try {
      await expect(frame.locator('#scope option')).toHaveCount(1, { timeout: 30_000 })
      await settled(frame)
      await press(frame, 'Requirements')
      const row = rowOf(frame, 'SC-3')
      await expect(row).toContainText('Suggested · Not verified · Links: 1', { timeout: 30_000 })
      await row.dispatchEvent('click')
      await expect(requirements(frame)).toContainText('Suggested by an agent')
      await expectNoSidewaysScroll(frame)
      await row.scrollIntoViewIfNeeded()
      await capture(page, frame, 'system-explorer-requirements-phone')

      await buttonOf(frame, `Confirm: undoFile (${UNDO_FILE})`).dispatchEvent('click')
      await expect(frame.locator('#feedback')).toHaveText('Link confirmed.', { timeout: 30_000 })
      await showOnly(frame, 'all')
      await expect(row).toContainText('Linked · Not verified · Links: 1')
      await row.dispatchEvent('click')
      await expect(requirements(frame)).toContainText(
        'Confirmed in System Explorer on a paired device'
      )

      await question(frame).fill('undo:file')
      await press(frame, 'Search')
      await expect(frame.locator('#resolved')).toContainText('undo:file')
      await settled(frame)
      for (const name of ['undo:file', 'Leads to', 'undoFile']) {
        await item(frame, name).dispatchEvent('click')
        await settled(frame)
      }
      await press(frame, 'Show what happens')
      const scenario = approvedFor(frame, 'SC-3').first()
      await expect(scenario).toBeVisible({ timeout: 30_000 })
      await expectNoSidewaysScroll(frame)
      await scenario.scrollIntoViewIfNeeded()
      await capture(page, frame, 'system-explorer-check-scenario-phone')
      await scenario.dispatchEvent('click')
      await read(frame)
      await expectKeyboardOn(row)
      await expect(row).toHaveAttribute('aria-expanded', 'true')

      await setDeviceProjects(host, BEHAVIOR_ANALYZER, [])
      await expect(requirements(frame)).toBeHidden(NEXT_LOOK)
      await expect(frame.locator('main')).not.toContainText('Keep a later edit')
    } finally {
      await page.close()
    }
  } finally {
    phone.dispose()
  }
}

test('a person links approved scenarios to code with a keyboard and on a phone, until the code changes', async () => {
  test.setTimeout(600_000)
  const repo = createTurnChangesRepo()
  const session = createRestartSession(test.info())
  let running: Awaited<ReturnType<typeof session.launch>> | undefined
  try {
    for (const [file, text] of Object.entries(UNDO_WORKSPACE)) {
      repo.write(file, text)
    }
    gitIn(repo, 'add', '-A')
    gitIn(repo, 'commit', '-m', 'Add a model of undo')
    running = await session.launch()
    const { app, page } = running
    const worktreeId = await openRepo(page, repo)
    await turnOnAnalyzer(page)
    await worktreeRow(page, worktreeId).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'System Explorer', exact: true }).click()
    const frame = explorerFrame(page)
    await expect(frame.locator('#feedback')).toContainText('not indexed yet', { timeout: 30_000 })
    await build(frame)

    const toggle = frame.getByRole('button', { name: 'Requirements', exact: true })
    await toggle.press('Enter')
    await expectKeyboardOn(requirements(frame).getByRole('heading', { level: 2 }))
    await expect(requirements(frame)).toContainText('This project has no objectives.', {
      timeout: 30_000
    })
    await requirements(frame).getByRole('heading', { level: 2 }).press('Escape')
    await expect(requirements(frame)).toBeHidden()
    await expectKeyboardOn(toggle)

    const project = await frame.locator('#scope').inputValue()
    const workspaceId = await chosenWorkspace(frame)
    const { watcherId } = await approveUndoTurn(page, worktreeId)
    const callTool = pluginToolCaller(session.userDataDir, BEHAVIOR_ANALYZER, project)
    const { suggest } = await scenariosForAgent(callTool, workspaceId, watcherId)
    await suggest('SC-2', NOTES_FILE, 'restoreDraft')
    await suggest('SC-3', UNDO_FILE, 'undoFile')

    await returnToExplorer(page)
    await settled(frame)
    await toggle.press('Enter')
    await read(frame)
    await expect(rowOf(frame, 'SC-13')).toContainText('Not linked', { timeout: 30_000 })
    await chooseWithKeyboard(page, frame)
    await linkSelectedStep(page, frame)
    await followCheckToScenario(page, frame)

    const host = { app, env: { ...process.env }, userDataDir: session.userDataDir }
    await decideOnPhone(host, page, project)
    await expect(rowOf(frame, 'SC-3')).toContainText('Linked · Not verified · Links: 1', NEXT_LOOK)

    // The words are the same, and the code that carries them out is not.
    repo.write(UNDO_FILE, repo.read(UNDO_FILE).replace("return 'undone'", "return 'done'"))
    await press(frame, 'Update index')
    await expect(rowOf(frame, 'SC-3')).toContainText('Out of date · The code changed', {
      timeout: 120_000
    })
    await expect(rowOf(frame, 'SC-2')).toContainText('Linked · Not verified · Links: 1')
    await rowOf(frame, 'SC-3').scrollIntoViewIfNeeded()
    await capture(page, frame, 'system-explorer-requirements-stale')
  } finally {
    await session.dispose(running?.app)
    repo.dispose()
  }
})
