import type { ArtifactPointer, PipelineRunClient, RunOutput } from '../pipeline-run-client'
import { DatasetProblem } from './case-store'
import {
  evaluationCaseSchema,
  type EvaluationAnswers,
  type EvaluationCase
} from './evaluation-case'

type RunReader = Pick<PipelineRunClient, 'snapshot' | 'outputs' | 'artifactText'>
type Source = EvaluationCase['facts']['provenance']['sources'][number]

/** Why a hand-over can't become a case, or null when it can. */
function outputProblem(output: RunOutput, repositories: ReadonlyMap<string, string>) {
  if (!repositories.has(output.member.key)) {
    return 'not_a_local_repository'
  }
  if (output.from === null) {
    return 'base_unknown'
  }
  if (output.diff === null) {
    return 'nothing_committed'
  }
  return 'unknown' in output.diff ? 'change_unknown' : null
}

async function readRun(client: RunReader, projectKey: string, runId: string) {
  const [{ snapshot, replay }, outputs] = await Promise.all([
    client.snapshot(projectKey, runId),
    client.outputs(projectKey, runId)
  ])
  const repositories = new Map(
    (snapshot?.members ?? []).flatMap((member): [string, string][] =>
      member.kind === 'git' && member.host === 'local' && member.repoId
        ? [[member.key, member.repoId]]
        : []
    )
  )
  return { snapshot, replay, outputs, repositories }
}

/** The hand-overs of a run, newest first, with what stands in the way of each. */
export async function listRunOutputs(client: RunReader, projectKey: string, runId: string) {
  const { outputs, repositories } = await readRun(client, projectKey, runId)
  return outputs
    .map((output) => ({
      key: output.key,
      at: output.at,
      stageId: output.stageId,
      attempt: output.attempt,
      member: output.member.key,
      head: output.head,
      problem: outputProblem(output, repositories)
    }))
    .toReversed()
}

/** Makes a case of what one hand-over was asked for and changed. The person adds the answers. */
export async function curateRunOutput(
  client: RunReader,
  projectKey: string,
  { runId, outputKey }: { runId: string; outputKey: string },
  { environment, facts, answers }: EvaluationAnswers,
  readTree: (repoId: string, commit: string) => Promise<string>
): Promise<EvaluationCase> {
  const { snapshot, replay, outputs, repositories } = await readRun(client, projectKey, runId)
  const output = outputs.find(({ key }) => key === outputKey)
  if (!snapshot || !output) {
    throw new DatasetProblem('output_not_found')
  }
  const problem = outputProblem(output, repositories)
  const repoId = repositories.get(output.member.key)
  if (problem || !repoId || !output.from || !output.diff || 'unknown' in output.diff) {
    throw new DatasetProblem(problem ?? 'base_unknown')
  }
  const sources: Source[] = [
    { kind: 'run', id: runId, digest: snapshot.definition.digest },
    { kind: 'commit', id: output.from, digest: null }
  ]
  const read = async (artifact: ArtifactPointer): Promise<string> => {
    const body = await client.artifactText(projectKey, artifact)
    if ('unavailable' in body) {
      throw new DatasetProblem('artifact_unavailable', `${artifact.kind}: ${body.unavailable}`)
    }
    sources.push({ kind: 'artifact', id: artifact.id, digest: body.digest })
    return body.text
  }
  const requirements: string[] = []
  for (const artifact of [snapshot.brief, snapshot.acceptanceCriteria]) {
    if (artifact) {
      requirements.push(await read(artifact))
    }
  }
  if (requirements.length === 0) {
    throw new DatasetProblem('requirements_unknown')
  }
  const patch = await read(output.diff)
  const { provenance } = facts
  const gaps = replay.missing.map(({ part, reason }) => `${part}: ${reason}`)
  return evaluationCaseSchema.parse({
    format: 'quirky.evaluation-case',
    version: 1,
    participant: {
      requirements: requirements.join('\n\n'),
      base: {
        kind: 'repository',
        repoId,
        commit: output.from,
        tree: await readTree(repoId, output.from)
      },
      change: { kind: 'patch', patch },
      environment
    },
    facts: {
      ...facts,
      provenance: {
        ...provenance,
        sources: [...sources, ...provenance.sources].slice(0, 60),
        notes:
          [
            provenance.notes,
            replay.exact ? null : `The run can't be replayed exactly. ${gaps.join('; ')}`
          ]
            .filter(Boolean)
            .join('\n')
            .slice(0, 4000) || null
      }
    },
    answers
  })
}
