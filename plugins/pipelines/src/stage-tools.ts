import type { Context } from '@quirky/plugin-sdk'
import {
  StageToolError,
  isBoundSession,
  isOwnerCaller,
  previousHandoff,
  projectStageState,
  resolveTarget,
  sourceSession,
  targetInput,
  type StageToolDeps
} from './stage-tool-target'

export { StageToolError, type StageToolDeps } from './stage-tool-target'
export { launchStageTool } from './stage-tool-launch'
export { handoffStageTool, skipStageTool } from './stage-tool-handoff'

/** Reads one stage of the run attached to a workstream: definition, state, inputs and prior handoff. */
export async function showStageTool(
  deps: StageToolDeps,
  context: Context,
  projectKey: string,
  rawInput: unknown
) {
  const input = targetInput.parse(rawInput)
  const target = await resolveTarget(deps, projectKey, input)
  const session = sourceSession(context)
  const coordinator = session ? session === target.snapshot.orchestratorSessionId : false
  const allowed = coordinator
    ? true
    : isOwnerCaller(context)
      ? true
      : isBoundSession(context, target)
  if (!allowed) {
    throw new StageToolError(
      'caller_not_allowed',
      'Only the coordinator, a session bound to this stage, or the owner can read this stage.'
    )
  }
  const resolvedInputs = target.stage.inputs.map(function (ref) {
    return {
      stageId: ref.stageId,
      output: ref.output,
      path: target.run.stages[ref.stageId]?.outputs[ref.output] ?? null
    }
  })
  return {
    pipelineId: target.run.pipelineId,
    pipelineName: target.run.pipelineName,
    runId: target.run.runId,
    runStatus: target.run.status,
    revision: target.run.revision,
    currentStageId: target.run.currentStageId,
    stage: target.stage,
    state: projectStageState(target.state),
    previousHandoff: previousHandoff(target.run, target.stage.id),
    resolvedInputs
  }
}

const stageIdField = {
  type: 'string',
  description: 'Stage id from stage_show. Defaults to the current stage.'
}
const scopeField = {
  type: 'string',
  description: 'Workstream id (scope id) from your brief. Or pass runId instead.'
}

export const STAGE_TOOL_DEFINITIONS = [
  {
    name: 'stage_show',
    description:
      'Read the current (or named) stage of the pipeline attached to your workstream: gate, round, attempts, sessions, resolved inputs, previous handoff and this stage handoff note. Read this before launching or handing over.',
    inputSchema: {
      type: 'object',
      properties: { scopeId: scopeField, runId: { type: 'string' }, stageId: stageIdField }
    }
  },
  {
    name: 'stage_launch',
    description:
      'Launch one agent session on the current stage of your attached pipeline, with your brief. Only the verified coordinator of that workstream can call this, and only for the current stage. Cast, skill and gates are resolved by Pipelines from the actual agent catalog.',
    inputSchema: {
      type: 'object',
      required: ['brief', 'role'],
      properties: {
        scopeId: scopeField,
        runId: { type: 'string' },
        stageId: stageIdField,
        role: { type: 'string', enum: ['work', 'check', 'fix'] },
        memberKey: {
          type: 'string',
          description: 'Workspace member key from stage_show scope members, when ambiguous.'
        },
        memberHostId: { type: 'string' },
        brief: {
          type: 'string',
          description: 'The task for this session, in addition to the stage own instructions.'
        },
        relaunch: { type: 'boolean' },
        operationId: {
          type: 'string',
          description: 'Stable id for this launch attempt; reuse it when retrying the same launch.'
        }
      }
    }
  },
  {
    name: 'stage_skip_request',
    description:
      'Ask to skip the current stage, with a reason. This only files the decision: the stage is skipped when the owner settles it, and a required stage always needs the owner.',
    inputSchema: {
      type: 'object',
      required: ['reason'],
      properties: {
        scopeId: scopeField,
        runId: { type: 'string' },
        stageId: stageIdField,
        reason: { type: 'string', description: 'Why this stage should be skipped.' }
      }
    }
  },
  {
    name: 'stage_handoff',
    description:
      'Record the current stage handoff note and declared outputs (key=path) for the next stage. Does not advance the stage: hand over with stage_advance afterwards. A worker session bound to the stage may call this; Pipelines then wakes the coordinator.',
    inputSchema: {
      type: 'object',
      required: ['note'],
      properties: {
        scopeId: scopeField,
        runId: { type: 'string' },
        stageId: stageIdField,
        note: { type: 'string' },
        outputs: { type: 'object', additionalProperties: { type: 'string' } },
        testCommand: { type: 'string' },
        testFile: { type: 'string' }
      }
    }
  }
]
