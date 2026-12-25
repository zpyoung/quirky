import type { ScopeLease } from '../contracts/workstreams-scope-v1'
import type { PipelineDefinition } from '../domain/pipeline-schema'
import type { OneOffMetadata, PipelineRunRecord } from './run-state'

export type RawRunRow = {
  project_key: string
  run_id: string
  scope_id: string
  pipeline_id: string
  pipeline_name: string
  definition_revision: number
  definition_digest: string
  definition_json: string
  one_off: number
  one_off_json: string | null
  status: 'running' | 'completed' | 'stopped'
  current_stage_id: string | null
  revision: number
  scope_epoch: number
  membership_revision: number
  lease_json: string | null
  state_json: string
  started_at: string
  updated_at: string
  finished_at: string | null
  archived_at: string | null
}

export type PersistedStateBlob = Pick<
  PipelineRunRecord,
  | 'stages'
  | 'authorSessionIds'
  | 'authorFamiliesByMember'
  | 'handoffTask'
  | 'requirements'
  | 'orchestratorUnresponsiveSince'
  | 'rewakeSentAt'
  | 'duplicateSignals'
>

export function hydrateRunRow(row: RawRunRow): PipelineRunRecord {
  const blob = JSON.parse(row.state_json) as PersistedStateBlob
  return {
    projectKey: row.project_key,
    runId: row.run_id,
    scopeId: row.scope_id,
    pipelineId: row.pipeline_id,
    pipelineName: row.pipeline_name,
    definitionRevision: row.definition_revision,
    definitionDigest: row.definition_digest,
    definition: JSON.parse(row.definition_json) as PipelineDefinition,
    oneOff: row.one_off_json ? (JSON.parse(row.one_off_json) as OneOffMetadata) : null,
    status: row.status,
    currentStageId: row.current_stage_id,
    revision: row.revision,
    scopeEpoch: row.scope_epoch,
    membershipRevision: row.membership_revision,
    lease: row.lease_json ? (JSON.parse(row.lease_json) as ScopeLease) : null,
    stages: blob.stages,
    authorSessionIds: blob.authorSessionIds ?? [],
    authorFamiliesByMember: blob.authorFamiliesByMember ?? {},
    ...(blob.handoffTask ? { handoffTask: blob.handoffTask } : {}),
    ...(blob.requirements ? { requirements: blob.requirements } : {}),
    orchestratorUnresponsiveSince: blob.orchestratorUnresponsiveSince ?? null,
    rewakeSentAt: blob.rewakeSentAt ?? null,
    ...(blob.duplicateSignals === undefined ? {} : { duplicateSignals: blob.duplicateSignals }),
    startedAt: row.started_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
    archivedAt: row.archived_at
  }
}

/** Whether a start waits on its launch is the launch's to say, so it isn't saved a second time. */
export function savedStages(stages: PipelineRunRecord['stages']): PipelineRunRecord['stages'] {
  return Object.fromEntries(
    Object.entries(stages).map(([stageId, state]) => {
      const { startingHandoff } = state
      return [
        stageId,
        startingHandoff
          ? { ...state, startingHandoff: { ...startingHandoff, unanswered: undefined } }
          : state
      ]
    })
  )
}
