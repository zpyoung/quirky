import { expect, it } from 'vitest'
import { z } from 'zod'
import { driftCaseWorkspace } from '../fixtures/drift-case-workspace'
import { DRIFT_CASES, type DriftCase } from '../fixtures/drift-cases'
import { LOOP_WORKSPACE } from '../fixtures/interrupted-loop-workspace'
import type { DriftAnswer, DriftInput } from './drift-contract'

const caseOf = (id: number): DriftCase => DRIFT_CASES.find((one) => one.id === id)!
const TWICE = caseOf(3)
const NEXT_VERSION = { ...LOOP_WORKSPACE, 'src/main/version.ts': 'export const next = 2\n' }
const answered = z.custom<DriftAnswer>(
  (value) => z.looseObject({ status: z.literal('ok') }).safeParse(value).success
)

async function drift(
  { tool, host }: Awaited<ReturnType<typeof driftCaseWorkspace>>,
  input: Partial<DriftInput> = {}
) {
  const answer = await tool('find_behavior_drift', { workspaceId: host.workspaceId, ...input })
  return answered.parse(answer)
}
const idsOf = ({ findings }: DriftAnswer) => findings.map(({ id }) => id)

it('claims nothing about new code from a run of the version before it', async () => {
  const workspace = await driftCaseWorkspace(TWICE)
  const generationId = await workspace.refresh({ tree: 'head' })
  const [id] = idsOf(await drift(workspace))
  await workspace.becomes(NEXT_VERSION)

  const now = await drift(workspace)
  expect(now).toMatchObject({
    findings: [],
    counts: { counterexamples: 0, insufficient: 1 },
    scenarios: [{ runs: [{ about: 'another_version' }] }]
  })
  expect(now.text).toContain('Runs of other versions: 1.')
  expect(idsOf(await drift(workspace, { generationId }))).toEqual([id])
  expect(idsOf(await drift(workspace, { before: { generationId } }))).toEqual([id])
})

it('says of which version a run is that shows no disagreement', async () => {
  const [program] = TWICE.programs
  const once = { ...program!, expected: 1, spans: program!.spans.slice(0, 1) }
  const workspace = await driftCaseWorkspace({ ...TWICE, programs: [once] })
  const generationId = await workspace.refresh({ tree: 'head' })
  await workspace.becomes(NEXT_VERSION)

  const answer = await drift(workspace, { before: { generationId } })
  expect(answer).toMatchObject({
    counts: { insufficient: 1 },
    scenarios: [{ runs: [{ about: 'before', result: 'none_seen' }], insufficient: [] }]
  })
  expect(answer.text).toContain('No recorded run is of this version.')
  expect(answer.text).toContain('No disagreement seen in 1 run of the version before.')
  expect(answer.text).not.toContain('No disagreement seen in 1 run.')
})

it('says of a finding and of a retry that they are of the version before', async () => {
  const workspace = await driftCaseWorkspace({ ...caseOf(1), recorded: 'duplicated' })
  const generationId = await workspace.refresh({ tree: 'head' })
  await workspace.becomes(NEXT_VERSION)
  const { text, scenarios } = await drift(workspace, { before: { generationId } })
  expect(scenarios).toMatchObject([{ retries: [{ about: 'before' }] }])
  expect(text.match(/That is the version before\./g)).toHaveLength(2)
})
