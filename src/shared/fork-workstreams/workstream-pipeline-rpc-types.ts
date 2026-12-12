import type { WorkspaceKey } from '../folder-workspace-types'
import type { Decision } from './workstream-decision-types'
import type {
  MemberGateCheckResult,
  PeerGateCheckSpec,
  PipelineDefinition,
  PipelineLibraryEntry,
  StageSessionBinding,
  StageSessionRole,
  StageView
} from './workstream-pipeline-types'
import type { Workstream } from './workstream-types'

export type StageLaunchResult =
  | { ok: true; workstream: Workstream; binding: StageSessionBinding }
  | {
      ok: false
      reason: 'missing-skill' | 'no-agent-fits'
      workstream: Workstream
      decision: Decision
    }

export type StageAdvanceResult =
  | {
      outcome: 'passed'
      workstream: Workstream
      gateResults?: MemberGateCheckResult[]
    }
  | {
      outcome: 'needs-decision'
      workstream: Workstream
      decision: Decision
      gateResults?: MemberGateCheckResult[]
    }
  | {
      outcome: 'missing-outputs'
      workstream: Workstream
      missingOutputs: { key: string; path: string }[]
    }
  | {
      outcome: 'gate-failed'
      workstream: Workstream
      gateResults: MemberGateCheckResult[]
      decision?: Decision
    }

export type PipelineStarterKind = 'feature' | 'bug-fix' | 'blank'

export type PipelineListParams = Record<string, never>
export type PipelineListResult = { pipelines: PipelineLibraryEntry[] }
export type PipelineStageSkillsResult = { skills: string[] }

export type PipelineGetParams = { id: string }
export type PipelineGetResult = { pipeline: PipelineLibraryEntry }

export type PipelineSaveYamlParams = { id: string; rawYaml: string }
export type PipelineSaveYamlResult = { pipeline: PipelineLibraryEntry }

export type PipelineSaveDefinitionParams = { id: string; definition: PipelineDefinition }
export type PipelineSaveDefinitionResult = { pipeline: PipelineLibraryEntry }

export type PipelineCreateParams = { id: string; name: string; starter: PipelineStarterKind }
export type PipelineCreateResult = { pipeline: PipelineLibraryEntry }

export type WorkstreamPipelineApplyParams = {
  id: string
  pipelineId: string
  startStageId?: string
}

export type WorkstreamPipelineSwitchParams = {
  id: string
  pipelineId: string
  startStageId: string
}

export type WorkstreamStageShowParams = { id?: string; stageId?: string }
export type WorkstreamStageShowResult = { stage: StageView }

export type WorkstreamStageLaunchParams = {
  id?: string
  stageId?: string
  role: StageSessionRole
  memberWorkspaceKey?: WorkspaceKey
  memberHostId?: string
  brief: string
  relaunch?: boolean
}

export type WorkstreamStageAdvanceParams = { id?: string; stageId?: string }

export type WorkstreamStageSkipRequestParams = { id?: string; stageId?: string; reason: string }
export type WorkstreamStageSkipRequestResult = { workstream: Workstream; decision?: Decision }

export type WorkstreamStageVerdictParams = {
  id?: string
  stageId?: string
  verdict: 'pass' | 'fail'
  summary: string
  findingKeys: string[]
  relayedFrom?: string
}

export type WorkstreamStageHandoffParams = {
  id?: string
  stageId?: string
  note: string
  outputs?: Record<string, string>
  testCommand?: string
  testFile?: string
}

export type PeerRunGateCheckParams = {
  workspaceKey: string
  check: PeerGateCheckSpec
}

export type PeerReadMemberStateParams = {
  workspaceKey: string
  base?: string
}
