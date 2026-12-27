import type { Context } from '@quirky/plugin-sdk'
import { DatasetProblem } from '../dataset/case-store'
import type { JsonValue } from '../evidence/canonical-digest'
import {
  configurationDigest,
  decisionReason,
  type Actor,
  type CandidateRef
} from '../evidence/evidence-records'
import type { RecordedStore } from '../experiments/attempt-recording'
import {
  createPipelineRunClient,
  ProviderUnavailable,
  RunDetailUnavailable
} from '../pipeline-run-client'
import { readFinding, SNAPSHOT_DOCUMENT, type Finding } from './analysis-record'
import { PROTECTED_PATHS, toDraft, type ChangeIdea } from './change-idea'
import { putProposedSearch, retireWithoutCases } from './proposed-search'
import { TRACE_PATTERNS } from './trace-observations'
import { draftProposal, type DraftAnswer } from './proposal-drafting'
import type { Proposal } from './proposal-record'
import {
  analysisSnapshotSchema,
  inputRevisionDigest,
  type AnalysisSnapshot
} from './run-observation'

type Requests = Pick<Context, 'requests'>
type Parent = { current: CandidateRef; artifact: JsonValue }

const READ_MS = 10_000

async function readParent(
  { requests }: Requests,
  projectKey: string,
  id: string
): Promise<Parent | null> {
  const client = createPipelineRunClient(requests, Date.now() + READ_MS)
  const found = await client.definition(projectKey, id)
  if (found === null) {
    return null
  }
  const { revision, digest, definition: artifact } = found
  const configuration = { definition: { id, revision, digest }, contextPolicy: null }
  const parentDigest = configurationDigest(configuration)
  return { current: { id, configuration, parentDigest, capabilities: [] }, artifact }
}

/** Null when nobody can tell. That is no reason to start or to give up anything. */
export async function currentParentOf(
  context: Requests,
  projectKey: string,
  { parent }: Pick<Proposal, 'parent'>
): Promise<string | null> {
  try {
    const found = await readParent(context, projectKey, parent.configuration.definition.id)
    return found && configurationDigest(found.current.configuration)
  } catch (error) {
    if (error instanceof ProviderUnavailable || error instanceof RunDetailUnavailable) {
      return null
    }
    throw error
  }
}

/** The pipeline that the finding's runs used, which is the one to improve. */
function pipelineOf({ records, projectKey }: RecordedStore, finding: Finding): string | null {
  const stored = records.document(projectKey, SNAPSHOT_DOCUMENT, finding.snapshotDigest)
  const { observations } = analysisSnapshotSchema.parse(stored)
  const run = observations.find((entry) => inputRevisionDigest(entry) === finding.inputRevision)
  return run?.inputRevision?.definition.id ?? null
}

async function parentFor(
  context: Requests,
  store: RecordedStore,
  finding: Finding
): Promise<Parent | null> {
  const id = finding.inputRevision === null ? null : pipelineOf(store, finding)
  try {
    return id === null ? null : await readParent(context, store.projectKey, id)
  } catch (error) {
    if (error instanceof ProviderUnavailable && error.problem === 'incompatible') {
      throw new DatasetProblem('pipelines_outdated')
    }
    if (error instanceof RunDetailUnavailable) {
      throw new DatasetProblem('pipeline_unreadable')
    }
    throw error
  }
}

/** Adds all that a draft can't be trusted to say: its author, its parent, the cases and the runs. */
export async function draftFromFinding(
  context: Requests,
  store: RecordedStore,
  request: { operationId: string; findingId: string; idea: ChangeIdea },
  { proposer, observed }: { proposer: Actor; observed: AnalysisSnapshot | null }
): Promise<DraftAnswer> {
  const { records, projectKey, datasets } = store
  const { operationId, findingId, idea } = request
  const { change, ...words } = idea
  const finding = readFinding(records, projectKey, findingId)
  if (finding === null || observed === null) {
    throw new DatasetProblem(finding === null ? 'finding_unknown' : 'no_outcome_rule')
  }
  if (finding.status !== 'supported') {
    return { ok: false, kind: 'observation', reasons: finding.reasons }
  }
  if (change.kind === 'direct') {
    const reasons = [decisionReason('candidate_artifact_missing')]
    return { ok: false, kind: 'refused', reasons }
  }
  const parent = await parentFor(context, store, finding)
  if (parent === null || parent.artifact === null) {
    throw new DatasetProblem(parent === null ? 'pipeline_gone' : 'pipeline_unreadable')
  }
  const [freeze = null] = datasets.partitions.list()
  const { cohort } = finding
  const drafted = toDraft({ ...words, change }, { operationId, proposer, cohort, parent, freeze })
  if (drafted === null) {
    throw new DatasetProblem('no_development_cases')
  }
  const { draft, search } = drafted
  const now = Date.now()
  return records.transaction(() => {
    for (const { stateId } of records.openStates(projectKey, 'proposal')) {
      retireWithoutCases(store, stateId, now)
    }
    const answer = draftProposal(
      records,
      projectKey,
      { operationId, findingId, draft },
      {
        proposer,
        origin: TRACE_PATTERNS.some(({ id }) => id === finding.pattern.id)
          ? 'trace-analysis'
          : 'run-analysis',
        parent,
        candidate: null,
        evidence: [],
        protectedPaths: PROTECTED_PATHS,
        observed,
        now
      }
    )
    if (answer.ok && answer.kind === 'new' && search && draft.change.kind === 'objective') {
      putProposedSearch(store, draft.change.objective, search, now)
    }
    return answer
  })
}
