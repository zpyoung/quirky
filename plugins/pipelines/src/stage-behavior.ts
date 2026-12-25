import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import type { ScopeMember } from './contracts/workstreams-scope-v1'
import type { PipelineRunRecord } from './engine/run-state'
import type { WorkstreamsScopePort } from './engine/scope-port'

export const STAGE_BEHAVIOR_DEFINITION = {
  name: 'stage_behavior',
  description:
    "Read a few cited lines on what a run's workspace changed since a baseline, when Code Intelligence is on. Evidence for a reviewer only: it is not a verdict and no gate reads it.",
  inputSchema: {
    type: 'object',
    required: ['runId', 'baseline'],
    properties: {
      runId: { type: 'string' },
      baseline: {
        type: 'string',
        description:
          'The full commit the work started from, or the generationId of an earlier index. A folder has only the second.'
      },
      memberKey: {
        type: 'string',
        description: 'Which workspace of the workstream, when it has more than one.'
      },
      paths: { type: 'array', items: { type: 'string' }, maxItems: 100 },
      maxBytes: { type: 'integer', minimum: 1024, maximum: 8000 }
    }
  }
}

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const GENERATION = /^[0-9a-f]{32}$/

const stageBehaviorInput = z.strictObject({
  runId: z.string().min(1),
  baseline: z.union([z.string().regex(COMMIT), z.string().regex(GENERATION)]),
  memberKey: z.string().min(1).optional(),
  paths: z.array(z.string().min(1).max(512)).min(1).max(100).optional(),
  maxBytes: z.int().min(1024).max(8000).default(3000)
})

const count = z.int().nonnegative()

/** Tolerant, since Code Intelligence is updated on its own. */
const summaryAnswer = z.object({
  status: z.string(),
  reason: z.string().optional(),
  text: z.string(),
  citations: z.array(z.json()),
  shown: count,
  total: count,
  cursor: z.string().nullable()
})

const LIMITATIONS = {
  not_enabled: 'Code Intelligence is not enabled on this host.',
  incompatible: 'The installed Code Intelligence cannot answer this yet.',
  not_granted: 'Code Intelligence has no access to this project.',
  remote: 'Code Intelligence cannot read a workspace on another host.',
  scope_unavailable: 'The workstream of this run cannot be read now.',
  choose_member: 'This workstream has more than one workspace. Name one with memberKey.',
  no_baseline: 'A folder has no commits. Give the generationId of an earlier index as baseline.',
  failed: 'Code Intelligence could not answer.'
}

function limitation(reason: keyof typeof LIMITATIONS, details: { memberKeys?: string[] } = {}) {
  const text = `${LIMITATIONS[reason]} Go on with the review without it, and do not work around this.`
  return { status: 'unavailable', reason, text, ...details }
}

type StageSource = {
  runs: {
    getRun: (
      projectKey: string,
      runId: string
    ) => Pick<PipelineRunRecord, 'scopeId' | 'scopeEpoch'> | null
  }
  scope: Pick<WorkstreamsScopePort, 'get'>
}

function reviewedMember(members: ScopeMember[], memberKey: string | undefined) {
  const chosen = members.filter((one) => memberKey === undefined || one.memberKey === memberKey)
  return chosen.length === 1 ? chosen[0] : null
}

/** Reads evidence for whoever reviews a stage. It writes nothing, and no gate or verdict reads it. */
export async function readStageBehavior(
  { requests }: Pick<Context, 'requests'>,
  { runs, scope }: StageSource,
  projectKey: string,
  rawInput: unknown
) {
  const { runId, baseline, memberKey, paths, maxBytes } = stageBehaviorInput.parse(rawInput)
  const run = runs.getRun(projectKey, runId)
  if (!run) {
    throw new Error('run_not_found')
  }
  const fetched = await scope.get(projectKey, run.scopeId).catch(() => null)
  if (!fetched?.found || fetched.snapshot.lifecycleEpoch !== run.scopeEpoch) {
    return limitation('scope_unavailable')
  }
  const { members } = fetched.snapshot
  const member = reviewedMember(members, memberKey)
  if (!member) {
    return limitation('choose_member', { memberKeys: members.map((one) => one.memberKey) })
  }
  const { workspaceId, kind, remote } = member
  if (remote) {
    return limitation('remote')
  }
  const generation = GENERATION.test(baseline)
  if (kind === 'folder' && !generation) {
    return limitation('no_baseline')
  }
  const question = {
    ask: 'compare_behavior',
    before: generation ? { generationId: baseline } : { workspaceId, tree: 'base', base: baseline },
    after: { workspaceId },
    ...(paths ? { paths } : {}),
    // An old index would leave out what the candidate did.
    requireCurrent: true
  }
  try {
    const answer = await requests.send({
      pluginKey: 'quirky.code-intelligence',
      name: 'cited_summary',
      version: 1,
      projectKey,
      input: { question, maxBytes }
    })
    if (!answer.available) {
      return limitation(answer.reason === 'incompatible' ? 'incompatible' : 'not_enabled')
    }
    return { memberKey: member.memberKey, question, ...summaryAnswer.parse(answer.result) }
  } catch (error) {
    const denied = error instanceof Error && error.message.includes('scope_denied')
    return limitation(denied ? 'not_granted' : 'failed')
  }
}
