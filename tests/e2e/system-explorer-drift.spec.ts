/**
 * A recorded run that disagrees with an approved scenario, beside the independent review of the same
 * requirement: in the System Explorer, in a review and on a phone. A person confirms the rule and
 * approves the run. A finding never changes the verdict, and an erased run leaves nothing behind.
 */

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { FrameLocator, Page } from '@stablyai/playwright-test'
import {
  LOOP_RETRY,
  LOOP_SESSION,
  LOOP_WORKSPACE
} from '../../plugins/code-intelligence/src/fixtures/interrupted-loop-workspace'
import {
  approveCorrection,
  approvePromptOnce,
  scenariosForAgent
} from './helpers/approved-scenarios'
import { BEHAVIOR_ANALYZER, turnOnAnalyzer } from './helpers/behavior-analyzer'
import {
  askAboutBranch,
  behaviorList,
  behaviorToggle,
  COMPARED,
  gitIn,
  openBranchDiff,
  openRepo
} from './helpers/branch-review'
import {
  buttonOf,
  factIn,
  NEXT_LOOK,
  readAgain,
  requirements,
  rowOf
} from './helpers/explorer-requirements'
import { setDeviceProjects } from './helpers/paired-device-grants'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { capture as captureWindow } from './helpers/plugin-agent-chat-steps'
import { pluginToolCaller } from './helpers/plugin-tool-call'
import { expect, test } from './helpers/quirky-app'
import { createRestartSession } from './helpers/quirky-restart'
import { RequirementReviewer } from './helpers/recorded-requirement-review'
import {
  importRun,
  importSpans,
  LOOP_STEPS_FILE,
  RECORDED_RUNS
} from './helpers/recorded-run-import'
import {
  build,
  capture,
  chooseVersion,
  chosenWorkspace,
  expectKeyboardOn,
  expectNoSidewaysScroll,
  explorerFrame,
  openExplorerOnPhone,
  openPhone,
  recordedPath,
  returnToExplorer,
  settled
} from './helpers/system-explorer-panel'
import {
  createTurnChangesRepo,
  numberedLines,
  type TurnChangesRepo
} from './helpers/turn-changes-repo'
import { worktreeRow } from './worktree-row-locators'

const ONCE = 'SC-1'
const TITLE = 'A prompt is sent once'
const STEP_MANIFEST = 'loop-steps.json'
const { run: RUN, spans: SPANS } = RECORDED_RUNS.duplicated

const SEND = "  await runtime.sendTerminalAgentPrompt('tidy')\n"
const GUARD = "  if (runtime.hasReceived('tidy')) {\n    return\n  }\n"

/** An operation as the plugin shows it: the start of the digest that its README describes. */
const shownOperation = (project: string, operation: string) =>
  createHash('sha256')
    .update(JSON.stringify(['operation', 'local', project, operation]))
    .digest('hex')
    .slice(0, 7)
const REVIEW_LINE = `Recorded run ${RUN} (ci) says it used the new version. In it, sendAgentPrompt completed 2 times for one operation; the spans don’t show whether each one had the effect. ${ONCE} “${TITLE}” expects once. This is one occurrence, not a verdict.`
const NO_RUN = 'No recorded run of this workspace can be compared.'
const SHOW_RUN = `Show recorded path of run ${RUN}`

const runsOf = (frame: FrameLocator) =>
  requirements(frame).getByRole('group', { name: 'Recorded runs', exact: true })
const saysOfRuns = (frame: FrameLocator, name: string) => factIn(runsOf(frame), name)
const hintsOf = (frame: FrameLocator) => requirements(frame).locator('.hints')

