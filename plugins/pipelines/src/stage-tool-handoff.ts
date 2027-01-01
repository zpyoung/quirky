import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { fileStageDecision } from './engine/stage-decision-filing'
import { reportRunMilestone } from './engine/stage-transitions'
import { declaredTestFields, needsDeclaredTest, readDeclaredTest } from './gates/declared-test'
import {
  TOKEN_ID,
  StageToolError,
  isOwnerCaller,
  liveBinding,
  requireCurrent,
  resolveTarget,
  sourceSession,
  type StageTarget,
  type StageToolDeps
} from './stage-tool-target'

const skipInput = z.strictObject({
  scopeId: z.string().regex(TOKEN_ID).optional(),
  runId: z.string().regex(TOKEN_ID).optional(),
  stageId: z.string().min(1).max(128).optional(),
  reason: z.string().min(1).max(2048)
})

/** Asks to skip the current stage. The skip takes effect only when the decision settles; a required stage stays the owner's. */
export async function skipStageTool(
  deps: StageToolDeps,
  context: Context,
  projectKey: string,
  rawInput: unknown
) {
  const input = skipInput.parse(rawInput)
  const target = await resolveTarget(deps, projectKey, input)
  const session = sourceSession(context)
  const coordinator = session ? session === target.snapshot.orchestratorSessionId : false
  if (coordinator ? false : !isOwnerCaller(context)) {
    throw new StageToolError(
      'caller_not_allowed',
      'Only the coordinator or the owner can ask to skip a stage.'
    )
  }
  requireCurrent(target)
  const decisionId = await fileStageDecision(
    deps.runs,
    deps.scope,
    target.run,
    target.stage,
    'stage-skip',
    `Skip stage "${target.stage.name}"? ${input.reason}`,
    [],
    new Date().toISOString(),
    target.stage.required ? { ownerOnly: true } : {}
  )
  return {
    ok: true,
    runId: target.run.runId,
    stageId: target.stage.id,
    required: target.stage.required,
    decisionId,
    message: 'Skip requested. The stage is skipped only when that decision is settled.'
  }
}

const handoffInput = z.strictObject({
  scopeId: z.string().regex(TOKEN_ID).optional(),
  runId: z.string().regex(TOKEN_ID).optional(),
  stageId: z.string().min(1).max(128).optional(),
  note: z.string().min(1).max(8192),
  outputs: z.record(z.string().min(1).max(128), z.string().min(1).max(512)).optional(),
  ...declaredTestFields
})

function validateDeclaredOutputs(target: StageTarget, outputs: Record<string, string> | undefined) {
  if (!outputs) {
    return
  }
  const declared: Record<string, string> = {}
  for (const spec of target.stage.outputs) {
    declared[spec.key] = spec.path
  }
  for (const [key, value] of Object.entries(outputs)) {
    if (!Object.hasOwn(declared, key)) {
      throw new StageToolError(
        'undeclared_output',
        `Output "${key}" is not declared by stage "${target.stage.name}".`
      )
    }
    const path = value.trim()
    const unsafe =
      !path || path.startsWith('/') || path.includes('\0') || path.split(/[\\/]/).includes('..')
    if (unsafe) {
      throw new StageToolError(
        'unsafe_output_path',
        `Output "${key}" must be a path inside the workspace.`
      )
    }
  }
}

/** Records a handoff note and declared outputs on the current stage, without advancing it. */
export async function handoffStageTool(
  deps: StageToolDeps,
  context: Context,
  projectKey: string,
  rawInput: unknown
) {
  const input = handoffInput.parse(rawInput)
  const target = await resolveTarget(deps, projectKey, input)
  const session = sourceSession(context)
  const coordinator = session ? session === target.snapshot.orchestratorSessionId : false
  const binding = liveBinding(target, session)
  if (coordinator ? false : !binding) {
    throw new StageToolError(
      'caller_not_allowed',
      'Only the coordinator or a session bound to this stage can record handoff.'
    )
  }
  requireCurrent(target)
  validateDeclaredOutputs(target, input.outputs)
  const wantsTest = input.testCommand !== undefined || input.testFile !== undefined
  let declared: { memberKey: string; command: string; testFilePath: string } | undefined
  if (wantsTest) {
    const read = await readDeclaredTest(deps, projectKey, {
      runId: target.run.runId,
      stageId: target.stage.id,
      testCommand: input.testCommand,
      testFile: input.testFile,
      memberKey: input.memberKey
    })
    if (read.declaredTest) {
      declared = read.declaredTest
    } else if (needsDeclaredTest(target.stage, target.state)) {
      throw new StageToolError(
        'declared_test_unverified',
        'The declared test could not be verified in a workspace. Pass testCommand and testFile together, with memberKey naming the workspace that holds it.'
      )
    } else if (!target.state.lockedTest) {
      // a declared test would replace the locked one on the next advance.
      const memberKey =
        input.memberKey ?? binding?.memberKey ?? target.snapshot.members[0]?.memberKey
      if (memberKey) {
        declared = {
          memberKey,
          command: input.testCommand ?? target.state.declaredTest?.command ?? '',
          testFilePath: input.testFile ?? target.state.declaredTest?.testFilePath ?? ''
        }
      }
    }
  }
  // read last, because a session that ends meanwhile is saved without raising the revision.
  const latest = deps.runs.getRun(projectKey, target.run.runId)
  if (!latest || latest.currentStageId !== target.stage.id) {
    throw new StageToolError('stale_run_revision', 'The run moved while the handoff was read.')
  }
  const expected = latest.revision
  const state = latest.stages[target.stage.id]!
  state.handoffNote = input.note
  state.pendingHandoff = true
  if (input.outputs) {
    state.outputs = { ...state.outputs, ...input.outputs }
  }
  if (declared) {
    state.declaredTest = declared
  }
  latest.revision += 1
  latest.updatedAt = new Date().toISOString()
  deps.runs.commitRun(latest, expected)
  if (!coordinator) {
    await reportRunMilestone(
      deps.scope,
      latest,
      'stage-handoff',
      `Stage ${target.stage.name} handed over`,
      {
        stageId: target.stage.id
      }
    ).catch(function () {
      return undefined
    })
  }
  return {
    ok: true,
    runId: latest.runId,
    stageId: target.stage.id,
    handoffNote: input.note,
    outputs: state.outputs
  }
}
