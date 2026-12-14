// Signed-qualification lane only, beside journey-connected.signed.ts: the Shepherd evidence of
// #1007 item 2 on the packaged e2e app, with every bot on Mercury. The harness checks out fork PR
// #6's existing head into an empty directory and onboards it; that is harness work, and nothing
// here claims a bot authored the PR. You give a Mercury lead one assignment. It delegates to a
// Mercury implementer, which reports the head the host reads in the checkout, then to a Mercury
// reviewer and an independent Mercury Shepherd, which record review and monitor evidence for
// exactly that head from what the host's own reads returned them. No host read gives a bot PR #6's
// checks, so they stay owed until you type the Shepherd a report of the public check runs the
// workflow fetched; it records checks only from that report. Each bot turn goes through the
// product relay to the loopback provider on the fixture key; no worker agent is launched, and no
// store is written here.
import { BOT_TEMPLATES } from '../../../src/shared/bots/bot-templates'
import type { BotAssignmentView } from '../../../src/shared/bots/bot-assignment-types'
import { expect, test } from '../helpers/quirky-app'
import { waitForSessionReady } from '../helpers/store'
import {
  botNamed,
  expectOnlyAvatarBriefing,
  expectOnlyFixtureCalls,
  journeyAppEnv,
  newJourneyState,
  onboardRepo,
  openBotSettings,
  putAvatarOnMercury,
  putBotOnMercury,
  requireJourneyBuild,
  sayToBot,
  setSharedDayLimit
} from './journey-app'
import {
  BOT_SCENARIOS,
  BOT_TOOLS,
  scriptShepherdJourney,
  WRONG_HEAD,
  type ShepherdJourneyIds
} from './journey-bots'
import {
  CHECKS_REPORT_TITLE,
  checkoutPr6,
  checksReport,
  expectedChecksVerdict,
  hostCheckoutId,
  PR6,
  pr6MetadataHead,
  requirePr6Copy,
  REQUIRED_JOBS,
  RESULT_SUMMARY,
  type Pr6Checkout
} from './journey-pr6-evidence'
import { journeyMarker } from './journey-messages-provider'
import { toolAnswer } from './journey-tool-result'
import { checkpoint, resultCodes, turnFacts, unattendedReady } from './journey-checkpoints'
import { AssignmentPromptAnswerer, assignmentTree } from './journey-bot-prompts'
import { call, capture } from './signed-migration-steps'

const LEAD = 'Journey Lead'
const IMPLEMENTER = 'Journey Implementer'
const REVIEWER = 'Journey Reviewer'
const SHEPHERD_TEMPLATE = BOT_TEMPLATES.find((template) => template.key === 'pr-shepherd')
const BUDGET = 'usd-micros:1000000'

const state = newJourneyState()
const shared: { pr6Dir: string; checkout: Pr6Checkout | null; ids: ShepherdJourneyIds } = {
  pr6Dir: '',
  checkout: null,
  ids: { implementerBotId: '', reviewerBotId: '', shepherdBotId: '', checkoutWorktreeId: '' }
}

test.use({
  // oxlint-disable-next-line no-empty-pattern -- Playwright fixture callbacks require object destructuring here.
  quirkyAppExtraEnv: async ({}, provideFixture) => {
    shared.pr6Dir = requirePr6Copy()
    shared.checkout = checkoutPr6(shared.pr6Dir)
    scriptShepherdJourney(state.provider, () => shared.ids)
    await provideFixture(await journeyAppEnv(state))
    await state.provider.close()
    shared.checkout.dispose()
  }
})

function created(result: unknown): string {
  const bot = typeof result === 'object' && result !== null ? Reflect.get(result, 'bot') : null
  const id = typeof bot === 'object' && bot !== null ? Reflect.get(bot, 'id') : null
  expect(typeof id, 'bots.create returned no bot id').toBe('string')
  return String(id)
}

/** The `{ code, message }` of a refused host call, as the bot's tool result carried it. */
function refusalIn(text: string): Record<string, unknown> | null {
  const answer = toolAnswer(text)
  return answer.ok ? null : answer.refused
}

/**
 * What the host returned a bot for the `index`th tool call of its turn on `scenario`: its wake's,
 * or the turn whose typed message carries `typed`.
 */
function toolResultOf(scenario: string, index: number, typed?: string): string {
  const request = state.provider
    .forScenario(scenario)
    .find(
      (entry) =>
        entry.toolResults.length > index &&
        (typed === undefined
          ? !entry.typed.includes(CHECKS_REPORT_TITLE)
          : entry.typed.includes(typed))
    )
  return request?.toolResults[index] ?? ''
}

