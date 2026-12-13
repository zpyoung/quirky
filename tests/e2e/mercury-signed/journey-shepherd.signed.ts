// Signed-qualification lane only, beside journey-connected.signed.ts: the Shepherd evidence of
// #1007 item 2 on the packaged e2e app. You give a lead bot one assignment; it delegates the
// checkout of fork PR #6's reviewed head to an implementer bot, which materializes that existing
// commit in an empty temporary worktree and reports it as the commit it delivers. The lead then
// hands that head to an independent Shepherd, whose monitor records checks and monitor evidence
// for exactly that commit from PR #6's read-only public metadata. Each bot is a Claude bot chat
// whose CLI is journey-bot-claude-stub.cjs; every write reaches the host through that bot's own
// `quirky` tool, so the host's record names the bot and commit that really did the work.
import type { Page } from '@stablyai/playwright-test'
import { BOT_TEMPLATES } from '../../../src/shared/bots/bot-templates'
import type { BotAssignmentView } from '../../../src/shared/bots/bot-assignment-types'
import { expect, test } from '../helpers/quirky-app'
import { waitForSessionReady } from '../helpers/store'
import { botNamed, openBotSettings, requireJourneyBuild } from './journey-app'
import {
  createJourneyBots,
  expectedChecksVerdict,
  PR6,
  pr6MetadataHead,
  requirePr6Copy,
  RESULT_SUMMARY,
  type JourneyBots
} from './journey-bots'
import { call, capture } from './signed-migration-steps'

const LEAD = 'Journey Lead'
const IMPLEMENTER = 'Journey Implementer'
const SHEPHERD_TEMPLATE = BOT_TEMPLATES.find((template) => template.key === 'pr-shepherd')

const shared: { bots: JourneyBots | null; pr6Dir: string } = { bots: null, pr6Dir: '' }

test.use({
  // oxlint-disable-next-line no-empty-pattern -- Playwright fixture callbacks require object destructuring here.
  launchEnv: async ({}, provideFixture, testInfo) => {
    shared.pr6Dir = requirePr6Copy()
    const bots = createJourneyBots(shared.pr6Dir)
    shared.bots = bots
    await provideFixture(bots.launchEnv)
    // every tool call, git step and reply the bots made, kept with the run's artifacts
    await testInfo.attach('journey-bot-trace', {
      path: bots.traceLog,
      contentType: 'application/x-ndjson'
    })
    bots.dispose()
  }
})

function viewsOf(listed: unknown): BotAssignmentView[] {
  const assignments =
    typeof listed === 'object' && listed !== null ? Reflect.get(listed, 'assignments') : null
  expect(Array.isArray(assignments), 'bots.assignments returned no list').toBe(true)
  return Array.isArray(assignments) ? assignments : []
}

/** Every assignment the three bots carry, as Settings reads them from the host. */
async function assignmentTree(
  page: Page,
  botIds: string[]
): Promise<Map<string, BotAssignmentView>> {
  const tree = new Map<string, BotAssignmentView>()
  for (const botId of botIds) {
    for (const view of viewsOf(await call(page, 'bots.assignments', { botId }))) {
      tree.set(view.assignmentId, view)
    }
  }
  return tree
}

function created(result: unknown): string {
  const bot = typeof result === 'object' && result !== null ? Reflect.get(result, 'bot') : null
  const id = typeof bot === 'object' && bot !== null ? Reflect.get(bot, 'id') : null
  expect(typeof id, 'bots.create returned no bot id').toBe('string')
  return String(id)
}

