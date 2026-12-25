/**
 * Requirements that an owner approved in Heimdall, read in the System Explorer beside the code that an
 * agent and a person link them to. The desktop part needs only a keyboard, and a phone does the same.
 */

import { readFile } from 'node:fs/promises'
import type { FrameLocator, Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import {
  NOTES_FILE,
  UNDO_FILE,
  UNDO_WORKSPACE
} from '../../plugins/code-intelligence/src/fixtures/undo-turn-workspace'
import type {} from '../../src/preload/api-types'
import { BEHAVIOR_ANALYZER, turnOnAnalyzer } from './helpers/behavior-analyzer'
import { gitIn, openRepo } from './helpers/branch-review'
import { setDeviceProjects } from './helpers/paired-device-grants'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pluginToolCaller } from './helpers/plugin-tool-call'
import { expect, test } from './helpers/quirky-app'
import { createRestartSession } from './helpers/quirky-restart'
import {
  build,
  capture,
  expectKeyboardOn,
  expectNoSidewaysScroll,
  explorerFrame,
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
import { worktreeRow } from './worktree-row-locators'

const SPEC = 'plugins/code-intelligence/src/fixtures/undo-turn/scenarios.md'
/** The panel looks again every 15 seconds, or once a minute in a hidden window. */
const NEXT_LOOK = { timeout: 90_000 }

const traced = z.object({
  approvalRevision: z.number(),
  generation: z.object({ id: z.string() }),
  obligations: z.array(z.object({ requirementId: z.string(), scenarioId: z.string().nullable() }))
})

const requirements = (frame: FrameLocator) =>
  frame.getByRole('region', { name: 'Requirements', exact: true })
const rowOf = (frame: FrameLocator, scenario: string) =>
  requirements(frame).locator('.row').filter({ hasText: scenario })
const showOnly = (frame: FrameLocator, filter: 'attention' | 'all' | 'step') =>
  requirements(frame).locator('.filter').selectOption(filter)
const buttonOf = (frame: FrameLocator, name: string | RegExp) =>
  requirements(frame).getByRole('button', { name, exact: true })
const read = (frame: FrameLocator) =>
  expect(requirements(frame)).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 })

/** Has Heimdall ask for the scenarios of Undo Turn, and approves them as their owner. */
async function approveScenarios(page: Page, worktreeId: string): Promise<string> {
  const objectiveId = await page.evaluate(
    async ({ worktreeId, existingPlan }) => {
      const store = window.__store!
      const worktree = Object.values(store.getState().worktreesByRepo)
        .flat()
        .find((entry) => entry.id === worktreeId)
      if (!worktree) {
        throw new Error('Expected the attached worktree')
      }
      const { entry } = await window.api.heimdall.enroll({
        kind: 'objective',
        repoId: worktree.repoId,
        worktreeId,
        capabilities: {
          plan: 'gated',
          implement: 'gated',
          review: 'gated',
          check: 'gated',
          land: 'gated'
        },
        budget: { wallClockActiveMs: 3_600_000, turns: 4 },
        kindPayload: {
          objectiveText: 'Let me undo what an agent changed in one turn.',
          existingPlan,
          tier: 'standard',
          landingBar: 'files-on-disk',
          maxConcurrency: 1,
          workspaceKind: 'git',
          writeTerritory: ['**'],
          roleAgents: {},
          sitterOverrides: {},
          requirements: { version: 1, mode: 'enforced' }
        }
      })
      const { watcherId } = entry.enrollment
      store.getState().openHeimdallPage()
      store
        .getState()
        .selectHeimdallWatcher({ watcherId, connectionId: null, pairingRevision: null })
      return watcherId
    },
    { worktreeId, existingPlan: await readFile(SPEC, 'utf8') }
  )
  await page
    .getByRole('region', { name: 'Open escalations' })
    .getByRole('button', { name: 'Approve: Approve requirements' })
    .click({ timeout: 30_000 })
  await expect(page.getByRole('region', { name: 'Requirements', exact: true })).toContainText(
    'Approved revision 1',
    { timeout: 30_000 }
  )
  await page.evaluate(() => window.__store!.getState().closeHeimdallPage())
  return objectiveId
}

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
    const [workspaceId] = z
      .tuple([z.string()])
      .rest(z.unknown())
      .parse(JSON.parse(await frame.locator('#index').inputValue()))
    const objectiveId = await approveScenarios(page, worktreeId)
    const callTool = pluginToolCaller(session.userDataDir, BEHAVIOR_ANALYZER, project)
    const { approvalRevision, generation, obligations } = traced.parse(
      await callTool('trace_requirements', { workspaceId, of: { objectiveId } })
    )
    const suggest = async (scenarioId: string, path: string, symbol: string) => {
      const requirementId = obligations.find((one) => one.scenarioId === scenarioId)?.requirementId
      const answer = await callTool('propose_mapping', {
        workspaceId,
        generationId: generation.id,
        objectiveId,
        requirementId,
        scenarioId,
        approvalRevision,
        targets: [{ kind: 'range', path, symbol }],
        rationale: 'It brings the earlier contents back.',
        confidence: 'medium'
      })
      expect(answer).toMatchObject({ status: 'ok', created: true })
    }
    await suggest('SC-2', NOTES_FILE, 'restoreDraft')
    await suggest('SC-3', UNDO_FILE, 'undoFile')

    await returnToExplorer(page)
    await settled(frame)
    await toggle.press('Enter')
    await read(frame)
    await expect(rowOf(frame, 'SC-13')).toContainText('Not linked', { timeout: 30_000 })
    await chooseWithKeyboard(page, frame)
    await linkSelectedStep(page, frame)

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
