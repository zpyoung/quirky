/**
 * What an independent review proved about approved requirements, beside the code they are linked to and
 * the changes near it: in the System Explorer, in a review and on a phone. Only the agents are left
 * out. The reviews go through the functions that take a reviewer's answer, into the app's own store.
 */

import type { FrameLocator } from '@stablyai/playwright-test'
import {
  NOTES_FILE,
  UNDO_FILE,
  UNDO_WORKSPACE
} from '../../plugins/code-intelligence/src/fixtures/undo-turn-workspace'
import type {} from '../../src/preload/api-types'
import { BEHAVIOR_ANALYZER, turnOnAnalyzer } from './helpers/behavior-analyzer'
import {
  askAboutBranch,
  behaviorList,
  behaviorToggle,
  COMPARED,
  diffLine,
  gitIn,
  openBranchDiff,
  openRepo,
  showInExplorer
} from './helpers/branch-review'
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
import { capture as captureWindow } from './helpers/plugin-agent-chat-steps'
import { pluginToolCaller } from './helpers/plugin-tool-call'
import { expect, test } from './helpers/quirky-app'
import { createRestartSession } from './helpers/quirky-restart'
import { RequirementReviewer } from './helpers/recorded-requirement-review'
import {
  build,
  capture,
  chosenWorkspace,
  expectKeyboardOn,
  expectNoSidewaysScroll,
  explorerFrame,
  item,
  openExplorerOnPhone,
  openPhone,
  press,
  returnToExplorer,
  settled,
  showTab
} from './helpers/system-explorer-panel'
import {
  createTurnChangesRepo,
  numberedLines,
  type TurnChangesRepo
} from './helpers/turn-changes-repo'
import { approveUndoTurn, scenariosForAgent } from './helpers/undo-turn-objective'
import { worktreeRow } from './worktree-row-locators'

const EDIT = 'SC-3'
const LOG = 'SC-6'
const EDIT_TITLE = 'Keep a later edit on other lines'

const HANDLED = UNDO_WORKSPACE[UNDO_FILE]
/** The branch that the scenario needs when a later edit can't be kept. */
const CONFLICT = "  if (merged === null) {\n    return 'conflict'\n  }\n"
const UNHANDLED = HANDLED.replace(CONFLICT, '')

const LOG_FILE = UNDO_FILE.replace('undo-turn.ts', 'undo-log.ts')
const LOG_KIT = "import { lock, send, store } from 'undo-log-kit'\n"
const LOG_UNDO = `${LOG_KIT}export function logUndo(turn: string) {
  lock(turn)
  send(turn)
  store(turn)
  store.flush()
}
`
/** The same steps in two functions, so nobody can say which of them the link means now. */
const SPLIT_LOG_UNDO = `${LOG_KIT}export function sendUndo(turn: string) {
  lock(turn)
  send(turn)
}
export function storeUndo(turn: string) {
  store(turn)
  store.flush()
}
`

const SHOW_EDIT = `Show change: Condition removed: undoFile (${UNDO_FILE})`
const LAPSED = 'An independent review said “Verified”. The files it looked at changed.'
const RAN_LATE =
  'Not verified. Files changed while the review ran, so its answer covers no version of them.'
const NO_REVIEW = 'No independent review has run for this objective'

const proofOf = (frame: FrameLocator, requirementId: string) =>
  requirements(frame).getByRole('group', {
    name: `Proof for requirement ${requirementId}`,
    exact: true
  })
const factOf = (frame: FrameLocator, requirementId: string, name: string) =>
  proofOf(frame, requirementId).locator(`dt:text-is("${name}") + dd`)

/** Reads the list from the start, and opens the rows of these scenarios. */
async function readAgain(frame: FrameLocator, ...scenarios: string[]) {
  const toggle = frame.getByRole('button', { name: 'Requirements', exact: true })
  if ((await toggle.getAttribute('aria-expanded')) === 'true') {
    await press(frame, 'Requirements')
  }
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await press(frame, 'Requirements')
  await read(frame)
  await showOnly(frame, 'all')
  await read(frame)
  for (const scenario of scenarios) {
    await rowOf(frame, scenario).dispatchEvent('click')
    await expect(rowOf(frame, scenario)).toHaveAttribute('aria-expanded', 'true')
  }
}

