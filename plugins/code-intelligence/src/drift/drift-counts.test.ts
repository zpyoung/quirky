import { expect, it } from 'vitest'
import { driftCaseWorkspace } from '../fixtures/drift-case-workspace'
import { DRIFT_CASES, type DriftCase } from '../fixtures/drift-cases'
import { LOOP_SESSION } from '../fixtures/interrupted-loop-workspace'
import { provideDriftCounts } from './drift-provider'

type Workspace = Awaited<ReturnType<typeof driftCaseWorkspace>>

const caseOf = (id: number): DriftCase => DRIFT_CASES.find((one) => one.id === id)!
const TWICE = caseOf(3)
const ONCE_ONLY = caseOf(4)
const RETRIED = caseOf(1)
const ANOTHER_SCENARIO = `**SC-2: Another prompt**
   - **Given** a Loop, **when** it stops, **then** the agent gets no prompt.`

const count = ({ host, directory, open }: Workspace, input: object = {}) =>
  provideDriftCounts(host.context(directory, 'plugin'), input, open)

/** Every key of the answer, so that one more would fail. */
const only = (numbers: object) => ({
  status: 'ok',
  detector: 'run-rules@1',
  asOfMs: expect.any(Number),
  complete: true,
  rules: 1,
  true: 0,
  disputed: 0,
  missed: 0,
  unknown: 0,
  ...numbers
})

it.each([
  { runs: TWICE, reviews: 'missing', numbers: { true: 1 } },
  { runs: TWICE, reviews: 'partial', numbers: { true: 1 } },
  { runs: TWICE, reviews: 'met', numbers: { disputed: 1 } },
  { runs: ONCE_ONLY, reviews: 'missing', numbers: { missed: 1 } },
  { runs: ONCE_ONLY, reviews: 'met', numbers: {} },
  { runs: TWICE, reviews: 'missingRun', numbers: { unknown: 1 } },
  { runs: TWICE, reviews: 'edited', numbers: { unknown: 1 } },
  { runs: RETRIED, reviews: 'missing', numbers: { unknown: 1 } }
] as const)('counts $numbers for "$runs.covers" and $reviews', async (one) => {
  const workspace = await driftCaseWorkspace(one.runs)
  workspace.approval.state.reviews = one.reviews
  expect(await count(workspace)).toEqual(only(one.numbers))
})

it('blames no scenario for a review that may have found another one unmet', async () => {
  const workspace = await driftCaseWorkspace(TWICE)
  workspace.approval.approve((text) => `${text}\n\n${ANOTHER_SCENARIO}`)
  workspace.approval.state.reviews = 'missing'
  expect(await count(workspace)).toEqual(only({ unknown: 1 }))
  // A pass covers all of them.
  workspace.approval.state.reviews = 'met'
  expect(await count(workspace)).toEqual(only({ disputed: 1 }))
})

it('compares no current verdict with runs of files that changed since', async () => {
  const workspace = await driftCaseWorkspace(TWICE)
  const { host, approval } = workspace
  approval.state.reviews = 'missing'
  host.state.disk.set(LOOP_SESSION, `${host.state.disk.get(LOOP_SESSION)}// later\n`)
  expect(await count(workspace)).toEqual(only({ unknown: 1 }))
})

it('says that it counted nothing rather than zero', async () => {
  const workspace = await driftCaseWorkspace(TWICE)
  await expect(count(workspace, { workspaceId: 'worktree:w1' })).rejects.toThrow('invalid_argument')

  const { approval, tool, approvalId } = workspace
  await workspace.onceRead(() => tool('erase_observations', { approvalId }))
  expect(await count(workspace)).toEqual(only({ complete: false, rules: 0 }))

  approval.state.running = false
  expect(await count(workspace)).toEqual({
    status: 'unavailable',
    reason: 'requirements_unavailable'
  })
})