/** A branch whose one commit no longer asks whether the agent already has the prompt. */
async function createLoopRepo(): Promise<TurnChangesRepo> {
  const repo = createTurnChangesRepo()
  const files: Record<string, string> = {
    ...LOOP_WORKSPACE,
    ...LOOP_RETRY,
    [STEP_MANIFEST]: await readFile(LOOP_STEPS_FILE, 'utf8')
  }
  for (const [file, text] of Object.entries(files)) {
    repo.write(file, text)
  }
  const unguarded = repo.read(LOOP_SESSION)
  repo.write(LOOP_SESSION, unguarded.replace(SEND, `${GUARD}${SEND}`))
  expect(repo.read(LOOP_SESSION)).not.toBe(unguarded)
  gitIn(repo, 'add', '-A')
  gitIn(repo, 'commit', '-m', 'Add a model of a Loop')
  gitIn(repo, 'switch', '-c', 'feature')
  repo.write(LOOP_SESSION, unguarded)
  repo.write('src/queue.ts', numberedLines('queue', 5))
  gitIn(repo, 'commit', '-am', 'Send the prompt without a check')
  return repo
}

/** Exactly one finding, with the operation that was only tried again kept apart from it. */
async function expectOneFinding(frame: FrameLocator) {
  const project = await frame.locator('#scope').inputValue()
  const retried = shownOperation(project, 'loop-1:1')
  const otherwise = saysOfRuns(frame, 'Observed otherwise')
  await expect(otherwise).toContainText(
    `Operation ${shownOperation(project, 'loop-1:2')} completed 2 times in run ${RUN} · loop-recovery (ci). The spans don't show whether each one had the effect.`,
    { timeout: 30_000 }
  )
  await expect(otherwise).toContainText("This is one occurrence. It isn't a verdict.")
  await expect(otherwise).not.toContainText(retried)
  await expect(buttonOf(frame, SHOW_RUN)).toHaveCount(1)
  await expect(saysOfRuns(frame, 'Tried again')).toContainText(
    `Operation ${retried} failed and then completed`
  )
  await expect(hintsOf(frame)).toContainText('Scenarios that recorded runs disagree with: 1')
}

/** Asks the owner about the run and leaves their inbox closed. */
async function importDuplicatedRun(
  page: Page,
  callTool: ReturnType<typeof pluginToolCaller>,
  build: { workspaceId: string; commit: string }
): Promise<string> {
  const approvalId = await importRun(page, callTool, { ...build, name: 'duplicated' })
  await page.locator('[data-rail-tool="needs-you"]').click()
  await expect(page.getByTestId('needs-you-panel')).toBeHidden()
  return approvalId
}

