import { z } from 'zod'
import type { PipelineRunStore } from './engine/run-store'
import { declaredTestFields, readDeclaredTest } from './gates/declared-test'
import type { buildRuntimeCoordinators } from './worker-providers'

const stageAdvanceRequest = z.object({
  runId: z.string(),
  stageId: z.string(),
  handoffNote: z.string().optional(),
  handoffId: z.string().optional(),
  expectedRevision: z.number().int().positive().optional(),
  ...declaredTestFields
})

/** Hands a stage over with the test it declares, for the agent tool and the panel alike. */
export async function advanceStageFromRequest(
  runs: PipelineRunStore,
  { engine, scope, gates }: ReturnType<typeof buildRuntimeCoordinators>,
  projectKey: string,
  rawInput: unknown,
  askedByPerson = false
) {
  const request = stageAdvanceRequest.parse(rawInput)
  return engine.advanceStage(projectKey, {
    runId: request.runId,
    stageId: request.stageId,
    handoffNote: request.handoffNote,
    handoffId: request.handoffId,
    expectedRevision: request.expectedRevision,
    ...(askedByPerson ? { askedByPerson: true } : {}),
    ...(await readDeclaredTest({ runs, scope, gates }, projectKey, request))
  })
}
