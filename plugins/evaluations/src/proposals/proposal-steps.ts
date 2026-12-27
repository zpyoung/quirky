import type { Context } from '@quirky/plugin-sdk'
import { openDatasets, type WithProjectDb } from '../dataset/dataset-commands'
import { recordedStore, type RecordedStore } from '../experiments/attempt-recording'
import type { BackgroundStep } from '../section-commands'
import type { EvaluationsDb } from '../store/evaluations-db'
import { ANALYSIS_KIND } from './analysis-record'
import { advanceAnalysis } from './analysis-run'
import { ANALYSIS_SCHEDULE, startWeekly } from './analysis-schedule'
import { currentParentOf } from './draft-host'
import { scopedSnapshot } from './scoped-snapshot'
import { lineageIdsFor } from './trace-lineage'
import { advanceProposal, noteCurrentParent, refreshEvidence } from './proposal-advance'
import { loadProposal } from './proposal-store'
import type { ProposalWork } from './proposal-work-ports'
import { retireWithoutCases } from './proposed-search'
import { nothingObserved } from './run-observation'

/** A changed pipeline or a changed run is no emergency, and both cost a long read. */
const REVIEW_EVERY_MS = 3_600_000
const reviewedAt = new Map<string, number>()

function claimReview(now: number, ...subject: string[]): boolean {
  const id = JSON.stringify(subject)
  const isDue = now - (reviewedAt.get(id) ?? 0) >= REVIEW_EVERY_MS
  if (isDue) {
    reviewedAt.set(id, now)
  }
  return isDue
}

type StepClock = { now(): number; deadline: number }

function hasOpenWork({ db }: EvaluationsDb, projectKey: string): boolean {
  return (
    db
      .prepare(
        `SELECT 1 FROM evaluation_states
         WHERE project_key = ? AND kind IN (?, 'proposal', ?) AND is_open = 1`
      )
      .get(projectKey, ANALYSIS_KIND, ANALYSIS_SCHEDULE) !== undefined
  )
}

/** One that can't go on, such as an analysis deleted meanwhile, must not hold up the others. */
async function goOn(what: string, id: string, work: () => unknown): Promise<void> {
  try {
    await work()
  } catch (error) {
    console.error(`Could not go on with ${what}`, id, error)
  }
}

async function advanceProject(
  context: Context,
  db: EvaluationsDb,
  store: RecordedStore,
  work: ProposalWork,
  clock: StepClock
): Promise<void> {
  const { records, projectKey } = store
  let observed: ReturnType<typeof scopedSnapshot> | undefined
  const observe = () =>
    (observed ??= scopedSnapshot(db, projectKey, clock.now(), lineageIdsFor(store.datasets)))
  if (claimReview(clock.now(), projectKey)) {
    await goOn('the weekly look for patterns', projectKey, () =>
      startWeekly(records, projectKey, observe, clock.now())
    )
  }
  for (const { stateId } of records.openStates(projectKey, ANALYSIS_KIND)) {
    const key = { projectKey, kind: ANALYSIS_KIND, stateId }
    await goOn('an analysis', stateId, () => advanceAnalysis(records, key, clock))
  }
  for (const { stateId } of records.openStates(projectKey, 'proposal')) {
    if (clock.now() >= clock.deadline) {
      return
    }
    const key = { projectKey, kind: 'proposal', stateId }
    await goOn('a proposal', stateId, async () => {
      await advanceProposal(records, key, work, clock)
      retireWithoutCases(store, stateId, clock.now())
    })
    if (claimReview(clock.now(), projectKey, stateId)) {
      await goOn('a proposal', stateId, async () => {
        const stored = loadProposal(records, key)
        if (!stored?.isOpen) {
          return
        }
        const parent = await currentParentOf(context, projectKey, stored.proposal)
        if (parent !== null) {
          noteCurrentParent(records, key, parent, clock.now())
        }
        // Deleting the stored runs deletes the rule too, so no answer means that they are gone.
        const snapshot = observe() ?? nothingObserved(clock.now())
        refreshEvidence(records, key, snapshot, clock.now())
      })
    }
  }
}

export const proposalSteps = (workFor: (store: RecordedStore) => ProposalWork): BackgroundStep => ({
  async run(context: Context, projects, withProjectDb: WithProjectDb, deadline) {
    for (const projectKey of projects) {
      if (Date.now() >= deadline) {
        return
      }
      await goOn('improvements', projectKey, () =>
        withProjectDb(projectKey, async (db) => {
          if (hasOpenWork(db, projectKey)) {
            const store = recordedStore(await openDatasets(context, db, projectKey))
            await advanceProject(context, db, store, workFor(store), { now: Date.now, deadline })
          }
        })
      )
    }
  },
  reset() {
    reviewedAt.clear()
  }
})