test('a recorded run that disagrees with an approved scenario is shown beside the verdict, until it is erased', async () => {
  test.setTimeout(900_000)
  const repo = await createLoopRepo()
  const commit = gitIn(repo, 'rev-parse', 'HEAD')
  const session = createRestartSession(test.info())
  let running: Awaited<ReturnType<typeof session.launch>> | undefined
  try {
    running = await session.launch()
    const { app, page } = running
    const { userDataDir } = session
    const worktreeId = await openRepo(page, repo)
    await turnOnAnalyzer(page)
    await worktreeRow(page, worktreeId).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'System Explorer', exact: true }).click()
    const frame = explorerFrame(page)
    await expect(frame.locator('#feedback')).toContainText('not indexed yet', { timeout: 30_000 })
    await build(frame)
    const project = await frame.locator('#scope').inputValue()
    const workspaceId = await chosenWorkspace(frame)
    const callTool = pluginToolCaller(userDataDir, BEHAVIOR_ANALYZER, project)

    const enrollment = await approvePromptOnce(page, worktreeId)
    const { requirementIds, requirementOf, suggest } = await scenariosForAgent(
      callTool,
      workspaceId,
      enrollment.watcherId
    )
    const requirement = requirementOf(ONCE)
    expect(requirementIds).toEqual([requirement])
    await suggest(ONCE, LOOP_SESSION, 'sendAgentPrompt', {
      rule: 'once',
      environments: ['ci'],
      steps: STEP_MANIFEST
    })
    const reviewer = new RequirementReviewer(userDataDir, enrollment)
    await reviewer.plan({ prompt: { files: [LOOP_SESSION], requirementIds } })
    await returnToExplorer(page)
    await settled(frame)

    await test.step('a person confirms the rule with the keyboard, and no run is needed for it', async () => {
      await readAgain(frame)
      const row = rowOf(frame, ONCE)
      await expect(row).toContainText('Suggested · Not verified · Links: 1')
      await row.press('Enter')
      await expect(row).toHaveAttribute('aria-expanded', 'true')
      await expect(runsOf(frame)).toHaveCount(0)
      await expect(requirements(frame)).toContainText(
        'Rule for recorded runs: each operation completes at most once here. Checked in runs of: ci.'
      )
      await expect(requirements(frame)).toContainText(
        'Confirm this only if the scenario really means it.'
      )
      await buttonOf(frame, `Confirm: sendAgentPrompt (${LOOP_SESSION})`).press('Enter')
      await expect(row).toContainText('Linked · Not verified · Links: 1', { timeout: 30_000 })
      await expect(saysOfRuns(frame, 'Rule')).toHaveText(
        'Each operation completes at most once in sendAgentPrompt. Runs of: ci.',
        { timeout: 30_000 }
      )
      await expect(saysOfRuns(frame, 'Not known')).toHaveText(NO_RUN)
      await expect(saysOfRuns(frame, 'Observed otherwise')).toHaveCount(0)
      await expect(
        requirements(frame).getByRole('group', {
          name: `Proof for requirement ${requirement}`,
          exact: true
        })
      ).toBeVisible()
    })

    const approvalId =
      await test.step('an approved run is held against the rule once its commit is indexed', async () => {
        const imported = await importDuplicatedRun(page, callTool, { workspaceId, commit })
        // Nobody touches the panel here.
        await expect(saysOfRuns(frame, 'Not known')).toContainText(
          `Run ${RUN} says it used commit ${commit.slice(0, 7)}, which isn't indexed.`,
          NEXT_LOOK
        )
        await chooseVersion(frame, workspaceId, 'head')
        await build(frame)
        await chooseVersion(frame, workspaceId, 'working')
        // The saved files only count as those of the commit while nothing else is among them.
        expect(gitIn(repo, 'status', '--porcelain')).toBe('')

        await readAgain(frame, ONCE)
        await expectOneFinding(frame)
        await expect(rowOf(frame, ONCE)).toContainText('Linked · Not verified · Links: 1')
        await expect(saysOfRuns(frame, 'To reproduce it')).toContainText(
          `Then ask for an independent review of ${requirement}.`
        )
        await expect(saysOfRuns(frame, 'Limits')).toContainText('Runs that gave an answer: 1 of 1.')
        await runsOf(frame).scrollIntoViewIfNeeded()
        await capture(page, frame, 'explorer-drift-desktop')
        return imported
      })

    await test.step('the keyboard goes to the recorded path of the saved files, and back', async () => {
      const show = buttonOf(frame, SHOW_RUN)
      await show.press('Enter')
      await expect(recordedPath(frame)).toContainText(
        `Drawn from the index of commit ${commit.slice(0, 7)}.`,
        { timeout: 30_000 }
      )
      await expectKeyboardOn(recordedPath(frame).getByRole('heading', { level: 2 }))
      // The tree is of another index than this path.
      await expect(frame.locator('#tree [data-observed]')).toHaveCount(0)
      await recordedPath(frame)
        .getByRole('button', { name: 'Close recorded path', exact: true })
        .press('Enter')
      await expect(recordedPath(frame)).toBeHidden()
      await expectKeyboardOn(show)
    })

    await test.step('the same export again is no second finding', async () => {
      const again = await importSpans(callTool, approvalId, { name: 'duplicated', commit })
      expect(again).toMatchObject({
        status: 'imported',
        receipt: { accepted: 0, duplicate: SPANS }
      })
      await readAgain(frame, ONCE)
      await expectOneFinding(frame)
    })

    await test.step('only a review changes the verdict, and it leaves the finding as it was', async () => {
      const before = await saysOfRuns(frame, 'Observed otherwise').innerText()
      await reviewer.review([{ id: requirement, verdict: 'met', file: LOOP_SESSION }])
      await readAgain(frame, ONCE)
      await expect(rowOf(frame, ONCE)).toContainText('Linked · Verified · Links: 1')
      await expectOneFinding(frame)
      expect(await saysOfRuns(frame, 'Observed otherwise').innerText()).toBe(before)
    })

    const phone = await openPhone(await createDesktopMobilePairingOffer(page))
    try {
      await setDeviceProjects({ app, env: { ...process.env }, userDataDir }, BEHAVIOR_ANALYZER, [
        project
      ])
      const summary = async () => {
        const found = await askAboutBranch(phone.request, repo, worktreeId)
        return found.state === 'ready' ? found.summary : found.state
      }
      const list = behaviorList(page)

      await test.step('a review of the branch says it beside the verdict', async () => {
        await openBranchDiff(page, repo, worktreeId)
        await behaviorToggle(page).click()
        const near = list.getByRole('button', {
          name: 'Requirements near these changes: 1',
          exact: true
        })
        await expect(near).toBeVisible(COMPARED)
        await near.click()
        await expect(list).toContainText(`${requirement} (${ONCE} “${TITLE}”): Linked code changed`)
        await expect(list).toContainText('Verified by a review of the current files.')
        await expect(list).toContainText(REVIEW_LINE)
        await list.getByText(REVIEW_LINE, { exact: true }).scrollIntoViewIfNeeded()
        await captureWindow(page, test.info(), 'review-drift-line')
      })

      await test.step('a phone reads the same in the review and in the explorer', async () => {
        await expect.poll(summary, COMPARED).toContain(REVIEW_LINE)
        expect(await summary()).not.toContain(repo.path)
        const mobile = await openExplorerOnPhone(app, phone.request)
        try {
          await expect(mobile.frame.locator('#scope option')).toHaveCount(1, { timeout: 30_000 })
          await settled(mobile.frame)
          await readAgain(mobile.frame, ONCE)
          await expectOneFinding(mobile.frame)
          await expectNoSidewaysScroll(mobile.frame)
          await runsOf(mobile.frame).scrollIntoViewIfNeeded()
          await capture(mobile.page, mobile.frame, 'explorer-drift-phone')
        } finally {
          await mobile.page.close()
        }
      })

      await test.step('an erased run is gone everywhere, and the verdict stays', async () => {
        await callTool('erase_observations', { approvalId })
        expect(await summary()).not.toContain(RUN)
        // Nobody touches the review or the panel here.
        await expect(list).not.toContainText('Recorded run', NEXT_LOOK)
        await expect(list).toContainText('Verified by a review of the current files.', NEXT_LOOK)

        await returnToExplorer(page)
        await expect(saysOfRuns(frame, 'Not known')).toHaveText(NO_RUN, NEXT_LOOK)
        await expect(saysOfRuns(frame, 'Observed otherwise')).toHaveCount(0)
        await expect(requirements(frame)).not.toContainText(RUN)
        await expect(hintsOf(frame)).not.toContainText('disagree')
        await expect(rowOf(frame, ONCE)).toContainText('Linked · Verified · Links: 1')
        await runsOf(frame).scrollIntoViewIfNeeded()
        await capture(page, frame, 'explorer-drift-erased')
      })
    } finally {
      phone.dispose()
    }

    await test.step('another approved text ends the rule, also for a run that disagreed with it', async () => {
      await importDuplicatedRun(page, callTool, { workspaceId, commit })
      await readAgain(frame, ONCE)
      await expectOneFinding(frame)

      await approveCorrection(page, userDataDir, enrollment, {
        baseRevision: 1,
        id: requirement,
        text: `**${ONCE}: ${TITLE}**
   - **Given** a Loop iteration lost its terminal while it sent the prompt, **when** the Loop starts the agent again, **then** the agent gets the prompt at least once. The agent may get the same prompt a second time.`
      })
      await returnToExplorer(page)
      await settled(frame)
      await readAgain(frame, ONCE)
      await expect(rowOf(frame, ONCE)).toContainText('Out of date · The approved scenario changed')
      await expect(saysOfRuns(frame, 'Not known')).toContainText(
        'The approved text changed since this rule was confirmed.',
        { timeout: 30_000 }
      )
      await expect(saysOfRuns(frame, 'Observed otherwise')).toHaveCount(0)
      await expect(hintsOf(frame)).not.toContainText('disagree')
    })
  } finally {
    await session.dispose(running?.app)
    repo.dispose()
  }
})