async function evidenceOf(frame: FrameLocator, requirementId: string): Promise<string> {
  const text = await factOf(frame, requirementId, 'Review').innerText()
  const [, evidenceId] = /Evidence ([0-9a-f]{8})/.exec(text) ?? []
  if (!evidenceId) {
    throw new Error(`No evidence is named in: ${text}`)
  }
  return evidenceId
}

/** A repository whose main branch carries out the scenarios, with a branch that changed nothing yet. */
function createUndoRepo(): TurnChangesRepo {
  const repo = createTurnChangesRepo()
  for (const [file, text] of Object.entries({ ...UNDO_WORKSPACE, [LOG_FILE]: LOG_UNDO })) {
    repo.write(file, text)
  }
  gitIn(repo, 'add', '-A')
  gitIn(repo, 'commit', '-m', 'Add a model of undo')
  gitIn(repo, 'switch', '-c', 'feature')
  return repo
}

function commitChanges(repo: TurnChangesRepo) {
  repo.write(UNDO_FILE, UNHANDLED)
  repo.write(LOG_FILE, SPLIT_LOG_UNDO)
  repo.write('src/queue.ts', numberedLines('queue', 5))
  gitIn(repo, 'commit', '-am', 'Write the later edit without a check')
}

test('only a current independent review verifies a requirement, in the explorer, a review and on a phone', async () => {
  test.setTimeout(900_000)
  expect(UNHANDLED).not.toBe(HANDLED)
  const repo = createUndoRepo()
  const session = createRestartSession(test.info())
  let running: Awaited<ReturnType<typeof session.launch>> | undefined
  try {
    running = await session.launch()
    const { app, page } = running
    const host = { app, env: { ...process.env }, userDataDir: session.userDataDir }
    const worktreeId = await openRepo(page, repo)
    await turnOnAnalyzer(page)
    await worktreeRow(page, worktreeId).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'System Explorer', exact: true }).click()
    const frame = explorerFrame(page)
    await expect(frame.locator('#feedback')).toContainText('not indexed yet', { timeout: 30_000 })
    await build(frame)
    const project = await frame.locator('#scope').inputValue()
    const workspaceId = await chosenWorkspace(frame)

    const enrollment = await approveUndoTurn(page, worktreeId)
    const { requirementIds, requirementOf, suggest } = await scenariosForAgent(
      pluginToolCaller(session.userDataDir, BEHAVIOR_ANALYZER, project),
      workspaceId,
      enrollment.watcherId
    )
    await suggest(EDIT, UNDO_FILE, 'undoFile')
    await suggest(LOG, LOG_FILE, 'logUndo')
    const edit = requirementOf(EDIT)
    const log = requirementOf(LOG)
    const others = requirementIds.filter((id) => id !== edit && id !== log)
    const fileOf = new Map([
      [edit, UNDO_FILE],
      [log, LOG_FILE]
    ])
    const passed = requirementIds.map((id) => ({
      id,
      verdict: 'met' as const,
      file: fileOf.get(id) ?? NOTES_FILE
    }))
    const reviewer = new RequirementReviewer(session.userDataDir, enrollment)
    await reviewer.plan({
      undo: { files: [UNDO_FILE], requirementIds: [edit] },
      log: { files: [LOG_FILE], requirementIds: [log] },
      notes: { files: [NOTES_FILE], requirementIds: others }
    })

    await returnToExplorer(page)
    await settled(frame)

    await test.step('linked code verifies nothing before a review ran', async () => {
      await readAgain(frame)
      for (const [scenario, symbol, file] of [
        [EDIT, 'undoFile', UNDO_FILE],
        [LOG, 'logUndo', LOG_FILE]
      ] as const) {
        await rowOf(frame, scenario).dispatchEvent('click')
        await buttonOf(frame, `Confirm: ${symbol} (${file})`).dispatchEvent('click')
        await expect(rowOf(frame, scenario)).toContainText('Linked · Not verified · Links: 1', {
          timeout: 30_000
        })
      }
      await expect(requirements(frame)).toContainText(NO_REVIEW)
      await expect(factOf(frame, edit, 'Planned')).toContainText(
        "doesn't show that the task did it"
      )
      await expect(factOf(frame, edit, 'Review')).toHaveCount(0)
    })

    await test.step('a review whose files changed under it verifies nothing either', async () => {
      await reviewer.review(passed, () => repo.write(UNDO_FILE, UNHANDLED))
      repo.write(UNDO_FILE, HANDLED)
      await readAgain(frame, EDIT)
      await expect(rowOf(frame, EDIT)).toContainText('Linked · Not verified · Links: 1')
      await expect(factOf(frame, edit, 'Verified')).toHaveText(RAN_LATE)
      await expect(requirements(frame)).not.toContainText(NO_REVIEW)
    })

    const evidence = await test.step('a review of the files as they are verifies it', async () => {
      await reviewer.review(passed)
      await readAgain(frame, EDIT)
      await expect(rowOf(frame, EDIT)).toContainText('Linked · Verified · Links: 1')
      await expect(factOf(frame, edit, 'Verified')).toContainText(
        'An independent review of the current files passed.'
      )
      return evidenceOf(frame, edit)
    })

    await test.step('a review of the branch names both requirements, and the one it is sure about', async () => {
      commitChanges(repo)
      await openBranchDiff(page, repo, worktreeId)
      await behaviorToggle(page).click()
      const near = behaviorList(page).getByRole('button', {
        name: 'Requirements near these changes: 2',
        exact: true
      })
      await expect(near).toBeVisible(COMPARED)
      await near.click()
      await expect(near).toHaveAttribute('aria-expanded', 'true')
      const list = behaviorList(page)
      await expect(list).toContainText('against the workspace as it is now, not these two versions')
      await expect(list).toContainText(
        `${edit} (${EDIT} “${EDIT_TITLE}”): Linked code changed here (Condition removed in undoFile). Not verified. An independent review said “Verified”. The files that the review looked at changed.`
      )
      await expect(list).toContainText(
        'Something changed near its linked code, and nobody can say whether it belongs to it.'
      )
      await expect(list).toContainText('Every other approved requirement is verified.')
      await near.scrollIntoViewIfNeeded()
      await captureWindow(page, test.info(), 'review-requirement-gaps')
    })

    await test.step('the explorer goes from the requirement to its change, and back', async () => {
      await showInExplorer(page)
      await expect(frame.locator('#context')).toContainText('Opened from a comparison.', {
        timeout: 30_000
      })
      await expect(item(frame, 'Condition removed')).toBeVisible({ timeout: 30_000 })
      await settled(frame)
      await readAgain(frame, EDIT, LOG)
      await expect(rowOf(frame, EDIT)).toContainText('The code changed · Not verified · Links: 1')
      await expect(proofOf(frame, edit)).toContainText(
        'This is about the workspace as it is now, not the versions you are comparing.'
      )
      await expect(factOf(frame, edit, 'Verified')).toContainText(LAPSED)
      expect(await evidenceOf(frame, edit)).toBe(evidence)
      await expect(factOf(frame, log, 'Changed here')).toContainText(
        'more than one function fits, so nobody can say which'
      )
      await proofOf(frame, edit).scrollIntoViewIfNeeded()
      await capture(page, frame, 'explorer-proof-desktop')

      await buttonOf(frame, SHOW_EDIT).press('Enter')
      await expect(item(frame, 'Condition removed')).toHaveAttribute('aria-selected', 'true')
      await expectKeyboardOn(item(frame, 'Condition removed'))
      await showOnly(frame, 'step')
      await read(frame)
      await expect(requirements(frame).locator('.row')).toHaveCount(1)
      await expect(rowOf(frame, EDIT)).toBeVisible()
    })

    const phone = await openPhone(await createDesktopMobilePairingOffer(page))
    try {
      await test.step('a phone reads the same, until its grant is taken away', async () => {
        await setDeviceProjects(host, BEHAVIOR_ANALYZER, [project])
        const summary = async () => {
          const found = await askAboutBranch(phone.request, repo, worktreeId)
          return found.state === 'ready' ? found.summary : found.state
        }
        await expect
          .poll(summary, COMPARED)
          .toContain(
            `${edit} (${EDIT} “${EDIT_TITLE}”): Linked code changed here (Condition removed in undoFile). Not verified.`
          )
        expect(await summary()).not.toContain(repo.path)
        const found = await askAboutBranch(phone.request, repo, worktreeId)
        if (found.state !== 'ready' || !found.explorer) {
          throw new Error('The phone got no comparison to open')
        }
        const mobile = await openExplorerOnPhone(app, phone.request, found.explorer)
        try {
          await expect(item(mobile.frame, 'Condition removed')).toBeVisible({ timeout: 30_000 })
          await settled(mobile.frame)
          await readAgain(mobile.frame, EDIT)
          await expect(factOf(mobile.frame, edit, 'Verified')).toContainText(LAPSED)
          expect(await evidenceOf(mobile.frame, edit)).toBe(evidence)
          await expect(buttonOf(mobile.frame, SHOW_EDIT)).toBeVisible()
          await expectNoSidewaysScroll(mobile.frame)
          await proofOf(mobile.frame, edit).scrollIntoViewIfNeeded()
          await capture(mobile.page, mobile.frame, 'explorer-proof-phone')

          await setDeviceProjects(host, BEHAVIOR_ANALYZER, [])
          await expect(requirements(mobile.frame)).toBeHidden(NEXT_LOOK)
          await expect(mobile.frame.locator('main')).not.toContainText(EDIT_TITLE)
          expect(await askAboutBranch(phone.request, repo, worktreeId)).toEqual({
            state: 'unavailable',
            reason: 'not-enabled'
          })
        } finally {
          await mobile.page.close()
        }
      })
    } finally {
      phone.dispose()
    }

    await test.step('the same files count again with the review they had', async () => {
      await readAgain(frame, EDIT)
      await expect(factOf(frame, edit, 'Verified')).toContainText(LAPSED)
      repo.write(UNDO_FILE, HANDLED)
      // Nobody touches the panel here.
      await expect(factOf(frame, edit, 'Verified')).toContainText('passed.', {
        timeout: 180_000
      })
      expect(await evidenceOf(frame, edit)).toBe(evidence)
    })

    await test.step('a review that finds it missing says so', async () => {
      repo.write(UNDO_FILE, UNHANDLED)
      await reviewer.review([{ id: edit, verdict: 'missing', file: UNDO_FILE }])
      await readAgain(frame, EDIT)
      await expect(rowOf(frame, EDIT)).toContainText('Not met')
      await expect(factOf(frame, edit, 'Contradicted')).toHaveText(
        'A review of the current files found this not met.'
      )
      expect(await evidenceOf(frame, edit)).not.toBe(evidence)
    })

    await test.step('once the analyzer is off neither the explorer nor the review shows them', async () => {
      await page.evaluate(
        (pluginKey) => window.api.plugins.setEnabled({ pluginKey, enabled: false }),
        BEHAVIOR_ANALYZER
      )
      await expect(requirements(frame)).toBeHidden(NEXT_LOOK)
      await expect(frame.getByText(EDIT_TITLE)).toHaveCount(0)
      await showTab(page, 'diff')
      await expect(diffLine(page, 'queue05 = 500')).toBeVisible()
      await expect(page.getByText('Requirements near these changes')).toHaveCount(0, NEXT_LOOK)
      await expect(page.getByText(EDIT_TITLE)).toHaveCount(0)
    })
  } finally {
    await session.dispose(running?.app)
    repo.dispose()
  }
})