test('an implementer delivers fork PR #6 at its pinned head, and an independent Shepherd records checks for exactly that commit', async ({
  quirkyPage
}, testInfo) => {
  test.setTimeout(20 * 60_000)
  const page = quirkyPage
  const bots = shared.bots
  if (bots === null || SHEPHERD_TEMPLATE === undefined) {
    throw new Error('the journey bots or the Shepherd template are missing')
  }
  const verdict = expectedChecksVerdict(shared.pr6Dir, PR6.head)

  const ids =
    await test.step('creates a lead, an implementer and a Shepherd from its template', async () => {
      requireJourneyBuild()
      await waitForSessionReady(page)
      expect(pr6MetadataHead(shared.pr6Dir), 'PR #6 metadata names the pinned head').toBe(PR6.head)
      // held while the bots are made, so none wakes before the stub knows who is who
      await call(page, 'bots.setAllPaused', { paused: true })
      const leadId = created(
        await call(page, 'bots.create', {
          name: LEAD,
          instructions: 'Split each assignment into delivered work and an independent check of it.',
          channels: ['home']
        })
      )
      const implementerBotId = created(
        await call(page, 'bots.create', {
          name: IMPLEMENTER,
          instructions:
            'Materialize the commit you are assigned and report exactly what you checked out.',
          channels: ['home']
        })
      )
      const shepherdBotId = created(
        await call(page, 'bots.create', {
          name: SHEPHERD_TEMPLATE.name,
          instructions: SHEPHERD_TEMPLATE.instructions,
          // no pull-requests channel: the journey holds no GitHub credentials
          channels: ['home'],
          template: SHEPHERD_TEMPLATE.key
        })
      )
      expect(await botNamed(page, SHEPHERD_TEMPLATE.name)).toBe(shepherdBotId)
      bots.configure({ implementerBotId, shepherdBotId })
      await call(page, 'bots.setAllPaused', { paused: false })
      return { leadId, implementerBotId, shepherdBotId }
    })
  const botIds = [ids.leadId, ids.implementerBotId, ids.shepherdBotId]

  const rootId =
    await test.step('assigns the lead the delivery of PR #6 for independent verification', async () => {
      const listed = await call(page, 'bots.assign', {
        botId: ids.leadId,
        requestId: 'journey-pr-6-delivery',
        title:
          'Deliver the reviewed native-memory correction from fork PR #6 for independent verification',
        kind: 'task',
        acceptance: [
          `The delivered commit is exactly ${PR6.head}`,
          'An independent Shepherd judges that commit'
        ]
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

  const judged =
    await test.step('the implementer reports the commit it checked out, and the Shepherd judges it', async () => {
      const found: { implement?: BotAssignmentView; monitor?: BotAssignmentView } = {}
      await expect
        .poll(
          async () => {
            const tree = [...(await assignmentTree(page, botIds)).values()]
            found.implement = tree.find(
              (view) => view.kind === 'implement' && view.rootAssignmentId === rootId
            )
            found.monitor = tree.find(
              (view) => view.kind === 'monitor' && view.reviewOf === found.implement?.assignmentId
            )
            const recorded = (found.implement?.evidence ?? []).filter(
              (entry) => entry.fromAssignmentId === found.monitor?.assignmentId
            ).length
            // the Shepherd's turn ends with its own result, and on passing checks its completion
            const settled =
              (found.monitor?.result ?? null) !== null &&
              (verdict === 'fail' || found.monitor?.state === 'done')
            return recorded === 2 && settled
          },
          {
            timeout: 10 * 60_000,
            intervals: [3_000],
            message: 'no Shepherd evidence reached the delivered head; see journey-bot-trace'
          }
        )
        .toBe(true)
      const { implement, monitor } = found
      if (implement === undefined || monitor === undefined) {
        throw new Error('the assignment tree lost its implementation or monitor')
      }
      return { implement, monitor }
    })

  await test.step('the host records who delivered which commit, and who judged it', async () => {
    const tree = await assignmentTree(page, botIds)
    const root = tree.get(rootId)
    const implement = tree.get(judged.implement.assignmentId)
    const monitor = tree.get(judged.monitor.assignmentId)
    if (implement === undefined || monitor === undefined) {
      throw new Error('the assignment tree lost its implementation or monitor')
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
    expect(monitor).toMatchObject({
      botId: ids.shepherdBotId,
      executor: { kind: 'bot', botId: ids.shepherdBotId },
      parentAssignmentId: rootId,
      reviewOf: implement.assignmentId,
      state: verdict === 'pass' ? 'done' : 'open'
    })
    const evidence = implement.evidence.filter(
      (entry) => entry.fromAssignmentId === monitor.assignmentId
    )
    expect(evidence.map((entry) => entry.kind).toSorted()).toEqual(['checks', 'monitor'])
    for (const entry of evidence) {
      expect(entry).toMatchObject({ commitSha: PR6.head, state: 'valid', verdict })
    }
    const checks = evidence.find((entry) => entry.kind === 'checks')
    expect(checks?.refs).toContainEqual({
      kind: 'url',
      ref: `${PR6.apiBase}/commits/${PR6.head}/check-runs`
    })
    expect(checks?.refs.filter((ref) => ref.kind === 'check').length).toBeGreaterThan(0)
    // a review is still owed: the Shepherd's checks never stand in for one
    expect(implement.blockers).toContain('awaiting-review')
    expect(implement.blockers).not.toContain('awaiting-checks')
    expect(implement.blockers.includes('checks-failed')).toBe(verdict === 'fail')
  })

  await test.step('the checkout was a real one into an empty worktree, and each bot acted as itself', async () => {
    const trace = bots.trace()
    const emptied = trace.find((entry) => entry.step === 'empty-worktree')
    expect(emptied).toMatchObject({ empty: true })
    expect(trace.find((entry) => entry.step === 'verify-checkout')).toMatchObject({
      head: PR6.head,
      changed: [PR6.changedFile],
      verified: true
    })
    const resultCall = trace.find(
      (entry) =>
        entry.verb === 'bot_assignment_result' &&
        Reflect.get(Object(entry.args), 'resultId') === 'pr-6-checkout'
    )
    const evidenceCalls = trace.filter((entry) => entry.verb === 'bot_assignment_evidence')
    expect(resultCall?.output?.ok).toBe(true)
    expect(evidenceCalls).toHaveLength(2)
    expect(evidenceCalls.every((entry) => entry.output?.ok === true)).toBe(true)
    // the implementer's chat delivered; a different chat, the Shepherd's, judged
    expect(evidenceCalls.every((entry) => entry.sessionId !== resultCall?.sessionId)).toBe(true)
    const refused = trace.filter((entry) => entry.output !== undefined && !entry.output.ok)
    expect(refused, 'no bot call was refused').toEqual([])
    const stopped = trace.filter(
      (entry) => entry.step === 'reply' && String(entry.reply).startsWith('Stopped')
    )
    expect(stopped, 'no bot turn stopped on an error').toEqual([])
  })

  await test.step('bot settings show the delivered head and the Shepherd’s finished monitor', async () => {
    const settings = await openBotSettings(page, LEAD)
    const section = settings.getByTestId('bot-settings-assignments')
    await section.scrollIntoViewIfNeeded()
    const rows = section.getByTestId('bot-assignment')
    await expect(rows).toHaveCount(3, { timeout: 15_000 })
    const delivered = rows.filter({ hasText: 'Materialize fork PR #6 at its reviewed head' })
    await expect(delivered).toContainText(PR6.head.slice(0, 7))
    await expect(delivered.getByTestId('bot-assignment-status')).toContainText(
      'needs an independent review'
    )
    if (verdict === 'pass') {
      await expect(delivered.getByTestId('bot-assignment-status')).not.toContainText(
        'checks not passed yet'
      )
    } else {
      await expect(delivered.getByTestId('bot-assignment-status')).toContainText('checks failed')
    }
    const monitored = rows.filter({ hasText: 'Monitor PR #6 checks at the delivered head' })
    await expect(monitored).toHaveAttribute('data-state', verdict === 'pass' ? 'done' : 'open')
    if (verdict === 'pass') {
      await expect(monitored.getByTestId('bot-assignment-status')).toContainText('Done')
    }
    await capture(page, testInfo, 'journey-shepherd-evidence')
  })
})
