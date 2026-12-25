import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openDatasetFixture, smallCase } from '../contracts/dataset-fixture'
import type { Partition } from '../dataset/family-partitions'
import type { Actor } from '../evidence/evidence-records'
import { openAttemptFolders, openFolders, takeResult, type StoredFolder } from './attempt-folders'
import { loadRecorded, recordedStore, type AttemptStatement } from './attempt-recording'
import { addPlan, approvePlan, previewPlan } from './experiment-approval'
import { advanceRecorded } from './experiment-steps'
import { recordedPlanSchema } from './recorded-plan'

export const person: Actor = { kind: 'user', id: 'owner' }

const arm = (id: string) => ({ id, name: `The ${id} setup`, setup: `Use the ${id} setup.` })

/** Two arms on the review cases of low risk. */
export const planFile = (change: Record<string, unknown> = {}): Record<string, unknown> => ({
  format: 'quirky.recorded-experiment',
  version: 1,
  name: 'Shorter prompt',
  purpose: 'search',
  scope: 'pipeline',
  intendedChange: 'Does a shorter prompt fix as much?',
  author: { kind: 'agent', id: 'proposer' },
  taskClass: 'review',
  risk: 'low',
  baseline: arm('current'),
  candidates: [arm('shorter')],
  sharedSettings: 'The same model and tools.',
  metrics: [
    { id: 'hidden-tests-passed', role: 'primary', tolerance: 0.1 },
    { id: 'cost', role: 'observed', tolerance: 0 },
    { id: 'time', role: 'observed', tolerance: 0 }
  ],
  constraints: ['clean-controls-pass'],
  repetitions: 1,
  minimumEvidence: { units: 1, maximumOmittedShare: 0.5 },
  limits: { costMicros: 5_000_000 },
  trialTimeoutMs: 600_000,
  environment: 'macOS 26',
  providers: 'Model 5',
  seed: 'seed',
  ...change
})

export const statement = (change: Partial<AttemptStatement> = {}): AttemptStatement => ({
  ended: 'answered',
  durationMs: 60_000,
  spend: { currency: 'USD', micros: 250_000 },
  isNewSession: true,
  environment: 'macOS 26',
  providers: 'Model 5',
  repair: null,
  ...change
})

/** Each issue family has a faulty case and a clean control. */
export async function openRecordedFixture(
  families = ['alpha'],
  partition: Partition = 'development'
) {
  const fixture = await openDatasetFixture()
  for (const family of families) {
    fixture.admit(smallCase(family, 'defect'))
    fixture.admit(smallCase(family, 'clean-control'))
  }
  fixture.partitions.freeze(
    Object.fromEntries(families.map((family) => [family, partition])),
    'owner'
  )
  const store = recordedStore(fixture)
  let added = 0
  const add = (change: Record<string, unknown> = {}): string => {
    added += 1
    const file = recordedPlanSchema.parse(planFile(change))
    return addPlan(store, { operationId: `plan-${added}`, file, by: person }, Date.now())
  }
  const approve = (experimentId: string): void => {
    const { digest } = previewPlan(store, loadRecorded(store, experimentId).value, Date.now())
    approvePlan(store, experimentId, { shownDigest: digest, by: person }, Date.now())
  }
  /** Leaves the folder as an agent would that made the function return `answer`. */
  const solve = async ({ path }: StoredFolder, answer: number): Promise<void> => {
    const lines = families.map((family) => `export const ${family} = () => ${answer}\n`)
    await writeFile(join(path ?? '', 'answer.js'), lines.join(''))
  }
  const clock = { time: Date.now() }
  return {
    ...fixture,
    store,
    clock,
    add,
    approve,
    solve,
    approved(change: Record<string, unknown> = {}): string {
      const experimentId = add(change)
      approve(experimentId)
      return experimentId
    },
    async open(experimentId: string): Promise<StoredFolder[]> {
      await openAttemptFolders(store, experimentId, Date.now() + 60_000)
      return openFolders(store, experimentId)
    },
    take: (folder: StoredFolder, change: Partial<AttemptStatement> = {}) =>
      takeResult(store, folder.workspaceId, statement(change), person),
    /** As a later pass of the background step. */
    async advance(experimentId: string, waitMs = 60_000): Promise<void> {
      clock.time += waitMs
      await advanceRecorded((work) => work(store), store.projectKey, experimentId, {
        now: () => clock.time,
        deadline: clock.time + 30_000
      })
    }
  }
}

export type RecordedFixture = Awaited<ReturnType<typeof openRecordedFixture>>
