import { projectWorkstreamForWire } from '../../../../../shared/fork-workstreams/workstream-activity-wire'
import {
  pipelineCreateParams,
  pipelineGetParams,
  pipelineListParams,
  pipelineReadMemberStateParams,
  pipelineRunGateCheckParams,
  pipelineSaveDefinitionParams,
  pipelineSaveYamlParams,
  pipelineStageSkillsParams,
  workstreamPipelineApplyParams,
  workstreamPipelineSwitchParams,
  workstreamStageAdvanceParams,
  workstreamStageHandoffParams,
  workstreamStageLaunchParams,
  workstreamStageShowParams,
  workstreamStageSkipRequestParams,
  workstreamStageVerdictParams
} from '../../../../../shared/fork-workstreams/workstream-rpc-contract'
import { workstreamStageInspectParams } from '../../../../../shared/fork-workstreams/workstream-stage-inspection-contract'
import type {
  StageAdvanceResult,
  StageLaunchResult
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import type { PipelineGateRunner } from '../../../../fork-workstreams/pipeline-gate-runner'
import { inspectStageMembers } from '../../../../fork-workstreams/pipeline-member-inspection'
import type { PipelineMonitor } from '../../../../fork-workstreams/pipeline-monitor'
import type { PipelineStore } from '../../../../fork-workstreams/pipeline-store'
import type { PipelineCaller } from '../../../../fork-workstreams/pipeline-stage-helpers'
import { workstreamError } from '../../../../fork-workstreams/workstream-escalation-port'
import type { WorkstreamPipelines } from '../../../../fork-workstreams/workstream-pipelines'
import type { RuntimeConstructionServices } from '../../../construction/runtime-construction-services'
import { defineMethod, type RpcContext } from '../../core'
import { resolveBoundaryCaller } from '../../orchestration-session-caller'
import { PublicRpcError } from '../../public-rpc-error'
import { hasUserTransportProvenance } from '../../user-transport-provenance'
import { resolveWorkstreamCaller } from './workstream-rpc-caller'
import { assertUserTransport, requireWorkstreamService } from './workstreams'

export type WorkstreamPipelinesServices = {
  store: PipelineStore
  pipelines: WorkstreamPipelines
  gateRunner: PipelineGateRunner
  monitor?: PipelineMonitor
  listStageSkills?: () => Promise<string[]>
}

const workstreamPipelinesMap = new WeakMap<
  RuntimeConstructionServices,
  WorkstreamPipelinesServices
>()

const MOBILE_CLIENT_KINDS: Record<string, true> = {
  mobile: true,
  ios: true,
  android: true
}

export function bindWorkstreamPipelines(
  runtime: RuntimeConstructionServices,
  services: WorkstreamPipelinesServices
): void {
  workstreamPipelinesMap.set(runtime, services)
}

export function requireWorkstreamPipelines(
  runtime: RuntimeConstructionServices
): WorkstreamPipelinesServices {
  const services = workstreamPipelinesMap.get(runtime)
  if (!services) {
    throw new PublicRpcError(
      'unavailable',
      'runtime_unavailable',
      [],
      undefined,
      'Workstream pipelines are unavailable on this runtime.'
    )
  }
  return services
}

async function resolvePipelineCaller(
  context: RpcContext,
  method: string,
  params: unknown
): Promise<PipelineCaller> {
  const verified = await resolveWorkstreamCaller(context, method, params)
  return {
    agentSessionId: verified.agentSessionId,
    userTransport: hasUserTransportProvenance(context.caller, context.clientKind)
  }
}

function assertPeerGateCaller(context: RpcContext): void {
  const clientKind: string | undefined = context.clientKind
  if (
    context.caller?.kind !== 'paired-device' ||
    (clientKind !== undefined && Object.hasOwn(MOBILE_CLIENT_KINDS, clientKind)) ||
    context.orchestrationCaller !== undefined ||
    context.orchestrationCompatibilityEvidence?.agentSessionId !== undefined
  ) {
    throw workstreamError(
      'caller_not_allowed',
      'Peer gate methods accept only a paired non-mobile runtime with no session claim.'
    )
  }
}

function noteOrchestratorActivity(
  runtime: RuntimeConstructionServices,
  monitor: PipelineMonitor | undefined,
  workstreamId: string,
  caller: PipelineCaller
): void {
  if (!monitor || caller.agentSessionId === null) {
    return
  }
  try {
    const service = requireWorkstreamService(runtime)
    if (service.actorFor(workstreamId, caller) === 'orchestrator') {
      void monitor.acknowledgeOrchestratorActivity(workstreamId).catch(() => undefined)
    }
  } catch {
    // WorkstreamService may be absent in isolated pipeline unit tests.
  }
}

function projectLaunchResult(result: StageLaunchResult): StageLaunchResult {
  return { ...result, workstream: projectWorkstreamForWire(result.workstream) }
}

function projectAdvanceResult(result: StageAdvanceResult): StageAdvanceResult {
  return { ...result, workstream: projectWorkstreamForWire(result.workstream) }
}

export const PIPELINE_METHODS = [
  defineMethod({
    name: 'pipeline.list',
    permission: 'workspace',
    params: pipelineListParams,
    handler: async (_params, { runtime }) => ({
      pipelines: await requireWorkstreamPipelines(runtime).store.list()
    })
  }),
  defineMethod({
    name: 'pipeline.stageSkills',
    permission: 'workspace',
    params: pipelineStageSkillsParams,
    handler: async (_params, { runtime }) => ({
      skills: (await requireWorkstreamPipelines(runtime).listStageSkills?.()) ?? []
    })
  }),
  defineMethod({
    name: 'pipeline.get',
    permission: 'workspace',
    params: pipelineGetParams,
    handler: async (params, { runtime }) => ({
      pipeline: await requireWorkstreamPipelines(runtime).store.get(params.id)
    })
  }),
  defineMethod({
    name: 'pipeline.saveYaml',
    permission: 'workspace',
    params: pipelineSaveYamlParams,
    handler: async (params, context) => {
      assertUserTransport(context)
      return {
        pipeline: await requireWorkstreamPipelines(context.runtime).store.saveYaml(
          params.id,
          params.rawYaml
        )
      }
    }
  }),
  defineMethod({
    name: 'pipeline.saveDefinition',
    permission: 'workspace',
    params: pipelineSaveDefinitionParams,
    handler: async (params, context) => {
      assertUserTransport(context)
      return {
        pipeline: await requireWorkstreamPipelines(context.runtime).store.saveDefinition(
          params.id,
          params.definition
        )
      }
    }
  }),
  defineMethod({
    name: 'pipeline.create',
    permission: 'workspace',
    params: pipelineCreateParams,
    handler: async (params, context) => {
      assertUserTransport(context)
      return {
        pipeline: await requireWorkstreamPipelines(context.runtime).store.createFromStarter(params)
      }
    }
  }),
  defineMethod({
    name: 'workstream.pipelineApply',
    permission: 'workspace',
    params: workstreamPipelineApplyParams,
    handler: async (params, context) => {
      assertUserTransport(context)
      const caller = await resolvePipelineCaller(context, 'workstream.pipelineApply', params)
      if (caller.agentSessionId !== null) {
        throw workstreamError('caller_not_allowed', 'Only the user can apply a pipeline.')
      }
      const { pipelines } = requireWorkstreamPipelines(context.runtime)
      return {
        workstream: projectWorkstreamForWire(await pipelines.apply(params.id, params, caller))
      }
    }
  }),
  defineMethod({
    name: 'workstream.pipelineSwitch',
    permission: 'workspace',
    params: workstreamPipelineSwitchParams,
    handler: async (params, context) => {
      assertUserTransport(context)
      const caller = await resolvePipelineCaller(context, 'workstream.pipelineSwitch', params)
      if (caller.agentSessionId !== null) {
        throw workstreamError('caller_not_allowed', 'Only the user can switch pipelines.')
      }
      const { pipelines } = requireWorkstreamPipelines(context.runtime)
      return {
        workstream: projectWorkstreamForWire(
          await pipelines.switchPipeline(params.id, params, caller)
        )
      }
    }
  }),
  defineMethod({
    name: 'workstream.stageShow',
    permission: 'workspace',
    params: workstreamStageShowParams,
    handler: async (params, context) => {
      const { pipelines, monitor } = requireWorkstreamPipelines(context.runtime)
      const caller = await resolvePipelineCaller(context, 'workstream.stageShow', params)
      if (caller.agentSessionId !== null) {
        const workstreamId = await pipelines
          .resolveWorkstreamIdForCaller(params.id, caller)
          .catch(() => null)
        if (workstreamId) {
          noteOrchestratorActivity(context.runtime, monitor, workstreamId, caller)
        }
      }
      return { stage: pipelines.showStage(params.id, params, caller) }
    }
  }),
  defineMethod({
    name: 'workstream.stageLaunch',
    permission: 'workspace',
    params: workstreamStageLaunchParams,
    handler: async (params, context) => {
      const { pipelines, monitor } = requireWorkstreamPipelines(context.runtime)
      const caller = await resolvePipelineCaller(context, 'workstream.stageLaunch', params)
      if (caller.agentSessionId === null) {
        throw workstreamError(
          'caller_not_allowed',
          'Only the verified orchestrator can launch stage sessions.'
        )
      }
      const result = await pipelines.launchSession(params.id, params, caller)
      noteOrchestratorActivity(context.runtime, monitor, result.workstream.id, caller)
      return projectLaunchResult(result)
    }
  }),
  defineMethod({
    name: 'workstream.stageAdvance',
    permission: 'workspace',
    params: workstreamStageAdvanceParams,
    handler: async (params, context) => {
      const { pipelines, monitor } = requireWorkstreamPipelines(context.runtime)
      const caller = await resolvePipelineCaller(context, 'workstream.stageAdvance', params)
      if (caller.agentSessionId === null && caller.userTransport !== true) {
        throw workstreamError(
          'caller_not_allowed',
          'Caller is not permitted to advance this stage.'
        )
      }
      const result = await pipelines.requestAdvance(params.id, params, caller)
      noteOrchestratorActivity(context.runtime, monitor, result.workstream.id, caller)
      return projectAdvanceResult(result)
    }
  }),
  defineMethod({
    name: 'workstream.stageSkipRequest',
    permission: 'workspace',
    params: workstreamStageSkipRequestParams,
    handler: async (params, context) => {
      const { pipelines, monitor } = requireWorkstreamPipelines(context.runtime)
      const caller = await resolvePipelineCaller(context, 'workstream.stageSkipRequest', params)
      if (caller.agentSessionId === null && caller.userTransport !== true) {
        throw workstreamError(
          'caller_not_allowed',
          'Only the user or orchestrator can skip a stage.'
        )
      }
      const result = await pipelines.requestSkip(params.id, params, caller)
      noteOrchestratorActivity(context.runtime, monitor, result.workstream.id, caller)
      return { ...result, workstream: projectWorkstreamForWire(result.workstream) }
    }
  }),
  defineMethod({
    name: 'workstream.stageInspect',
    permission: 'workspace',
    params: workstreamStageInspectParams,
    handler: async (params, context) => {
      const { runtime, caller, pairedDeviceId, orchestrationCompatibilityEvidence } = context
      if (
        caller?.kind !== 'local-cli' ||
        pairedDeviceId !== undefined ||
        !orchestrationCompatibilityEvidence?.agentSessionId
      ) {
        throw workstreamError(
          'caller_not_allowed',
          'Member inspection runs inside the owner-host brainstorm chat.'
        )
      }
      const verified = await resolveBoundaryCaller(
        runtime,
        {
          id: 'workstream-stage-inspect',
          authToken: '',
          method: 'workstream.stageInspect',
          params,
          orchestrationCompatibilityEvidence
        },
        undefined
      )
      return inspectStageMembers(
        runtime,
        () => requireWorkstreamService(runtime).get(params.id).workstream,
        params,
        verified
      )
    }
  }),
  defineMethod({
    name: 'workstream.stageVerdict',
    permission: 'workspace',
    params: workstreamStageVerdictParams,
    handler: async (params, context) => {
      const { pipelines, monitor } = requireWorkstreamPipelines(context.runtime)
      const caller = await resolvePipelineCaller(context, 'workstream.stageVerdict', params)
      const workstream = await pipelines.recordVerdict(params.id, params, caller)
      noteOrchestratorActivity(context.runtime, monitor, workstream.id, caller)
      return { workstream: projectWorkstreamForWire(workstream) }
    }
  }),
  defineMethod({
    name: 'workstream.stageHandoff',
    permission: 'workspace',
    params: workstreamStageHandoffParams,
    handler: async (params, context) => {
      const { pipelines, monitor } = requireWorkstreamPipelines(context.runtime)
      const caller = await resolvePipelineCaller(context, 'workstream.stageHandoff', params)
      if (caller.agentSessionId === null) {
        throw workstreamError(
          'caller_not_allowed',
          'Only an orchestrator or bound stage session can write handoff.'
        )
      }
      const workstream = await pipelines.writeHandoff(params.id, params, caller)
      noteOrchestratorActivity(context.runtime, monitor, workstream.id, caller)
      return { workstream: projectWorkstreamForWire(workstream) }
    }
  }),
  defineMethod({
    name: 'pipeline.runGateCheck',
    permission: 'workspace',
    params: pipelineRunGateCheckParams,
    handler: async (params, context) => {
      assertPeerGateCaller(context)
      return await requireWorkstreamPipelines(context.runtime).gateRunner.executeLocalCheck(params)
    }
  }),
  defineMethod({
    name: 'pipeline.readMemberState',
    permission: 'workspace',
    params: pipelineReadMemberStateParams,
    handler: async (params, context) => {
      assertPeerGateCaller(context)
      return await requireWorkstreamPipelines(context.runtime).gateRunner.readLocalMemberState(
        params
      )
    }
  })
]
