import {
  DeliveryOutcomeFixture,
  OUTCOME_RULE
} from '../../../plugins/evaluations/src/contracts/delivery-outcome-fixture'
import { LOOP_MINIMUM } from '../../../plugins/evaluations/src/loops/loop-cohorts'
import { loopRecordSchema } from '../../../plugins/evaluations/src/loops/loop-record'
import { hostLoop, LOOP_START } from '../../../plugins/evaluations/src/loops/loop-scenario.fixture'
import { StoredLoops } from '../../../plugins/evaluations/src/loops/loop-store'
import { recordTaskFamily } from '../../../plugins/evaluations/src/proposals/task-families'

/** The project that `DeliveryOutcomeFixture` stores. */
export const SHOP = 'project:shop'

/**
 * Stores enough loops of two setups to compare them, in two cohorts, in the database of the
 * installed plugin. The work of those with new sessions held up, and that of the others was
 * mostly reverted.
 */
export function storeComparedLoops(directory: string): void {
  const delivery = new DeliveryOutcomeFixture(directory, {
    ...OUTCOME_RULE,
    requireChecks: false,
    requireReview: false
  })
  try {
    const { db, ledger } = delivery
    const loops = new StoredLoops(db, SHOP)
    const deliveredAt = delivery.clock
    // one loop with other workers, a critic, an applied race and a usage-limit wait;
    // unlinked, so it counts as unknown and changes no comparison. Its started time is an
    // hour after every other loop's, so its row title is unique when a screenshot reopens it
    // by name after a theme switch; newest first keeps it on the first page.
    const attributed = hostLoop('attributed', {
      startedAt: LOOP_START + 3_600_000,
      endedAt: LOOP_START + 7_200_000,
      roles: { worker: { agent: 'codex', model: null }, otherWorkers: true, judge: 'claude' },
      races: [
        {
          at: deliveredAt,
          trigger: 'stall',
          purpose: 'apply',
          state: 'applied',
          workers: 2,
          appliedBy: 'automatic',
          cost: { micros: 100, quality: 'reported' },
          activeMs: 1000
        }
      ],
      decisions: [{ outcome: 'waiting', reason: 'usage-limit' }]
    })
    const attributedSummary = loopRecordSchema.parse({
      ...attributed,
      policy: {
        ...attributed.policy,
        agents: {
          exploration: 'other-agents',
          takesTurns: false,
          critic: { agent: 'claude', model: 'opus' }
        },
        race: { workers: 2, waves: 1, onStall: true }
      }
    })
    loops.saveRead('attributed', attributedSummary.revision, attributedSummary, Date.now())
    for (const cohort of [
      { taskClass: 'bug-fix', prefix: '' },
      { taskClass: 'feature', prefix: 'feat-' }
    ]) {
      for (const sessionPolicy of ['fresh', 'continue']) {
        for (let index = 0; index < LOOP_MINIMUM.loops; index += 1) {
          const id = `${cohort.prefix}${sessionPolicy}-${index}`
          const record = hostLoop(id)
          const summary = loopRecordSchema.parse({
            ...record,
            policy: { ...record.policy, sessionPolicy }
          })
          loops.saveRead(id, summary.revision, summary, Date.now())
          const issueKey = ledger.write(() =>
            ledger.addIssue({ namespace: 'linear', id, uid: null }, deliveredAt)
          )
          loops.link(id, { issueKey, by: 'owner', at: deliveredAt, note: 'This loop did it.' })
          // Each issue is its own recorded family, so no two loops share one.
          const recorded = recordTaskFamily(
            db,
            SHOP,
            [issueKey],
            { kind: 'user', id: 'owner' },
            deliveredAt
          )
          if (!recorded.ok) {
            throw new Error(`could not record a family for ${issueKey}`)
          }
          delivery.clock = deliveredAt
          delivery.say(id, 'task-class', cohort.taskClass)
          delivery.say(id, 'risk', 'low')
          delivery.say(id, 'delivered')
          if (sessionPolicy === 'continue' && index % 4 > 0) {
            delivery.say(id, 'reverted')
          }
          delivery.passDays(OUTCOME_RULE.windowDays + 1)
          delivery.say(id, 'follow-up-clear')
        }
      }
    }
    const now = Date.now()
    loops.saveSync({
      checkedAt: now,
      completeAt: now,
      isPartial: false,
      waiting: 0,
      gaps: [],
      problem: null
    })
  } finally {
    delivery.close()
  }
}