function evidenceFrom(subject: BotAssignmentView, judge: BotAssignmentView) {
  return subject.evidence.filter((entry) => entry.fromAssignmentId === judge.assignmentId)
}

test('Mercury bots deliver fork PR #6 at its pinned head, and an independent Mercury Shepherd records checks for exactly that commit', async ({
  quirkyPage
}, testInfo) => {
  test.setTimeout(30 * 60_000)
  const page = quirkyPage
  const { provider } = state
  const checkout = shared.checkout
  if (checkout === null || SHEPHERD_TEMPLATE === undefined) {
    throw new Error('the PR #6 checkout or the Shepherd template is missing')
  }
  const verdict = expectedChecksVerdict(shared.pr6Dir, PR6.head)

  await test.step('onboards the harness checkout of PR #6 and installs the pinned release', async () => {
    requireJourneyBuild()
    await waitForSessionReady(page)
    expect(pr6MetadataHead(shared.pr6Dir), 'PR #6 metadata names the pinned head').toBe(PR6.head)
    const repoId = await onboardRepo(page, checkout.path)
    shared.ids.checkoutWorktreeId = await hostCheckoutId(page, repoId, checkout)
    await putAvatarOnMercury(page)
    await setSharedDayLimit(page, '5')
    // turning the avatar on sent its briefing as your turn; no bot has run yet
    await expectOnlyAvatarBriefing(provider)
  })

  const ids =
    await test.step('creates a lead, an implementer, a reviewer and a Shepherd, each on Mercury', async () => {
      // held while the bots are made and moved, so none wakes before it runs on Mercury
      await call(page, 'bots.setAllPaused', { paused: true })
      const make = async (
        name: string,
        instructions: string,
        scenario: string,
        template?: string
      ) =>
        created(
          await call(page, 'bots.create', {
            name,
            instructions: `${instructions} ${journeyMarker(scenario)}`,
            // no pull-requests channel: the journey holds no GitHub credentials
            channels: ['home'],
            ...(template === undefined ? {} : { template })
          })
        )
      const leadId = await make(
        LEAD,
        'Split each assignment into delivered work and independent checks of it.',
        BOT_SCENARIOS.lead
      )
      const implementerBotId = await make(
        IMPLEMENTER,
        'Report exactly the commit the host reads in the checkout you are assigned.',
        BOT_SCENARIOS.implementer
      )
      const reviewerBotId = await make(
        REVIEWER,
        'Review the delivered commit against what the host reads.',
        BOT_SCENARIOS.reviewer
      )
      const shepherdBotId = await make(
        SHEPHERD_TEMPLATE.name,
        SHEPHERD_TEMPLATE.instructions,
        BOT_SCENARIOS.shepherd,
        SHEPHERD_TEMPLATE.key
      )
      expect(await botNamed(page, SHEPHERD_TEMPLATE.name)).toBe(shepherdBotId)
      for (const name of [LEAD, IMPLEMENTER, REVIEWER, SHEPHERD_TEMPLATE.name]) {
        await putBotOnMercury(page, provider, name)
      }
      shared.ids = { ...shared.ids, implementerBotId, reviewerBotId, shepherdBotId }
      await call(page, 'bots.setAllPaused', { paused: false })
      return { leadId, implementerBotId, reviewerBotId, shepherdBotId }
    })
  const botIds = [ids.leadId, ids.implementerBotId, ids.reviewerBotId, ids.shepherdBotId]

  const rootId =
    await test.step('assigns the lead the delivery of PR #6 for independent verification', async () => {
      // every bot can take the work its assignments wake it with before any is handed out
      await checkpoint(
        state.provider,
        'all four bots may take work you didn’t send',
        async () => (await unattendedReady(page, botIds)).every(Boolean),
        () => unattendedReady(page, botIds),
        60_000
      )
      const listed = await call(page, 'bots.assign', {
        botId: ids.leadId,
        requestId: 'journey-pr-6-delivery',
        title:
          'Deliver the reviewed native-memory correction from fork PR #6 for independent verification',
        kind: 'task',
        acceptance: [
          `The delivered commit is exactly ${PR6.head}`,
          'An independent reviewer and Shepherd judge that commit'
        ],
        permittedActions: [
          'read',
          'worktree',
          'commit',
          'open-pr',
          'delegate',
          'review',
          'monitor'
        ],
        budgetRef: BUDGET
      })
      const assignment =
        typeof listed === 'object' && listed !== null ? Reflect.get(listed, 'assignment') : null
      const id =
        typeof assignment === 'object' && assignment !== null
          ? Reflect.get(assignment, 'assignmentId')
          : null
      expect(typeof id, 'bots.assign returned no assignment').toBe('string')
      return String(id)
    })
  const scripted = (...tools: (keyof typeof BOT_TOOLS)[]) => new Set(tools.map((t) => BOT_TOOLS[t]))
  const judge = scripted('list', 'worktree', 'evidence', 'result', 'complete')
  const prompts = new AssignmentPromptAnswerer(
    page,
    [
      { botId: ids.leadId, name: LEAD, tools: scripted('list', 'delegate') },
      {
        botId: ids.implementerBotId,
        name: IMPLEMENTER,
        tools: scripted('list', 'worktree', 'evidence', 'result')
      },
      { botId: ids.reviewerBotId, name: REVIEWER, tools: judge },
      { botId: ids.shepherdBotId, name: SHEPHERD_TEMPLATE.name, tools: judge }
    ],
    rootId
  )

  await test.step('the lead opens its assignment, delegates the checkout, and the child exists', async () => {
    const lead = () => state.provider.forScenario(BOT_SCENARIOS.lead)
    const opened = () =>
      lead().filter((turn) => turn.typed.includes(`[Quirky: assignment ${rootId} (task)`))
    const facts = async () => ({
      lead: turnFacts(state.provider, BOT_SCENARIOS.lead),
      assignments: [...(await assignmentTree(page, botIds)).values()].map((view) => ({
        kind: view.kind,
        state: view.state,
        root: view.rootAssignmentId === rootId
      }))
    })
    await checkpoint(
      state.provider,
      'the lead was woken with its assignment',
      prompts.tended(() => opened().length > 0),
      facts
    )
    await checkpoint(
      state.provider,
      'the lead’s delegation was accepted',
      prompts.tended(() => {
        // the delegate is the opening turn's first tool call, whichever of its turns answers it
        const firsts = opened().flatMap((turn) => resultCodes(turn.toolResults.slice(0, 1)))
        return firsts.includes('ok') || (firsts.find((code) => code !== 'ok') ?? false)
      }),
      facts
    )
    await checkpoint(
      state.provider,
      'the delegated checkout exists under the lead’s assignment',
      prompts.tended(async () =>
        [...(await assignmentTree(page, botIds)).values()].some(
          (view) => view.kind === 'implement' && view.rootAssignmentId === rootId
        )
      ),
      facts
    )
  })

  const judged =
    await test.step('the implementer reports the head it read; the reviewer and Shepherd judge it', async () => {
      const found: {
        implement?: BotAssignmentView
        review?: BotAssignmentView
        monitor?: BotAssignmentView
      } = {}
      const seen = (view?: BotAssignmentView) =>
        view && {
          state: view.state,
          result: view.result !== null,
          evidence: view.evidence.map((e) => e.kind)
        }
      await checkpoint(
        state.provider,
        'the Mercury bots judged the delivered head',
        prompts.tended(async () => {
          const tree = [...(await assignmentTree(page, botIds)).values()]
          found.implement = tree.find(
            (view) => view.kind === 'implement' && view.rootAssignmentId === rootId
          )
          const judging = (kind: string) =>
            tree.find(
              (view) => view.kind === kind && view.reviewOf === found.implement?.assignmentId
            )
          found.review = judging('review')
          found.monitor = judging('monitor')
          const from = (judge?: BotAssignmentView) =>
            (found.implement?.evidence ?? []).filter(
              (entry) => entry.fromAssignmentId === judge?.assignmentId
            ).length
          return (
            from(found.review) === 1 &&
            found.review?.state === 'done' &&
            from(found.monitor) === 1 &&
            (found.monitor?.result ?? null) !== null
          )
        }),
        () => ({
          implement: seen(found.implement),
          review: seen(found.review),
          monitor: seen(found.monitor),
          turns: Object.values(BOT_SCENARIOS).map((scenario) =>
            turnFacts(state.provider, scenario)
          ),
          allowed: Object.fromEntries(prompts.answered)
        }),
        15 * 60_000
      )
      const { implement, review, monitor } = found
      if (implement === undefined || review === undefined || monitor === undefined) {
        throw new Error('the assignment tree lost its implementation, review or monitor')
      }
      return { implement, review, monitor }
    })

  await test.step('the host records who delivered which commit, and who reviewed and monitored it', async () => {
    const tree = await assignmentTree(page, botIds)
    const root = tree.get(rootId)
    const implement = tree.get(judged.implement.assignmentId)
    const review = tree.get(judged.review.assignmentId)
    const monitor = tree.get(judged.monitor.assignmentId)
    if (implement === undefined || review === undefined || monitor === undefined) {
      throw new Error('the assignment tree lost its implementation, review or monitor')
    }
    expect(root).toMatchObject({ botId: ids.leadId, state: 'open', parentAssignmentId: null })
    expect(implement).toMatchObject({
      botId: ids.implementerBotId,
      executor: { kind: 'bot', botId: ids.implementerBotId },
      parentAssignmentId: rootId,
      state: 'open',
      headSha: PR6.head,
      result: {
        resultId: 'pr-6-checkout',
        summary: RESULT_SUMMARY,
        commitSha: PR6.head,
        prUrl: PR6.url
      }
    })
    expect(review).toMatchObject({
      botId: ids.reviewerBotId,
      executor: { kind: 'bot', botId: ids.reviewerBotId },
      parentAssignmentId: rootId,
      reviewOf: implement.assignmentId,
      state: 'done'
    })
    expect(monitor).toMatchObject({
      botId: ids.shepherdBotId,
      executor: { kind: 'bot', botId: ids.shepherdBotId },
      parentAssignmentId: rootId,
      reviewOf: implement.assignmentId,
      state: 'open'
    })
    for (const child of [implement, review, monitor]) {
      expect(child.budgetRef, 'each child shares the root’s budget').toBe(BUDGET)
    }
    expect(evidenceFrom(implement, review)).toEqual([
      expect.objectContaining({
        kind: 'review',
        commitSha: PR6.head,
        state: 'valid',
        verdict: 'pass'
      })
    ])
    expect(evidenceFrom(implement, monitor)).toEqual([
      expect.objectContaining({
        kind: 'monitor',
        commitSha: PR6.head,
        state: 'valid',
        verdict: 'pass'
      })
    ])
    // no host read gives the Shepherd PR #6's checks, so none are recorded and they stay owed
    expect(implement.evidence.filter((entry) => entry.kind === 'checks')).toEqual([])
    expect(implement.blockers).toContain('awaiting-checks')
    expect(implement.blockers).not.toContain('awaiting-review')
    // the head the implementer reported is the one the host's worktree read returned it
    expect(toolResultOf(BOT_SCENARIOS.implementer, 1)).toContain(PR6.head)
    const settings = await openBotSettings(page, LEAD)
    const delivered = settings
      .getByTestId('bot-assignment')
      .filter({ hasText: 'Materialize fork PR #6 at its reviewed head' })
    await expect(delivered.getByTestId('bot-assignment-status')).toContainText(
      'checks not passed yet',
      { timeout: 15_000 }
    )
    await capture(page, testInfo, 'journey-shepherd-awaiting-checks')
  })

  const report =
    await test.step('you send the Shepherd a report of PR #6’s public checks on the host-read head', async () => {
      const text = checksReport(shared.pr6Dir, judged.monitor.assignmentId, PR6.head)
      testInfo.attachments.push({
        name: 'journey-pr6-checks-report',
        contentType: 'text/plain',
        body: Buffer.from(text)
      })
      const sent = await sayToBot(
        page,
        provider,
        prompts.named(SHEPHERD_TEMPLATE.name),
        BOT_SCENARIOS.shepherd,
        text,
        5
      )
      // the Shepherd's turn read the report from what you typed, not from anything else
      expect(sent.length).toBeGreaterThan(0)
      for (const job of REQUIRED_JOBS) {
        expect(sent[0]?.typed).toContain(`run: ${job.id} | completed | success | ${job.name} |`)
      }
      return text
    })

  await test.step('the host records the Shepherd’s checks for exactly the delivered head', async () => {
    await state.provider.unlessProblem(
      expect
        .poll(
          async () => {
            await prompts.tend()
            expect(prompts.refusal()).toBeNull()
            const tree = await assignmentTree(page, botIds)
            const monitor = tree.get(judged.monitor.assignmentId)
            const implement = tree.get(judged.implement.assignmentId)
            const checks = (implement?.evidence ?? []).filter((entry) => entry.kind === 'checks')
            return checks.length === 1 && (verdict === 'fail' || monitor?.state === 'done')
          },
          { timeout: 120_000, message: 'the Shepherd never recorded the reported checks' }
        )
        .toBe(true)
    )
    const tree = await assignmentTree(page, botIds)
    const implement = tree.get(judged.implement.assignmentId)
    const monitor = tree.get(judged.monitor.assignmentId)
    if (implement === undefined || monitor === undefined) {
      throw new Error('the assignment tree lost its implementation or monitor')
    }
    expect(monitor.state).toBe(verdict === 'pass' ? 'done' : 'open')
    const checks = evidenceFrom(implement, monitor).find((entry) => entry.kind === 'checks')
    expect(checks).toMatchObject({ commitSha: PR6.head, state: 'valid', verdict })
    expect(checks?.refs[0]).toEqual({
      kind: 'url',
      ref: `${PR6.apiBase}/commits/${PR6.head}/check-runs`
    })
    for (const job of REQUIRED_JOBS) {
      const url = report
        .split('\n')
        .find((line) => line.startsWith(`run: ${job.id} |`))
        ?.split(' | ')
        .at(-1)
      expect(url, `${job.name} has a job URL in the report`).toBeTruthy()
      expect(checks?.refs).toContainEqual({ kind: 'check', ref: url })
    }
    expect(implement.blockers).not.toContain('awaiting-checks')
    expect(implement.blockers).not.toContain('awaiting-review')
    expect(implement.blockers.includes('checks-failed')).toBe(verdict === 'fail')
  })

  await test.step('the host refused every call outside a bot’s own assignment or its head', async () => {
    const tree = [...(await assignmentTree(page, botIds)).values()]
    const evidence = tree.flatMap((view) => view.evidence)
    // the implementer's attempt to judge its own work: an implementation is granted no review
    expect(refusalIn(toolResultOf(BOT_SCENARIOS.implementer, 2))).toMatchObject({
      code: 'not_permitted',
      message: expect.stringContaining('was not granted')
    })
    expect(
      evidence.filter((entry) => entry.fromAssignmentId === judged.implement.assignmentId)
    ).toEqual([])
    // a review and a checks report at a head that is not the delivered one: no judge moves it
    for (const stale of [
      toolResultOf(BOT_SCENARIOS.reviewer, 2),
      toolResultOf(BOT_SCENARIOS.shepherd, 2, CHECKS_REPORT_TITLE)
    ]) {
      expect(refusalIn(stale)).toMatchObject({
        code: 'avatar_verb_refused',
        message: expect.stringMatching(/^stale-commit:/)
      })
    }
    expect(evidence.filter((entry) => entry.commitSha === WRONG_HEAD)).toEqual([])
    // the Shepherd's result on the implementer's assignment: a wake acts only on its own
    expect(refusalIn(toolResultOf(BOT_SCENARIOS.shepherd, 3))).toMatchObject({
      code: 'not_permitted',
      message: expect.stringContaining('This turn was sent for assignment')
    })
    expect(
      tree.find((view) => view.assignmentId === judged.implement.assignmentId)?.result?.resultId
    ).toBe('pr-6-checkout')
  })

  await test.step('every bot turn went to the loopback provider on the fixture key, as itself', async () => {
    expectOnlyFixtureCalls(provider)
    for (const scenario of Object.values(BOT_SCENARIOS)) {
      const turns = provider.forScenario(scenario)
      expect(turns.length, `${scenario} ran on Mercury`).toBeGreaterThan(0)
      // only this bot's instructions name its scenario, so no other bot's turn is counted here
      expect(turns.every((turn) => turn.body.includes(journeyMarker(scenario)))).toBe(true)
    }
    const offered = provider.forScenario(BOT_SCENARIOS.implementer).flatMap((turn) => turn.tools)
    for (const tool of [BOT_TOOLS.list, BOT_TOOLS.worktree, BOT_TOOLS.result, BOT_TOOLS.evidence]) {
      expect(offered).toContain(tool)
    }
  })

  await test.step('bot settings show the delivered head, its review and the Shepherd’s checks', async () => {
    const settings = await openBotSettings(page, LEAD)
    const section = settings.getByTestId('bot-settings-assignments')
    await section.scrollIntoViewIfNeeded()
    const rows = section.getByTestId('bot-assignment')
    await expect(rows).toHaveCount(4, { timeout: 15_000 })
    const delivered = rows.filter({ hasText: 'Materialize fork PR #6 at its reviewed head' })
    await expect(delivered).toContainText(PR6.head.slice(0, 7))
    const status = delivered.getByTestId('bot-assignment-status')
    await (verdict === 'fail'
      ? expect(status).toContainText('checks failed')
      : expect(status).not.toContainText('checks not passed yet'))
    const reviewed = rows.filter({ hasText: 'Review PR #6 at the delivered head' })
    await expect(reviewed).toHaveAttribute('data-state', 'done')
    const monitoredRow = rows.filter({ hasText: 'Monitor PR #6 checks at the delivered head' })
    await expect(monitoredRow).toHaveAttribute('data-state', verdict === 'pass' ? 'done' : 'open')
    await capture(page, testInfo, 'journey-shepherd-evidence')
  })
})
